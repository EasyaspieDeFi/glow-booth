// Soundtrack tools: "♪ Music" (a song on its own audio track) and "🎙 Record voiceover" (microphone take
// recorded while the timeline plays, saved to a per-project folder and dropped in as an audio clip).
//
// ED.rec while a take is in progress: { phase: 'count'|'rec'|'stopping', start, duck, cancel, rec, chunks, t0 }
//   start = timeline seconds where the take begins, duck = gain applied to the project's own sound meanwhile.

const EDR = { stream: null, src: null, an: null, buf: null, raf: 0, lvl: 0 };
const ED_MIC_KEY = 'glowbooth.editor.mic';
const ED_REC_DUCK = { mute: 0, low: 0.25, keep: 1 };
const ED_REC_DUCK_KEY = 'glowbooth.editor.recDuck';

// ---------- music ----------
async function edAddMusic() {
  if (ED.exporting || ED.rec || !ED.p) return;
  if (!window.booth.editorPickMedia) { toast('Adding music is not available in this build'); return; }
  const files = await window.booth.editorPickMedia({ title: 'Add music', kinds: ['audio'] });
  if (!files || !files.length) return;
  try {
    const m = await edIngest(files[0]);
    const c = edMakeMediaClip(m);
    if (!m.duration) c.dur = 10;
    c.vol = 0.8; c.fadeIn = Math.min(0.5, c.dur / 4); c.fadeOut = Math.min(1.5, c.dur / 3);
    const start = edDur() ? ED.t : 0;   // at the playhead, or at 0 when the project is empty
    edDo(() => { ED.p.clips.push(c); edPlaceAudio(c, 'music', start); ED.sel = [c.id]; ED.selJ = null; });
    EDI.tab = 'audio';
    edBinRender(); edInspRender(); edTLFollowClip(c);
    toast('Music added. Use Fit to video or Loop in the right panel, and drag its edges to trim.');
  } catch (e) { toast(e.message); }
}

