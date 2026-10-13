// Editor shell: open/close, media import, playback + preview audio, canvas editing, keys, frame-exact export.

const EDP = {
  pool: new Map(),      // preview media elements: 'c:<clipId>' (or 'm:<mediaId>' for multi-angle) -> entry
  imgs: new Map(),      // photos by media id
  actx: null, master: null,
  last: 0, dirty: true, gc: 0, uiT: 0, angKey: '',
  ctx: null, W: 0, H: 0,
};

// ======================= edit helpers =======================
let edTLQueued = false;
function edTLSoon() {
  if (edTLQueued) return;
  edTLQueued = true;
  requestAnimationFrame(() => { edTLQueued = false; if (!ED.dragging) edTLRender(); });
}
// Live change (slider drag, canvas drag): updates the picture but doesn't add an undo step yet.
function edLive(fn) {
  fn();
  edNormalize();
  EDP.dirty = true;
  edDrawNow();
  edTLSoon();
  edUpdateDur();
}
function edCommitNow() { edNormalize(); edCommit(); edUpdateButtons(); edTLSoon(); edUpdateDur(); }
// A finished edit: normalize, push an undo step, redraw everything.
function edDo(fn) {
  fn();
  edNormalize();
  edCommit();
  edRefresh();
}
function edRefresh() {
  if (!ED.p) return;
  edTLRender();
  edInspRender();
  edUpdateButtons();
  edUpdateDur();
  ED.t = Math.min(ED.t, Math.max(0, edDur()));
  EDP.dirty = true;
  edSyncPreview(ED.t, ED.playing);
  edDrawNow();
  edUpdateHint();
  edUpdateAngles(true);
}
function edRefreshSoft() { edTLRender(); }
function edSelChanged() {
  for (const el of $$('#edTLInner .edClip')) el.classList.toggle('sel', ED.sel.includes(el.dataset.id));
  for (const el of $$('#edTLInner .edJunc')) el.classList.toggle('sel', ED.selJ === el.dataset.id);
  edInspRender();
  edDrawNow();
}
function edUpdateButtons() {
  $('#edUndo').disabled = ED.hi <= 0;
  $('#edRedo').disabled = ED.hi >= ED.hist.length - 1;
  $('#edSnap').classList.toggle('on', ED.snap);
  const one = ED.sel.length > 0;
  for (const id of ['edSplit', 'edDel', 'edDup']) $('#' + id).disabled = id === 'edSplit' ? !ED.p.clips.length : !one;
}
function edUpdateDur() { $('#edDur').textContent = edFmt(edDur(), true); $('#edAspect').value = ED.p.aspect; $('#edName').value = ED.p.name; }
function edUpdateHint() {
  const empty = !ED.p.clips.length;
  $('#edEmptyHint').classList.toggle('hidden', !empty);
  $('#edResume2').classList.toggle('hidden', !edLastProject());
}

// ======================= media =======================
function edImg(m) {
  let img = EDP.imgs.get(m.id);
  if (!img) {
    img = new Image();
    img.onload = () => { img.videoWidth = img.naturalWidth; img.videoHeight = img.naturalHeight; EDP.dirty = true; };
    img.src = m.url;
    EDP.imgs.set(m.id, img);
  }
  return img;
}

async function edIngest(src) {
  const have = Object.values(ED.p.media).find(m => m.path === src.path);
  if (have) return have;
  const kind = edItemKind(src);
  const m = { id: edId(), path: src.path, url: src.url, name: src.name, kind, duration: 0, w: 0, h: 0, hasAudio: kind !== 'image' };
  if (kind === 'image') {
    const img = new Image();
    img.src = src.url;
    try { await img.decode(); } catch { throw new Error('Could not open ' + src.name); }
    m.w = img.naturalWidth; m.h = img.naturalHeight;
  } else {
    const v = document.createElement('video');
    v.preload = 'metadata'; v.src = src.url;
    await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error('Could not open ' + src.name)); });
    // Some WebM recordings report Infinity until scanned.
    if (!isFinite(v.duration)) {
      await new Promise((res) => { v.ondurationchange = () => isFinite(v.duration) && res(); v.currentTime = 1e9; setTimeout(res, 3000); });
    }
    m.duration = isFinite(v.duration) ? v.duration : 0;
    m.w = v.videoWidth; m.h = v.videoHeight;
    v.removeAttribute('src'); v.load();
  }
  try {
    if (window.booth.editorProbe && kind !== 'image') {
      const [pr] = await window.booth.editorProbe([src.path]);
      if (pr && !pr.error) {
        if (!m.duration && pr.duration) m.duration = pr.duration;
        m.hasAudio = !!pr.hasAudio;
        if (pr.fps) m.fps = pr.fps;
        if (!m.w && pr.width) { m.w = pr.width; m.h = pr.height; }
      }
    }
  } catch { /* probe is optional */ }
  ED.p.media[m.id] = m;
  ED.p.bin.push(m.id);
  return m;
}

