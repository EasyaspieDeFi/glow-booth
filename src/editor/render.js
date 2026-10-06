// Compositor shared by the preview and the exporter: keyframes, filters, transitions, text.
// edRenderFrame(ctx, W, H, t, draw) paints one frame of the project; `draw(clip, srcTime)` supplies the
// media (preview elements or export elements) as { el, w, h } or null when a frame isn't ready.

const ED_TRANS = [
  { id: 'none', name: 'None', icon: '∅' },
  { id: 'fade', name: 'Crossfade', icon: '◐' },
  { id: 'black', name: 'Fade through black', icon: '■' },
  { id: 'white', name: 'Fade through white', icon: '□' },
  { id: 'slideL', name: 'Slide left', icon: '◀' },
  { id: 'slideR', name: 'Slide right', icon: '▶' },
  { id: 'wipe', name: 'Wipe', icon: '▌' },
  { id: 'zoom', name: 'Zoom', icon: '⊕' },
];
const ED_TEXT_ANIMS = [
  { id: 'none', name: 'None' }, { id: 'fade', name: 'Fade' }, { id: 'pop', name: 'Pop' },
  { id: 'slideup', name: 'Slide up' }, { id: 'typewriter', name: 'Typewriter' },
];
const ED_FONTS = ['Segoe UI', 'Arial', 'Impact', 'Georgia', 'Times New Roman', 'Courier New', 'Comic Sans MS',
  'Trebuchet MS', 'Verdana', 'Palatino Linotype', 'Brush Script MT', 'Bahnschrift'];

// ---------- shared GL filter ----------
const edGLC = document.createElement('canvas');
let edGLR = null;
function edGL() {
  if (edGLR === null) { try { edGLR = new BoothRenderer(edGLC); } catch { edGLR = false; } }
  return edGLR || null;
}

// ---------- frame size ----------
function edAspectRatio(p) {
  if (p.aspect && p.aspect !== 'native') { const [a, b] = p.aspect.split(':').map(Number); return a / b; }
  const first = edMainClips()[0];
  const m = first && ED.p.media[first.media];
  return m && m.w && m.h ? m.w / m.h : 16 / 9;
}
// Output size whose short edge is `short` (even numbers for the encoder).
function edCanvasSize(p, short) {
  const r = edAspectRatio(p);
  let W, H;
  if (r >= 1) { H = short; W = Math.round(short * r); } else { W = short; H = Math.round(short / r); }
  return { W: W - (W % 2), H: H - (H % 2) };
}

// ---------- what is on screen ----------
// Transition happening at time t on the main track, or null.
function edTransitionAt(t) {
  const m = edMainClips();
  for (let i = 1; i < m.length; i++) {
    const b = m[i];
    if (!b.transIn) continue;
    const d = b.transIn.dur, cut = b.start;
    if (t >= cut - d / 2 && t < cut + d / 2) return { a: m[i - 1], b, p: (t - (cut - d / 2)) / d, type: b.transIn.type };
  }
  return null;
}
function edMainClipAt(t) {
  const m = edMainClips();
  return m.find(c => t >= c.start && t < c.start + c.dur) || (m.length && t >= edDur() - 1e-6 ? m[m.length - 1] : null);
}
// Visible clips at t, bottom to top (main, overlays, text).
function edVisible(t) {
  const out = [];
  const main = edMain();
  if (!main.hidden) {
    const tr = edTransitionAt(t);
    if (tr) out.push(tr.a, tr.b);
    else { const c = edMainClipAt(t); if (c) out.push(c); }
  }
  for (const kind of ['overlay', 'text']) {
    for (const tr of [...ED.p.tracks].reverse()) {
      if (tr.kind !== kind || tr.hidden) continue;
      for (const c of ED.p.clips) if (c.track === tr.id && t >= c.start && t < c.start + c.dur) out.push(c);
    }
  }
  return out;
}
// Clips whose pictures are needed to paint time t.
const edNeeded = (t) => edVisible(t).filter(c => c.kind === 'video' || c.kind === 'image');

// ---------- drawing ----------
function edFade(c, t) {
  const lt = t - c.start;
  if (lt < 0 || lt > c.dur) return 1;
  let f = 1;
  if (c.vFadeIn > 0) f = Math.min(f, lt / c.vFadeIn);
  if (c.vFadeOut > 0) f = Math.min(f, (c.dur - lt) / c.vFadeOut);
  return edClamp(f, 0, 1);
}
const edFitScale = (c, W, H, iw, ih) => (c.fit === 'fit' ? Math.min(W / iw, H / ih) : Math.max(W / iw, H / ih));