// ---------- microphone ----------
function edMicStop() {
  cancelAnimationFrame(EDR.raf); EDR.raf = 0;
  if (EDR.src) { try { EDR.src.disconnect(); } catch { /* gone */ } EDR.src = null; }
  if (EDR.stream) { EDR.stream.getTracks().forEach(t => t.stop()); EDR.stream = null; }
  EDR.an = null; EDR.lvl = 0;
}
// Opens the chosen microphone (falls back to the default one) and starts the level meter.
async function edMicStart(deviceId) {
  edMicStop();
  const base = { echoCancellation: true, noiseSuppression: true };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? Object.assign({ deviceId: { exact: deviceId } }, base) : base });
  } catch (e) {
    if (deviceId) return edMicStart('');   // the remembered microphone is gone
    throw e;
  }
  EDR.stream = stream;
  const ac = edAudioCtx();
  if (ac.state === 'suspended') ac.resume();
  EDR.src = ac.createMediaStreamSource(stream);
  EDR.an = ac.createAnalyser();
  EDR.an.fftSize = 1024;
  EDR.buf = new Float32Array(EDR.an.fftSize);
  EDR.src.connect(EDR.an);   // not connected to the speakers: no feedback
  const loop = () => {
    if (!EDR.an) return;
    EDR.an.getFloatTimeDomainData(EDR.buf);
    let pk = 0;
    for (let i = 0; i < EDR.buf.length; i++) pk = Math.max(pk, Math.abs(EDR.buf[i]));
    EDR.lvl = Math.max(pk, EDR.lvl * 0.88);   // quick attack, slow fall
    const pct = Math.min(100, Math.sqrt(EDR.lvl) * 100);
    for (const el of $$('.edLvlBar')) { el.style.width = pct + '%'; el.classList.toggle('hot', EDR.lvl > 0.9); }
    EDR.raf = requestAnimationFrame(loop);
  };
  EDR.raf = requestAnimationFrame(loop);
  return stream;
}
async function edFillMics(sel, current) {
  let devs = [];
  try { devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'); } catch { /* none */ }
  sel.innerHTML = '';
  devs.forEach((d, i) => sel.append(edH('option', { value: d.deviceId }, d.label || `Microphone ${i + 1}`)));
  if (current && devs.some(d => d.deviceId === current)) sel.value = current;
}

// ---------- the voiceover panel ----------
async function edOpenVoiceover() {
  if (ED.exporting || ED.rec || !ED.p) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast('Recording is not available in this build'); return; }
  edPlay(false);
  let duckMode = 'mute';
  try { duckMode = localStorage.getItem(ED_REC_DUCK_KEY) || 'mute'; } catch { /* default */ }
  if (!(duckMode in ED_REC_DUCK)) duckMode = 'mute';
  const card = edModal('');
  card.innerHTML = `<div class="row imhead"><h3>🎙 Record voiceover</h3><button id="voX">✕</button></div>
    <div class="edExRow"><label>Microphone</label><select id="voMic"></select></div>
    <div class="edExRow"><label>Level</label><div class="edLvl"><i class="edLvlBar"></i></div></div>
    <div class="edExRow"><label>Project sound</label><div class="seg" id="voDuck"></div></div>
    <p class="hint" id="voMsg">Opening the microphone…</p>
    <p class="hint">Recording starts after a 3-2-1 countdown, at <b>${edFmt(ED.t)}</b> on the timeline, and plays your edit while you talk. Press Space or Esc (or the Stop button) to finish.</p>
    <div class="row edExFoot"><button id="voCancel">Cancel</button><button id="voGo" class="accent" disabled>● Record</button></div>`;
  const sel = card.querySelector('#voMic'), msg = card.querySelector('#voMsg'), go = card.querySelector('#voGo');
  const drawDuck = () => {
    const box = card.querySelector('#voDuck');
    box.innerHTML = '';
    for (const [v, l] of [['mute', 'Mute'], ['low', 'Lower'], ['keep', 'Keep']]) {
      box.append(edH('button', { class: v === duckMode ? 'on' : '', title: v === 'keep' ? 'Use headphones, or the microphone will pick up the speakers' : '',
        onclick: () => { duckMode = v; try { localStorage.setItem(ED_REC_DUCK_KEY, v); } catch { /* optional */ } drawDuck(); } }, l));
    }
  };
  drawDuck();
  ED.modalClose = () => { if (!ED.rec) edMicStop(); };
  card.querySelector('#voX').onclick = card.querySelector('#voCancel').onclick = edCloseModal;
  const open = async (id) => {
    go.disabled = true;
    try {
      const stream = await edMicStart(id);
      const cur = stream.getAudioTracks()[0].getSettings().deviceId;
      await edFillMics(sel, cur);   // labels only appear once the microphone is allowed
      if (!sel.options.length) throw new Error('No microphone found');
      msg.textContent = 'Say something: the bar should move.';
      go.disabled = false;
    } catch (e) {
      msg.textContent = /NotFound|No microphone/i.test(e.name + e.message) ? 'No microphone found. Plug one in and pick it again.' : 'Could not open the microphone: ' + (e.message || e.name);
      await edFillMics(sel, id);
    }
  };
  sel.onchange = () => { try { localStorage.setItem(ED_MIC_KEY, sel.value); } catch { /* optional */ } open(sel.value); };
  go.onclick = () => edRecBegin(duckMode);
  let saved = '';
  try { saved = localStorage.getItem(ED_MIC_KEY) || ''; } catch { /* none */ }
  open(saved);
}

