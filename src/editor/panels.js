// Editor panels: media bin (left), inspector (right) and the export dialog.

const EDI = { tab: 'video', live: [], binShown: 60 };

// Tiny element builder.
function edH(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const k in (props || {})) {
    const v = props[k];
    if (k === 'class') e.className = v;
    else if (k === 'style') e.style.cssText = v;
    else if (k.startsWith('on') || k === 'value' || k === 'checked' || k === 'disabled' || k === 'textContent' || k === 'innerHTML') e[k] = v;
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) { if (kid == null || kid === false) continue; e.append(kid.nodeType ? kid : document.createTextNode(kid)); }
  return e;
}

// ======================= MEDIA BIN =======================
function edItemKind(i) { return i.kind || (i.video ? 'video' : 'image'); }

// Groups source items (project media or library items) into bin entries; multi-camera files become one.
function edGroupItems(items) {
  const out = [], seen = new Set();
  for (const it of items) {
    if (seen.has(it.path)) continue;
    const kind = edItemKind(it);
    const base = kind === 'video' ? edBaseName(it.name) : null;
    const sibs = base && /\(Cam \d+\)/.test(it.name)
      ? items.filter(o => edItemKind(o) === 'video' && edBaseName(o.name) === base && /\(Cam \d+\)/.test(o.name)) : [];
    if (sibs.length > 1) {
      sibs.sort((a, b) => edCamNo(a.name) - edCamNo(b.name));
      sibs.forEach(s => seen.add(s.path));
      out.push({ key: 'multi:' + base, name: base.replace(/\.\w+$/, ''), kind: 'multi', url: sibs[0].url, srcs: sibs, duration: Math.min(...sibs.map(s => s.duration || 1e9)), cams: sibs.length });
    } else {
      seen.add(it.path);
      out.push({ key: it.path, name: it.name, kind, url: it.url, srcs: [it], duration: it.duration || 0 });
    }
  }
  return out;
}

function edBinSections() {
  const projItems = ED.p.bin.map(id => ED.p.media[id]).filter(Boolean);
  const inProj = new Set(projItems.map(m => m.path));
  const libItems = (ED.lib || []).filter(i => !i.unplayable && !inProj.has(i.path));
  return { proj: edGroupItems(projItems), lib: edGroupItems(libItems) };
}

// Video thumbnails in the bin only load once they scroll into view.
const edIO = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const v = e.target;
    edIO.unobserve(v);
    if (v.dataset.src) { v.src = v.dataset.src; delete v.dataset.src; }
  }
}, { root: null, rootMargin: '200px' });

function edTile(bi) {
  const multi = bi.kind === 'multi';
  const thumb = edH('div', { class: 'edThumb' });
  if (bi.kind === 'image') thumb.append(edH('img', { src: bi.url, loading: 'lazy', draggable: false }));
  else if (bi.kind === 'audio') thumb.append(edH('div', { class: 'edAudioIcon' }, '♪'));
  else {
    const v = edH('video', { muted: true, preload: 'metadata', playsinline: true });
    v.muted = true;
    v.dataset.src = bi.url + (bi.url.includes('#') ? '' : '#t=0.4');
    thumb.append(v);
    edIO.observe(v);
  }
  const badge = bi.kind === 'image' ? 'Photo' : multi ? bi.cams + ' cams' : bi.duration ? edFmtShort(bi.duration) : '';
  if (badge) thumb.append(edH('span', { class: 'edBadge' }, badge));
  const tile = edH('div', { class: 'edTile', draggable: true, title: bi.name + '\nDrag to the timeline, or press + to add' },
    thumb,
    edH('div', { class: 'edTileName' }, bi.name.replace(/\.\w+$/, '')),
    edH('button', { class: 'edTileAdd', title: 'Add to timeline', onclick: (e) => { e.stopPropagation(); edAddItem(bi, { append: true }); } }, '+'),
    bi.kind === 'audio' ? null : edH('button', { class: 'edTileAdd edTileOv', title: 'Add as an overlay layer (picture-in-picture) at the playhead', onclick: (e) => { e.stopPropagation(); edAddItem(bi, { overlay: true }); } }, '▣'));
  tile.ondragstart = (e) => {
    ED.dragItem = bi;
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/plain', bi.name);
  };
  tile.ondragend = () => { ED.dragItem = null; };
  tile.ondblclick = () => edAddItem(bi, { append: true });
  return tile;
}