// Adds a bin item to the timeline. where: { append } | { trackId, start } | { ghost: 'top'|'bottom', start }
async function edAddItem(bi, where) {
  if (!ED.p || ED.exporting) return;
  try {
    const ms = [];
    for (const s of bi.srcs) ms.push(await edIngest(s));
    edBinRender();
    const clip = bi.kind === 'multi' ? edMakeMediaClip(ms[0], ms.map(x => x.id)) : edMakeMediaClip(ms[0]);
    if (clip.kind === 'audio' && !ms[0].duration) clip.dur = 10;
    edDo(() => {
      ED.p.clips.push(clip);
      const visual = clip.kind !== 'audio';
      const mainId = edMain().id;
      const start = where.start ?? ED.t;
      if (where.append) {
        if (visual) { clip.track = mainId; clip.start = edDurOfMain(); } else edPlace(clip, null, ED.t);
      } else if (where.ghost) {
        const tr = edGhostTrack(clip.kind, where.ghost);
        clip.track = tr.id; clip.start = Math.max(0, start);
      } else if (where.overlay && visual) {
        edPlace(clip, null, start);   // picture-in-picture: a free overlay track at the playhead
        if (edMainClips().length) { clip.tf.x = 0.22; clip.tf.y = 0.2; clip.tf.s = 0.4; }
      } else if (where.trackId && edTrackById(where.trackId)?.kind === 'main' && visual) {
        clip.track = mainId; clip.start = Math.max(0, start - clip.dur / 2); // insert where the cursor is
      } else edPlace(clip, where.trackId || (visual ? mainId : null), start);
      const tr = edTrackOf(clip);
      if (tr && tr.kind === 'overlay' && edMainClips().length) clip.tf.s = 0.5;
      if (tr && tr.kind === 'overlay') clip.fit = 'fit';
      ED.sel = [clip.id]; ED.selJ = null;
    });
    edTLFollowClip(clip);
  } catch (e) { toast(e.message); }
}
const edDurOfMain = () => edMainClips().reduce((a, c) => Math.max(a, edEnd(c)), 0);
function edTLFollowClip(c) {
  const sc = edTLScroll();
  const x = ED_HEAD_W + c.start * ED.pps;
  if (x < sc.scrollLeft + ED_HEAD_W || x > sc.scrollLeft + sc.clientWidth - 80) sc.scrollLeft = Math.max(0, x - ED_HEAD_W - 60);
  // Bring its track into view too (audio tracks sit at the bottom of a tall timeline).
  requestAnimationFrame(() => { const el = $(`#edTLInner .edClip[data-id="${c.id}"]`); if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); });
}

async function edImportFiles() {
  if (!window.booth.editorPickMedia) { toast('Importing is not available in this build'); return; }
  const files = await window.booth.editorPickMedia();
  if (!files || !files.length) return;
  let n = 0;
  for (const f of files) { try { await edIngest(f); n++; } catch (e) { toast(e.message); } }
  edBinRender();
  edCommit();
  if (n) toast(`Imported ${n} file${n > 1 ? 's' : ''}. Drag them to the timeline or press +`);
}

// ======================= open / close =======================
window.openEditor = async (items) => {
  if (ED.exporting) return;
  ED.p = edNewProject();
  edResetHistory();
  Object.assign(ED, { sel: [], selJ: null, t: 0, playing: false });
  ED.open = true;
  $('#editor').classList.remove('hidden');
  edResetEngine();
  edBinRender();
  edTLRender();
  edInspRender();
  edUpdateButtons(); edUpdateDur(); edUpdateHint();
  edFitStage();
  EDP.last = performance.now();
  requestAnimationFrame(edFrame);
  // Library for the bin (always fresh: new recordings may have arrived).
  window.booth.listLibrary(state.settings.folder).then((l) => { ED.lib = l; if (ED.open) edBinRender(); });

  const usable = (items || []).filter(i => !i.unplayable);
  if (!usable.length) { drawEmpty(); return; }
  $('#edLoading').classList.remove('hidden');
  try {
    const all = (typeof lib !== 'undefined' && lib.items.length) ? lib.items : await window.booth.listLibrary(state.settings.folder);
    // Pull in the other angles of any multi-camera recording, even if only one was selected.
    const pick = [];
    for (const it of usable.sort((a, b) => a.time - b.time)) {
      pick.push(it);
      if (/\(Cam \d+\)/.test(it.name)) {
        const base = edBaseName(it.name);
        for (const o of all) if (o.video && !o.unplayable && edBaseName(o.name) === base && /\(Cam \d+\)/.test(o.name)) pick.push(o);
      }
    }
    const seen = new Set();
    const uniq = pick.filter(i => !seen.has(i.path) && seen.add(i.path));
    const groups = edGroupItems(uniq);
    for (const g of groups) {
      const ms = [];
      for (const s of g.srcs) ms.push(await edIngest(s));
      const clip = g.kind === 'multi' ? edMakeMediaClip(ms[0], ms.map(x => x.id)) : edMakeMediaClip(ms[0]);
      clip.track = edMain().id;
      clip.start = edDurOfMain();
      ED.p.clips.push(clip);
    }
    ED.p.name = groups.length === 1 ? groups[0].name.replace(/\.\w+$/, '') : 'My edit';
  } catch (e) { toast(e.message); }
  $('#edLoading').classList.add('hidden');
  edNormalize();
  edResetHistory();
  edSaveNow();
  edBinRender();
  edRefresh();
  edTLFit();
  edSeek(0);
};
function drawEmpty() { EDP.dirty = true; edDrawNow(); }

