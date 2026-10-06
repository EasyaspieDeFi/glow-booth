// Stream mode: composes the filtered camera with a game / screen / capture card,
// mixes audio, and sends it live through ffmpeg (stream-main.js).

const SERVICES = [
  { id: 'twitch',   name: 'Twitch',        server: 'rtmp://live.twitch.tv/app', keyHelp: 'Twitch: Creator Dashboard → Settings → Stream → Primary Stream Key' },
  { id: 'youtube',  name: 'YouTube',       server: 'rtmp://a.rtmp.youtube.com/live2', keyHelp: 'YouTube Studio → Go Live → Stream → Stream key' },
  { id: 'kick',     name: 'Kick',          server: 'rtmps://fa723fc1b171.global-contribute.live-video.net/app', keyHelp: 'Kick: Dashboard → Settings → Stream URL & Key' },
  { id: 'facebook', name: 'Facebook Live', server: 'rtmps://live-api-s.facebook.com:443/rtmp', keyHelp: 'Facebook Live Producer → Streaming software → Stream key' },
  { id: 'tiktok',   name: 'TikTok LIVE',   server: '', keyHelp: 'Paste the Server URL and Stream Key TikTok gives you for streaming software' },
  { id: 'instagram',name: 'Instagram Live',server: '', keyHelp: 'Instagram on desktop: Create → Live video → copy Stream URL and Stream key' },
  { id: 'x',        name: 'X (Twitter)',   server: '', keyHelp: 'X Media Studio → Producer → Sources → copy the RTMP URL and key' },
  { id: 'onlyfans', name: 'OnlyFans',      server: '', keyHelp: 'OnlyFans: Go live → "Use streaming software" → copy Server and Stream key' },
  { id: 'fansly',   name: 'Fansly',        server: '', keyHelp: 'Fansly: Live stream settings → copy the RTMP server and key' },
  { id: 'trovo',    name: 'Trovo',         server: 'rtmp://livepush.trovo.live/live', keyHelp: 'Trovo: Creator Studio → Stream settings → Stream key' },
  { id: 'restream', name: 'Restream.io',   server: 'rtmp://live.restream.io/live', keyHelp: 'Restream: Stream settings → Stream key' },
  { id: 'custom',   name: 'Custom RTMP / SRT', server: '', keyHelp: 'Any RTMP, RTMPS or SRT address. Leave the key empty if it is already in the address.' },
];

const CANVAS_SIZES = {
  '1920x1080': 'Landscape 1080p',
  '1280x720': 'Landscape 720p',
  '1080x1920': 'Vertical 1080p (TikTok, IG, Kick vertical)',
  '720x1280': 'Vertical 720p',
};

const st = {
  cfg: null,          // persisted: state.settings.stream
  prog: $('#program'),
  ctx: null,
  baseStream: null,
  baseVideo: document.createElement('video'),
  baseLabel: '',
  actx: null,
  dest: null,
  mic: null,          // { stream, src, gain, an }
  aux: null,
  live: null,         // { kind: 'live'|'record', start, recorder, attempts }
  stats: null,
  drag: null,
};
st.ctx = st.prog.getContext('2d');
st.baseVideo.muted = true;
st.baseVideo.playsInline = true;

function scfg() {
  if (!state.settings.stream) state.settings.stream = {};
  const c = state.settings.stream;
  return Object.assign(c, Object.assign({
    scene: 'camera', size: '1920x1080', fps: 30, bitrate: 6000, encoder: 'hw',
    pip: { x: 0.82, y: 0.76, w: 0.28 }, shape: 'rounded', border: true,
    base: null, micId: '', micVol: 1, auxId: '', auxVol: 0.8, record: false, destinations: [],
  }, c));
}

// ---------- composing ----------
function camCanvas() { return document.getElementById('view'); }