function edBinRender() {
  const box = $('#edBinList');
  if (!ED.p) return;
  const { proj, lib } = edBinSections();
  box.innerHTML = '';
  const sec = (title, items, more) => {
    box.append(edH('h5', null, title, edH('span', null, String(items.length))));
    if (!items.length) { box.append(edH('p', { class: 'hint' }, title === 'Project media' ? 'Nothing here yet. Import files or add from your library.' : 'No more items in your library.')); return; }
    const g = edH('div', { class: 'edTiles' });
    items.forEach(i => g.append(edTile(i)));
    box.append(g);
    if (more) box.append(more);
  };
  sec('Project media', proj);
  const shown = lib.slice(0, EDI.binShown);
  sec('Library', shown, lib.length > shown.length
    ? edH('button', { class: 'wide', onclick: () => { EDI.binShown += 60; edBinRender(); } }, `Show ${Math.min(60, lib.length - shown.length)} more`) : null);
  $('#edResume').classList.toggle('hidden', !edLastProject());
}

// ======================= INSPECTOR =======================
function edSection(title, ...kids) { return edH('div', { class: 'edSec' }, edH('h4', null, title), ...kids); }

// A slider with a number box; `get`/`set` work in display units.
function edSlider(label, o) {
  const dec = o.dec ?? 0;
  const range = edH('input', { type: 'range', min: o.min, max: o.max, step: o.step, value: o.get() });
  const num = edH('input', { type: 'number', class: 'edNum', min: o.min, max: o.max, step: o.step, value: +o.get().toFixed(dec) });
  const row = edH('div', { class: 'edF edSl' }, edH('label', null, label), range, num, o.extra || null);
  const upd = () => { const v = o.get(); range.value = v; if (document.activeElement !== num) num.value = +v.toFixed(dec); o.after && o.after(row); };
  range.oninput = () => { edLive(() => o.set(+range.value)); num.value = +(+range.value).toFixed(dec); };
  range.onchange = () => { edCommitNow(); };
  num.onchange = () => { const v = edClamp(+num.value || 0, +o.min, +o.max); edLive(() => o.set(v)); range.value = v; edCommitNow(); };
  row.upd = upd;
  if (o.live) EDI.live.push(upd);
  return row;
}

// Transform property with a keyframe diamond.
function edPropRow(c, prop, label, o) {
  const mul = o.mul || 1;
  const kb = edH('button', { class: 'edKfB', title: 'Add / remove a keyframe at the playhead (animate this property)' }, '◆');
  const row = edSlider(label, {
    min: o.min, max: o.max, step: o.step, dec: o.dec ?? 0, live: true, extra: kb,
    get: () => edVal(c, prop, ED.t) * mul,
    set: (v) => edSetProp(c, prop, v / mul, ED.t),
    after: () => { kb.className = 'edKfB' + (edKfAt(c, prop, ED.t) >= 0 ? ' on' : edHasKf(c, prop) ? ' has' : ''); },
  });
  kb.onclick = () => edDo(() => edToggleKf(c, prop, ED.t));
  row.upd();
  return row;
}

function edSeg(options, value, onPick) {
  const d = edH('div', { class: 'seg small' });
  for (const [v, label, tip] of options) {
    d.append(edH('button', { class: v === value ? 'on' : '', title: tip || '', onclick: () => onPick(v) }, label));
  }
  return d;
}
function edToggle(label, on, onSet) {
  return edH('label', { class: 'check edChk' }, edH('input', { type: 'checkbox', checked: !!on, onchange: (e) => edDo(() => onSet(e.target.checked)) }), label);
}
function edColor(value, onSet) {
  const i = edH('input', { type: 'color', class: 'edColor', value });
  i.oninput = () => edLive(() => onSet(i.value));
  i.onchange = () => edCommitNow();
  return i;
}

function edTransformSection(c) {
  const kfs = ED_PROPS.some(p => edHasKf(c, p));
  return edSection('Transform',
    edHasPicture(c) ? edH('div', { class: 'edF' }, edH('label', null, 'Frame'),
      edSeg([['fill', 'Fill', 'Cover the whole frame'], ['fit', 'Fit', 'Show the whole picture']], c.fit, (v) => edDo(() => { c.fit = v; }))) : null,
    edPropRow(c, 'x', 'Position X', { min: -100, max: 100, step: 0.5, mul: 100, dec: 1 }),
    edPropRow(c, 'y', 'Position Y', { min: -100, max: 100, step: 0.5, mul: 100, dec: 1 }),
    edPropRow(c, 's', 'Scale %', { min: 10, max: 400, step: 1, mul: 100 }),
    edPropRow(c, 'r', 'Rotation', { min: -180, max: 180, step: 1 }),
    edPropRow(c, 'o', 'Opacity %', { min: 0, max: 100, step: 1, mul: 100 }),
    edH('div', { class: 'edF' },
      edH('button', { onclick: () => edDo(() => { c.tf = edDefaultTf(); if (c.kind === 'text') c.tf.y = 0.3; if (edHasPicture(c) && edTrackOf(c).kind === 'overlay') c.tf.s = 0.5; c.kf = {}; }) }, 'Reset'),
      kfs ? edSeg([[true, 'Ease', 'Smooth in and out between keyframes'], [false, 'Linear', 'Constant speed between keyframes']], c.ease, (v) => edDo(() => { c.ease = v; })) : null),
    kfs ? edH('p', { class: 'hint' }, 'Keyframes: move the playhead, change a value, and it is saved as a keyframe. Click the diamond to remove one.')
      : edH('p', { class: 'hint' }, 'Tip: click a diamond to start animating a property over time.'));
}