// Re-opens the last autosaved project.
function edResume() {
  const p = edLastProject();
  if (!p) { toast('No earlier edit to resume'); return; }
  edPlay(false);
  edResetEngine();
  ED.p = p;
  if (!p.id) p.id = edId();                       // projects saved before voiceovers existed
  if (!p.duck) p.duck = { on: false, level: 0.3 };
  Object.assign(ED, { sel: [], selJ: null, t: 0 });
  edResetHistory();
  edBinRender();
  edRefresh();
  edTLFit();
  edSeek(0);
  toast('Resumed your last edit');
}

function edResetEngine() {
  for (const e of EDP.pool.values()) edDisposeEntry(e);
  EDP.pool.clear();
  EDP.imgs.clear();
  EDTL.thumbs.clear(); EDTL.waves.clear();
}

function closeEditor() {
  if (ED.exporting) { toast('Finish or cancel the export first'); return; }
  if (ED.rec) { toast('Stop the recording first'); return; }
  edSaveNow();
  edPlay(false);
  edResetEngine();
  ED.open = false;
  ED.p = edNewProject();
  $('#editor').classList.add('hidden');
  $('#editor').classList.remove('edFocus');
}

// ======================= preview engine =======================
function edAudioCtx() {
  if (!EDP.actx) {
    EDP.actx = new AudioContext();
    EDP.master = EDP.actx.createGain();
    EDP.master.connect(EDP.actx.destination);
  }
  return EDP.actx;
}
function edEntryFor(key, m) {
  let e = EDP.pool.get(key);
  if (!e) {
    const el = document.createElement('video');
    el.preload = 'auto'; el.playsInline = true; el.preservesPitch = true;
    el.src = m.url;
    el.addEventListener('seeked', () => { EDP.dirty = true; });
    e = { key, el, gain: null, want: -1, last: 0, mediaId: m.id };
    try {
      const ac = edAudioCtx();
      const src = ac.createMediaElementSource(el);
      e.gain = ac.createGain();
      e.gain.gain.value = 0;
      src.connect(e.gain); e.gain.connect(EDP.master);
    } catch { /* no audio graph: silent preview */ }
    EDP.pool.set(key, e);
  }
  e.last = performance.now();
  return e;
}
const edKeyOf = (c) => (c.angles ? 'm:' + c.media : 'c:' + c.id);
function edDisposeEntry(e) {
  try { e.el.pause(); e.el.removeAttribute('src'); e.el.load(); } catch { /* gone */ }
  try { e.gain && e.gain.disconnect(); } catch { /* gone */ }
}
function edAudioGain(c, t) {
  const tg = edTrackGain(edTrackOf(c));
  if (tg <= 0) return 0;
  const lt = t - c.start;
  if (lt < 0 || lt > c.dur) return 0;
  let g = c.vol * tg * edDuckFactor(c, t, edVoiceSpans());
  if (ED.rec) g *= ED.rec.duck;   // project sound is muted or lowered while a voiceover take is being recorded
  if (c.fadeIn > 0) g *= Math.min(1, lt / c.fadeIn);
  if (c.fadeOut > 0) g *= Math.min(1, (c.dur - lt) / c.fadeOut);
  return g;
}

