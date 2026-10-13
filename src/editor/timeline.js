// Timeline UI: ruler, track lanes, clips, drag / trim / scrub, zoom, snapping line, drop from the bin.
// Everything is rebuilt from the project by edTLRender(); live drags only touch the dragged elements.

const ED_HEAD_W = 124;
const ED_ROW_H = { main: 62, overlay: 48, text: 32, audio: 58, ghost: 22 };
const EDTL = { drag: null, thumbs: new Map(), waves: new Map() };

const edTLScroll = () => $('#edTLScroll');
const edTLWidth = () => ED_HEAD_W + Math.max(Math.max(edDur(), ED.rec ? ED.t : 0) * ED.pps + 420, edTLScroll().clientWidth);
// Timeline seconds under a mouse event.
function edTLTime(ev) {
  const r = $('#edRulerBody').getBoundingClientRect();
  return Math.max(0, (ev.clientX - r.left) / ED.pps);
}

// ---------- thumbnails and waveforms ----------
// Filmstrip frames for a video media, made one at a time in the background.
function edThumbsFor(m) {
  let th = EDTL.thumbs.get(m.id);
  if (th) return th;
  th = { frames: [], done: false };
  EDTL.thumbs.set(m.id, th);
  if (m.kind === 'image') { th.frames = [{ t: 0, url: m.url }]; th.done = true; return th; }
  if (m.kind !== 'video') return th;
  (async () => {
    const v = document.createElement('video');
    v.muted = true; v.preload = 'auto'; v.src = m.url;
    try {
      await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = rej; setTimeout(rej, 8000); });
      const dur = m.duration || v.duration || 1;
      const n = edClamp(Math.ceil(dur / 1.2), 4, 36);
      const h = 64, w = Math.max(16, Math.round(h * (v.videoWidth / v.videoHeight || 1.78)));
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      const cx = cv.getContext('2d');
      for (let i = 0; i < n; i++) {
        const t = Math.min(dur - 0.05, (i + 0.5) * dur / n);
        await new Promise((res) => { v.onseeked = res; v.currentTime = t; setTimeout(res, 2000); });
        cx.drawImage(v, 0, 0, w, h);
        const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.7));
        if (!blob) break;
        th.frames.push({ t, url: URL.createObjectURL(blob), w });
        if (i % 4 === 3 || i === n - 1) edTLPaintMedia(m.id);
      }
    } catch { /* tainted canvas or unreadable: clips just show a plain colour */ }
    th.done = true;
    v.removeAttribute('src'); v.load();
    edTLPaintMedia(m.id);
  })();
  return th;
}
// Peaks for an audio media (cached). Falls back to decoding in the page when the encoder helper is missing.
function edWaveFor(m) {
  let w = EDTL.waves.get(m.id);
  if (w) return w;
  w = { peaks: null };
  EDTL.waves.set(m.id, w);
  (async () => {
    let peaks = [];
    try { if (window.booth.editorWaveform) peaks = Array.from(await window.booth.editorWaveform(m.path, 800) || []); } catch { /* fall through */ }
    if (!peaks.length) {
      try {
        const r = await fetch(m.url);
        const buf = await r.arrayBuffer();
        if (buf.byteLength < 120e6) {
          const ac = new OfflineAudioContext(1, 44100, 44100);
          const data = (await ac.decodeAudioData(buf)).getChannelData(0);
          peaks = new Array(800).fill(0);
          const per = data.length / 800;
          for (let i = 0; i < data.length; i += 8) { const b = Math.min(799, Math.floor(i / per)); peaks[b] = Math.max(peaks[b], Math.abs(data[i])); }
          const mx = Math.max(0.05, ...peaks);
          peaks = peaks.map(p => p / mx);
        }
      } catch { /* no audio track */ }
    }
    w.peaks = peaks;
    edTLPaintMedia(m.id);
  })();
  return w;
}
function edTLPaintMedia(mediaId) {
  for (const el of $$('#edTLInner .edClip')) {
    const c = edClipById(el.dataset.id);
    if (c && (c.media === mediaId || (c.angles && c.angles.includes(mediaId)))) edPaintClip(el, c);
  }
}

