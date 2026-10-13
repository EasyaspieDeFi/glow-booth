const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const DEFAULT_KEYS = {
  photo: ['PageDown', 'Space', 'AudioVolumeUp', 'Enter'],
  video: ['PageUp', 'AudioVolumeDown'],
  nextFilter: [],
  prevFilter: [],
  scene: [],
  live: [],
  record: [],
  mute: [],
  multi: [],
};
const ACTIONS = [
  ['photo', 'Take photo'],
  ['video', 'Start / stop video'],
  ['nextFilter', 'Next filter'],
  ['prevFilter', 'Previous filter'],
  ['scene', 'Switch stream scene'],
  ['live', 'Go Live / end stream'],
  ['record', 'Start / stop scene recording'],
  ['mute', 'Mute / unmute microphone'],
  ['multi', 'All cameras / main camera only'],
];

const state = {
  settings: null,
  mode: 'photo',
  timer: 0,
  burst: 1,
  presetIdx: 1,
  filter: presetValues(PRESETS[1]),
  stream: null,
  micStream: null,
  busy: false,
  recorder: null,
  recStart: 0,
  assigning: null,
  lastAction: 0,
};

const video = document.createElement('video');
video.muted = true;
video.playsInline = true;
const canvas = $('#view');
let renderer;
try {
  renderer = new BoothRenderer(canvas);
} catch (e) {
  showNoCam('Graphics acceleration is unavailable: ' + e.message);
}

// ---------- settings ----------
function save() {
  const s = state.settings;
  s.presetIdx = state.presetIdx;
  s.filter = state.filter;
  s.timer = state.timer;
  s.burst = state.burst;
  s.mode = state.mode;
  window.booth.saveSettings(s);
}
let saveT;
function saveSoon() { clearTimeout(saveT); saveT = setTimeout(save, 400); }

// ---------- render loop ----------
function params() {
  const s = state.settings;
  return { rot: +s.rot || 0, aspect: s.aspect || 'native', flip: !!s.saveMirrored, filter: state.filter };
}
function applyPreviewMirror() {
  const s = state.settings;
  canvas.style.transform = (!!s.mirror !== !!s.saveMirrored) ? 'scaleX(-1)' : '';
}
function frame() {
  if (renderer && video.readyState >= 2) renderer.render(video, params());
  if (window.multicamFrame) window.multicamFrame();
  if (window.streamFrame) window.streamFrame();
}
// Frames are driven by a timer rather than requestAnimationFrame so streaming and
// recording keep going while a game is in front of this window.
let tickWorker = null, tickTimer = null;
window.setTickFps = (fps) => {
  if (tickWorker) { tickWorker.postMessage(fps); return; }
  clearInterval(tickTimer);
  tickTimer = setInterval(frame, 1000 / fps);
};
try {
  tickWorker = new Worker('ticker.js');
  tickWorker.onmessage = () => { try { frame(); } finally { tickWorker && tickWorker.postMessage('ack'); } };
  tickWorker.onerror = () => { tickWorker = null; window.setTickFps(30); };
} catch { tickWorker = null; }