// Brings every media element in line with timeline time t: seeks when paused, plays and corrects drift
// while playing, warms up the clips about to start, and sets audio levels.
function edSyncPreview(t, playing) {
  if (!ED.p) return;
  const want = new Set();
  const live = new Set(edNeeded(t));
  for (const c of ED.p.clips) if ((c.kind === 'video' || c.kind === 'audio') && t >= c.start - 1e-6 && t < c.start + c.dur) live.add(c);
  const drive = (c, key, m, gainV, inRange, ct) => {
    const e = edEntryFor(key, m);
    want.add(key);
    const el = e.el;
    const dur = el.duration || m.duration || 1e9;
    const st = edClamp(edSrcTime(c, ct), 0, Math.max(0, dur - 0.04));
    const rate = edClamp(c.speed, 0.1, 4);
    if (el.playbackRate !== rate) el.playbackRate = rate;
    const diff = Math.abs(el.currentTime - st);
    if (playing && inRange) {
      if (el.paused) { if (diff > 0.05) el.currentTime = st; el.play().catch(() => {}); }
      else if (diff > 0.3) el.currentTime = st;
    } else {
      if (!el.paused) el.pause();
      if (diff > 0.02 && !(el.seeking && Math.abs(e.want - st) < 0.02)) el.currentTime = st;
    }
    e.want = st;
    if (e.gain) e.gain.gain.value = m.hasAudio === false ? 0 : gainV;
    return e;
  };
  for (const c of live) {
    const m = edMediaOf(c);
    if (!m || m.kind === 'image' || c.kind === 'text') continue;
    const inRange = t >= c.start && t < c.start + c.dur;
    drive(c, edKeyOf(c), m, edAudioGain(c, t), inRange, t);
    if (c.angles) c.angles.forEach((aid) => { if (aid !== c.media) drive(c, 'm:' + aid, ED.p.media[aid], 0, inRange, t); });
  }
  // Warm up whatever starts in the next moment so cuts don't stall.
  for (const c of ED.p.clips) {
    if ((c.kind !== 'video' && c.kind !== 'audio') || live.has(c)) continue;
    if (c.start > t && c.start - t < 1.5) {
      const m = edMediaOf(c);
      if (!m) continue;
      drive(c, edKeyOf(c), m, 0, false, c.start);
      if (c.angles) c.angles.forEach((aid) => { if (aid !== c.media) drive(c, 'm:' + aid, ED.p.media[aid], 0, false, c.start); });
    }
  }
  for (const e of EDP.pool.values()) {
    if (want.has(e.key)) continue;
    if (!e.el.paused) e.el.pause();
    if (e.gain) e.gain.gain.value = 0;
  }
}
function edPoolGC() {
  const now = performance.now();
  const ids = new Set(ED.p.clips.map(c => c.id));
  const medias = new Set(ED.p.clips.filter(c => c.angles).flatMap(c => c.angles));
  for (const [k, e] of EDP.pool) {
    const gone = k.startsWith('c:') ? !ids.has(k.slice(2)) : !medias.has(k.slice(2));
    if (gone || now - e.last > 8000) { edDisposeEntry(e); EDP.pool.delete(k); }
  }
}
function edSyncAudioNow() { edSyncPreview(ED.t, ED.playing); }

function edPreviewDraw(c) {
  const m = edMediaOf(c);
  if (!m) return null;
  if (m.kind === 'image') {
    const img = edImg(m);
    return img.complete && img.naturalWidth ? { el: img, w: img.naturalWidth, h: img.naturalHeight } : null;
  }
  const e = EDP.pool.get(edKeyOf(c));
  if (!e || !e.el.videoWidth || e.el.readyState < 1) return null;
  return { el: e.el, w: e.el.videoWidth, h: e.el.videoHeight };
}

function edDrawNow() {
  if (!ED.open || !ED.p || ED.exporting) return;
  const cv = $('#edCanvas');
  const { W, H } = edCanvasSize(ED.p, 720);
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; edFitStage(); }
  if (!EDP.ctx || EDP.ctx.canvas !== cv) EDP.ctx = cv.getContext('2d');
  EDP.W = W; EDP.H = H;
  edRenderFrame(EDP.ctx, W, H, ED.t, edPreviewDraw);
  edUpdateSelBox();
  EDP.dirty = false;
}

// Sizes the canvas wrapper to fit the stage while keeping the frame's aspect ratio.
function edFitStage() {
  const st = $('#edStage'), wrap = $('#edCanvasWrap'), cv = $('#edCanvas');
  if (!st || !cv.width) return;
  const r = st.getBoundingClientRect();
  const aw = Math.max(80, r.width - 24), ah = Math.max(60, r.height - 24);
  const s = Math.min(aw / cv.width, ah / cv.height);
  wrap.style.width = Math.floor(cv.width * s) + 'px';
  wrap.style.height = Math.floor(cv.height * s) + 'px';
}

// ======================= playback =======================
function edPlay(on) {
  if (on === ED.playing || !ED.p) return;
  if (on && !edDur()) return;
  if (ED.exporting) return;
  ED.playing = on;
  $('#edPlay').textContent = on ? '❚❚' : '▶';
  if (on) {
    if (ED.t >= edDur() - 0.02) ED.t = 0;
    const ac = edAudioCtx();
    if (ac.state === 'suspended') ac.resume();
    EDP.last = performance.now();
  }
  edSyncPreview(ED.t, ED.playing);
  edUpdateTime();
}
function edSeek(t) {
  if (!ED.p) return;
  ED.t = edClamp(t, 0, edDur());
  edSyncPreview(ED.t, ED.playing);
  EDP.dirty = true;
  edDrawNow();
  edUpdateTime();
  edInspSync();
  edUpdateAngles(false);
}
function edUpdateTime() {
  $('#edTime').textContent = edFmt(ED.t, true);
  edTLUpdateHead();
}

