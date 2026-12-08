import { SimliClient, LogLevel } from 'https://esm.sh/simli-client';

const qs = new URLSearchParams(location.search);
const roomId = qs.get('room');
const roomToken = sessionStorage.getItem('qaroo_host_' + roomId);
const avatarVideo = document.getElementById('avatarVideo');
const remoteVideo = document.getElementById('remoteVideo');
const statusEl = document.getElementById('status');

if (!roomId || !roomToken) {
  setStatus('Missing call credentials. Create a call from the homepage.', true);
  throw new Error('no credentials');
}

let socket, pc, simliClient, micStream, micTrack, avatarStream;
let pendingRemoteCandidates = [];
let offerRequested = false;

document.getElementById('startCall').addEventListener('click', startCall);
document.getElementById('endCall').addEventListener('click', endCall);
document.getElementById('toggleMic').addEventListener('click', toggleMic);
document.getElementById('copyLink').addEventListener('click', () =>
  navigator.clipboard.writeText(document.getElementById('shareLink').value)
    .then(() => setStatus('Link copied.')).catch(() => setStatus('Copy failed — select the text manually.', true))
);

async function startCall() {
  document.getElementById('startCall').disabled = true;
  try {
    setStatus('Starting…');

    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    micTrack = micStream.getAudioTracks()[0];

    socket = io(window.QAROO_API_BASE || undefined, {
      reconnection: true, reconnectionAttempts: 20, reconnectionDelay: 1000
    });
    socket.on('connect', () => {
      socket.emit('host-join', { roomId, roomToken }, (r) => {
        if (r && r.error) { setStatus(r.error, true); return; }
        setStatus('Avatar live. Share your link!');
      });
    });
    socket.on('reconnect', () => socket.emit('host-join', { roomId, roomToken }, () => {}));
    socket.on('make-offer', () => { offerRequested = true; tryOffer(); });
    socket.on('guest-left', () => setStatus('Guest left. They can rejoin with the same link.'));
    socket.on('signal', (data) => handleSignal(data));

    const res = await fetch(window.QAROO_API('/api/simli-token'), { method: 'POST' });
    const tokenData = await res.json();
    if (!res.ok) throw new Error(tokenData.error || 'Simli token failed (' + res.status + ')');

    simliClient = new SimliClient(tokenData.session_token, avatarVideo, null, LogLevel.INFO);
    simliClient.on('stop', () => setStatus('Avatar session ended (time limit). Start a new call.', true));
    await simliClient.start();

    // Your live microphone drives the avatar's lips in real time:
    simliClient.listenToMediastreamTrack(micTrack);

    avatarStream = avatarVideo.captureStream();
    const avatarTrack = avatarStream.getVideoTracks()[0];
    if (!avatarTrack) throw new Error('Could not capture the avatar video track.');

    const ice = await (await fetch(window.QAROO_API('/api/ice'))).json();
    pc = new RTCPeerConnection({ iceServers: ice.iceServers, iceCandidatePoolSize: 4 });
    pc.addTrack(micTrack, micStream);          // guest hears your REAL voice
    pc.addTrack(avatarTrack, avatarStream);    // guest sees the AI avatar video
    pc.ontrack = (e) => { remoteVideo.srcObject = e.streams[0]; };
    pc.onicecandidate = (e) => {
      if (e.candidate) socket.emit('signal', { roomId, data: { type: 'candidate', candidate: e.candidate.toJSON() } });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') setStatus('Call connected.');
      else if (pc.connectionState === 'failed') {
        setStatus('Connection failed — restarting ICE…', true);
        try { pc.restartIce(); } catch (_) {}
      } else if (pc.connectionState === 'disconnected') setStatus('Connection lost — waiting to recover…', true);
    };

    document.getElementById('shareLink').value = location.origin + location.pathname.replace('call.html', 'join.html') + '?room=' + encodeURIComponent(roomId);
    document.getElementById('shareBox').hidden = false;
    document.getElementById('endCall').disabled = false;
    document.getElementById('toggleMic').disabled = false;
    if (offerRequested) tryOffer();
  } catch (e) {
    document.getElementById('startCall').disabled = false;
    setStatus('Error: ' + e.message, true);
    console.error(e);
  }
}

async function tryOffer() {
  if (!pc || !socket || socket.disconnected) return; // retried when ready
  offerRequested = false;
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  socket.emit('signal', { roomId, data: { type: 'offer', sdp: pc.localDescription } });
  setStatus('Offer sent — connecting to guest…');
}

async function handleSignal(data) {
  try {
    if (data.type === 'answer') {
      await pc.setRemoteDescription(data.sdp);
      for (const c of pendingRemoteCandidates) await pc.addIceCandidate(c).catch(() => {});
      pendingRemoteCandidates = [];
    } else if (data.type === 'candidate' && data.candidate) {
      if (pc.remoteDescription && pc.remoteDescription.type) await pc.addIceCandidate(data.candidate).catch(() => {});
      else pendingRemoteCandidates.push(data.candidate);
    }
  } catch (e) { console.error('Signal error', e); }
}

function toggleMic() {
  if (!micTrack) return;
  micTrack.enabled = !micTrack.enabled;
  document.getElementById('toggleMic').textContent = micTrack.enabled ? 'Mute mic' : 'Unmute mic';
}

async function endCall() {
  try { if (simliClient) await simliClient.stop(); } catch (_) {}
  if (pc) pc.close();
  if (micTrack) micTrack.stop();
  if (socket) socket.emit('leave-room');
  setStatus('Call ended.');
  document.getElementById('endCall').disabled = true;
  document.getElementById('startCall').disabled = false;
}

function setStatus(msg, isError) {
  statusEl.textContent = msg;
  statusEl.className = 'status ' + (isError ? 'error' : 'ok');
  }