// ---------- cameras ----------
async function listDevices() {
  const devs = await navigator.mediaDevices.enumerateDevices();
  const cams = devs.filter(d => d.kind === 'videoinput');
  const mics = devs.filter(d => d.kind === 'audioinput');
  const camSel = $('#camSel'), micSel = $('#micSel');
  camSel.innerHTML = cams.map((d, i) => `<option value="${d.deviceId}">${esc(d.label || 'Camera ' + (i + 1))}</option>`).join('')
    || '<option value="">No cameras found</option>';
  micSel.innerHTML = '<option value="">No sound</option>' +
    mics.map((d, i) => `<option value="${d.deviceId}">${esc(d.label || 'Microphone ' + (i + 1))}</option>`).join('');
  const s = state.settings;
  if (s.camId && cams.some(c => c.deviceId === s.camId)) camSel.value = s.camId;
  else if (cams.length) {
    // Prefer a Sony / capture card if one is plugged in.
    const pref = cams.find(c => /sony|imaging edge|cam link|capture|hdmi|usb video/i.test(c.label));
    camSel.value = (pref || cams[0]).deviceId;
  }
  if (s.micId !== undefined && [...micSel.options].some(o => o.value === s.micId)) micSel.value = s.micId;
  else if (s.micId === undefined && mics.length) {
    // First run: record sound unless the user picks "No sound". Prefer the chosen camera's own audio
    // (same device group, e.g. a capture card carrying the camera's mic), then a real microphone over
    // virtual ones like Steam Streaming Microphone, then the Windows default.
    const cam = cams.find(c => c.deviceId === camSel.value);
    const virtual = /steam|virtual|voicemeeter|vb-audio|cable output|stereo mix/i;
    const same = cam ? mics.filter(m => m.groupId && m.groupId === cam.groupId && !/^(default|communications)$/.test(m.deviceId)) : [];
    // Multi-input cards (Cam Link Pro: "HDMI-1" / "Audio-1") pair inputs by number.
    const n = cam && (cam.label.match(/-(\d+)\b/) || [])[1];
    const brand = cam && cam.label.split(/\s+/).slice(0, 2).join(' ');
    const pool = same.length ? same : mics.filter(m => brand && m.label.startsWith(brand));
    const pick = (n && pool.find(m => new RegExp(`-${n}\\b`).test(m.label))) || same[0]
      || mics.find(m => !/^(default|communications)$/.test(m.deviceId) && !virtual.test(m.label))
      || mics.find(m => m.deviceId === 'default') || mics[0];
    micSel.value = pick.deviceId;
  }
  updateMicBtn();
  return cams.length;
}

async function startCamera() {
  if (state.stream) state.stream.getTracks().forEach(t => t.stop());
  state.stream = null;
  const id = $('#camSel').value;
  const [w, h] = ($('#resSel').value || '1920x1080').split('x').map(Number);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        deviceId: id ? { exact: id } : undefined,
        width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: 30 },
      },
      audio: false,
    });
    state.stream = stream;
    video.srcObject = stream;
    await video.play();
    hideNoCam();
    const st = stream.getVideoTracks()[0].getSettings();
    $('#camInfo').textContent = `Camera is sending ${st.width}×${st.height} at ${Math.round(st.frameRate || 0)} fps.`;
    state.settings.camId = id;
    saveSoon();
    // Labels only appear after the first permission grant, so refresh them.
    const cur = $('#camSel').value;
    await listDevices();
    $('#camSel').value = cur;
  } catch (e) {
    console.error(e);
    showNoCam(e.name === 'NotReadableError'
      ? 'That camera is busy. Close other apps using it (Zoom, OBS, the Camera app) and pick it again.'
      : 'Could not open that camera (' + e.name + '). Check it is plugged in and pick it in the Camera tab.');
  }
}

function showNoCam(msg) { $('#nocamMsg').textContent = msg; $('#nocam').classList.remove('hidden'); }
function hideNoCam() { $('#nocam').classList.add('hidden'); }

// The 🎙 button in the bottom bar mutes/unmutes the mic for videos without losing the chosen device.
function updateMicBtn() {
  const b = $('#micBtn');
  if (!b) return;
  const has = !!$('#micSel').value;
  const on = has && !state.settings.micMuted;
  b.classList.toggle('off', !on);
  b.title = !has ? 'No microphone chosen for videos (pick one in the Camera tab)'
    : on ? 'Videos record sound from ' + ($('#micSel').selectedOptions[0]?.textContent || 'the microphone') + '. Click to mute (M)'
    : 'Microphone muted for videos. Click to turn it on (M)';
}
function toggleMic() {
  if (!$('#micSel').value) { toast('Pick a microphone in the Camera tab first'); return; }
  state.settings.micMuted = !state.settings.micMuted;
  saveSoon();
  updateMicBtn();
  toast(state.settings.micMuted ? 'Mic off: videos record without sound' : 'Mic on: videos record sound');
}