function edSpeedSection(c) {
  return edSection('Speed',
    edSlider('Speed', { min: 0.1, max: 4, step: 0.05, dec: 2, get: () => c.speed, set: (v) => { edSetSpeed(c, v); }, live: false }),
    edH('div', { class: 'edF' }, [0.25, 0.5, 1, 1.5, 2, 3].map(v =>
      edH('button', { class: 'edChip' + (c.speed === v ? ' on' : ''), onclick: () => edDo(() => edSetSpeed(c, v)) }, v + 'x'))));
}
// Volume / mute / solo of the audio track a clip sits on (the same controls as in the track header).
function edTrackAudioSection(c) {
  const tr = edTrackOf(c);
  return edSection('Track: ' + edTrackLabel(tr),
    edSlider('Track volume %', { min: 0, max: 200, step: 1, get: () => (tr.vol == null ? 1 : tr.vol) * 100, set: (v) => { tr.vol = v / 100; } }),
    edH('div', { class: 'edF' }, edToggle('Mute track', tr.muted, (v) => { tr.muted = v; }), edToggle('Solo', tr.solo, (v) => { tr.solo = v; })));
}
// Lowers music wherever a voiceover plays (project-wide).
function edDuckSection() {
  const d = ED.p.duck || (ED.p.duck = { on: false, level: 0.3 });
  return edSection('Voice and music',
    edH('div', { class: 'edF' }, edToggle('Duck music under voiceover', d.on, (v) => { d.on = v; })),
    d.on ? edSlider('Music level %', { min: 0, max: 100, step: 1, get: () => d.level * 100, set: (v) => { d.level = v / 100; } }) : null,
    edH('p', { class: 'hint' }, 'Music clips dip to this level while a voiceover take is playing and come back after it.'));
}
// Music / voiceover specific tools: where in the file it starts, fit to the picture, loop.
function edAudioTools(c) {
  const m = edMediaOf(c);
  const maxStart = Math.max(0, ((m && m.duration) || 0) - c.dur * c.speed);
  return edSection(c.voice ? 'Voiceover' : 'Music',
    maxStart > 0.05 ? edSlider('Start in file (s)', { min: 0, max: +maxStart.toFixed(1), step: 0.1, dec: 1, get: () => c.srcIn, set: (v) => { c.srcIn = Math.min(v, maxStart); } }) : null,
    c.voice ? null : edH('div', { class: 'edF' },
      edH('button', { title: 'End the song where the picture ends', onclick: () => { let ok = false; edDo(() => { ok = edFitMusic(c, false); }); if (!ok) toast('The song is already shorter than the video: use Loop to fill'); } }, 'Fit to video'),
      edH('button', { title: 'Repeat the song until the picture is covered', onclick: () => { let ok = false; edDo(() => { ok = edFitMusic(c, true); }); if (!ok) toast('Add video or photos first'); } }, '⟳ Loop to fill')),
    edH('p', { class: 'hint' }, 'Drag the clip edges on the timeline to trim.'));
}
function edAudioSection(c, withSpeed) {
  const mutedNow = c.vol <= 0;
  return [c.kind === 'audio' ? edAudioTools(c) : null, edSection('Audio',
    edSlider('Volume %', { min: 0, max: 200, step: 1, get: () => c.vol * 100, set: (v) => { c.vol = v / 100; }, live: false }),
    edH('div', { class: 'edF' }, edH('button', { onclick: () => edDo(() => { if (mutedNow) c.vol = c.volPrev || 1; else { c.volPrev = c.vol; c.vol = 0; } }) }, mutedNow ? 'Unmute clip' : 'Mute clip')),
    edSlider('Fade in (s)', { min: 0, max: Math.min(8, +c.dur.toFixed(1)), step: 0.1, dec: 1, get: () => c.fadeIn, set: (v) => { c.fadeIn = v; } }),
    edSlider('Fade out (s)', { min: 0, max: Math.min(8, +c.dur.toFixed(1)), step: 0.1, dec: 1, get: () => c.fadeOut, set: (v) => { c.fadeOut = v; } }),
    withSpeed ? edSpeedSection(c) : null),
    c.kind === 'audio' ? edTrackAudioSection(c) : null, c.kind === 'audio' ? edDuckSection() : null];
}
function edDurationRow(c) {
  return edSlider('Duration (s)', { min: ED_MIN, max: 60, step: 0.1, dec: 1, get: () => c.dur, set: (v) => { c.dur = Math.max(ED_MIN, v); } });
}