// Called once per animation frame while the editor is open.
function edFrame(ts) {
  if (!ED.open) return;
  requestAnimationFrame(edFrame);
  if (ED.exporting || !ED.p) return;
  if (ED.playing) {
    const dt = Math.min(0.25, (ts - EDP.last) / 1000);
    EDP.last = ts;
    ED.t += dt;
    const end = edDur();
    if (ED.t >= end && !ED.rec) { ED.t = end; edPlay(false); }   // a recording keeps rolling past the last clip
    else { edSyncPreview(ED.t, true); edTLFollow(false); }
    if (ED.rec) edRecTick();
    edUpdateTime();
    EDP.dirty = true;
    if (ts - EDP.uiT > 120) { EDP.uiT = ts; edInspSync(); edUpdateAngles(false); }
  } else if (ts - EDP.uiT > 150) {
    EDP.uiT = ts;
    EDP.dirty = true; // pick up frames that finished seeking
  }
  if (EDP.dirty) edDrawNow();
  if (ts - EDP.gc > 2000) { EDP.gc = ts; edPoolGC(); }
}

// ======================= multi-camera =======================
function edUpdateAngles(force) {
  const c = edMainClipAt(ED.t);
  const key = c && edHasMulti(c) ? c.id + ':' + c.angle + ':' + c.angles.join() : '';
  if (!force && key === EDP.angKey) return;
  EDP.angKey = key;
  const box = $('#edAngles');
  box.innerHTML = '';
  if (!key) return;
  c.angles.forEach((id, k) => {
    const b = edH('button', { class: k === c.angle ? 'on' : '', style: `border-color:${ED_ANGLE_COLORS[k % ED_ANGLE_COLORS.length]}`,
      title: `Cut to this camera from the playhead (key ${k + 1})`, onclick: () => edAngle(k) }, `${k + 1} · Cam ${edCamNo(ED.p.media[id].name)}`);
    box.append(b);
  });
}
function edAngle(k) {
  if (ED.exporting) return;
  let ok = null;
  edDo(() => {
    ok = edCutAngle(ED.t, k);
    if (ok) { const m = edMainClipAt(ED.t + 1e-4); ED.sel = m ? [m.id] : []; }
  });
  if (!ok) { const c = edMainClipAt(ED.t); if (!c || !edHasMulti(c)) toast('Put the playhead on a multi-camera clip first'); }
}

// ======================= actions =======================
function edActionTargets(t) {
  // Selected clips under the playhead, else every clip under it.
  let cs = edSelClips().filter(c => t > c.start + ED_MIN * 0.5 && t < edEnd(c) - ED_MIN * 0.5);
  if (!cs.length && !ED.sel.length) cs = ED.p.clips.filter(c => t > c.start + ED_MIN * 0.5 && t < edEnd(c) - ED_MIN * 0.5);
  return cs;
}
function edSplitSel() {
  const t = ED.t;
  const cs = edActionTargets(t);
  if (!cs.length) { toast('Move the playhead over a clip to split it'); return; }
  const added = [];
  edDo(() => { for (const c of cs) { const b = edSplit(c, t); if (b) added.push(b.id); } });
  if (added.length) { ED.sel = added; edSelChanged(); }
}
function edDelSel() {
  if (!ED.sel.length) { toast('Select a clip first'); return; }
  const ids = [...ED.sel];
  edDo(() => edDelete(ids));
}
function edDupSel() {
  if (!ED.sel.length) return;
  let ids = [];
  edDo(() => { ids = edDuplicate([...ED.sel]); });
  ED.sel = ids.filter(id => edClipById(id));
  edSelChanged();
}
function edCopySel() { if (ED.sel.length) { edCopy([...ED.sel]); toast('Copied'); } }
function edPasteAt() {
  if (!ED.clip) return;
  let ids = [];
  edDo(() => { ids = edPaste(ED.t); });
  ED.sel = ids.filter(id => edClipById(id));
  edSelChanged();
}
function edTrimToPlayhead(side) {
  const t = ED.t;
  const cs = edSelClips().filter(c => t > c.start + ED_MIN && t < edEnd(c) - ED_MIN);
  if (!cs.length) return;
  edDo(() => {
    for (const c of cs) {
      if (side === 'in') {
        const d = t - c.start;
        if (c.kind === 'video' || c.kind === 'audio') c.srcIn += d * c.speed;
        for (const p of ED_PROPS) for (const f of (c.kf[p] || [])) f.t -= d;
        c.dur -= d;
        if (!edIsMainClip(c)) c.start = t;
      } else c.dur = t - c.start;
    }
  });
}
function edAddText() {
  if (ED.exporting) return;
  const c = edMakeText('Your text', ED.t);
  edDo(() => { ED.p.clips.push(c); edPlace(c, null, ED.t); ED.sel = [c.id]; ED.selJ = null; });
  EDI.tab = 'text';
  edInspRender();
  const ta = $('#edInspBody textarea');
  if (ta) { ta.focus(); ta.select(); }
}