// Live level on the REC badge so you can see the mic is picking you up.
function meterMic(stream) {
  const bar = $('#recMic');
  if (!stream) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  const ac = new AudioContext();
  const an = ac.createAnalyser();
  an.fftSize = 512;
  ac.createMediaStreamSource(stream).connect(an);
  const buf = new Float32Array(an.fftSize);
  const tick = () => {
    if (state.micStream !== stream) { ac.close(); bar.classList.add('hidden'); return; }
    an.getFloatTimeDomainData(buf);
    let peak = 0;
    for (const v of buf) peak = Math.max(peak, Math.abs(v));
    bar.firstElementChild.style.width = Math.min(100, Math.round(Math.sqrt(peak) * 100)) + '%';
    setTimeout(tick, 80);
  };
  tick();
}

async function getMic() {
  const id = $('#micSel').value;
  if (!id || state.settings.micMuted) return null;
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: id }, echoCancellation: false, noiseSuppression: true },
    });
  } catch (e) { toast('Microphone unavailable, recording without sound'); return null; }
}

// ---------- capture ----------
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function countdown(sec) {
  const el = $('#countdown');
  for (let i = sec; i > 0; i--) {
    el.textContent = i;
    el.classList.remove('hidden', 'pop');
    void el.offsetWidth;
    el.classList.add('pop');
    beep(i === 1 ? 880 : 660, 0.08);
    await sleep(1000);
  }
  el.classList.add('hidden');
}

function stamp() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
}

async function takePhotos() {
  if (!video.videoWidth) return;
  if (state.busy) { state.pendingPhoto = true; return; } // don't drop a press made while saving
  state.busy = true;
  try {
    if (state.timer) await countdown(state.timer);
    for (let i = 0; i < state.burst; i++) {
      renderer.render(video, params());
      if (window.goproOnShutter) window.goproOnShutter('photo');
      flash();
      const png = state.settings.format === 'png';
      const blob = await new Promise(r => canvas.toBlob(r, png ? 'image/png' : 'image/jpeg', 0.95));
      const multi = window.multicamCount ? window.multicamCount() : 0;
      const base = `Photo ${stamp()}${state.burst > 1 ? ' (' + (i + 1) + ')' : ''}`;
      const ext = png ? 'png' : 'jpg';
      // Grab the other angles straight away so they match this moment.
      const others = multi ? window.multicamPhotos(base, ext, png ? 'image/png' : 'image/jpeg') : null;
      const full = await window.booth.saveFile(state.settings.folder, `${base}${multi ? ' (Cam 1)' : ''}.${ext}`, await blob.arrayBuffer());
      addThumb(URL.createObjectURL(blob), full, false);
      if (others) await others;
      if (i < state.burst - 1) await sleep(900);
    }
  } catch (e) {
    console.error(e);
    toast('Could not save the photo: ' + e.message);
  } finally {
    state.busy = false;
  }
  if (state.pendingPhoto) { state.pendingPhoto = false; takePhotos(); }
}

function pickMime(withAudio) {
  // H.264 MP4 is what Instagram and OnlyFans accept most reliably; WebM is the fallback.
  const opts = withAudio ? [
    'video/mp4;codecs=avc1.640028,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4;codecs=avc1,opus',
    'video/webm;codecs=vp9,opus',
    'video/webm',
  ] : [
    'video/mp4;codecs=avc1.640028',
    'video/mp4;codecs=avc1',
    'video/webm;codecs=vp9',
    'video/webm',
  ];
  return opts.find(m => MediaRecorder.isTypeSupported(m)) || '';
}