function drawCover(src, sw, sh, x, y, w, h) {
  const s = Math.max(w / sw, h / sh);
  const cw = w / s, ch = h / s;
  st.ctx.drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, x, y, w, h);
}
function drawContain(src, sw, sh, x, y, w, h) {
  const s = Math.min(w / sw, h / sh);
  const dw = sw * s, dh = sh * s;
  st.ctx.drawImage(src, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function pipRect() {
  const c = st.cfg, W = st.prog.width, H = st.prog.height, cam = camCanvas();
  const w = c.pip.w * W;
  const aspect = c.shape === 'circle' ? 1 : (cam.width / cam.height || 16 / 9);
  const h = w / aspect;
  let x = c.pip.x * W - w / 2, y = c.pip.y * H - h / 2;
  x = Math.max(0, Math.min(W - w, x));
  y = Math.max(0, Math.min(H - h, y));
  return { x, y, w, h };
}

function shapePath(r) {
  const ctx = st.ctx;
  ctx.beginPath();
  if (st.cfg.shape === 'circle') ctx.arc(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, 0, Math.PI * 2);
  else if (st.cfg.shape === 'rounded') ctx.roundRect(r.x, r.y, r.w, r.h, Math.min(r.w, r.h) * 0.08);
  else ctx.rect(r.x, r.y, r.w, r.h);
}

function compose() {
  const c = st.cfg, ctx = st.ctx, W = st.prog.width, H = st.prog.height;
  const cam = camCanvas();
  const camOk = cam.width > 2 && video.readyState >= 2;
  const bv = st.baseVideo;
  const baseOk = st.baseStream && bv.readyState >= 2 && bv.videoWidth;
  ctx.fillStyle = '#0d0c10';
  ctx.fillRect(0, 0, W, H);

  if (c.scene === 'camera') {
    if (camOk) drawCover(cam, cam.width, cam.height, 0, 0, W, H);
  } else {
    if (baseOk) drawContain(bv, bv.videoWidth, bv.videoHeight, 0, 0, W, H);
    else {
      ctx.fillStyle = '#8a8296';
      ctx.font = `${Math.round(H / 26)}px Segoe UI, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('Pick a game, screen or capture card in the Stream tab', W / 2, H / 2);
    }
    if (c.scene === 'pip' && camOk) {
      const r = pipRect();
      ctx.save();
      if (c.border) {
        ctx.shadowColor = 'rgba(0,0,0,.5)';
        ctx.shadowBlur = W / 80;
        shapePath(r);
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.shadowColor = 'transparent';
      }
      const inset = c.border ? Math.max(2, W / 400) : 0;
      const ri = { x: r.x + inset, y: r.y + inset, w: r.w - inset * 2, h: r.h - inset * 2 };
      shapePath(ri);
      ctx.clip();
      drawCover(cam, cam.width, cam.height, ri.x, ri.y, ri.w, ri.h);
      ctx.restore();
    }
  }
  if (st.live && st.liveTrack && st.liveTrack.requestFrame) st.liveTrack.requestFrame();
}

window.streamFrame = () => { if (state.mode === 'stream' || st.live) compose(); };

function applySize() {
  const [w, h] = st.cfg.size.split('x').map(Number);
  st.prog.width = w;
  st.prog.height = h;
}

// ---------- drag / resize the camera box on the preview ----------
function progPoint(e) {
  const b = st.prog.getBoundingClientRect();
  return { x: (e.clientX - b.left) / b.width * st.prog.width, y: (e.clientY - b.top) / b.height * st.prog.height };
}
st.prog.addEventListener('mousedown', (e) => {
  if (st.cfg.scene !== 'pip') return;
  const p = progPoint(e), r = pipRect();
  if (p.x < r.x || p.x > r.x + r.w || p.y < r.y || p.y > r.y + r.h) return;
  st.drag = { dx: p.x - (r.x + r.w / 2), dy: p.y - (r.y + r.h / 2) };
  st.prog.style.cursor = 'grabbing';
});
window.addEventListener('mousemove', (e) => {
  if (st.cfg && st.cfg.scene === 'pip' && !st.drag) {
    const p = progPoint(e), r = pipRect();
    st.prog.style.cursor = (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) ? 'grab' : '';
  }
  if (!st.drag) return;
  const p = progPoint(e);
  st.cfg.pip.x = Math.max(0, Math.min(1, (p.x - st.drag.dx) / st.prog.width));
  st.cfg.pip.y = Math.max(0, Math.min(1, (p.y - st.drag.dy) / st.prog.height));
});
window.addEventListener('mouseup', () => {
  if (st.drag) { st.drag = null; st.prog.style.cursor = ''; clampPip(); saveSoon(); }
});
st.prog.addEventListener('wheel', (e) => {
  if (st.cfg.scene !== 'pip') return;
  e.preventDefault();
  st.cfg.pip.w = Math.max(0.1, Math.min(0.8, st.cfg.pip.w * (e.deltaY < 0 ? 1.06 : 0.94)));
  $('#pipSize').value = st.cfg.pip.w;
  saveSoon();
}, { passive: false });
function clampPip() {
  // Store the clamped center so the box doesn't jump on the next drag.
  const r = pipRect();
  st.cfg.pip.x = (r.x + r.w / 2) / st.prog.width;
  st.cfg.pip.y = (r.y + r.h / 2) / st.prog.height;
}
function pipCorner(corner) {
  const c = st.cfg, W = st.prog.width, H = st.prog.height;
  const m = 0.025;
  c.pip.x = corner.includes('l') ? 0 : 1;
  c.pip.y = corner.includes('t') ? 0 : 1;
  const r = pipRect();
  const mx = m * W, my = m * W;
  r.x = corner.includes('l') ? mx : W - r.w - mx;
  r.y = corner.includes('t') ? my : H - r.h - my;
  c.pip.x = (r.x + r.w / 2) / W;
  c.pip.y = (r.y + r.h / 2) / H;
  saveSoon();
}

// ---------- base source (game / screen / capture card) ----------
function stopBase() {
  if (st.baseStream) st.baseStream.getTracks().forEach(t => t.stop());
  st.baseStream = null;
  st.baseVideo.srcObject = null;
}

async function startBase(base, fromClick) {
  stopBase();
  if (!base) { $('#baseName').value = 'Nothing chosen'; return; }
  try {
    let stream;
    if (base.kind === 'display') {
      const wantAudio = st.cfg.auxId === 'desktop';
      await window.booth.selectCapture(base.id, wantAudio);
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: st.cfg.fps }, audio: wantAudio });
    } else {
      if (base.id === $('#camSel').value) { toast('That is the same device as your camera. Pick a different one.'); return; }
      stream = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: { exact: base.id }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: st.cfg.fps } },
      });
    }
    st.baseStream = stream;
    st.baseVideo.srcObject = new MediaStream(stream.getVideoTracks());
    await st.baseVideo.play();
    $('#baseName').value = base.name;
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      $('#baseName').value = base.name + ' (closed)';
    });
    if (st.cfg.auxId === 'desktop') attachAux();
  } catch (e) {
    console.error(e);
    $('#baseName').value = base.name + ' (unavailable)';
    if (fromClick) toast('Could not capture that: ' + e.message);
  }
}

async function openSourcePicker() {
  const modal = $('#srcModal'), grid = $('#srcGrid');
  grid.innerHTML = '<p class="hint">Loading…</p>';
  modal.classList.remove('hidden');
  const [list, devs] = await Promise.all([window.booth.captureSources(), navigator.mediaDevices.enumerateDevices()]);
  const cams = devs.filter(d => d.kind === 'videoinput' && d.deviceId !== $('#camSel').value);
  grid.innerHTML = '';
  const add = (title, items) => {
    if (!items.length) return;
    const h = document.createElement('h4');
    h.textContent = title;
    grid.appendChild(h);
    const row = document.createElement('div');
    row.className = 'srcRow';
    items.forEach(it => {
      const b = document.createElement('button');
      b.className = 'srcItem';
      b.innerHTML = (it.thumb ? `<img src="${it.thumb}">` : '<div class="noThumb">🎮</div>') + `<span>${esc(it.name)}</span>`;
      b.onclick = () => {
        modal.classList.add('hidden');
        st.cfg.base = it.base;
        if (st.cfg.scene === 'camera') setScene('pip');
        saveSoon();
        startBase(it.base, true);
      };
      row.appendChild(b);
    });
    grid.appendChild(row);
  };
  add('Whole screen', list.filter(s => s.screen).map(s => ({ name: s.name, thumb: s.thumb, base: { kind: 'display', id: s.id, name: s.name } })));
  add('Capture card or console', cams.map((d, i) => ({ name: d.label || 'Video device ' + (i + 1), base: { kind: 'device', id: d.deviceId, name: d.label || 'Video device' } })));
  add('A single window', list.filter(s => !s.screen).map(s => ({ name: s.name, thumb: s.thumb, base: { kind: 'display', id: s.id, name: s.name } })));
}

// ---------- audio ----------
function ensureAudio() {
  if (st.actx) return;
  st.actx = new AudioContext({ sampleRate: 48000 });
  st.dest = st.actx.createMediaStreamDestination();
  // A silent source keeps the audio track running even with nothing connected
  // (streaming sites reject streams without audio).
  const silent = st.actx.createConstantSource();
  const g = st.actx.createGain();
  g.gain.value = 0;
  silent.connect(g).connect(st.dest);
  silent.start();
}

function makeChannel(stream, vol) {
  ensureAudio();
  const src = st.actx.createMediaStreamSource(stream);
  const gain = st.actx.createGain();
  gain.gain.value = vol;
  const an = st.actx.createAnalyser();
  an.fftSize = 512;
  src.connect(gain);
  gain.connect(st.dest);
  gain.connect(an);
  return { stream, src, gain, an };
}
function dropChannel(ch, stopTracks) {
  if (!ch) return;
  try { ch.gain.disconnect(); ch.src.disconnect(); } catch { /* already gone */ }
  if (stopTracks) ch.stream.getTracks().forEach(t => t.stop());
}

async function attachMic() {
  dropChannel(st.mic, true);
  st.mic = null;
  const id = st.cfg.micId;
  if (!id) return;
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: id }, echoCancellation: false, autoGainControl: false, noiseSuppression: true } });
    st.mic = makeChannel(s, st.muted ? 0 : st.cfg.micVol);
  } catch (e) { toast('Microphone unavailable: ' + e.message); }
}

async function attachAux() {
  // Desktop audio tracks belong to the screen capture, so don't stop them here.
  dropChannel(st.aux, st.aux && !st.aux.shared);
  st.aux = null;
  const id = st.cfg.auxId;
  if (!id) return;
  try {
    if (id === 'desktop') {
      let tracks = st.baseStream && st.cfg.base?.kind === 'display' ? st.baseStream.getAudioTracks() : [];
      let shared = true;
      if (!tracks.length) {
        // Not capturing the screen as video: grab desktop audio on its own.
        await window.booth.selectCapture(null, true);
        const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        s.getVideoTracks().forEach(t => t.stop());
        tracks = s.getAudioTracks();
        shared = false;
      }
      if (!tracks.length) throw new Error('Windows did not share desktop audio');
      st.aux = makeChannel(new MediaStream(tracks), st.cfg.auxVol);
      st.aux.shared = shared;
    } else {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: id }, echoCancellation: false, autoGainControl: false, noiseSuppression: false } });
      st.aux = makeChannel(s, st.cfg.auxVol);
    }
  } catch (e) { toast('Game / desktop audio unavailable: ' + e.message); }
}

const meterBuf = new Uint8Array(512);
function level(ch) {
  if (!ch) return 0;
  ch.an.getByteTimeDomainData(meterBuf);
  let peak = 0;
  for (const v of meterBuf) peak = Math.max(peak, Math.abs(v - 128));
  return peak / 128;
}
setInterval(() => {
  if (state.mode !== 'stream') return;
  $('#micMeter').style.width = Math.min(100, level(st.mic) * 140) + '%';
  $('#auxMeter').style.width = Math.min(100, level(st.aux) * 140) + '%';
}, 80);

// ---------- going live ----------
function enabledDests() { return st.cfg.destinations.filter(d => d.enabled && d.server); }

async function startOutput(kind) {
  const c = st.cfg;
  ensureAudio();
  if (st.actx.state === 'suspended') await st.actx.resume();
  const dests = kind === 'live' ? enabledDests() : [];
  if (kind === 'live' && !dests.length) {
    toast('Add a destination with a server and stream key first');
    return false;
  }
  const record = kind === 'record' || c.record;
  const recordPath = record ? `${state.settings.folder}/Stream ${stamp()}.mp4` : null;

  const hwOk = MediaRecorder.isTypeSupported('video/x-matroska;codecs=avc1,opus');
  const transcode = c.encoder === 'x264' || !hwOk;
  const mime = transcode
    ? ['video/x-matroska;codecs=vp8,opus', 'video/webm;codecs=vp8,opus'].find(m => MediaRecorder.isTypeSupported(m))
    : 'video/x-matroska;codecs=avc1,opus';

  const res = await window.booth.streamStart({
    destinations: dests.map(d => ({ id: d.id, server: d.server })),
    recordPath, transcode, bitrate: c.bitrate, fps: c.fps,
  });
  if (!res.ok) { toast(res.error); return false; }

  const out = st.prog.captureStream(0);
  st.liveTrack = out.getVideoTracks()[0];
  st.dest.stream.getAudioTracks().forEach(t => out.addTrack(t));
  const rec = new MediaRecorder(out, {
    mimeType: mime,
    videoBitsPerSecond: (transcode ? c.bitrate * 3 : c.bitrate) * 1000,
    audioBitsPerSecond: 160000,
    videoKeyFrameIntervalDuration: 2000,   // streaming sites want a keyframe every 2s
    videoBitrateMode: 'constant',
  });
  let q = Promise.resolve();
  rec.ondataavailable = (e) => {
    if (!e.data.size) return;
    const blob = e.data;
    q = q.then(async () => {
      const buf = await blob.arrayBuffer();
      st.bytes = (st.bytes || 0) + buf.byteLength;
      window.booth.streamChunk(buf);
    });
  };
  rec.onstop = () => { q = q.then(() => window.booth.streamStop()); };
  rec.start(250);

  const prev = st.live;
  st.live = { kind, recorder: rec, start: prev?.start || Date.now(), attempts: prev?.attempts || 0, stopping: false, recordPath, cfgFps: c.fps, reconnectMsg: prev?.reconnectMsg || '' };
  updateLiveUI();
  return true;
}

function stopOutput() {
  if (!st.live) return;
  st.live.stopping = true;
  try { st.live.recorder.state !== 'inactive' && st.live.recorder.stop(); } catch { window.booth.streamStop(); }
}

window.booth.onStreamExit(async (info) => {
  const L = st.live;
  if (!L) return;
  try { L.recorder.state !== 'inactive' && L.recorder.stop(); } catch { /* already stopped */ }
  if (L.stopping || info.userStopped) {
    st.live = null;
    st.liveTrack = null;
    updateLiveUI();
    if (L.recordPath) toast('Recording saved to your folder');
    else toast('Stream ended');
    return;
  }
  // Dropped connection or encoder hiccup: try again a few times.
  if (L.attempts >= 10) {
    st.live = null;
    updateLiveUI();
    toast('Stream stopped: ' + (info.error || 'connection lost'));
    return;
  }
  L.attempts++;
  L.connectedAt = 0;
  L.reconnectMsg = `Reconnecting (try ${L.attempts})… ${info.error || ''}`;
  st.stats = null;
  await sleep(3000);
  if (st.live === L && !L.stopping) {
    st.live = L;
    const ok = await startOutput(L.kind);
    if (!ok) { st.live = null; updateLiveUI(); }
  }
});
window.booth.onStreamStats((s) => {
  if (s.time.startsWith('-')) return;
  st.stats = Object.assign(st.stats || {}, s);
  if (st.live) {
    st.live.reconnectMsg = '';
    // Once it has run smoothly for a while, reset the reconnect counter.
    st.live.connectedAt = st.live.connectedAt || Date.now();
    if (Date.now() - st.live.connectedAt > 20000) st.live.attempts = 0;
  }
});
// Upload rate measured from what we hand to ffmpeg.
setInterval(() => {
  if (!st.live || !st.stats) { st.bytes = 0; return; }
  st.stats.kbps = (st.bytes || 0) * 8 / 1000 / 2;
  st.bytes = 0;
}, 2000);
window.booth.onStreamLog((line) => { console.log('[ffmpeg]', line); st.lastLog = line; });

function updateLiveUI() {
  const L = st.live;
  $('#liveBtn').classList.toggle('on', !!L && L.kind === 'live');
  $('#liveBtn').textContent = L && L.kind === 'live' ? 'End stream' : 'Go Live';
  $('#recBtn2').classList.toggle('on', !!L && L.kind === 'record');
  $('#recBtn2').textContent = L && L.kind === 'record' ? 'Stop recording' : 'Record';
  $('#liveBtn').disabled = !!L && L.kind !== 'live';
  $('#recBtn2').disabled = !!L && L.kind !== 'record';
  $('#liveBadge').classList.toggle('hidden', !L);
  $('#liveBadge').classList.toggle('recording', !!L && L.kind === 'record');
  if (!L) st.stats = null;
}
setInterval(() => {
  const L = st.live;
  if (!L) return;
  const s = Math.floor((Date.now() - L.start) / 1000);
  const t = `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  $('#liveTime').textContent = (L.kind === 'live' ? 'LIVE ' : 'REC ') + t;
  $('#liveStatus').textContent = L.reconnectMsg || (st.stats
    ? `${((st.stats.kbps || 0) / 1000).toFixed(1)} Mbps${st.stats.speed && st.stats.speed < 0.85 && L.connectedAt && Date.now() - L.connectedAt > 10000 ? ' · your PC or connection is struggling' : ''}`
    : 'Connecting…');
}, 500);

// ---------- destinations UI ----------
function newId() { return 'd' + Math.random().toString(36).slice(2, 10); }

async function renderDests() {
  const box = $('#destList');
  const ds = st.cfg.destinations;
  const has = ds.length ? await window.booth.hasStreamKeys(ds.map(d => d.id)) : {};
  box.innerHTML = ds.map(d => `
    <div class="dest">
      <label class="check"><input type="checkbox" data-en="${d.id}" ${d.enabled ? 'checked' : ''}> <b>${esc(d.name)}</b></label>
      <div class="hint">${esc(d.server || 'no server address yet')}<br>${has[d.id] ? 'Stream key saved' : 'No stream key'}</div>
      <div class="row"><button data-edit="${d.id}">Edit</button><button data-del="${d.id}" class="danger">Remove</button></div>
    </div>`).join('') || '<p class="hint">No destinations yet.</p>';
  $$('[data-en]').forEach(c => c.onchange = () => { ds.find(d => d.id === c.dataset.en).enabled = c.checked; saveSoon(); });
  $$('[data-edit]').forEach(b => b.onclick = () => editDest(ds.find(d => d.id === b.dataset.edit)));
  $$('[data-del]').forEach(b => b.onclick = async () => {
    if (!confirm('Remove this destination?')) return;
    await window.booth.setStreamKey(b.dataset.del, '');
    st.cfg.destinations = ds.filter(d => d.id !== b.dataset.del);
    saveSoon(); renderDests();
  });
}

function editDest(d) {
  const form = $('#destForm');
  form.classList.remove('hidden');
  form.dataset.id = d ? d.id : '';
  $('#dService').innerHTML = SERVICES.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
  $('#dService').value = d ? d.service : 'twitch';
  $('#dServer').value = d ? d.server : SERVICES[0].server;
  $('#dKey').value = '';
  $('#dKey').placeholder = d ? 'Leave empty to keep the saved key' : 'Paste your stream key';
  serviceHelp();
  $('#dService').onchange = () => {
    const s = SERVICES.find(x => x.id === $('#dService').value);
    $('#dServer').value = s.server;
    serviceHelp();
  };
  $('#dServer').focus();
}
function serviceHelp() {
  const s = SERVICES.find(x => x.id === $('#dService').value);
  $('#dHelp').textContent = s.keyHelp;
  $('#dServer').placeholder = s.server || 'Paste the server URL (rtmp://… or rtmps://…)';
}
async function saveDest() {
  const form = $('#destForm');
  const s = SERVICES.find(x => x.id === $('#dService').value);
  const server = $('#dServer').value.trim();
  if (!/^(rtmps?|srt):\/\//i.test(server)) { toast('The server address should start with rtmp://, rtmps:// or srt://'); return; }
  let d = st.cfg.destinations.find(x => x.id === form.dataset.id);
  if (!d) {
    d = { id: newId(), enabled: true };
    st.cfg.destinations.push(d);
  }
  d.service = s.id;
  d.name = s.name;
  d.server = server;
  const key = $('#dKey').value.trim();
  if (key) await window.booth.setStreamKey(d.id, key);
  $('#dKey').value = '';
  form.classList.add('hidden');
  saveSoon();
  renderDests();
}

// ---------- scenes ----------
function setScene(s) {
  st.cfg.scene = s;
  $$('#sceneSeg button').forEach(b => b.classList.toggle('on', b.dataset.scene === s));
  $('#pipBox').classList.toggle('dim', s !== 'pip');
  saveSoon();
}
window.cycleScene = () => {
  const order = ['camera', 'pip', 'base'];
  setScene(order[(order.indexOf(st.cfg.scene) + 1) % order.length]);
  if (state.mode === 'stream') showFilterName({ camera: 'Camera only', pip: 'Camera + game', base: 'Game / screen only' }[st.cfg.scene]);
};

// ---------- hotkeys (clicker, Stream Deck "Hotkey" buttons) ----------
window.streamAction = async (a) => {
  if (a === 'live') {
    if (st.live && st.live.kind === 'live') { stopOutput(); showFilterName('Ending stream'); }
    else if (!st.live) { if (await startOutput('live')) showFilterName('Going live'); }
  } else if (a === 'record') {
    if (st.live && st.live.kind === 'record') { stopOutput(); showFilterName('Recording stopped'); }
    else if (!st.live) { if (await startOutput('record')) showFilterName('Recording'); }
  } else if (a === 'mute') {
    st.muted = !st.muted;
    if (st.mic) st.mic.gain.gain.value = st.muted ? 0 : st.cfg.micVol;
    $('#muteBadge').classList.toggle('hidden', !st.muted);
    showFilterName(st.muted ? 'Mic muted' : 'Mic on');
  }
};

// ---------- mode switching ----------
window.onModeChange = (mode) => {
  const on = mode === 'stream';
  document.body.classList.toggle('streamMode', on);
  if (on) {
    $$('#tabs button').forEach(x => x.classList.toggle('on', x.dataset.tab === 'stream'));
    $$('.tab').forEach(t => t.classList.toggle('on', t.id === 'tab-stream'));
    if (st.cfg.base && !st.baseStream) startBase(st.cfg.base, false);
    if (st.cfg.micId && !st.mic) attachMic();
    if (st.cfg.auxId && !st.aux) attachAux();
  }
  if (window.setTickFps) window.setTickFps(on ? st.cfg.fps : 30);
};

async function fillAudioSelects() {
  const devs = await navigator.mediaDevices.enumerateDevices();
  const mics = devs.filter(d => d.kind === 'audioinput');
  const opts = mics.map((d, i) => `<option value="${d.deviceId}">${esc(d.label || 'Audio input ' + (i + 1))}</option>`).join('');
  $('#sMic').innerHTML = '<option value="">None</option>' + opts;
  $('#sAux').innerHTML = '<option value="">None</option>' +
    (navigator.userAgent.includes('Windows') ? '<option value="desktop">Desktop audio (game, music, everything you hear)</option>' : '') + opts;
  $('#sMic').value = st.cfg.micId;
  $('#sAux').value = st.cfg.auxId;
}

function initStream() {
  st.cfg = scfg();
  applySize();
  $('#sSize').innerHTML = Object.entries(CANVAS_SIZES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  $('#sSize').value = st.cfg.size;
  $('#sFps').value = String(st.cfg.fps);
  $('#sBitrate').value = String(st.cfg.bitrate);
  $('#sEncoder').value = st.cfg.encoder;
  $('#sRecord').checked = st.cfg.record;
  $('#pipSize').value = st.cfg.pip.w;
  $('#pipShape').value = st.cfg.shape;
  $('#pipBorder').checked = st.cfg.border;
  $('#micVol').value = st.cfg.micVol;
  $('#auxVol').value = st.cfg.auxVol;
  $('#baseName').value = st.cfg.base ? st.cfg.base.name : 'Nothing chosen';
  setScene(st.cfg.scene);

  $$('#sceneSeg button').forEach(b => b.onclick = () => { setScene(b.dataset.scene); b.blur(); });
  $('#pickBase').onclick = openSourcePicker;
  $('#srcCancel').onclick = () => $('#srcModal').classList.add('hidden');
  $$('[data-corner]').forEach(b => b.onclick = () => pipCorner(b.dataset.corner));
  $('#pipSize').oninput = () => { st.cfg.pip.w = +$('#pipSize').value; saveSoon(); };
  $('#pipShape').onchange = () => { st.cfg.shape = $('#pipShape').value; clampPip(); saveSoon(); };
  $('#pipBorder').onchange = () => { st.cfg.border = $('#pipBorder').checked; saveSoon(); };
  $('#sSize').onchange = () => { st.cfg.size = $('#sSize').value; applySize(); saveSoon(); };
  $('#sFps').onchange = () => {
    st.cfg.fps = +$('#sFps').value; saveSoon();
    if (state.mode === 'stream' && window.setTickFps) window.setTickFps(st.cfg.fps);
  };
  $('#sBitrate').onchange = () => { st.cfg.bitrate = +$('#sBitrate').value; saveSoon(); };
  $('#sEncoder').onchange = () => { st.cfg.encoder = $('#sEncoder').value; saveSoon(); };
  $('#sRecord').onchange = () => { st.cfg.record = $('#sRecord').checked; saveSoon(); };
  $('#sMic').onchange = () => { st.cfg.micId = $('#sMic').value; saveSoon(); attachMic(); };
  $('#sAux').onchange = () => {
    st.cfg.auxId = $('#sAux').value; saveSoon();
    // Desktop audio rides on the screen capture, so restart it with audio on.
    if (st.cfg.auxId === 'desktop' && st.cfg.base?.kind === 'display') startBase(st.cfg.base, true); else attachAux();
  };
  $('#micVol').oninput = () => { st.cfg.micVol = +$('#micVol').value; if (st.mic && !st.muted) st.mic.gain.gain.value = st.cfg.micVol; saveSoon(); };
  $('#auxVol').oninput = () => { st.cfg.auxVol = +$('#auxVol').value; if (st.aux) st.aux.gain.gain.value = st.cfg.auxVol; saveSoon(); };
  $('#addDest').onclick = () => editDest(null);
  $('#dSave').onclick = saveDest;
  $('#dCancel').onclick = () => $('#destForm').classList.add('hidden');
  $('#liveBtn').onclick = async () => {
    $('#liveBtn').blur();
    if (st.live) { if (confirm('End the stream?')) stopOutput(); return; }
    await startOutput('live');
  };
  $('#recBtn2').onclick = async () => {
    $('#recBtn2').blur();
    if (st.live) stopOutput(); else await startOutput('record');
  };
  fillAudioSelects();
  navigator.mediaDevices.addEventListener('devicechange', fillAudioSelects);
  renderDests();
  updateLiveUI();
  if (state.mode === 'stream') window.onModeChange('stream');
}

window.addEventListener('beforeunload', () => { if (st.live) window.booth.streamStop(); });
const waitSettings = setInterval(() => { if (state.settings) { clearInterval(waitSettings); initStream(); } }, 100);