function edFilterPane(c) {
  const f = c.filter;
  const grid = edH('div', { class: 'edPresets' });
  PRESETS.forEach((p, i) => grid.append(edH('button', { class: 'edPreset' + (f.preset === i ? ' on' : ''), onclick: () => edDo(() => { f.preset = i; f.adj = {}; }) }, p.name)));
  const base = presetValues(PRESETS[f.preset] || PRESETS[0]);
  const sl = SLIDERS.map(s => edSlider(s.label, {
    min: s.min, max: s.max, step: s.step, dec: 2,
    get: () => (s.id in (f.adj || {}) ? f.adj[s.id] : base[s.id]),
    set: (v) => { f.adj = f.adj || {}; f.adj[s.id] = v; },
  }));
  return [edSection('Filter', grid), edSection('Adjust', sl,
    edH('div', { class: 'edF' }, edH('button', { onclick: () => edDo(() => { f.adj = {}; }) }, 'Reset adjustments')))];
}

function edTextPane(c) {
  const ta = edH('textarea', { rows: 3, placeholder: 'Type your text', value: c.text });
  let tmr = 0;
  ta.oninput = () => { edLive(() => { c.text = ta.value; }); clearTimeout(tmr); tmr = setTimeout(edCommitNow, 600); };
  const font = edH('select', { onchange: () => edDo(() => { c.font = font.value; }) }, ED_FONTS.map(f => edH('option', { value: f, selected: f === c.font }, f)));
  font.value = c.font;
  return [
    edSection('Text', ta,
      edH('div', { class: 'edF' }, edH('label', null, 'Font'), font),
      edSlider('Size', { min: 2, max: 25, step: 0.5, dec: 1, get: () => c.size * 100, set: (v) => { c.size = v / 100; } }),
      edH('div', { class: 'edF' }, edH('label', null, 'Color'), edColor(c.color, (v) => { c.color = v; }),
        edToggle('Bold', c.bold, (v) => { c.bold = v; }),
        edSeg([['left', '⇤', 'Left'], ['center', '↔', 'Center'], ['right', '⇥', 'Right']], c.align, (v) => edDo(() => { c.align = v; })))),
    edSection('Style',
      edH('div', { class: 'edF' }, edToggle('Outline', c.outline.on, (v) => { c.outline.on = v; }), edColor(c.outline.color, (v) => { c.outline.color = v; })),
      c.outline.on ? edSlider('Outline width', { min: 1, max: 20, step: 1, get: () => c.outline.w * 100, set: (v) => { c.outline.w = v / 100; } }) : null,
      edH('div', { class: 'edF' }, edToggle('Shadow', c.shadow.on, (v) => { c.shadow.on = v; }), edColor(c.shadow.color, (v) => { c.shadow.color = v; })),
      edH('div', { class: 'edF' }, edToggle('Background box', c.bg.on, (v) => { c.bg.on = v; }), edColor(c.bg.color, (v) => { c.bg.color = v; })),
      c.bg.on ? edSlider('Box opacity %', { min: 0, max: 100, step: 1, get: () => c.bg.a * 100, set: (v) => { c.bg.a = v / 100; } }) : null),
    edTransformSection(c),
    edLayerOrderSection(c),
    edSection('Timing', edDurationRow(c)),
  ];
}
// Blend mode and stacking order. Layers on higher tracks are drawn on top.
function edLayerOrderSection(c) {
  const tr = edTrackOf(c);
  return edSection('Layer',
    edH('div', { class: 'edF' }, edH('label', null, 'Blend'),
      edSeg(ED_BLENDS, c.blend || 'normal', (v) => edDo(() => { if (v === 'normal') delete c.blend; else c.blend = v; }))),
    edH('div', { class: 'edF' }, edH('label', null, 'Order'),
      edH('button', { disabled: !edCanMoveTrack(tr.id, -1), title: 'Draw this layer on top of the one above', onclick: () => edDo(() => edMoveTrack(tr.id, -1)) }, '▲ Move up'),
      edH('button', { disabled: !edCanMoveTrack(tr.id, 1), title: 'Draw this layer behind the one below', onclick: () => edDo(() => edMoveTrack(tr.id, 1)) }, '▼ Move down')),
    edH('p', { class: 'hint' }, 'Layers higher on the timeline sit on top of the ones below. Multiply darkens, Screen lightens, Overlay adds contrast.'));
}