async function toggleVideo() {
  if (state.recorder) return stopVideo();
  if (state.busy || !video.videoWidth) return;
  state.busy = true;
  try {
    if (state.timer) await countdown(state.timer);
    const out = canvas.captureStream(30);
    state.micStream = await getMic();
    if (state.micStream) state.micStream.getAudioTracks().forEach(t => out.addTrack(t));
    meterMic(state.micStream);
    const mime = pickMime(!!state.micStream);
    const rec = new MediaRecorder(out, { mimeType: mime, videoBitsPerSecond: 16_000_000, audioBitsPerSecond: 192_000 });
    const startName = `Video ${stamp()}`;
    const multi = window.multicamCount ? window.multicamCount() : 0;
    const ext = (mime || '').startsWith('video/mp4') ? 'mp4' : 'webm';
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      const blob = new Blob(chunks, { type: mime || 'video/webm' });
      try {
        if (!blob.size) throw new Error('The camera sent no frames, so nothing was saved');
        const full = await window.booth.saveFile(state.settings.folder, `${startName}${multi ? ' (Cam 1)' : ''}.${ext}`, await blob.arrayBuffer(), { toAac: /mp4.*opus/.test(mime || '') });
        addThumb(URL.createObjectURL(blob), full, true);
        toast('Video saved');
      } catch (e) { toast('Could not save the video: ' + e.message); }
      out.getTracks().forEach(t => { if (t.kind === 'video') t.stop(); });
      if (state.micStream) state.micStream.getTracks().forEach(t => t.stop());
      state.micStream = null;
    };
    if (window.goproOnShutter) window.goproOnShutter('videoStart');
    if (multi) window.multicamStartRecording(mime, ext, startName, state.micStream ? state.micStream.getAudioTracks() : []);
    rec.start(1000);
    state.recorder = rec;
    state.recStart = Date.now();
    $('#rec').classList.remove('hidden');
    $('#shutter').classList.add('recording');
    beep(520, 0.12);
  } catch (e) {
    console.error(e);
    toast('Could not start recording: ' + e.message);
  } finally {
    state.busy = false;
  }
}

function stopVideo() {
  if (!state.recorder) return;
  state.recorder.stop();
  if (window.multicamStopRecording) window.multicamStopRecording();
  if (window.goproOnShutter) window.goproOnShutter('videoStop');
  state.recorder = null;
  $('#rec').classList.add('hidden');
  $('#shutter').classList.remove('recording');
  beep(390, 0.12);
}

setInterval(() => {
  if (!state.recorder) return;
  const s = Math.floor((Date.now() - state.recStart) / 1000);
  $('#recTime').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}, 250);

function shutter() {
  if (state.mode === 'stream') return;
  if (state.mode === 'video' || state.recorder) toggleVideo(); else takePhotos();
}

// ---------- feedback ----------
let audioCtx;
function beep(freq, dur) {
  if (!state.settings.sound) return;
  audioCtx = audioCtx || new AudioContext();
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.15, audioCtx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
  o.connect(g).connect(audioCtx.destination);
  o.start(); o.stop(audioCtx.currentTime + dur);
}
function shutterSound() {
  if (!state.settings.sound) return;
  audioCtx = audioCtx || new AudioContext();
  const len = audioCtx.sampleRate * 0.12;
  const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3) * (i < len * 0.4 || i > len * 0.55 ? 1 : 0.2);
  const src = audioCtx.createBufferSource(), g = audioCtx.createGain();
  g.gain.value = 0.35;
  src.buffer = buf;
  src.connect(g).connect(audioCtx.destination);
  src.start();
}
function flash() {
  shutterSound();
  const f = $('#flash');
  f.classList.remove('go'); void f.offsetWidth; f.classList.add('go');
}
let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.add('hidden'), 2600);
}
let nameT;
function showFilterName(name) {
  const el = $('#filterName');
  el.textContent = name;
  el.classList.remove('hidden');
  clearTimeout(nameT);
  nameT = setTimeout(() => el.classList.add('hidden'), 1200);
}