function edPaintClip(el, c) {
  const m = edMediaOf(c);
  const body = el.querySelector('.edBody');
  if (!body || !m) return;
  const w = Math.max(2, c.dur * ED.pps);
  if (c.kind === 'video' || c.kind === 'image') {
    const th = edThumbsFor(m);
    if (!th.frames.length) { body.style.backgroundImage = ''; return; }
    const h = ED_ROW_H[edTrackOf(c)?.kind || 'main'] - 8;
    let tw = Math.max(32, th.frames[0].w ? Math.round(h * th.frames[0].w / 64) : 64);
    if (c.kind === 'image') tw = Math.round(h * ((m.w || 4) / (m.h || 3)));
    const n = Math.min(160, Math.ceil(w / tw));
    if (n === 160) tw = Math.ceil(w / 160);
    const urls = [], pos = [];
    for (let i = 0; i < n; i++) {
      // The source time at the middle of this tile picks the nearest filmstrip frame.
      const st = c.srcIn + ((i + 0.5) * tw / ED.pps) * c.speed;
      let best = th.frames[0];
      for (const f of th.frames) if (Math.abs(f.t - st) < Math.abs(best.t - st)) best = f;
      urls.push(`url("${best.url}")`); pos.push(`${i * tw}px 0`);
    }
    body.style.backgroundImage = urls.join(',');
    body.style.backgroundPosition = pos.join(',');
    body.style.backgroundSize = `${tw}px 100%`;
    body.style.backgroundRepeat = 'no-repeat';
  } else if (c.kind === 'audio') {
    const wv = edWaveFor(m);
    let cv = body.querySelector('canvas');
    if (!wv.peaks || !wv.peaks.length) return;
    if (!cv) { cv = document.createElement('canvas'); body.appendChild(cv); }
    const W = Math.min(4000, Math.ceil(w)), H = ED_ROW_H.audio - 8;
    cv.width = W; cv.height = H;
    cv.style.width = w + 'px';
    const x = cv.getContext('2d');
    x.fillStyle = 'rgba(214,255,232,.85)';
    const total = m.duration || 1;
    const bars = Math.floor(W / 2);
    for (let i = 0; i < bars; i++) {
      const st = c.srcIn + (i / bars) * c.dur * c.speed;
      const p = wv.peaks[Math.min(wv.peaks.length - 1, Math.floor(st / total * wv.peaks.length))] || 0;
      const bh = Math.max(1, p * H * 0.9);
      x.fillRect(i * 2, (H - bh) / 2, 1.4, bh);
    }
  }
}

// ---------- rendering ----------
function edRulerMarks() {
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const step = steps.find(s => s * ED.pps >= 80) || 600;
  const width = Math.min(edTLWidth() - ED_HEAD_W, (edDur() + 40) * ED.pps);
  let html = '';
  const minor = step / (step >= 1 ? (step % 5 === 0 || step === 15 ? 5 : 2) : 2);
  for (let t = 0; t * ED.pps < width; t += minor) {
    const x = Math.round(t * ED.pps);
    const major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
    html += `<i class="${major ? 'maj' : ''}" style="left:${x}px">${major ? `<b>${step < 1 ? t.toFixed(1) + 's' : edFmt(t).replace(/\.\d$/, '')}</b>` : ''}</i>`;
  }
  return html;
}