function edStickerSection(c) {
  const inp = edH('input', { type: 'text', class: 'edEmoji', value: c.emoji, maxlength: 12, title: 'Type or paste any emoji' });
  inp.oninput = () => edLive(() => { c.emoji = inp.value || '⭐'; });
  inp.onchange = () => edCommitNow();
  return edSection('Sticker',
    edH('div', { class: 'edF' }, edH('label', null, 'Emoji'), inp,
      edH('button', { onclick: () => edPickEmoji((e) => edDo(() => { c.emoji = e; })) }, 'Pick…')),
    edSlider('Size %', { min: 3, max: 120, step: 1, get: () => c.size * 100, set: (v) => { c.size = v / 100; } }));
}
function edShapeSection(c) {
  const thin = c.shape === 'line' || c.shape === 'arrow';
  const kinds = [['rect', '▭', 'Rectangle'], ['round', '▢', 'Rounded rectangle'], ['circle', '◯', 'Circle'], ['line', '╱', 'Line'], ['arrow', '➔', 'Arrow']];
  return edSection('Shape',
    edH('div', { class: 'edF' }, edH('label', null, 'Type'), edSeg(kinds, c.shape, (v) => edDo(() => {
      const wasThin = thin, nowThin = v === 'line' || v === 'arrow';
      c.shape = v;
      if (wasThin !== nowThin) { c.fill.on = !nowThin; c.stroke.on = nowThin; c.h = nowThin ? 0.1 : 0.3; c.w = nowThin ? 0.6 : 0.5; }
      if (v === 'circle') c.h = c.w;
    }))),
    edSlider(thin ? 'Length %' : 'Width %', { min: 2, max: 200, step: 1, get: () => c.w * 100, set: (v) => { c.w = v / 100; } }),
    thin ? null : edSlider('Height %', { min: 2, max: 200, step: 1, get: () => c.h * 100, set: (v) => { c.h = v / 100; } }),
    c.shape === 'round' ? edSlider('Corners %', { min: 0, max: 50, step: 1, get: () => c.radius * 100, set: (v) => { c.radius = v / 100; } }) : null,
    thin ? null : edH('div', { class: 'edF' }, edToggle('Fill', c.fill.on, (v) => { c.fill.on = v; }), edColor(c.fill.color, (v) => { c.fill.color = v; })),
    thin ? edH('div', { class: 'edF' }, edH('label', null, 'Colour'), edColor(c.stroke.color, (v) => { c.stroke.color = v; }))
      : edH('div', { class: 'edF' }, edToggle('Outline', c.stroke.on, (v) => { c.stroke.on = v; }), edColor(c.stroke.color, (v) => { c.stroke.color = v; })),
    c.stroke.on || thin ? edSlider(thin ? 'Thickness' : 'Outline width', { min: 0.2, max: 8, step: 0.1, dec: 1, get: () => c.stroke.w * 100, set: (v) => { c.stroke.w = v / 100; } }) : null);
}
function edBlurSection(c) {
  return edSection('Blur / censor',
    edH('div', { class: 'edF' }, edH('label', null, 'Effect'), edSeg([['blur', 'Blur'], ['mosaic', 'Pixelate'], ['black', 'Black']], c.mode, (v) => edDo(() => { c.mode = v; }))),
    c.mode === 'black' ? null : edSlider('Strength %', { min: 1, max: 100, step: 1, get: () => c.str * 100, set: (v) => { c.str = v / 100; } }),
    edH('div', { class: 'edF' }, edToggle('Whole frame', c.whole, (v) => { c.whole = v; })),
    c.whole ? null : edH('div', { class: 'edF' }, edH('label', null, 'Shape'), edSeg([['rect', 'Box'], ['ellipse', 'Ellipse']], c.bshape, (v) => edDo(() => { c.bshape = v; }))),
    c.whole ? null : edSlider('Soft edge %', { min: 0, max: 100, step: 1, get: () => c.feather * 100, set: (v) => { c.feather = v / 100; } }),
    c.whole ? null : edSlider('Width %', { min: 2, max: 200, step: 1, get: () => c.w * 100, set: (v) => { c.w = v / 100; } }),
    c.whole ? null : edSlider('Height %', { min: 2, max: 200, step: 1, get: () => c.h * 100, set: (v) => { c.h = v / 100; } }),
    edH('p', { class: 'hint' }, 'Drag it over what you want hidden. To follow a moving subject, add keyframes (diamonds) for position and scale at different times.'));
}
function edColorSection(c) {
  return edSection(c.grad ? 'Gradient' : 'Colour',
    edH('div', { class: 'edF' }, edH('label', null, 'Style'), edSeg([[false, 'Solid'], [true, 'Gradient']], !!c.grad, (v) => edDo(() => { c.grad = v; }))),
    edH('div', { class: 'edF' }, edH('label', null, c.grad ? 'From' : 'Colour'), edColor(c.c1, (v) => { c.c1 = v; }),
      c.grad ? edH('label', { class: 'edTo' }, 'To') : null, c.grad ? edColor(c.c2, (v) => { c.c2 = v; }) : null),
    c.grad ? edSlider('Direction', { min: 0, max: 360, step: 1, get: () => c.ang, set: (v) => { c.ang = v; } }) : null,
    edSlider('Width %', { min: 5, max: 300, step: 1, get: () => c.w * 100, set: (v) => { c.w = v / 100; } }),
    edSlider('Height %', { min: 5, max: 300, step: 1, get: () => c.h * 100, set: (v) => { c.h = v / 100; } }),
    edH('div', { class: 'edF' }, edH('button', { onclick: () => edDo(() => { c.w = 1; c.h = 1; c.tf.x = 0; c.tf.y = 0; c.tf.s = 1; c.tf.r = 0; c.kf = {}; }) }, 'Full frame')));
}
function edLayerPane(c) {
  const head = c.kind === 'sticker' ? edStickerSection(c) : c.kind === 'shape' ? edShapeSection(c) : c.kind === 'blur' ? edBlurSection(c) : edColorSection(c);
  return [head, edTransformSection(c), edLayerOrderSection(c), edSection('Timing', edDurationRow(c))];
}

