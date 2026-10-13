// Editor model: project data, ids, undo history and timeline math. No DOM in here.
//
// project = { v, name, aspect, media: {id: {...}}, bin: [mediaId], tracks: [{id, kind, muted, hidden}], clips: [] }
//   tracks are stored top -> bottom. kinds: 'text' | 'overlay' | 'main' | 'audio' (exactly one 'main').
//   Audio tracks also carry vol (0..2), solo and an optional role ('music' | 'voice') that only names them.
//   project.id keys the folder of voiceover takes; project.duck = { on, level } lowers music under voice clips.
// clip    = { id, track, kind: 'video'|'image'|'audio'|'text'|'sticker'|'shape'|'color', media, angles?, angle?, start, dur, srcIn, speed,
//             tf: {x, y, s, r, o}, kf: {x: [{t, v}]...}, ease, fit, vol, fadeIn, fadeOut, vFadeIn, vFadeOut,
//             filter: {preset, adj}, transIn: {type, dur}, text props ...,
//             blend?: 'multiply'|'screen'|'overlay', animIn/animOut?: {type, dur}, voice? (audio take recorded in the editor) }
//   sticker = { emoji, size }  shape = { shape, w, h, radius, fill: {on, color}, stroke: {on, color, w} }
//   blur    = { mode, bshape, str, feather, whole, w, h }  (blurs / pixelates / blacks out the frame beneath it)
//   color   = { c1, c2, grad, ang, w, h }   (w/h of shapes are fractions of the frame height, of colour layers of W / H)
//   start/dur are timeline seconds. kf times are seconds from the clip start. x/y are fractions of the frame
//   (offset from centre), s is a scale multiplier, r is degrees, o is opacity 0..1.

const ED = {
  p: null,            // the project
  sel: [],            // selected clip ids
  selJ: null,         // selected junction = id of the main clip that starts after it
  t: 0, playing: false,
  pps: 80,            // timeline zoom, pixels per second
  snap: true,
  clip: null,         // clipboard
  hist: [], hi: -1,
  open: false, exporting: false,
};
const ED_ANGLE_COLORS = ['#ff6fa8', '#6fb6ff', '#ffc36f', '#7be38f', '#c38fff', '#ff8f6f'];
const ED_MIN = 0.1;          // shortest clip, seconds
const ED_PHOTO = 3;          // default photo length
const ED_PROPS = ['x', 'y', 's', 'r', 'o'];
const ED_STORE = 'glowbooth.editor.lastProject';
let edSeq = 0;
const edId = () => 'e' + Date.now().toString(36) + (++edSeq).toString(36) + Math.random().toString(36).slice(2, 4);
const edClamp = (v, a, b) => Math.max(a, Math.min(b, v));

function edNewProject(name) {
  return { v: 1, id: edId(), name: name || 'My edit', aspect: 'native', media: {}, bin: [], duck: { on: false, level: 0.3 },
    tracks: [{ id: 'main', kind: 'main', muted: false, hidden: false }], clips: [] };
}

// ---------- lookups ----------
const edClipById = (id) => ED.p.clips.find(c => c.id === id);
const edTrackById = (id) => ED.p.tracks.find(t => t.id === id);
const edMediaOf = (c) => ED.p.media[c.media];
const edTrackOf = (c) => edTrackById(c.track);
const edSelClips = () => ED.sel.map(edClipById).filter(Boolean);
function edTrackClips(trackId) { return ED.p.clips.filter(c => c.track === trackId).sort((a, b) => a.start - b.start); }
const edMain = () => ED.p.tracks.find(t => t.kind === 'main');
const edMainClips = () => edTrackClips(edMain().id);
const edEnd = (c) => c.start + c.dur;
function edDur() { let d = 0; for (const c of ED.p.clips) d = Math.max(d, c.start + c.dur); return d; }
const edHasMulti = (c) => !!(c.angles && c.angles.length > 1);
const edSrcTime = (c, t) => c.srcIn + (t - c.start) * c.speed;
const edIsMainClip = (c) => edTrackOf(c)?.kind === 'main';