function edDrawMedia(ctx, W, H, c, t, draw, o) {
  const d = draw(c, edSrcTime(c, t));
  if (!d || !d.w || !d.h) return false;
  const s = edVal(c, 's', t);
  let img = d.el;
  const fv = edFilterValues(c);
  const gl = fv && edGL();
  if (gl) {
    const maxW = Math.min(4096, Math.ceil(Math.max(W, H) * Math.max(1, s)));
    if (gl.render(d.el, { rot: 0, aspect: 'native', flip: false, filter: fv, maxW })) img = edGLC;
  }
  const sc = edFitScale(c, W, H, d.w, d.h) * s;
  const w = d.w * sc, h = d.h * sc;
  const x = edVal(c, 'x', t) * W, y = edVal(c, 'y', t) * H, r = edVal(c, 'r', t);
  const a = edClamp(edVal(c, 'o', t) * edFade(c, t) * o.alpha, 0, 1);
  if (a <= 0) return true;
  ctx.save();
  if (o.clipX != null) { ctx.beginPath(); ctx.rect(0, 0, W * o.clipX, H); ctx.clip(); }
  ctx.globalAlpha = a;
  ctx.translate(W / 2, H / 2);
  if (o.zoom !== 1) ctx.scale(o.zoom, o.zoom);
  ctx.translate(x + o.dx, y);
  ctx.rotate(r * Math.PI / 180);
  ctx.drawImage(img, -w / 2, -h / 2, w, h);
  ctx.restore();
  return true;
}

const edO = (over) => Object.assign({ alpha: 1, dx: 0, zoom: 1, clipX: null }, over);

function edDrawTransition(ctx, W, H, tr, t, draw) {
  const { a, b, p, type } = tr;
  const e = edEase(p);
  const A = (o) => edDrawMedia(ctx, W, H, a, t, draw, edO(o));
  const B = (o) => edDrawMedia(ctx, W, H, b, t, draw, edO(o));
  switch (type) {
    case 'black': case 'white':
      ctx.fillStyle = type === 'black' ? '#000' : '#fff';
      ctx.fillRect(0, 0, W, H);
      if (p < 0.5) A({ alpha: 1 - 2 * p }); else B({ alpha: 2 * p - 1 });
      break;
    case 'slideL': A({ dx: -e * W }); B({ dx: (1 - e) * W }); break;
    case 'slideR': A({ dx: e * W }); B({ dx: -(1 - e) * W }); break;
    case 'wipe': A(); B({ clipX: e }); break;
    case 'zoom': B({ zoom: 0.85 + 0.15 * e }); A({ zoom: 1 + 0.6 * e, alpha: 1 - e }); break;
    default: A(); B({ alpha: p });
  }
}

// ---------- text ----------
const edScratch = document.createElement('canvas').getContext('2d');
function edTextLayout(ctx, c, H) {
  const fs = Math.max(4, c.size * H);
  ctx.font = `${c.bold ? 700 : 400} ${fs}px "${c.font}", sans-serif`;
  const lines = (c.text || '').split('\n');
  const ws = lines.map(l => ctx.measureText(l || ' ').width);
  const pad = c.bg && c.bg.on ? fs * 0.3 : 0;
  const bw = Math.max(...ws), bh = lines.length * fs * 1.2;
  return { fs, lines, ws, lh: fs * 1.2, bw, bh, pad, w: bw + pad * 2 + fs * 0.1, h: bh + pad * 2 };
}
const edBack = (u) => { const k = 1.70158; u -= 1; return 1 + (k + 1) * u * u * u + k * u * u; };