function edAnimPane(c) {
  const isText = c.kind === 'text';
  c.animIn = c.animIn || { type: 'none', dur: 0.5 };
  c.animOut = c.animOut || { type: 'none', dur: 0.5 };
  const anims = isText ? ED_TEXT_ANIMS : ED_LAYER_ANIMS;
  const block = (title, key) => {
    const a = c[key];
    return edSection(title,
      edH('div', { class: 'edAnims' }, anims.map(t => edH('button', { class: 'edChip' + (a.type === t.id ? ' on' : ''), onclick: () => edDo(() => { a.type = t.id; if (t.id !== 'none' && !(a.dur > 0)) a.dur = 0.5; }) }, t.name))),
      a.type !== 'none' ? edSlider('Duration (s)', { min: 0.1, max: Math.min(3, +c.dur.toFixed(1)), step: 0.1, dec: 1, get: () => a.dur, set: (v) => { a.dur = v; } }) : null);
  };
  return [block('Animation in', 'animIn'), block('Animation out', 'animOut'),
    edIsLayer(c) ? edSection('Fade',
      edSlider('Fade in (s)', { min: 0, max: Math.min(5, +c.dur.toFixed(1)), step: 0.1, dec: 1, get: () => c.vFadeIn, set: (v) => { c.vFadeIn = v; } }),
      edSlider('Fade out (s)', { min: 0, max: Math.min(5, +c.dur.toFixed(1)), step: 0.1, dec: 1, get: () => c.vFadeOut, set: (v) => { c.vFadeOut = v; } })) : null,
    edH('p', { class: 'hint' }, 'Slide the playhead through the start or end of the layer to preview the animation.')];
}

function edTransitionPane(c) {
  const tin = c.transIn || { type: 'none', dur: 0.6 };
  const prev = edMainClips()[edMainClips().indexOf(c) - 1];
  const maxD = Math.max(0.2, Math.min(3, prev ? prev.dur : 3, c.dur));
  const grid = edH('div', { class: 'edTrans' });
  for (const t of ED_TRANS) {
    grid.append(edH('button', { class: 'edTr' + (tin.type === t.id ? ' on' : ''), onclick: () => edDo(() => { c.transIn = t.id === 'none' ? undefined : { type: t.id, dur: Math.min(tin.dur || 0.6, maxD) }; if (!c.transIn) delete c.transIn; }) },
      edH('span', null, t.icon), t.name));
  }
  return [edSection('Transition', edH('p', { class: 'hint' }, 'Blends the two clips around the cut. The video does not get longer or shorter.'), grid,
    tin.type !== 'none' ? edSlider('Duration (s)', { min: 0.1, max: +maxD.toFixed(1), step: 0.1, dec: 1, get: () => c.transIn ? c.transIn.dur : 0.6, set: (v) => { if (c.transIn) c.transIn.dur = v; } }) : null,
    tin.type !== 'none' ? edH('div', { class: 'edF' }, edH('button', { onclick: () => edDo(() => { for (const m of edMainClips().slice(1)) m.transIn = { type: tin.type, dur: Math.min(c.transIn.dur, m.dur) }; }) }, 'Apply to all cuts')) : null)];
}

function edAnglesBar(c) {
  const d = edH('div', { class: 'edAngleBar' });
  c.angles.forEach((id, k) => {
    const m = ED.p.media[id];
    d.append(edH('button', { class: k === c.angle ? 'on' : '', style: `border-color:${ED_ANGLE_COLORS[k % ED_ANGLE_COLORS.length]}`,
      title: `Cut to this camera from the playhead (${k + 1})`, onclick: () => edAngle(k) }, `${k + 1} · Cam ${edCamNo(m.name)}`));
  });
  return edSection('Camera angle', d, edH('p', { class: 'hint' }, 'Press 1, 2, 3… while it plays (or paused) to cut to that camera from the playhead.'));
}