function addThumb(url, file, isVideo) {
  const g = $('#gallery');
  const el = document.createElement(isVideo ? 'video' : 'img');
  el.src = url;
  if (isVideo) { el.muted = true; el.loop = true; el.onmouseenter = () => el.play(); el.onmouseleave = () => el.pause(); }
  el.title = file + '\nClick to view, right-click to show in folder';
  el.onclick = () => window.openInViewer(file);
  el.oncontextmenu = (e) => { e.preventDefault(); window.booth.showFile(file); };
  const wrap = document.createElement('div');
  wrap.className = 'thumb' + (isVideo ? ' vid' : '');
  wrap.appendChild(el);
  g.prepend(wrap);
  while (g.children.length > 30) {
    const last = g.lastChild;
    const m = last.querySelector('img,video');
    if (m) URL.revokeObjectURL(m.src);
    last.remove();
  }
}

// ---------- filters UI ----------
function buildPresets() {
  const box = $('#presets');
  box.innerHTML = '';
  PRESETS.forEach((p, i) => {
    const b = document.createElement('button');
    b.className = 'preset' + (i === state.presetIdx ? ' on' : '');
    b.innerHTML = `<canvas width="120" height="90"></canvas><span>${esc(p.name)}</span>`;
    b.onclick = () => selectPreset(i);
    box.appendChild(b);
  });
}
function selectPreset(i) {
  const n = PRESETS.length;
  state.presetIdx = ((i % n) + n) % n;
  state.filter = presetValues(PRESETS[state.presetIdx]);
  $$('.preset').forEach((b, j) => b.classList.toggle('on', j === state.presetIdx));
  syncSliders();
  showFilterName(PRESETS[state.presetIdx].name);
  saveSoon();
}

// Small live previews of each preset, refreshed a few times a second.
let thumbRenderer, thumbCanvas;
function refreshPresetThumbs() {
  if (!video.videoWidth || $('#tab-filters').classList.contains('on') === false) return;
  try {
    if (!thumbRenderer) {
      thumbCanvas = document.createElement('canvas');
      thumbRenderer = new BoothRenderer(thumbCanvas);
    }
  } catch { return; }
  const cvs = $$('.preset canvas');
  PRESETS.forEach((p, i) => {
    thumbRenderer.render(video, { rot: params().rot, aspect: '4:3', flip: !!state.settings.mirror, filter: presetValues(p), maxW: 240, reuseFrame: i > 0 });
    const c = cvs[i];
    if (!c) return;
    const ctx = c.getContext('2d');
    ctx.drawImage(thumbCanvas, 0, 0, c.width, c.height);
  });
}

function buildSliders() {
  const box = $('#sliders');
  box.innerHTML = SLIDERS.map(s => `
    <label class="slider">
      <span>${esc(s.label)} <em id="v-${s.id}"></em></span>
      <input type="range" id="s-${s.id}" min="${s.min}" max="${s.max}" step="${s.step}">
    </label>`).join('');
  SLIDERS.forEach(s => {
    const inp = $('#s-' + s.id);
    inp.oninput = () => { state.filter[s.id] = +inp.value; $('#v-' + s.id).textContent = fmt(+inp.value); saveSoon(); };
    inp.ondblclick = () => { inp.value = 0; inp.oninput(); };
  });
  syncSliders();
}
function syncSliders() {
  SLIDERS.forEach(s => {
    const inp = $('#s-' + s.id);
    if (!inp) return;
    inp.value = state.filter[s.id] || 0;
    $('#v-' + s.id).textContent = fmt(+inp.value);
  });
}
const fmt = (v) => Math.round(v * 100);

