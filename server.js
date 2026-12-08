require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const path = require('path');

const app = express();
const server = http.createServer(app);
// GitHub Pages frontend calls this backend cross-origin:
const io = new Server(server, { cors: { origin: true, credentials: true } });

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const SIMLI_BASE = 'https://api.simli.ai';
function simliHeaders() {
  return { 'Content-Type': 'application/json', 'x-simli-api-key': process.env.SIMLI_API_KEY };
}

/* ---------- Rooms ---------- */
const rooms = new Map(); // roomId -> { token, hostSocket, guestSocket, created }
setInterval(() => {
  const cutoff = Date.now() - 12 * 3600 * 1000;
  for (const [id, r] of rooms) if (r.created < cutoff && !r.hostSocket && !r.guestSocket) rooms.delete(id);
}, 30 * 60 * 1000);

app.post('/api/create-room', (req, res) => {
  const roomId = crypto.randomBytes(16).toString('hex');
  const roomToken = crypto.randomBytes(32).toString('hex');
  rooms.set(roomId, { token: roomToken, hostSocket: null, guestSocket: null, created: Date.now() });
  res.json({ roomId, roomToken });
});

/* ---------- ICE servers (STUN + optional TURN, configured via env only) ---------- */
app.get('/api/ice', (req, res) => {
  const servers = [{ urls: 'stun:stun.l.google.com:19302' }];
  if (process.env.TURN_URL) {
    servers.push({
      urls: process.env.TURN_URL,
      username: process.env.TURN_USERNAME || undefined,
      credential: process.env.TURN_CREDENTIAL || undefined
    });
  }
  res.json({ iceServers: servers });
});

/* ---------- Simli session token (API key never leaves this server) ---------- */
app.post('/api/simli-token', async (req, res) => {
  if (!process.env.SIMLI_API_KEY) return res.status(500).json({ error: 'SIMLI_API_KEY is not set on the server.' });
  const faceId = process.env.SIMLI_CUSTOM_FACE_ID || process.env.SIMLI_FACE_ID || '14c60d62-6ebf-424d-b626-1f4f91c33b04';
  try {
    const r = await fetch(`${SIMLI_BASE}/compose/token`, {
      method: 'POST', headers: simliHeaders(),
      body: JSON.stringify({ faceId, handleSilence: false, maxSessionLength: 600, maxIdleTime: 180 })
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = (data && (data.message || data.error)) || `Simli error ${r.status}`;
      return res.status(r.status).json({ error: msg });
    }
    res.json({ session_token: data.session_token || data.token, faceId });
  } catch (e) { res.status(502).json({ error: 'Could not reach Simli: ' + e.message }); }
});

/* ---------- Create a custom avatar from YOUR photo (REAL Simli API, needs Hobby plan) ---------- */
app.post('/api/avatar/create', async (req, res) => {
  if (!process.env.SIMLI_API_KEY) return res.status(500).json({ error: 'SIMLI_API_KEY is not set.' });
  const { imageBase64, mimeType } = req.body || {};
  if (!imageBase64) return res.status(400).json({ error: 'imageBase64 is required.' });
  if (imageBase64.length > 10 * 1024 * 1024 * 1.4) return res.status(400).json({ error: 'Image too large (max ~8 MB).' });
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
    return res.status(400).json({ error: 'Only JPEG, PNG or WebP images are allowed.' });
  }
  try {
    const pre = await fetch(`${SIMLI_BASE}/faces/trinity/preprocess`, {
      method: 'POST', headers: simliHeaders(),
      body: JSON.stringify({ imageBase64, mimeType })
    });
    const preData = await pre.json().catch(() => ({}));
    if (!pre.ok) {
      const msg = (preData && (preData.message || preData.error)) || `Preprocess failed (${pre.status})`;
      if (pre.status === 402 || pre.status === 403) {
        return res.status(pre.status).json({ error: 'Your Simli plan does not allow custom avatars. Custom photo avatars require the Hobby plan ($10/month). Using the built-in face still works free.' });
      }
      return res.status(pre.status).json({ error: msg });
    }
    const gen = await fetch(`${SIMLI_BASE}/faces/trinity`, {
      method: 'POST', headers: simliHeaders(), body: JSON.stringify(preData)
    });
    const genData = await gen.json().catch(() => ({}));
    if (!gen.ok) {
      const msg = (genData && (genData.message || genData.error)) || `Avatar creation failed (${gen.status})`;
      return res.status(gen.status).json({ error: msg });
    }
    res.json(genData); // typically { faceId } or { uuid } — generation takes ~4 hours
  } catch (e) { res.status(502).json({ error: 'Could not reach Simli: ' + e.message }); }
});

app.get('/api/avatar/status/:id', async (req, res) => {
  if (!process.env.SIMLI_API_KEY) return res.status(500).json({ error: 'SIMLI_API_KEY is not set.' });
  try {
    const r = await fetch(`${SIMLI_BASE}/faces/trinity/generation_status?id=${encodeURIComponent(req.params.id)}`, { headers: simliHeaders() });
    const data = await r.json().catch(() => ({}));
    res.status(r.status).json(data);
  } catch (e) { res.status(502).json({ error: 'Could not reach Simli: ' + e.message }); }
});

/* ---------- WebRTC signaling ---------- */
io.on('connection', (socket) => {
  socket.on('host-join', ({ roomId, roomToken }, cb) => {
    const room = rooms.get(roomId);
    if (!room || room.token !== roomToken) return cb && cb({ error: 'Room not found or invalid host token.' });
    room.hostSocket = socket.id;
    socket.data.roomId = roomId; socket.data.role = 'host';
    socket.join(roomId);
    cb && cb({ ok: true });
    if (room.guestSocket) socket.emit('make-offer'); // guest was already waiting
  });

  socket.on('guest-join', ({ roomId }, cb) => {
    const room = rooms.get(roomId);
    if (!room) return cb && cb({ error: 'This call link is not active. Ask the host to start the call, then rejoin.' });
    room.guestSocket = socket.id;
    socket.data.roomId = roomId; socket.data.role = 'guest';
    socket.join(roomId);
    cb && cb({ ok: true });
    if (room.hostSocket) io.to(room.hostSocket).emit('make-offer');
    else socket.emit('host-not-ready');
  });

  socket.on('signal', ({ roomId, data }) => {
    if (socket.data.roomId === roomId) socket.to(roomId).emit('signal', data);
  });

  socket.on('leave-room', () => cleanup(socket));
  socket.on('disconnect', () => cleanup(socket));

  function cleanup(socket) {
    const room = rooms.get(socket.data.roomId);
    if (!room) return;
    if (socket.data.role === 'host') { room.hostSocket = null; socket.to(socket.data.roomId).emit('host-left'); }
    else { room.guestSocket = null; socket.to(socket.data.roomId).emit('guest-left'); }
    socket.leave(socket.data.roomId);
  }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`QAROO AI HUMAN backend on port ${PORT}`));