function edInspRender() {
  const body = $('#edInspBody'), tabsEl = $('#edInspTabs');
  if (!ED.p) return;
  const scroll = body.scrollTop;
  EDI.live = [];
  body.innerHTML = ''; tabsEl.innerHTML = '';
  let tabs = [], panes = {};
  const sel = edSelClips();
  if (ED.selJ && edClipById(ED.selJ)) {
    tabs = [['trans', 'Transition']]; panes.trans = () => edTransitionPane(edClipById(ED.selJ));
  } else if (sel.length === 1) {
    const c = sel[0];
    if (c.kind === 'text') { tabs = [['text', 'Text'], ['anim', 'Animation']]; panes.text = () => edTextPane(c); panes.anim = () => edAnimPane(c); }
    else if (c.kind === 'audio') { tabs = [['audio', c.voice ? 'Voiceover' : 'Music']]; panes.audio = () => edAudioSection(c, true); }
    else if (edIsLayer(c)) { tabs = [['layer', 'Layer'], ['anim', 'Animation']]; panes.layer = () => edLayerPane(c); panes.anim = () => edAnimPane(c); }
    else {
      const ov = edTrackOf(c).kind === 'overlay';
      tabs = [['video', 'Video'], ['filter', 'Filter']];
      if (c.kind === 'video') tabs.push(['audio', 'Audio']);
      if (ov) { tabs.push(['anim', 'Animation']); panes.anim = () => edAnimPane(c); }
      panes.video = () => [edHasMulti(c) ? edAnglesBar(c) : null, edTransformSection(c), ov ? edLayerOrderSection(c) : null,
        c.kind === 'video' ? edSpeedSection(c) : edSection('Timing', edDurationRow(c)),
        edSection('Fade',
          edSlider('Fade in (s)', { min: 0, max: Math.min(5, +c.dur.toFixed(1)), step: 0.1, dec: 1, get: () => c.vFadeIn, set: (v) => { c.vFadeIn = v; } }),
          edSlider('Fade out (s)', { min: 0, max: Math.min(5, +c.dur.toFixed(1)), step: 0.1, dec: 1, get: () => c.vFadeOut, set: (v) => { c.vFadeOut = v; } }))];
      panes.filter = () => edFilterPane(c);
      panes.audio = () => edAudioSection(c, false);
    }
  } else if (sel.length > 1) {
    tabs = [['multi', 'Selection']];
    panes.multi = () => edSection(`${sel.length} clips selected`,
      edH('p', { class: 'hint' }, 'Drag to move them together. Delete removes them, Ctrl+D duplicates.'),
      edH('div', { class: 'edF' }, edH('button', { onclick: () => edDelSel() }, 'Delete'), edH('button', { onclick: () => edDupSel() }, 'Duplicate')));
  } else {
    tabs = [['proj', 'Project']];
    panes.proj = () => edProjectPane();
  }
  if (!tabs.find(t => t[0] === EDI.tab)) EDI.tab = tabs[0][0];
  for (const [id, label] of tabs) {
    tabsEl.append(edH('button', { class: 'edTab' + (id === EDI.tab ? ' on' : ''), onclick: () => { EDI.tab = id; edInspRender(); } }, label));
  }
  body.append(...[].concat(panes[EDI.tab]()).flat().filter(Boolean));
  body.scrollTop = scroll;
}

function edProjectPane() {
  const rows = [['Space', 'Play / pause'], ['S or Ctrl+B', 'Split at playhead'], ['Delete', 'Delete (ripple on main)'], ['Ctrl+D', 'Duplicate'],
    ['Ctrl+C / V', 'Copy / paste at playhead'], ['Ctrl+Z / Ctrl+Y', 'Undo / redo'], ['← →', 'Step a frame (Shift: 1 s)'], ['Home / End', 'Start / end'],
    ['J K L', 'Back / pause / play'], ['I / O', 'Trim start / end to playhead'], ['N', 'Snapping on / off'], ['T', 'Add text'],
    ['1 – 6', 'Cut to camera angle'], ['Ctrl + wheel', 'Zoom timeline'], ['Shift+Z', 'Fit timeline'],
    ['Space / Esc', 'Stop a voiceover recording']];
  return [
    edSection('Project',
      edH('div', { class: 'edF' }, edH('label', null, 'Name'), edH('input', { type: 'text', value: ED.p.name, onchange: (e) => edDo(() => { ED.p.name = e.target.value.trim() || 'My edit'; }) })),
      edH('p', { class: 'hint' }, `Frame: ${ED.p.aspect === 'native' ? 'Original' : ED.p.aspect}. Length ${edFmt(edDur())}. Select a clip to edit it here.`)),
    edDuckSection(),
    edSection('Shortcuts', edH('table', { class: 'edKeys' }, rows.map(r => edH('tr', null, edH('td', null, edH('kbd', null, r[0])), edH('td', null, r[1]))))),
  ];
}

// Refreshes slider values and keyframe diamonds while the playhead moves.
function edInspSync() { for (const f of EDI.live) f(); }