function edTLRender() {
  if (!ED.p) return;
  const inner = $('#edTLInner');
  const W = edTLWidth();
  inner.style.width = W + 'px';
  let html = `<div class="edRow edRulerRow"><div class="edHead edRulerHead"></div><div class="edLane" id="edRulerBody" style="width:${W - ED_HEAD_W}px">${edRulerMarks()}</div></div>`;
  html += `<div class="edRow ghost" data-ghost="top"><div class="edHead"></div><div class="edLane" style="height:${ED_ROW_H.ghost}px;width:${W - ED_HEAD_W}px"><span class="edGhostHint">Drop here to add a new track</span></div></div>`;
  for (const tr of ED.p.tracks) {
    const label = edTrackLabel(tr);
    const showAudio = tr.kind !== 'text';
    const showEye = tr.kind !== 'audio';
    const showOrder = tr.kind === 'overlay' || tr.kind === 'text';
    const full = tr.kind === 'overlay' ? ' wide' : '';
    html += `<div class="edRow ${tr.kind}" data-track="${tr.id}"><div class="edHead ${tr.kind}" title="${label} track">
      <span class="edTN${full}">${label}</span>
      ${showOrder ? `<button class="edTB" data-act="up" ${edCanMoveTrack(tr.id, -1) ? '' : 'disabled'} title="Move layer up (draw on top of the others)">▲</button><button class="edTB" data-act="down" ${edCanMoveTrack(tr.id, 1) ? '' : 'disabled'} title="Move layer down (draw behind the others)">▼</button>` : ''}
      ${showEye ? `<button class="edTB ${tr.hidden ? 'off' : ''}" data-act="hide" title="Show / hide track">${tr.hidden ? '◌' : '◉'}</button>` : ''}
      ${showAudio ? `<button class="edTB ${tr.muted ? 'off' : ''}" data-act="mute" title="Mute / unmute track audio">${tr.muted ? '🔇' : '🔊'}</button>` : ''}
      ${tr.kind === 'audio' ? `<button class="edTB edSolo ${tr.solo ? 'on' : ''}" data-act="solo" title="Solo: hear only this track">S</button>
        <input type="range" class="edTVol" min="0" max="200" step="1" value="${Math.round((tr.vol == null ? 1 : tr.vol) * 100)}" title="Track volume ${Math.round((tr.vol == null ? 1 : tr.vol) * 100)}%">` : ''}
      </div><div class="edLane" style="height:${ED_ROW_H[tr.kind]}px;width:${W - ED_HEAD_W}px"></div></div>`;
  }
  if (ED.rec && ED.rec.phase === 'rec') {
    // The take being recorded: a red clip that grows with the playhead (not part of the project until it is saved).
    html += `<div class="edRow audio recRow"><div class="edHead audio"><span class="edTN">● Recording</span></div><div class="edLane" style="height:${ED_ROW_H.audio}px;width:${W - ED_HEAD_W}px">
      <div id="edRecClip" class="edClip k-rec" style="left:${ED.rec.start * ED.pps}px;width:${Math.max(3, (ED.t - ED.rec.start) * ED.pps)}px"><span class="edLbl">● REC</span></div></div></div>`;
  }
  html += `<div class="edRow ghost" data-ghost="bottom"><div class="edHead"></div><div class="edLane" style="height:${ED_ROW_H.ghost}px;width:${W - ED_HEAD_W}px"><span class="edGhostHint">Drop audio here to add a new track</span></div></div>`;
  html += `<div id="edPlayhead"><div class="edPHHead"></div></div><div id="edSnapLine" class="hidden"></div>`;
  inner.innerHTML = html;

  for (const tr of ED.p.tracks) {
    const lane = inner.querySelector(`.edRow[data-track="${tr.id}"] .edLane`);
    const clips = edTrackClips(tr.id);
    clips.forEach((c, i) => {
      lane.appendChild(edClipEl(c, tr));
      if (tr.kind === 'main' && i > 0) lane.appendChild(edJuncEl(c, clips[i - 1]));
    });
    if (tr.kind === 'main' && !clips.length) lane.innerHTML = '<div class="edLaneHint">Drag clips here, or press + on a clip in the media bin</div>';
  }
  edTLUpdateHead();
}