// ======================= canvas editing =======================
function edUpdateSelBox() {
  const box = $('#edSelBox');
  const c = ED.sel.length === 1 && !ED.selJ ? edClipById(ED.sel[0]) : null;
  if (!c || c.kind === 'audio' || ED.t < c.start || ED.t >= edEnd(c) || ED.playing || !EDP.W) { box.classList.add('hidden'); return; }
  const b = edClipBox(c, ED.t, EDP.W, EDP.H);
  box.classList.remove('hidden');
  box.style.left = ((b.cx - b.w / 2) / EDP.W * 100) + '%';
  box.style.top = ((b.cy - b.h / 2) / EDP.H * 100) + '%';
  box.style.width = (b.w / EDP.W * 100) + '%';
  box.style.height = (b.h / EDP.H * 100) + '%';
  box.style.transform = `rotate(${b.rot}deg)`;
}
function edCanvasPoint(ev) {
  const r = $('#edCanvas').getBoundingClientRect();
  return { x: (ev.clientX - r.left) / r.width * EDP.W, y: (ev.clientY - r.top) / r.height * EDP.H, k: EDP.W / r.width };
}
function edInitCanvas() {
  const wrap = $('#edCanvasWrap');
  wrap.addEventListener('mousedown', (ev) => {
    if (ev.button !== 0 || ED.exporting || !ED.p.clips.length) return;
    ev.preventDefault();
    const handle = ev.target.closest('.edHandle');
    const p0 = edCanvasPoint(ev);
    let c = ED.sel.length === 1 ? edClipById(ED.sel[0]) : null;
    if (handle && c) {
      const b = edClipBox(c, ED.t, EDP.W, EDP.H);
      const d0 = Math.hypot(p0.x - b.cx, p0.y - b.cy) || 1;
      const s0 = edVal(c, 's', ED.t);
      const mv = (e) => {
        const p = edCanvasPoint(e);
        const s = edClamp(s0 * Math.hypot(p.x - b.cx, p.y - b.cy) / d0, 0.05, 8);
        edLive(() => edSetProp(c, 's', s, ED.t));
        edInspSync();
      };
      edDragUntilUp(mv);
      return;
    }
    // Prefer the selected clip when the point is inside it, else the topmost clip under the pointer.
    let hit = null;
    if (c && c.kind !== 'audio' && ED.t >= c.start && ED.t < edEnd(c)) {
      const b = edClipBox(c, ED.t, EDP.W, EDP.H);
      const a = -b.rot * Math.PI / 180, dx = p0.x - b.cx, dy = p0.y - b.cy;
      if (Math.abs(dx * Math.cos(a) - dy * Math.sin(a)) <= b.w / 2 && Math.abs(dx * Math.sin(a) + dy * Math.cos(a)) <= b.h / 2) hit = c;
    }
    hit = hit || edHitTest(p0.x, p0.y, ED.t, EDP.W, EDP.H);
    if (!hit) { if (ED.sel.length || ED.selJ) { ED.sel = []; ED.selJ = null; edSelChanged(); } return; }
    if (!(ED.sel.length === 1 && ED.sel[0] === hit.id)) { ED.sel = [hit.id]; ED.selJ = null; edSelChanged(); }
    c = hit;
    const x0 = edVal(c, 'x', ED.t), y0 = edVal(c, 'y', ED.t);
    let moved = false;
    edDragUntilUp((e) => {
      const p = edCanvasPoint(e);
      if (!moved && Math.hypot(p.x - p0.x, p.y - p0.y) < 3 * p.k) return;
      moved = true;
      edLive(() => { edSetProp(c, 'x', x0 + (p.x - p0.x) / EDP.W, ED.t); edSetProp(c, 'y', y0 + (p.y - p0.y) / EDP.H, ED.t); });
      edInspSync();
    });
  });
  wrap.addEventListener('dblclick', () => {
    const c = ED.sel.length === 1 && edClipById(ED.sel[0]);
    if (c && c.kind === 'text') { const ta = $('#edInspBody textarea'); if (ta) { ta.focus(); ta.select(); } }
  });
}
function edDragUntilUp(move) {
  const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); edCommitNow(); edTLRender(); };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

