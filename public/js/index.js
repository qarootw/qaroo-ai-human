const photoInput = document.getElementById('photoInput');
const createBtn = document.getElementById('createAvatarBtn');
const avatarStatus = document.getElementById('avatarStatus');
const consent = document.getElementById('consent');
const startBtn = document.getElementById('startBtn');
const statusEl = document.getElementById('status');

let pendingAvatarId = null;
consent.addEventListener('change', () => { startBtn.disabled = !consent.checked; });
photoInput.addEventListener('change', () => {
  createBtn.disabled = !photoInput.files[0];
  avatarStatus.textContent = '';
});

createBtn.addEventListener('click', async () => {
  const file = photoInput.files[0];
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) return setAvatarStatus('Image must be under 8 MB.', true);
  setAvatarStatus('Uploading to Simli…');
  try {
    const buf = await file.arrayBuffer();
    const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
    const r = await fetch(window.QAROO_API('/api/avatar/create'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: b64, mimeType: file.type })
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Failed (' + r.status + ')');
    pendingAvatarId = data.faceId || data.uuid || data.id;
    setAvatarStatus('Submitted! Generation takes about 4 hours. Poll this ID: ' + pendingAvatarId);
  } catch (e) { setAvatarStatus(e.message, true); }
});

startBtn.addEventListener('click', async () => {
  setStatus('Creating call…');
  try {
    const r = await fetch(window.QAROO_API('/api/create-room'), { method: 'POST' });
    if (!r.ok) throw new Error('Could not create room (' + r.status + ')');
    const { roomId, roomToken } = await r.json();
    sessionStorage.setItem('qaroo_host_' + roomId, roomToken); // host secret never in URL
    location.href = 'call.html?room=' + encodeURIComponent(roomId);
  } catch (e) { setStatus(e.message, true); }
});

function setAvatarStatus(m, err) { avatarStatus.textContent = m; avatarStatus.className = 'status ' + (err ? 'error' : 'ok'); }
function setStatus(m, err) { statusEl.textContent = m; statusEl.className = 'status ' + (err ? 'error' : 'ok'); }