function edClipEl(c, tr) {
  const m = edMediaOf(c);
  const el = document.createElement('div');
  el.className = `edClip k-${c.kind}` + (ED.sel.includes(c.id) ? ' sel' : '') + (edHasMulti(c) ? ' multi' : '') + (tr.hidden ? ' hid' : '');
  el.dataset.id = c.id;
  el.style.left = (c.start * ED.pps) + 'px';
  el.style.width = Math.max(3, c.dur * ED.pps) + 'px';
  if (edHasMulti(c)) el.style.setProperty('--ac', ED_ANGLE_COLORS[c.angle % ED_ANGLE_COLORS.length]);
  const name = c.kind === 'text' ? (c.text || 'Text').replace(/\s+/g, ' ') : edIsLayer(c) ? edLayerName(c) : edHasMulti(c) ? `Cam ${edCamNo(m.name)} · ${edStem(edBaseName(m.name))}` : edStem(m ? m.name : '');
  const kfs = edKfTimes(c).map(t => `<s class="edKf" style="left:${t * ED.pps}px"></s>`).join('');
  el.innerHTML = `<div class="edBody"></div><span class="edLbl">${c.kind === 'text' ? 'T ' : c.kind === 'audio' ? (c.voice ? '🎙 ' : '♪ ') : ''}${esc(name)} <em>${edFmtShort(c.dur)}</em>${c.speed !== 1 ? `<u>${+c.speed.toFixed(2)}x</u>` : ''}</span>${kfs}<i class="edTrim l" data-side="l"></i><i class="edTrim r" data-side="r"></i>`;
  edPaintClip(el, c);
  if (edIsLayer(c)) edPaintLayer(el.querySelector('.edBody'), c);
  return el;
}
function edLayerName(c) {
  if (c.kind === 'sticker') return c.emoji || 'Sticker';
  if (c.kind === 'color') return c.grad ? 'Gradient' : 'Colour';
  if (c.kind === 'blur') return { blur: 'Blur', mosaic: 'Pixelate', black: 'Censor bar' }[c.mode] || 'Blur';
  return { rect: 'Rectangle', round: 'Rounded box', circle: 'Circle', line: 'Line', arrow: 'Arrow' }[c.shape] || 'Shape';
}
// Little swatch for the layer clips (they have no thumbnails): the colours the layer paints with.
function edPaintLayer(body, c) {
  if (!body) return;
  if (c.kind === 'blur') body.style.background = 'repeating-linear-gradient(45deg,#4a5a7a 0 6px,#6b7ea3 6px 12px)';
  else if (c.kind === 'color') body.style.background = c.grad ? `linear-gradient(90deg, ${c.c1}, ${c.c2})` : c.c1;
  else if (c.kind === 'shape') body.style.background = c.shape === 'line' || c.shape === 'arrow' ? c.stroke.color : c.fill.on ? c.fill.color : c.stroke.color;
  body.style.opacity = '.75';
}
function edJuncEl(c, prev) {
  const b = document.createElement('button');
  b.className = 'edJunc' + (c.transIn ? ' has' : '') + (ED.selJ === c.id ? ' sel' : '');
  b.dataset.id = c.id;
  b.style.left = (c.start * ED.pps - 10) + 'px';
  b.title = c.transIn ? `Transition: ${ED_TRANS.find(t => t.id === c.transIn.type)?.name} - click to change` : 'Add a transition';
  b.textContent = c.transIn ? (ED_TRANS.find(t => t.id === c.transIn.type)?.icon || '⋈') : '+';
  return b;
}

function edTLUpdateHead() {
  const h = $('#edPlayhead');
  if (h) h.style.left = (ED_HEAD_W + ED.t * ED.pps) + 'px';
}
// Keeps the playhead in view while playing or after a jump.
function edTLFollow(force) {
  const sc = edTLScroll();
  const x = ED_HEAD_W + ED.t * ED.pps;
  const vis = sc.clientWidth;
  if (x < sc.scrollLeft + ED_HEAD_W + 4) sc.scrollLeft = Math.max(0, x - ED_HEAD_W - 40);
  else if (x > sc.scrollLeft + vis - 30) sc.scrollLeft = x - vis * (force ? 0.5 : 0.25);
}

// ---------- zoom ----------
function edTLZoom(factor, anchorT, anchorX) {
  const sc = edTLScroll();
  const old = ED.pps;
  ED.pps = edClamp(ED.pps * factor, 4, 900);
  if (ED.pps === old) return;
  if (anchorT == null) { anchorT = ED.t; anchorX = ED_HEAD_W + ED.t * old - sc.scrollLeft; }
  edTLRender();
  sc.scrollLeft = Math.max(0, ED_HEAD_W + anchorT * ED.pps - anchorX);
  edTLZoomUI();
}
function edTLFit() {
  const d = Math.max(edDur(), 1);
  ED.pps = edClamp((edTLScroll().clientWidth - ED_HEAD_W - 70) / d, 4, 900);
  edTLRender();
  edTLScroll().scrollLeft = 0;
  edTLZoomUI();
}
function edTLZoomUI() { const z = $('#edZoom'); if (z) z.value = Math.log(ED.pps); }