// ======================= keyboard =======================
window.editorKeys = (e) => {
  if ($('#editor').classList.contains('hidden')) return false;
  const k = e.key, ctrl = e.ctrlKey || e.metaKey;
  const tag = e.target.tagName;
  if (!$('#edModal').classList.contains('hidden')) {
    if (k === 'Escape' && !EDX.running) edCloseModal();
    return true;
  }
  if (ED.exporting) { e.preventDefault(); return true; }
  if (ED.rec) {   // recording a voiceover: Space or Esc ends the take, nothing else is allowed
    if (k === ' ' || k === 'Escape') edRecStop();
    e.preventDefault();
    return true;
  }
  const typing = (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) && e.target.type !== 'range' && e.target.type !== 'checkbox' && e.target.type !== 'color');
  if (typing) {
    if (k === 'Escape' || (k === 'Enter' && tag !== 'TEXTAREA')) e.target.blur();
    // Undo/redo should still work after editing a number box, but keep text fields native.
    return true;
  }
  const lk = k.length === 1 ? k.toLowerCase() : k;
  let handled = true;
  if (ctrl) {
    if (lk === 'z') { if (e.shiftKey) edDoRedo(); else edDoUndo(); }
    else if (lk === 'y') edDoRedo();
    else if (lk === 'b') edSplitSel();
    else if (lk === 'd') edDupSel();
    else if (lk === 'c') edCopySel();
    else if (lk === 'v') edPasteAt();
    else if (lk === 'x') { edCopySel(); edDelSel(); }
    else if (lk === 'a') { ED.sel = ED.p.clips.map(c => c.id); ED.selJ = null; edSelChanged(); }
    else if (lk === '=' || lk === '+') edTLZoom(1.4);
    else if (lk === '-') edTLZoom(1 / 1.4);
    else handled = false;
    if (handled) { e.preventDefault(); return true; }
    return true;
  }
  if (k === ' ' || lk === 'k') { if (k === ' ') edPlay(!ED.playing); else edPlay(false); }
  else if (lk === 'l') edPlay(true);
  else if (lk === 'j') { edPlay(false); edSeek(ED.t - 1); edTLFollow(true); }
  else if (lk === 's' && !e.shiftKey) edSplitSel();
  else if (k === 'Delete' || k === 'Backspace') edDelSel();
  else if (lk === 'i') edTrimToPlayhead('in');
  else if (lk === 'o') edTrimToPlayhead('out');
  else if (lk === 'n') { ED.snap = !ED.snap; edUpdateButtons(); }
  else if (lk === 't') edAddText();
  else if (/^[1-6]$/.test(k)) edAngle(+k - 1);
  else if (k === 'ArrowLeft') { edSeek(ED.t - (e.shiftKey ? 1 : 1 / 30)); edTLFollow(true); }
  else if (k === 'ArrowRight') { edSeek(ED.t + (e.shiftKey ? 1 : 1 / 30)); edTLFollow(true); }
  else if (k === 'Home') { edSeek(0); edTLFollow(true); }
  else if (k === 'End') { edSeek(edDur()); edTLFollow(true); }
  else if (k === '=' || k === '+') edTLZoom(1.4);
  else if (k === '-' || k === '_') edTLZoom(1 / 1.4);
  else if (k === 'Z' && e.shiftKey) edTLFit();
  else if (k === 'Escape') {
    if ($('#editor').classList.contains('edFocus')) $('#editor').classList.remove('edFocus'), edFitStage();
    else if (ED.sel.length || ED.selJ) { ED.sel = []; ED.selJ = null; edSelChanged(); }
  } else handled = false;
  if (handled) e.preventDefault();
  return true; // swallow everything else so camera shortcuts don't fire inside the editor
};
function edDoUndo() { if (edUndo()) { edRefresh(); } }
function edDoRedo() { if (edRedo()) { edRefresh(); } }

// ======================= export =======================
function edSeekEl(el, t) {
  return new Promise((res) => {
    if (Math.abs(el.currentTime - t) < 0.0005 && el.readyState >= 2) return res();
    let done = false;
    const fin = () => { if (done) return; done = true; el.removeEventListener('seeked', fin); clearTimeout(tm); res(); };
    const tm = setTimeout(fin, 3000);
    el.addEventListener('seeked', fin);
    el.currentTime = t;
  });
}
function edLoadVideo(url) {
  return new Promise((res, rej) => {
    const el = document.createElement('video');
    el.muted = true; el.preload = 'auto'; el.playsInline = true;
    const tm = setTimeout(() => rej(new Error('A clip took too long to open')), 15000);
    el.onloadeddata = () => { clearTimeout(tm); res(el); };
    el.onerror = () => { clearTimeout(tm); rej(new Error('Could not open a clip')); };
    el.src = url;
  });
}