// ======================= EXPORT DIALOG =======================
const EDX = { short: 1080, fps: 30, quality: 'high', cancel: false, running: false };

function edModal(html, cls) {
  if (ED.modalClose) { const f = ED.modalClose; ED.modalClose = null; f(); }   // a panel being replaced lets go of what it holds
  const m = $('#edModal');
  m.className = cls || '';
  m.innerHTML = `<div class="card">${html}</div>`;
  m.classList.remove('hidden');
  return m.querySelector('.card');
}
function edCloseModal() {
  if (EDX.running) return;
  $('#edModal').classList.add('hidden');
  if (ED.modalClose) { const f = ED.modalClose; ED.modalClose = null; f(); }   // e.g. the voiceover panel releases the microphone
}

function edOpenExport() {
  if (!ED.p || !ED.p.clips.length) { toast('Add something to the timeline first'); return; }
  edPlay(false);
  const dur = edDur();
  const card = edModal('');
  const draw = () => {
    const sz = edCanvasSize(ED.p, EDX.short);
    const opt = (grp, vals, cur) => vals.map(([v, label]) => `<button class="${v === cur ? 'on' : ''}" data-g="${grp}" data-v="${v}">${label}</button>`).join('');
    const frames = Math.ceil(dur * EDX.fps);
    card.innerHTML = `
      <div class="row imhead"><h3>Export video</h3><button id="exX">✕</button></div>
      <div class="edExRow"><label>Resolution</label><div class="seg">${opt('short', [[720, '720p'], [1080, '1080p'], [2160, '4K']], EDX.short)}</div></div>
      <div class="edExRow"><label>Frame rate</label><div class="seg">${opt('fps', [[24, '24'], [30, '30'], [60, '60']], EDX.fps)}</div></div>
      <div class="edExRow"><label>Quality</label><div class="seg">${opt('quality', [['good', 'Good'], ['high', 'High'], ['best', 'Best']], EDX.quality)}</div></div>
      <p class="hint">${sz.W} × ${sz.H} · ${edFmt(dur)} · ${frames} frames. Every frame is rendered exactly, so long or 4K exports take a while. Saved to your Library as an MP4.</p>
      <div class="row edExFoot"><button id="exCancel">Cancel</button><button id="exGo" class="accent">Export</button></div>`;
    card.querySelectorAll('[data-g]').forEach(b => b.onclick = () => { EDX[b.dataset.g] = isNaN(+b.dataset.v) ? b.dataset.v : +b.dataset.v; draw(); });
    card.querySelector('#exX').onclick = card.querySelector('#exCancel').onclick = edCloseModal;
    card.querySelector('#exGo').onclick = edStartExport;
  };
  draw();
}

function edFmtClock(s) { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

async function edStartExport() {
  const card = $('#edModal .card');
  card.innerHTML = `
    <h3>Exporting…</h3>
    <div class="meter edExMeter"><i id="exBar"></i></div>
    <p class="edExStat"><b id="exPct">0%</b> <span id="exTime" class="hint">Starting…</span></p>
    <p class="hint">Keep this window open. Frames are rendered one by one and encoded as they go.</p>
    <div class="row edExFoot"><button id="exAbort">Cancel</button></div>`;
  $('#exAbort').onclick = () => { EDX.cancel = true; $('#exAbort').disabled = true; $('#exTime').textContent = 'Cancelling…'; };
  const t0 = performance.now();
  const res = await edExportRun({ short: EDX.short, fps: EDX.fps, quality: EDX.quality }, (done, total) => {
    const pct = Math.round(done / total * 100);
    $('#exBar').style.width = pct + '%';
    $('#exPct').textContent = pct + '%';
    const el = (performance.now() - t0) / 1000;
    $('#exTime').textContent = `${edFmtClock(el)} elapsed` + (done > 3 ? ` · about ${edFmtClock(el / done * (total - done))} left` : '');
  });
  const card2 = $('#edModal .card');
  if (res.cancelled) { edCloseModal(); toast('Export cancelled'); return; }
  if (!res.ok) {
    card2.innerHTML = `<h3>Export failed</h3><p class="hint">${esc(res.error || 'Something went wrong')}</p><div class="row edExFoot"><button id="exOk" class="accent">OK</button></div>`;
    $('#exOk').onclick = edCloseModal;
    return;
  }
  const name = res.file.split(/[\\/]/).pop();
  card2.innerHTML = `<h3>Saved to Library</h3><p class="hint">${esc(name)}</p>
    <div class="row edExFoot"><button id="exShow">Show in folder</button><button id="exPlay" class="accent">Play</button><button id="exDone">Close</button></div>`;
  $('#exShow').onclick = () => window.booth.showFile(res.file);
  $('#exPlay').onclick = () => window.booth.openFile(res.file);
  $('#exDone').onclick = edCloseModal;
  if (typeof loadLibrary === 'function') loadLibrary();
}