// ---------- lanes under the pointer ----------
function edLaneAt(y) {
  for (const row of $$('#edTLInner .edRow')) {
    if (row.classList.contains('edRulerRow')) continue;
    const r = row.getBoundingClientRect();
    if (y >= r.top && y < r.bottom) return row;
  }
  return null;
}
// Maps a row to { trackId } / { ghost } for a clip, or null when the clip can't go there.
function edDropTarget(row, c) {
  if (!row) return null;
  if (row.dataset.ghost === 'top') return c.kind === 'audio' ? null : { ghost: 'top' };
  if (row.dataset.ghost === 'bottom') return c.kind === 'audio' ? { ghost: 'bottom' } : null;
  const tr = edTrackById(row.dataset.track);
  return tr && edKindOK(tr.kind, c) ? { trackId: tr.id } : null;
}
function edGhostTrack(kind, ghost) {
  const k = kind === 'text' ? 'text' : kind === 'audio' ? 'audio' : 'overlay';
  const tr = edNewTrack(k);
  if (ghost === 'bottom') { ED.p.tracks.splice(ED.p.tracks.indexOf(tr), 1); ED.p.tracks.push(tr); }
  return tr;
}
function edClearDropMarks() {
  $$('#edTLInner .dropOK').forEach(e => e.classList.remove('dropOK'));
  $('#edInsert')?.remove();
}
function edShowSnap(at) {
  const s = $('#edSnapLine');
  if (!s) return;
  if (at == null) { s.classList.add('hidden'); return; }
  s.classList.remove('hidden');
  s.style.left = (ED_HEAD_W + at * ED.pps) + 'px';
}