// ---------- clicker ----------
function keyId(e) {
  // e.code is stable for real keys; media/volume keys sometimes only have e.key.
  return e.code && e.code !== 'Unidentified' ? e.code : e.key;
}
function prettyKey(k) {
  const map = {
    PageDown: 'Page Down', PageUp: 'Page Up', AudioVolumeUp: 'Volume +', AudioVolumeDown: 'Volume −',
    ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Space: 'Space', Enter: 'Enter',
    NumpadEnter: 'Enter (num)', MediaPlayPause: 'Play/Pause', MediaTrackNext: 'Next track',
    MediaTrackPrevious: 'Prev track', Escape: 'Esc', Period: '.', Backquote: '`',
  };
  if (map[k]) return map[k];
  if (/^Key[A-Z]$/.test(k)) return k.slice(3);
  if (/^Digit\d$/.test(k)) return k.slice(5);
  return k;
}
function accelFor(k) {
  const map = {
    PageDown: 'PageDown', PageUp: 'PageUp', Space: 'Space', Enter: 'Enter', NumpadEnter: 'Enter',
    ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Tab: 'Tab',
    AudioVolumeUp: 'VolumeUp', AudioVolumeDown: 'VolumeDown', AudioVolumeMute: 'VolumeMute',
    MediaPlayPause: 'MediaPlayPause', MediaTrackNext: 'MediaNextTrack', MediaTrackPrevious: 'MediaPreviousTrack',
    MediaStop: 'MediaStop', Escape: 'Escape', Backspace: 'Backspace', Home: 'Home', End: 'End',
  };
  if (map[k]) return map[k];
  if (/^Key[A-Z]$/.test(k)) return k.slice(3);
  if (/^Digit\d$/.test(k)) return k.slice(5);
  if (/^F\d{1,2}$/.test(k)) return k;
  return null;
}

function buildBindings() {
  const keys = state.settings.keys;
  $('#bindings').innerHTML = ACTIONS.map(([a, label]) => `
    <div class="binding">
      <div class="bl">${label}</div>
      <div class="chips">${(keys[a] || []).map((k, i) => `<span class="chip">${esc(prettyKey(k))}<b data-a="${a}" data-i="${i}">×</b></span>`).join('') || '<span class="none">not set</span>'}</div>
      <button data-assign="${a}">Assign</button>
    </div>`).join('') + '<button id="resetKeys" class="wide">Restore default buttons</button>';
  $$('[data-assign]').forEach(b => b.onclick = () => startAssign(b.dataset.assign));
  $$('.chip b').forEach(b => b.onclick = () => {
    keys[b.dataset.a].splice(+b.dataset.i, 1);
    buildBindings(); applyGlobal(); saveSoon();
  });
  $('#resetKeys').onclick = () => {
    state.settings.keys = JSON.parse(JSON.stringify(DEFAULT_KEYS));
    buildBindings(); applyGlobal(); saveSoon();
  };
}
function startAssign(action) {
  state.assigning = action;
  $('#assignFor').textContent = 'for: ' + ACTIONS.find(a => a[0] === action)[1];
  $('#assignModal').classList.remove('hidden');
  // Release global shortcuts so the clicker's key reaches this window.
  window.booth.setShortcuts({});
}
function endAssign() {
  state.assigning = null;
  $('#assignModal').classList.add('hidden');
  applyGlobal();
}
async function applyGlobal() {
  if (!state.settings.global) { window.booth.setShortcuts({}); return; }
  const map = {};
  let n = 0;
  for (const [a, list] of Object.entries(state.settings.keys)) {
    for (const k of list) {
      const acc = accelFor(k);
      if (acc) map[a + '#' + (n++)] = acc;
    }
  }
  const failed = await window.booth.setShortcuts(map);
  if (failed && failed.length) toast('Some buttons are used by another app: ' + failed.join(', '));
}
function doAction(a) {
  const now = Date.now();
  if (now - state.lastAction < 350) return; // clickers sometimes double-send
  state.lastAction = now;
  if (a === 'photo') { if (state.recorder) stopVideo(); else takePhotos(); }
  else if (a === 'video') toggleVideo();
  else if (a === 'nextFilter') selectPreset(state.presetIdx + 1);
  else if (a === 'prevFilter') selectPreset(state.presetIdx - 1);
  else if (a === 'scene' && window.cycleScene) window.cycleScene();
  else if (a === 'multi') { const b = document.querySelector(`#multiSeg button[data-m="${state.settings.multiCapture === false ? 'all' : 'main'}"]`); b && b.click(); }
  else if (window.streamAction) window.streamAction(a);
}