// ---------- recording ----------
async function edRecBegin(duckMode) {
  if (ED.rec || !EDR.stream) return;
  const start = ED.t;
  ED.modalClose = null;
  $('#edModal').classList.add('hidden');
  ED.rec = { phase: 'count', start, duck: ED_REC_DUCK[duckMode] ?? 0, cancel: false };
  $('#editor').classList.add('recording');
  const cnt = $('#edCount');
  cnt.classList.remove('hidden');
  for (let n = 3; n >= 1 && !ED.rec.cancel; n--) {
    cnt.textContent = n;
    cnt.classList.remove('pop'); void cnt.offsetWidth; cnt.classList.add('pop');
    await new Promise(r => setTimeout(r, 1000));
  }
  cnt.classList.add('hidden');
  if (ED.rec.cancel) { edRecCleanup(); return; }
  let rec;
  try {
    const mime = ['audio/webm;codecs=opus', 'audio/webm'].find(m => MediaRecorder.isTypeSupported(m));
    rec = new MediaRecorder(EDR.stream, mime ? { mimeType: mime } : undefined);
  } catch (e) { toast('Could not start recording: ' + e.message); edRecCleanup(); return; }
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  Object.assign(ED.rec, { phase: 'rec', rec, chunks, t0: performance.now() });
  rec.start(250);
  // The edit plays from the playhead while the take rolls.
  const ac = edAudioCtx();
  if (ac.state === 'suspended') ac.resume();
  ED.playing = true;
  EDP.last = performance.now();
  $('#edPlay').textContent = '❚❚';
  edSyncPreview(ED.t, true);
  $('#edRecBar').classList.remove('hidden');
  $('#edRecStop').onclick = () => edRecStop();
  edTLRender();   // adds the red clip that grows with the take
  const sc = edTLScroll();
  sc.scrollTop = sc.scrollHeight;   // audio rows are at the bottom: show the red clip
}
// Called every frame while recording: grows the red clip and the timer.
function edRecTick() {
  const r = ED.rec;
  if (!r || r.phase !== 'rec') return;
  const el = (performance.now() - r.t0) / 1000;
  $('#edRecTime').textContent = edFmt(el);
  const inner = $('#edTLInner');
  if (ED.t * ED.pps + ED_HEAD_W + 160 > parseFloat(inner.style.width)) edTLRender();   // make room as the take runs past the end
  const clip = $('#edRecClip');
  if (clip) clip.style.width = Math.max(3, (ED.t - r.start) * ED.pps) + 'px';
}
function edRecCleanup() {
  edMicStop();
  ED.rec = null;
  $('#editor').classList.remove('recording');
  $('#edRecBar').classList.add('hidden');
  $('#edCount').classList.add('hidden');
}
// Ends the take (button, Space or Esc). During the countdown it cancels instead.
async function edRecStop() {
  const r = ED.rec;
  if (!r || r.phase === 'stopping') return;
  if (r.phase === 'count') { r.cancel = true; return; }
  r.phase = 'stopping';
  const elapsed = (performance.now() - r.t0) / 1000;
  await new Promise((res) => { r.rec.onstop = res; try { r.rec.stop(); } catch { res(); } });
  const { start, chunks } = r;
  const type = r.rec.mimeType || 'audio/webm';
  edRecCleanup();
  edPlay(false);
  edTLRender();
  if (elapsed < 0.4 || !chunks.length) { toast('That take was too short to keep'); return; }
  try {
    const bytes = await new Blob(chunks, { type }).arrayBuffer();
    const res = await window.booth.editorSaveRecording(bytes, ED.p.id);
    if (!res || !res.ok) throw new Error((res && res.error) || 'Could not save the recording');
    const m = await edIngest({ path: res.path, name: res.name, url: res.url, kind: 'audio' });
    const c = edMakeMediaClip(m);
    c.voice = true;
    c.dur = m.duration ? Math.min(m.duration, elapsed) : elapsed;
    edDo(() => { ED.p.clips.push(c); edPlaceAudio(c, 'voice', start); ED.sel = [c.id]; ED.selJ = null; });
    EDI.tab = 'audio';
    edBinRender(); edInspRender();
    toast('Voiceover added to the timeline');
  } catch (e) { toast(e.message || 'Could not save the recording'); }
}

(function wireAudio() {
  for (const id of ['edMusicBtn', 'edMusicBtn2']) $('#' + id).onclick = edAddMusic;
  for (const id of ['edVoBtn', 'edVoBtn2']) $('#' + id).onclick = edOpenVoiceover;
})();