// ---------- drag: move ----------
function edStartMove(ev, el) {
  const id = el.dataset.id;
  const c = edClipById(id);
  if (ev.shiftKey) {
    ED.sel = ED.sel.includes(id) ? ED.sel.filter(x => x !== id) : ED.sel.concat(id);
    ED.selJ = null; edSelChanged();
    return;
  }
  if (!ED.sel.includes(id)) { ED.sel = [id]; ED.selJ = null; edSelChanged(); }
  const ids = [...ED.sel];
  const orig = new Map(ids.map(i => { const k = edClipById(i); return [i, { start: k.start, track: k.track }]; }));
  const o = orig.get(id);
  const x0 = ev.clientX, y0 = ev.clientY;
  let moved = false, dt = 0, target = null;
  const els = new Map(ids.map(i => [i, $(`#edTLInner .edClip[data-id="${i}"]`)]));
  const minStart = Math.min(...ids.map(i => orig.get(i).start));
  const onMove = (e) => {
    if (!moved && Math.hypot(e.clientX - x0, e.clientY - y0) < 4) return;
    if (!moved) { moved = true; els.forEach(x => x && x.classList.add('drag')); ED.dragging = true; }
    dt = (e.clientX - x0) / ED.pps;
    dt = Math.max(dt, -minStart);
    const snap = edSnapDelta([o.start + dt, o.start + dt + c.dur], ids);
    if (snap) dt += snap.d;
    dt = Math.max(dt, -minStart);
    edShowSnap(snap ? snap.at : null);
    els.forEach((x, i) => { if (x) x.style.left = ((orig.get(i).start + dt) * ED.pps) + 'px'; });
    edClearDropMarks();
    target = null;
    if (ids.length === 1) {
      const row = edLaneAt(e.clientY);
      target = edDropTarget(row, c);
      if (target) {
        row.classList.add('dropOK');
        const lane = row.querySelector('.edLane');
        if (els.get(id).parentNode !== lane) lane.appendChild(els.get(id));
        if (target.trackId && edTrackById(target.trackId).kind === 'main') edShowInsert(row, c, o.start + dt, id);
      }
    }
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    ED.dragging = false;
    edShowSnap(null); edClearDropMarks();
    if (!moved) { edRefreshSoft(); return; }
    edDo(() => {
      if (ids.length === 1) {
        let trackId = target && target.trackId;
        if (target && target.ghost) trackId = edGhostTrack(c.kind, target.ghost).id;
        if (!target) trackId = o.track;
        edPlace(c, trackId, o.start + dt, [id]);
      } else {
        for (const i of ids) { const k = edClipById(i); edPlace(k, orig.get(i).track, orig.get(i).start + dt, ids); }
      }
    });
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}
// Marks where a clip would land if dropped on the magnetic main track.
function edShowInsert(row, c, start, id) {
  const lane = row.querySelector('.edLane');
  const others = edMainClips().filter(x => x.id !== id);
  const centre = start + c.dur / 2;
  let at = 0;
  for (const x of others) { if (x.start + x.dur / 2 < centre) at = x.start + x.dur; else break; }
  const m = document.createElement('div');
  m.id = 'edInsert';
  m.style.left = (at * ED.pps) + 'px';
  lane.appendChild(m);
}

// ---------- drag: trim ----------
function edStartTrim(ev, el, side) {
  const c = edClipById(el.dataset.id);
  if (!ED.sel.includes(c.id)) { ED.sel = [c.id]; ED.selJ = null; edSelChanged(); }
  const o = { start: c.start, dur: c.dur, srcIn: c.srcIn };
  const x0 = ev.clientX;
  const isMain = edIsMainClip(c);
  const free = c.kind !== 'video' && c.kind !== 'audio';
  const others = edTrackClips(c.track).filter(x => x !== c);
  const prevEnd = others.filter(x => x.start < o.start).reduce((m, x) => Math.max(m, edEnd(x)), 0);
  const nextStart = others.filter(x => x.start >= o.start + o.dur - 1e-6).reduce((m, x) => Math.min(m, x.start), Infinity);
  let ns = o.start, nd = o.dur;
  el.classList.add('drag');
  ED.dragging = true;
  const onMove = (e) => {
    let dt = (e.clientX - x0) / ED.pps;
    if (side === 'l') {
      let s = o.start + dt;
      const snap = edSnapDelta([s], [c.id]);
      if (snap) s += snap.d;
      edShowSnap(snap ? snap.at : null);
      const lo = Math.max(0, isMain ? -Infinity : prevEnd, free ? 0 : o.start - o.srcIn / c.speed);
      s = edClamp(s, lo, o.start + o.dur - ED_MIN);
      ns = s; nd = o.start + o.dur - s;
    } else {
      let end = o.start + o.dur + dt;
      const snap = edSnapDelta([end], [c.id]);
      if (snap) end += snap.d;
      edShowSnap(snap ? snap.at : null);
      const hi = Math.min(o.start + (free ? 1e6 : edMaxLen(c)), isMain ? Infinity : nextStart);
      end = edClamp(end, o.start + ED_MIN, hi);
      ns = o.start; nd = end - o.start;
    }
    el.style.left = (ns * ED.pps) + 'px';
    el.style.width = Math.max(3, nd * ED.pps) + 'px';
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    ED.dragging = false;
    edShowSnap(null);
    if (ns === o.start && nd === o.dur) { edRefreshSoft(); return; }
    edDo(() => {
      const d = ns - o.start;
      if (side === 'l') {
        if (!free) c.srcIn = o.srcIn + d * c.speed;
        for (const p of ED_PROPS) for (const f of (c.kf[p] || [])) f.t -= d;
        c.start = isMain ? o.start : ns;
      }
      c.dur = nd;
      c.fadeIn = Math.min(c.fadeIn, nd); c.fadeOut = Math.min(c.fadeOut, nd);
    });
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

// ---------- scrubbing ----------
function edStartScrub(ev, clearSel) {
  const go = (e) => edSeek(edTLTime(e));
  go(ev);
  const up = () => { window.removeEventListener('mousemove', go); window.removeEventListener('mouseup', up); };
  window.addEventListener('mousemove', go);
  window.addEventListener('mouseup', up);
}

// ---------- wiring ----------
function edTLInit() {
  const inner = $('#edTLInner');
  inner.addEventListener('mousedown', (ev) => {
    if (ev.button !== 0 || ED.exporting) return;
    const t = ev.target;
    if (t.closest('.edHead')) return;
    const junc = t.closest('.edJunc');
    if (junc) { ED.selJ = junc.dataset.id; ED.sel = []; edSelChanged(); ev.stopPropagation(); return; }
    const trim = t.closest('.edTrim');
    const clipEl = t.closest('.edClip');
    if (trim && clipEl) { ev.preventDefault(); edStartTrim(ev, clipEl, trim.dataset.side); return; }
    if (clipEl) { ev.preventDefault(); edStartMove(ev, clipEl); return; }
    if (t.closest('#edRulerBody') || t.closest('.edPHHead')) { ev.preventDefault(); edStartScrub(ev); return; }
    if (t.closest('.edLane')) {
      ev.preventDefault();
      if (ED.sel.length || ED.selJ) { ED.sel = []; ED.selJ = null; edSelChanged(); }
      edStartScrub(ev);
    }
  });
  inner.addEventListener('click', (ev) => {
    const b = ev.target.closest('.edTB');
    if (!b || b.disabled) return;
    const tr = edTrackById(b.closest('.edRow').dataset.track);
    if (!tr) return;
    const act = b.dataset.act;
    edDo(() => {
      if (act === 'mute') tr.muted = !tr.muted;
      else if (act === 'solo') tr.solo = !tr.solo;
      else if (act === 'up') edMoveTrack(tr.id, -1);
      else if (act === 'down') edMoveTrack(tr.id, 1);
      else tr.hidden = !tr.hidden;
    });
    edSyncAudioNow();
  });
  // Per-track volume slider in the audio track headers: live while dragging, one undo step on release.
  inner.addEventListener('input', (ev) => {
    const r = ev.target.closest('.edTVol');
    if (!r) return;
    const tr = edTrackById(r.closest('.edRow').dataset.track);
    if (!tr) return;
    tr.vol = +r.value / 100;
    r.title = 'Track volume ' + r.value + '%';
    edSyncAudioNow();
  });
  inner.addEventListener('change', (ev) => {
    if (!ev.target.closest('.edTVol')) return;
    edCommitNow();
    edInspRender();
  });
  edTLScroll().addEventListener('wheel', (ev) => {
    if (ev.ctrlKey) {
      ev.preventDefault();
      const sc = edTLScroll();
      const mx = ev.clientX - sc.getBoundingClientRect().left;
      const at = Math.max(0, (sc.scrollLeft + mx - ED_HEAD_W) / ED.pps);
      edTLZoom(Math.exp(-ev.deltaY * 0.0018), at, mx);
    }
  }, { passive: false });

  // Drop from the media bin.
  inner.addEventListener('dragover', (ev) => {
    if (!ED.dragItem) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
    const row = edLaneAt(ev.clientY);
    edClearDropMarks();
    inner.querySelector('#edDropGhost')?.remove();
    if (!row) return;
    const kind = ED.dragItem.kind === 'audio' ? 'audio' : 'video';
    const ok = row.dataset.ghost ? (row.dataset.ghost === 'bottom') === (kind === 'audio')
      : edKindOK(edTrackById(row.dataset.track).kind, { kind });
    if (!ok) return;
    row.classList.add('dropOK');
    const g = document.createElement('div');
    g.id = 'edDropGhost';
    g.style.left = (edTLTime(ev) * ED.pps) + 'px';
    g.style.width = (Math.max(1, ED.dragItem.duration || ED_PHOTO) * ED.pps) + 'px';
    row.querySelector('.edLane').appendChild(g);
  });
  inner.addEventListener('dragleave', (ev) => { if (!inner.contains(ev.relatedTarget)) { edClearDropMarks(); $('#edDropGhost')?.remove(); } });
  inner.addEventListener('drop', (ev) => {
    if (!ED.dragItem) return;
    ev.preventDefault();
    const row = edLaneAt(ev.clientY);
    const item = ED.dragItem;
    edClearDropMarks(); $('#edDropGhost')?.remove();
    ED.dragItem = null;
    const where = { start: edTLTime(ev) };
    if (row) {
      if (row.dataset.ghost) where.ghost = row.dataset.ghost; else where.trackId = row.dataset.track;
    }
    edAddItem(item, where);
  });
}