// Renders every output frame exactly (seek, composite, JPEG) and streams it to ffmpeg. Audio is mixed
// by the main process from the plan.
async function edExportRun(opt, onProgress) {
  ED.exporting = true; EDX.running = true; EDX.cancel = false;
  $('#editor').classList.add('exporting');
  const xp = new Map(); // clipId -> video element used only for the export
  const finish = () => {
    for (const el of xp.values()) { try { el.removeAttribute('src'); el.load(); } catch { /* gone */ } }
    ED.exporting = false; EDX.running = false;
    $('#editor').classList.remove('exporting');
    EDP.dirty = true;
  };
  try {
    const { W, H } = edCanvasSize(ED.p, opt.short);
    const fps = opt.fps, dur = edDur();
    const N = Math.max(1, Math.round(dur * fps));
    const folder = state.settings.folder.replace(/[\\/]+$/, '');
    const file = `${folder}\\Edit ${stamp()}.mp4`;
    const r = await window.booth.editorExportStart({ file, width: W, height: H, fps, duration: N / fps, quality: opt.quality, audio: edAudioPlan() });
    if (!r || !r.ok) { finish(); return { ok: false, error: (r && r.error) || 'Could not start the encoder' }; }
    let cv;
    try { cv = new OffscreenCanvas(W, H); } catch { cv = document.createElement('canvas'); cv.width = W; cv.height = H; }
    const ctx = cv.getContext('2d');
    const toBlob = cv.convertToBlob ? () => cv.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
      : () => new Promise(res => cv.toBlob(res, 'image/jpeg', 0.92));
    const draw = (c, st) => {
      const m = edMediaOf(c);
      if (!m) return null;
      if (m.kind === 'image') { const img = edImg(m); return img.naturalWidth ? { el: img, w: img.naturalWidth, h: img.naturalHeight } : null; }
      const el = xp.get(c.id);
      return el && el.videoWidth ? { el, w: el.videoWidth, h: el.videoHeight } : null;
    };
    for (let i = 0; i < N; i++) {
      if (EDX.cancel) { await window.booth.editorExportCancel(); finish(); return { cancelled: true }; }
      const t = i / fps;
      const need = edNeeded(t);
      await Promise.all(need.map(async (c) => {
        const m = edMediaOf(c);
        if (m.kind === 'image') {
          const img = edImg(m);
          if (!img.complete) await img.decode().catch(() => {});
          return;
        }
        let el = xp.get(c.id);
        if (!el) { el = await edLoadVideo(m.url); xp.set(c.id, el); }
        const st = edClamp(edSrcTime(c, t) + 0.002, 0, Math.max(0, (el.duration || 1e9) - 0.04));
        await edSeekEl(el, st);
      }));
      edRenderFrame(ctx, W, H, t, draw);
      const blob = await toBlob();
      const rr = await window.booth.editorExportFrame(await blob.arrayBuffer());
      if (rr && rr.ok === false) throw new Error(rr.error || 'The encoder stopped');
      onProgress(i + 1, N);
      if (i % 24 === 23) { // free elements of clips that are behind us
        for (const [id, el] of xp) {
          const c = edClipById(id);
          if (!c || edEnd(c) < t - 1) { try { el.removeAttribute('src'); el.load(); } catch { /* gone */ } xp.delete(id); }
        }
      }
    }
    onProgress(N, N);
    const fin = await window.booth.editorExportFinish();
    finish();
    return fin && fin.ok ? { ok: true, file: fin.file || file } : { ok: false, error: (fin && fin.error) || 'The encoder failed' };
  } catch (e) {
    try { await window.booth.editorExportCancel(); } catch { /* none running */ }
    finish();
    return { ok: false, error: e.message || String(e) };
  }
}

// ======================= wiring =======================
(function wireEditor() {
  $('#edBack').onclick = closeEditor;
  $('#edUndo').onclick = edDoUndo;
  $('#edRedo').onclick = edDoRedo;
  $('#edExport').onclick = edOpenExport;
  $('#edName').onchange = (e) => edDo(() => { ED.p.name = e.target.value.trim() || 'My edit'; });
  $('#edImport').onclick = edImportFiles;
  $('#edResume').onclick = edResume;
  $('#edResume2').onclick = edResume;
  $('#edAddTextBtn').onclick = edAddText;
  $('#edPlay').onclick = () => edPlay(!ED.playing);
  $('#edAspect').onchange = (e) => edDo(() => { ED.p.aspect = e.target.value; });
  $('#edFocus').onclick = () => { $('#editor').classList.toggle('edFocus'); setTimeout(edFitStage, 30); };
  $('#edSplit').onclick = edSplitSel;
  $('#edDel').onclick = edDelSel;
  $('#edDup').onclick = edDupSel;
  $('#edSnap').onclick = () => { ED.snap = !ED.snap; edUpdateButtons(); };
  $('#edZoomIn').onclick = () => edTLZoom(1.4);
  $('#edZoomOut').onclick = () => edTLZoom(1 / 1.4);
  $('#edZoomFit').onclick = edTLFit;
  const z = $('#edZoom');
  z.min = Math.log(4); z.max = Math.log(900); z.step = 0.01;
  z.oninput = () => edTLZoom(Math.exp(+z.value) / ED.pps);
  ED.p = edNewProject();
  edTLInit();
  edInitCanvas();
  new ResizeObserver(() => { edFitStage(); if (ED.open) edTLRender(); }).observe($('#edStage'));
  window.addEventListener('pagehide', edSaveNow);
})();