function edDrawText(ctx, W, H, c, t) {
  const lt = t - c.start;
  let aa = 1, ay = 0, as = 1, frac = 1;
  const apply = (type, u) => {
    u = edClamp(u, 0, 1);
    if (type === 'fade') aa *= u;
    else if (type === 'pop') { as *= Math.max(0.01, edBack(u)); aa *= Math.min(1, u * 2.5); }
    else if (type === 'slideup') { ay += (1 - edEase(u)) * 0.06 * H; aa *= u; }
    else if (type === 'typewriter') frac = Math.min(frac, u);
  };
  if (c.animIn && c.animIn.type !== 'none' && c.animIn.dur > 0 && lt < c.animIn.dur) apply(c.animIn.type, lt / c.animIn.dur);
  if (c.animOut && c.animOut.type !== 'none' && c.animOut.dur > 0 && c.dur - lt < c.animOut.dur) apply(c.animOut.type, (c.dur - lt) / c.animOut.dur);
  const alpha = edClamp(edVal(c, 'o', t) * aa, 0, 1);
  if (alpha <= 0 || !c.text) return;
  const L = edTextLayout(ctx, c, H);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(W / 2 + edVal(c, 'x', t) * W, H / 2 + edVal(c, 'y', t) * H + ay);
  ctx.rotate(edVal(c, 'r', t) * Math.PI / 180);
  const s = edVal(c, 's', t) * as;
  ctx.scale(s, s);
  if (c.bg && c.bg.on) {
    ctx.save();
    ctx.globalAlpha = alpha * c.bg.a;
    ctx.fillStyle = c.bg.color;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(-L.bw / 2 - L.pad, -L.bh / 2 - L.pad, L.bw + L.pad * 2, L.bh + L.pad * 2, L.fs * 0.25);
    else ctx.rect(-L.bw / 2 - L.pad, -L.bh / 2 - L.pad, L.bw + L.pad * 2, L.bh + L.pad * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  if (c.shadow && c.shadow.on) { ctx.shadowColor = c.shadow.color; ctx.shadowBlur = L.fs * 0.15; ctx.shadowOffsetY = L.fs * 0.05; }
  const total = L.lines.reduce((n, l) => n + l.length, 0);
  let left = frac >= 1 ? Infinity : Math.floor(total * frac);
  L.lines.forEach((ln, k) => {
    const txt = left === Infinity ? ln : ln.slice(0, Math.max(0, left));
    if (left !== Infinity) left -= ln.length;
    if (!txt) return;
    const x = c.align === 'left' ? -L.bw / 2 : c.align === 'right' ? L.bw / 2 - L.ws[k] : -L.ws[k] / 2;
    const y = -L.bh / 2 + L.lh * (k + 0.5);
    if (c.outline && c.outline.on) {
      ctx.lineWidth = L.fs * c.outline.w * 2;
      ctx.strokeStyle = c.outline.color;
      ctx.strokeText(txt, x, y);
    }
    ctx.fillStyle = c.color;
    ctx.fillText(txt, x, y);
  });
  ctx.restore();
}

// ---------- the frame ----------
function edRenderFrame(ctx, W, H, t, draw) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  const main = edMain();
  if (!main.hidden) {
    const tr = edTransitionAt(t);
    if (tr) edDrawTransition(ctx, W, H, tr, t, draw);
    else { const c = edMainClipAt(t); if (c) edDrawMedia(ctx, W, H, c, t, draw, edO()); }
  }
  for (const kind of ['overlay', 'text']) {
    for (const tr of [...ED.p.tracks].reverse()) {
      if (tr.kind !== kind || tr.hidden) continue;
      for (const c of ED.p.clips) {
        if (c.track !== tr.id || t < c.start || t >= c.start + c.dur) continue;
        if (kind === 'text') edDrawText(ctx, W, H, c, t);
        else edDrawMedia(ctx, W, H, c, t, draw, edO());
      }
    }
  }
}

// ---------- on-canvas selection ----------
// Box of a clip on a W x H frame: centre, size and rotation in frame pixels.
function edClipBox(c, t, W, H) {
  const x = edVal(c, 'x', t) * W, y = edVal(c, 'y', t) * H, r = edVal(c, 'r', t), s = edVal(c, 's', t);
  let w, h;
  if (c.kind === 'text') { const L = edTextLayout(edScratch, c, H); w = L.w * s; h = L.h * s; }
  else {
    const m = ED.p.media[c.media];
    const iw = (m && m.w) || W, ih = (m && m.h) || H;
    const sc = edFitScale(c, W, H, iw, ih) * s;
    w = iw * sc; h = ih * sc;
  }
  return { cx: W / 2 + x, cy: H / 2 + y, w, h, rot: r };
}
// Topmost visible clip under the point (frame pixels).
function edHitTest(px, py, t, W, H) {
  const list = edVisible(t).reverse();
  for (const c of list) {
    const b = edClipBox(c, t, W, H);
    const a = -b.rot * Math.PI / 180;
    const dx = px - b.cx, dy = py - b.cy;
    const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
    if (Math.abs(lx) <= b.w / 2 && Math.abs(ly) <= b.h / 2) return c;
  }
  return null;
}