// Which track kinds may hold which clip kinds.
const ED_LAYER_KINDS = ['sticker', 'shape', 'color', 'blur'];   // drawn by the compositor, no media file behind them
const edIsLayer = (c) => ED_LAYER_KINDS.includes(c.kind);
const edHasPicture = (c) => c.kind === 'video' || c.kind === 'image';
function edKindOK(trackKind, clip) {
  if (clip.kind === 'text') return trackKind === 'text';
  if (clip.kind === 'audio') return trackKind === 'audio';
  if (edIsLayer(clip)) return trackKind === 'overlay';
  return trackKind === 'main' || trackKind === 'overlay';
}
function edTrackLabel(tr) {
  const same = ED.p.tracks.filter(t => t.kind === tr.kind && t.role === tr.role);
  const n = same.indexOf(tr) + 1;
  const base = tr.role === 'voice' ? 'Voice' : tr.role === 'music' ? 'Music' : { main: 'Main', overlay: 'Overlay', text: 'Text', audio: 'Audio' }[tr.kind];
  return tr.kind === 'main' ? base : same.length > 1 ? `${base} ${n}` : base;
}

// ---------- clip factories ----------
function edDefaultTf() { return { x: 0, y: 0, s: 1, r: 0, o: 1 }; }

function edMakeClip(kind, props) {
  return Object.assign({
    id: edId(), track: null, kind, media: null, start: 0, dur: ED_PHOTO, srcIn: 0, speed: 1,
    tf: edDefaultTf(), kf: {}, ease: true, fit: 'fill', vol: 1, fadeIn: 0, fadeOut: 0, vFadeIn: 0, vFadeOut: 0,
    filter: { preset: 0, adj: {} },
  }, props);
}
function edMakeText(text, start) {
  return edMakeClip('text', {
    text: text || 'Your text', start, dur: 3, font: 'Segoe UI', size: 0.07, color: '#ffffff', bold: true,
    align: 'center', outline: { on: true, color: '#000000', w: 0.08 }, shadow: { on: false, color: '#000000' },
    bg: { on: false, color: '#000000', a: 0.6 }, animIn: { type: 'fade', dur: 0.4 }, animOut: { type: 'none', dur: 0.4 },
    tf: { x: 0, y: 0.3, s: 1, r: 0, o: 1 },
  });
}
const ED_EMOJI_FONT = '"Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif';
function edMakeSticker(emoji, start) {
  return edMakeClip('sticker', { emoji, start, dur: ED_PHOTO, size: 0.25, animIn: { type: 'pop', dur: 0.4 }, animOut: { type: 'none', dur: 0.4 } });
}
// shape: 'rect' | 'round' | 'circle' | 'line' | 'arrow'
function edMakeShape(shape, start) {
  const thin = shape === 'line' || shape === 'arrow';
  const sz = shape === 'circle' ? [0.3, 0.3] : thin ? [0.6, 0.1] : [0.5, 0.3];
  return edMakeClip('shape', {
    shape, start, dur: ED_PHOTO, w: sz[0], h: sz[1], radius: 0.25,
    fill: { on: !thin, color: '#ff4d8d' }, stroke: { on: thin, color: '#ffffff', w: thin ? 0.014 : 0.01 },
    animIn: { type: 'fade', dur: 0.3 }, animOut: { type: 'none', dur: 0.3 },
  });
}
function edMakeColor(grad, start) {
  return edMakeClip('color', { start, dur: ED_PHOTO, grad: !!grad, c1: '#ff6fa8', c2: '#6fb6ff', ang: 90, w: 1, h: 1,
    animIn: { type: 'none', dur: 0.4 }, animOut: { type: 'none', dur: 0.4 } });
}
// Blur / censor region: mode 'blur' | 'mosaic' | 'black', bshape 'rect' | 'ellipse', str 0..1, feather 0..1,
// w/h fractions of the frame height, whole = covers the full frame.
function edMakeBlur(start) {
  return edMakeClip('blur', { start, dur: ED_PHOTO, mode: 'blur', bshape: 'rect', str: 0.5, feather: 0.15, whole: false, w: 0.3, h: 0.3,
    animIn: { type: 'none', dur: 0.3 }, animOut: { type: 'none', dur: 0.3 } });
}
const ED_BLENDS = [['normal', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay']];
const edBlendOp = (c) => ({ multiply: 'multiply', screen: 'screen', overlay: 'overlay' }[c.blend] || 'source-over');

// A clip for a media item. Multi-angle recordings pass angles = [mediaIds].
function edMakeMediaClip(m, angles) {
  if (m.kind === 'audio') return edMakeClip('audio', { media: m.id, dur: m.duration || 5 });
  if (m.kind === 'image') return edMakeClip('image', { media: m.id, dur: ED_PHOTO });
  const c = edMakeClip('video', { media: m.id, dur: m.duration || 3 });
  if (angles && angles.length > 1) {
    c.angles = angles.slice(); c.angle = Math.max(0, angles.indexOf(m.id));
    c.dur = Math.min(...angles.map(id => ED.p.media[id].duration || c.dur));
  }
  return c;
}

// ---------- keyframes ----------
const edEase = (u) => u * u * (3 - 2 * u);
function edVal(c, prop, t) {
  const k = c.kf && c.kf[prop];
  if (!k || !k.length) return c.tf[prop];
  const lt = t - c.start;
  if (lt <= k[0].t) return k[0].v;
  const last = k[k.length - 1];
  if (lt >= last.t) return last.v;
  for (let i = 1; i < k.length; i++) {
    if (lt <= k[i].t) {
      const a = k[i - 1], b = k[i];
      let u = (lt - a.t) / Math.max(1e-6, b.t - a.t);
      if (c.ease) u = edEase(u);
      return a.v + (b.v - a.v) * u;
    }
  }
  return last.v;
}
const edHasKf = (c, prop) => !!(c.kf && c.kf[prop] && c.kf[prop].length);
function edKfAt(c, prop, t) {
  const k = c.kf && c.kf[prop];
  if (!k) return -1;
  const lt = t - c.start;
  return k.findIndex(f => Math.abs(f.t - lt) < 1 / 60);
}
function edToggleKf(c, prop, t) {
  c.kf = c.kf || {};
  const k = c.kf[prop] = c.kf[prop] || [];
  const i = edKfAt(c, prop, t);
  if (i >= 0) {
    const [gone] = k.splice(i, 1);
    if (!k.length) { delete c.kf[prop]; c.tf[prop] = gone.v; }
    return;
  }
  const v = edVal(c, prop, t);
  k.push({ t: edClamp(t - c.start, 0, c.dur), v });
  k.sort((a, b) => a.t - b.t);
}
// Sets a property; with keyframes it writes (or updates) the one at the playhead.
function edSetProp(c, prop, v, t) {
  if (!edHasKf(c, prop)) { c.tf[prop] = v; return; }
  const i = edKfAt(c, prop, t);
  if (i >= 0) c.kf[prop][i].v = v;
  else {
    c.kf[prop].push({ t: edClamp(t - c.start, 0, c.dur), v });
    c.kf[prop].sort((a, b) => a.t - b.t);
  }
}
function edKfTimes(c) {
  const s = new Set();
  for (const p of ED_PROPS) for (const f of (c.kf[p] || [])) s.add(Math.round(f.t * 1000) / 1000);
  return [...s].sort((a, b) => a - b);
}

// Look values for the GL renderer, or null when the clip has no filter at all.
function edFilterValues(c) {
  const f = c.filter;
  if (!f || !edHasPicture(c)) return null;
  const adj = f.adj || {};
  if (!f.preset && !Object.keys(adj).length) return null;
  const v = presetValues(PRESETS[f.preset] || PRESETS[0]);
  for (const k of Object.keys(adj)) v[k] = adj[k];
  return v;
}

// ---------- tracks and placement ----------
function edNewTrack(kind, nearId, where) {
  const a = ED.p.tracks;
  const tr = { id: edId(), kind, muted: false, hidden: false };
  let i;
  if (nearId) i = a.findIndex(t => t.id === nearId) + (where === 'below' ? 1 : 0);
  else if (kind === 'text') i = 0;
  else if (kind === 'overlay') i = Math.max(0, a.findIndex(t => t.kind !== 'text'));
  else i = a.length;
  a.splice(Math.max(0, i), 0, tr);
  return tr;
}
function edTrackFree(trackId, start, dur, ignore) {
  const e = start + dur;
  return !ED.p.clips.some(c => c.track === trackId && !(ignore && ignore.includes(c.id)) && c.start < e - 1e-6 && c.start + c.dur > start + 1e-6);
}
// Puts a clip on a track at `start`, finding or creating a free track of the right kind when needed.
// trackId may be null (pick/create a default track).
function edPlace(c, trackId, start, ignore) {
  c.start = Math.max(0, start);
  let tr = trackId ? edTrackById(trackId) : null;
  if (tr && !edKindOK(tr.kind, c)) tr = null;
  const ign = (ignore || []).concat(c.id);
  if (!tr) {
    const kind = c.kind === 'text' ? 'text' : c.kind === 'audio' ? 'audio' : 'overlay';
    tr = ED.p.tracks.find(t => t.kind === kind && edTrackFree(t.id, c.start, c.dur, ign)) || edNewTrack(kind);
  } else if (tr.kind !== 'main' && !edTrackFree(tr.id, c.start, c.dur, ign)) {
    const alt = ED.p.tracks.find(t => t.kind === tr.kind && t.id !== tr.id && edTrackFree(t.id, c.start, c.dur, ign));
    tr = alt || edNewTrack(tr.kind, tr.id, tr.kind === 'audio' ? 'below' : 'above');
  }
  c.track = tr.id;
}

// Puts an audio clip on a free track of the given role ('music' | 'voice'), creating one at the bottom when needed.
function edPlaceAudio(c, role, start) {
  c.start = Math.max(0, start);
  let tr = ED.p.tracks.find(t => t.kind === 'audio' && t.role === role && edTrackFree(t.id, c.start, c.dur, [c.id]));
  if (!tr) { tr = edNewTrack('audio'); tr.role = role; }
  c.track = tr.id;
}
// Layer order: swaps a track with its neighbour of the same kind (up = earlier in the list = drawn later = on top).
function edMoveTrack(trackId, dir) {
  const a = ED.p.tracks;
  const i = a.findIndex(t => t.id === trackId);
  if (!edCanMoveTrack(trackId, dir)) return false;
  [a[i], a[i + dir]] = [a[i + dir], a[i]];
  return true;
}
function edCanMoveTrack(trackId, dir) {
  const a = ED.p.tracks, i = a.findIndex(t => t.id === trackId), j = i + dir;
  return i >= 0 && j >= 0 && j < a.length && a[j].kind === a[i].kind;
}
// Trims a music clip to end with the picture, or (loop) repeats it until the picture is covered.
function edFitMusic(c, loop) {
  const V = Math.max(0, ...ED.p.clips.filter(x => x.kind !== 'audio').map(edEnd)) || edDur();
  if (V <= c.start + ED_MIN) return false;
  const len = edMaxLen(c);
  if (len >= V - c.start - 1e-3) { c.dur = V - c.start; c.fadeOut = Math.min(2, c.dur / 2); return true; }
  if (!loop) return false;
  const keepFade = c.fadeOut;
  c.fadeOut = 0; c.dur = len;
  let pos = c.start + len, last = c;
  while (pos < V - ED_MIN) {
    const d = JSON.parse(JSON.stringify(c));
    d.id = edId(); d.fadeIn = 0; d.dur = Math.min(len, V - pos);
    ED.p.clips.push(d);
    edPlace(d, c.track, pos);
    pos = d.start + d.dur; last = d;
  }
  last.fadeOut = keepFade || Math.min(2, last.dur / 2);
  return true;
}

// Packs the main track edge to edge, drops empty tracks, tidies transitions.
function edNormalize() {
  const p = ED.p;
  const mainId = edMain().id;
  const main = p.clips.filter(c => c.track === mainId).sort((a, b) => (a.start + a.dur / 2) - (b.start + b.dur / 2));
  let acc = 0;
  main.forEach((c, i) => {
    c.start = acc; acc += c.dur;
    if (i === 0) delete c.transIn;
    else if (c.transIn) {
      c.transIn.dur = Math.min(c.transIn.dur, main[i - 1].dur, c.dur);
      if (c.transIn.type === 'none') delete c.transIn;
    }
  });
  for (const c of p.clips) { if (c.track !== mainId) delete c.transIn; if (c.start < 0) c.start = 0; }
  const used = new Set(p.clips.map(c => c.track));
  p.tracks = p.tracks.filter(t => t.kind === 'main' || used.has(t.id));
  ED.sel = ED.sel.filter(id => edClipById(id));
  if (ED.selJ) { const j = edClipById(ED.selJ); if (!j || edMainClips().indexOf(j) < 1) ED.selJ = null; }
  // Keep clip order stable in the array: by track order then start.
  p.clips.sort((a, b) => a.start - b.start);
}

// ---------- editing operations (callers wrap these in edDo to normalize + commit) ----------
function edSplit(c, t) {
  const lt = t - c.start;
  if (lt < ED_MIN || c.dur - lt < ED_MIN) return null;
  const b = JSON.parse(JSON.stringify(c));
  b.id = edId();
  for (const p of ED_PROPS) {
    const k = c.kf && c.kf[p];
    if (!k || !k.length) continue;
    const v = edVal(c, p, t);
    c.kf[p] = k.filter(f => f.t < lt - 1e-4).concat([{ t: lt, v }]);
    b.kf[p] = [{ t: 0, v }].concat(k.filter(f => f.t > lt + 1e-4).map(f => ({ t: f.t - lt, v: f.v })));
  }
  c.dur = lt;
  b.start = c.start + lt; b.dur = b.dur - lt;
  b.srcIn = c.srcIn + lt * c.speed;
  c.fadeOut = 0; c.vFadeOut = 0; b.fadeIn = 0; b.vFadeIn = 0;
  if (c.animOut) c.animOut = { type: 'none', dur: c.animOut.dur };
  if (b.animIn) b.animIn = { type: 'none', dur: b.animIn.dur };
  delete b.transIn;
  ED.p.clips.push(b);
  return b;
}
function edDelete(ids) {
  ED.p.clips = ED.p.clips.filter(c => !ids.includes(c.id));
  ED.sel = []; ED.selJ = null;
}
function edDuplicate(ids) {
  const out = [];
  for (const id of ids) {
    const c = edClipById(id);
    if (!c) continue;
    const d = JSON.parse(JSON.stringify(c));
    d.id = edId(); delete d.transIn;
    ED.p.clips.push(d);
    if (edIsMainClip(c)) d.start = c.start + 1e-3; // sorts straight after the original
    else edPlace(d, c.track, edEnd(c));
    out.push(d.id);
  }
  return out;
}
function edCopy(ids) {
  const cs = ids.map(edClipById).filter(Boolean);
  if (!cs.length) return;
  const t0 = Math.min(...cs.map(c => c.start));
  ED.clip = cs.map(c => ({ c: JSON.parse(JSON.stringify(c)), off: c.start - t0 }));
}
function edPaste(t) {
  if (!ED.clip || !ED.clip.length) return [];
  const out = [];
  for (const { c, off } of ED.clip) {
    const d = JSON.parse(JSON.stringify(c));
    d.id = edId(); delete d.transIn;
    ED.p.clips.push(d);
    const tr = edTrackById(d.track);
    if (tr && tr.kind === 'main') { d.start = Math.max(0, t + off - d.dur / 2); }
    else edPlace(d, tr ? tr.id : null, t + off);
    if (!d.track) edPlace(d, null, t + off);
    out.push(d.id);
  }
  return out;
}

// Speed change keeps the source range, so the clip gets shorter or longer on the timeline.
function edSetSpeed(c, sp) {
  sp = edClamp(sp, 0.1, 4);
  const span = c.dur * c.speed;
  const nd = Math.max(ED_MIN, span / sp);
  const ratio = nd / c.dur;
  for (const p of ED_PROPS) for (const f of (c.kf[p] || [])) f.t *= ratio;
  c.fadeIn = Math.min(c.fadeIn, nd); c.fadeOut = Math.min(c.fadeOut, nd);
  c.speed = sp; c.dur = nd;
}

// Longest a clip's right edge can reach (timeline seconds of clip length), given its media.
function edMaxLen(c) {
  if (c.kind !== 'video' && c.kind !== 'audio') return 1e6;
  const m = edMediaOf(c);
  const md = (m && m.duration) || 1e6;
  const lim = c.angles ? Math.min(...c.angles.map(id => ED.p.media[id].duration || md)) : md;
  return Math.max(ED_MIN, (lim - c.srcIn) / c.speed);
}

// Live multi-camera cut: from time t on, show angle k (splits the clip and merges equal neighbours).
function edCutAngle(t, k) {
  const main = edMainClips();
  let c = main.find(x => t >= x.start && t < edEnd(x) && edHasMulti(x));
  if (!c || k >= c.angles.length || c.angle === k) return null;
  let target = c;
  // Only the piece from t onwards changes (near the very start the whole clip switches).
  if (t - c.start >= ED_MIN) { target = edSplit(c, t); if (!target) return null; }
  target.angle = k; target.media = target.angles[k];
  edNormalize();
  edMergeAngles();
  return target;
}
// Joins neighbouring multi-angle pieces that show the same angle and are continuous in source time.
function edMergeAngles() {
  let again = true;
  while (again) {
    again = false;
    const m = edMainClips();
    for (let i = 0; i + 1 < m.length; i++) {
      const a = m[i], b = m[i + 1];
      if (edHasMulti(a) && edHasMulti(b) && a.angles.join() === b.angles.join() && a.angle === b.angle
        && a.speed === b.speed && Math.abs((a.srcIn + a.dur * a.speed) - b.srcIn) < 0.05 && !b.transIn) {
        a.dur += b.dur;
        ED.p.clips = ED.p.clips.filter(c => c !== b);
        ED.sel = ED.sel.map(id => id === b.id ? a.id : id);
        edNormalize();
        again = true; break;
      }
    }
  }
}

// ---------- snapping ----------
function edSnapPoints(ignore) {
  const pts = [0, ED.t];
  for (const c of ED.p.clips) if (!(ignore && ignore.includes(c.id))) pts.push(c.start, c.start + c.dur);
  return pts;
}
// Nearest snap for any of the moving edges (timeline seconds). Returns { d, at } or null.
function edSnapDelta(edges, ignore) {
  if (!ED.snap) return null;
  const th = 8 / ED.pps;
  let best = null;
  const pts = edSnapPoints(ignore);
  for (const e of edges) for (const p of pts) {
    const d = p - e;
    if (Math.abs(d) <= th && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: p };
  }
  return best;
}

// ---------- history + autosave ----------
function edCommit() {
  const s = JSON.stringify(ED.p);
  if (ED.hist[ED.hi] === s) return;
  ED.hist.length = ED.hi + 1;
  ED.hist.push(s);
  if (ED.hist.length > 120) ED.hist.shift();
  ED.hi = ED.hist.length - 1;
  edAutosave();
}
function edRestore(i) {
  if (i < 0 || i >= ED.hist.length) return false;
  ED.hi = i;
  ED.p = JSON.parse(ED.hist[i]);
  ED.sel = ED.sel.filter(id => edClipById(id));
  if (ED.selJ && !edClipById(ED.selJ)) ED.selJ = null;
  edAutosave();
  return true;
}
const edUndo = () => edRestore(ED.hi - 1);
const edRedo = () => edRestore(ED.hi + 1);
function edResetHistory() { ED.hist = [JSON.stringify(ED.p)]; ED.hi = 0; }

let edSaveT = 0;
function edAutosave() {
  clearTimeout(edSaveT);
  edSaveT = setTimeout(edSaveNow, 700);
}
function edSaveNow() {
  clearTimeout(edSaveT);
  try {
    if (ED.p && ED.p.clips.length) localStorage.setItem(ED_STORE, JSON.stringify(ED.p));
  } catch { /* storage full or blocked: autosave is a convenience only */ }
}
function edLastProject() {
  try {
    const s = localStorage.getItem(ED_STORE);
    const p = s && JSON.parse(s);
    return p && p.clips && p.clips.length ? p : null;
  } catch { return null; }
}

// ---------- audio mixing: per-track volume / mute / solo, and ducking music under voice ----------
const ED_DUCK_RAMP = 0.2;   // seconds the music takes to dip and to come back
const edAnySolo = () => ED.p.tracks.some(t => t.solo);
// What a track lets through: 0 when muted or another track is soloed, else its volume.
function edTrackGain(tr) {
  if (!tr || tr.muted) return 0;
  if (edAnySolo() && !tr.solo) return 0;
  return tr.vol == null ? 1 : tr.vol;
}
// Timeline spans where a voiceover is audible (only when ducking is on).
function edVoiceSpans() {
  const out = [];
  if (!ED.p.duck || !ED.p.duck.on) return out;
  for (const c of ED.p.clips) {
    if (c.kind !== 'audio' || !c.voice || c.vol <= 0) continue;
    if (edTrackGain(edTrackOf(c)) <= 0) continue;
    out.push([c.start, c.start + c.dur]);
  }
  return out;
}
// Gain applied to a music clip at time t (1 = untouched). The exporter builds the same curve in ffmpeg.
function edDuckFactor(c, t, spans) {
  if (c.kind !== 'audio' || c.voice || !spans.length) return 1;
  const R = ED_DUCK_RAMP, L = ED.p.duck.level;
  let g = 1;
  for (const [a, b] of spans) g = Math.min(g, 1 - (1 - L) * edClamp(Math.min((t - (a - R)) / R, (b + R - t) / R), 0, 1));
  return g;
}

// ---------- audio plan for the exporter ----------
function edAudioPlan() {
  const plan = [];
  const spans = edVoiceSpans();
  for (const c of ED.p.clips) {
    if (c.kind !== 'video' && c.kind !== 'audio') continue;
    const tr = edTrackOf(c);
    const tg = edTrackGain(tr);
    if (!tr || tg <= 0 || c.vol <= 0) continue;
    const m = edMediaOf(c);
    if (!m || m.hasAudio === false) continue;
    const item = { path: m.path, srcIn: c.srcIn, srcOut: c.srcIn + c.dur * c.speed, speed: c.speed, volume: c.vol * tg,
      fadeIn: c.fadeIn || 0, fadeOut: c.fadeOut || 0, start: c.start };
    if (c.kind === 'audio' && !c.voice && spans.length) item.duck = { level: ED.p.duck.level, ramp: ED_DUCK_RAMP, spans };
    plan.push(item);
  }
  return plan;
}

// ---------- names ----------
const edBaseName = (name) => name.replace(/ \(Cam \d+\)(?=\.\w+$)/, '');
const edCamNo = (name) => { const m = name.match(/\(Cam (\d+)\)\.\w+$/); return m ? +m[1] : 1; };
const edStem = (name) => name.replace(/\.\w+$/, '');
function edFmt(t, frames) {
  t = Math.max(0, t);
  const m = Math.floor(t / 60), s = t % 60;
  return frames ? `${m}:${String(Math.floor(s)).padStart(2, '0')}.${String(Math.floor((s % 1) * 30)).padStart(2, '0')}`
    : `${m}:${s.toFixed(1).padStart(4, '0')}`;
}
function edFmtShort(t) { return t < 10 ? t.toFixed(1) + 's' : t < 60 ? Math.round(t) + 's' : edFmt(t).replace(/\.\d$/, ''); }