window.addEventListener('keydown', (e) => {
  const k = keyId(e);
  $('#lastKey').textContent = prettyKey(k) + (k !== e.key ? `  (${e.key})` : '');
  if (state.assigning) {
    e.preventDefault();
    if (k === 'Escape') return endAssign();
    const keys = state.settings.keys;
    for (const a of Object.keys(keys)) keys[a] = keys[a].filter(x => x !== k);
    keys[state.assigning].push(k);
    endAssign();
    buildBindings();
    saveSoon();
    toast(`${prettyKey(k)} now does "${ACTIONS.find(x => x[0] === state.assigning)?.[1] || 'that'}"`);
    return;
  }
  if (window.shareKeys && window.shareKeys(e)) return;
  if (window.editorKeys && window.editorKeys(e)) return;
  if (window.libraryKeys && window.libraryKeys(e)) return;
  if (e.target.tagName === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
  if (e.target.tagName === 'SELECT' && /Arrow/.test(k)) return;
  if (k === 'F11') { e.preventDefault(); window.booth.toggleFullscreen(); return; }
  for (const [a, list] of Object.entries(state.settings.keys)) {
    if (list.includes(k)) {
      e.preventDefault();
      if (!e.repeat) doAction(a);
      return;
    }
  }
  // P / G hide the side panel / photo strip, unless the user bound those keys to something else above.
  if (!e.ctrlKey && !e.altKey && !e.metaKey && !e.repeat && (k === 'm' || k === 'M')) { e.preventDefault(); toggleMic(); return; }
  if (!e.ctrlKey && !e.altKey && !e.metaKey && !e.repeat && (k === 'p' || k === 'P' || k === 'g' || k === 'G')) {
    e.preventDefault();
    togglePane(/p/i.test(k) ? 'side' : 'gallery');
  }
}, true);
window.booth.onShortcut((id) => doAction(id.split('#')[0]));

// Shows or hides the side panel ('side') or the photo strip ('gallery'); remembered in settings.
function togglePane(which, show) {
  const app = $('#app');
  const cls = which === 'side' ? 'noSide' : 'noGallery';
  if (show === undefined) show = app.classList.contains(cls);
  app.classList.toggle(cls, !show);
  $(which === 'side' ? '#sideBtn' : '#stripBtn').classList.toggle('off', !show);
  const k = which === 'side' ? 'hideSide' : 'hideGallery';
  if (state.settings && !!state.settings[k] !== !show) { state.settings[k] = !show; saveSoon(); }
}

// ---------- misc ----------
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function seg(id, attr, cur, onPick) {
  $$(`#${id} button`).forEach(b => {
    b.classList.toggle('on', b.dataset[attr] === String(cur));
    b.onclick = (e) => {
      $$(`#${id} button`).forEach(x => x.classList.toggle('on', x === b));
      onPick(b.dataset[attr]);
      b.blur();
    };
  });
}

async function init() {
  const s = await window.booth.loadSettings();
  state.settings = Object.assign({
    rot: 0, aspect: 'native', mirror: true, saveMirrored: false, sound: true, format: 'jpg',
    res: '1920x1080', global: false, keys: JSON.parse(JSON.stringify(DEFAULT_KEYS)),
  }, s);
  for (const [a] of ACTIONS) if (!Array.isArray(state.settings.keys[a])) state.settings.keys[a] = [];
  if (typeof s.presetIdx === 'number') state.presetIdx = s.presetIdx;
  state.filter = s.filter ? Object.assign(presetValues(PRESETS[state.presetIdx] || PRESETS[0]), s.filter) : presetValues(PRESETS[state.presetIdx]);
  state.timer = s.timer || 0;
  state.burst = s.burst || 1;
  state.mode = s.mode || 'photo';

  seg('modeSeg', 'mode', state.mode, (v) => {
    if (state.recorder) stopVideo();
    state.mode = v;
    $('#shutter').classList.toggle('video', v === 'video');
    if (window.onModeChange) window.onModeChange(v);
    saveSoon();
  });
  $('#shutter').classList.toggle('video', state.mode === 'video');
  seg('timerSeg', 't', state.timer, (v) => { state.timer = +v; saveSoon(); });
  seg('burstSeg', 'b', state.burst, (v) => { state.burst = +v; saveSoon(); });

  $$('#tabs button').forEach(b => b.onclick = () => {
    $$('#tabs button').forEach(x => x.classList.toggle('on', x === b));
    $$('.tab').forEach(t => t.classList.toggle('on', t.id === 'tab-' + b.dataset.tab));
  });

  const s2 = state.settings;
  $('#resSel').value = s2.res;
  $('#aspectSel').value = s2.aspect;
  $('#rotSel').value = String(s2.rot);
  $('#mirrorChk').checked = s2.mirror;
  $('#saveMirrorChk').checked = s2.saveMirrored;
  $('#soundChk').checked = s2.sound;
  $('#fmtSel').value = s2.format;
  $('#globalChk').checked = s2.global;
  $('#folderTxt').value = s2.folder;

  $('#camSel').onchange = startCamera;
  $('#resSel').onchange = () => { s2.res = $('#resSel').value; saveSoon(); startCamera(); };
  $('#micSel').onchange = () => { s2.micId = $('#micSel').value; if (s2.micId) s2.micMuted = false; saveSoon(); updateMicBtn(); };
  $('#micBtn').onclick = () => { $('#micBtn').blur(); toggleMic(); };
  $('#aspectSel').onchange = () => { s2.aspect = $('#aspectSel').value; saveSoon(); };
  $('#rotSel').onchange = () => { s2.rot = +$('#rotSel').value; saveSoon(); };
  $('#mirrorChk').onchange = () => { s2.mirror = $('#mirrorChk').checked; applyPreviewMirror(); saveSoon(); };
  $('#saveMirrorChk').onchange = () => { s2.saveMirrored = $('#saveMirrorChk').checked; applyPreviewMirror(); saveSoon(); };
  $('#soundChk').onchange = () => { s2.sound = $('#soundChk').checked; saveSoon(); };
  $('#fmtSel').onchange = () => { s2.format = $('#fmtSel').value; saveSoon(); };
  $('#globalChk').onchange = () => { s2.global = $('#globalChk').checked; applyGlobal(); saveSoon(); };
  $('#chooseFolder').onclick = async () => {
    const f = await window.booth.chooseFolder();
    if (f) { s2.folder = f; $('#folderTxt').value = f; saveSoon(); window.booth.watchLibrary(f); }
  };
  $('#folderBtn').onclick = () => window.booth.openFolder(s2.folder);
  $('#fsBtn').onclick = () => window.booth.toggleFullscreen();
  $('#gridBtn').onclick = () => $('#grid').classList.toggle('hidden');
  $('#sideBtn').onclick = () => togglePane('side');
  $('#stripBtn').onclick = () => togglePane('gallery');
  togglePane('side', !s2.hideSide);
  togglePane('gallery', !s2.hideGallery);
  $('#shutter').onclick = () => { $('#shutter').blur(); shutter(); };
  $('#resetAdj').onclick = () => selectPreset(state.presetIdx);
  $('#assignCancel').onclick = endAssign;

  applyPreviewMirror();
  buildPresets();
  buildSliders();
  buildBindings();
  applyGlobal();
  window.setTickFps(30);
  setInterval(refreshPresetThumbs, 400);

  navigator.mediaDevices.addEventListener('devicechange', async () => {
    const cur = $('#camSel').value;
    await listDevices();
    if ([...$('#camSel').options].some(o => o.value === cur)) $('#camSel').value = cur;
    if (!state.stream || state.stream.getVideoTracks()[0].readyState === 'ended') startCamera();
  });

  // Ask once for permission so device names show up, then pick the camera.
  try {
    const tmp = await navigator.mediaDevices.getUserMedia({ video: true });
    tmp.getTracks().forEach(t => t.stop());
  } catch (e) { /* handled by startCamera below */ }
  const n = await listDevices();
  if (!n) showNoCam('No camera found. Plug in your camera (or capture card) and it will appear here.');
  else startCamera();
}

init();
