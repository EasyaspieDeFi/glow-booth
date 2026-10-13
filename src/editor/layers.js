// Layers: the "Add layers" panel in the media bin. Every button puts a new overlay layer at the playhead
// (a free overlay track is found or created), selects it and opens its settings in the inspector.

const ED_EMOJI = [
  ['Faces', '😀 😂 🥰 😎 🤩 🥳 😭 😡 🤔 😴 🙈 😱'],
  ['Hearts and signs', '❤️ 💖 🔥 ✨ ⭐ 💯 👍 👏 🎉 💥 ✅ ❌'],
  ['Fun', '🎈 🎂 🎁 🎵 🎤 🎬 📸 🏆 👑 💎 🎮 ⚽'],
  ['Nature and food', '🌈 ☀️ 🌙 🌸 🌴 🐶 🐱 🦄 🍕 🍔 🍦 🍓'],
  ['Travel and arrows', '🚗 ✈️ 🏖️ 🏔️ 🗺️ 💡 ⚠️ ➡️ ⬅️ ⬆️ ⬇️ 📍'],
];

// Adds a drawn layer (sticker, shape, colour) on an overlay track at the playhead.
function edAddLayerClip(c) {
  if (ED.exporting || ED.rec || !ED.p) return;
  edDo(() => {
    ED.p.clips.push(c);
    edPlace(c, null, ED.t);
    ED.sel = [c.id]; ED.selJ = null;
  });
  EDI.tab = 'layer';
  edInspRender();
  edTLFollowClip(c);
}

// ---------- photo / video layers ----------
async function edAddOverlayFile() {
  if (ED.exporting || ED.rec) return;
  const files = await window.booth.editorPickMedia({ title: 'Add a photo or video layer', kinds: ['video', 'image'] });
  if (!files || !files.length) return;
  for (const f of files) {
    await edAddItem({ key: f.path, name: f.name, kind: f.kind, url: f.url, srcs: [f], duration: 0 }, { overlay: true, start: ED.t });
  }
  toast('Added as an overlay layer: drag it, resize it or change it in the right panel');
}

// Picker over the project media and the Library; picking one adds it as a picture-in-picture layer.
function edOpenLibPicker() {
  if (ED.exporting || ED.rec) return;
  const card = edModal('', 'wide');
  card.innerHTML = `<div class="row imhead"><h3>Add a photo or video layer</h3><button id="lpX">✕</button></div>
    <p class="hint">Click one to place it on an overlay layer at the playhead (picture-in-picture).</p><div id="lpBody"></div>`;
  card.querySelector('#lpX').onclick = edCloseModal;
  const body = card.querySelector('#lpBody');
  let shown = 60;
  const draw = () => {
    const { proj, lib } = edBinSections();
    body.innerHTML = '';
    const sec = (title, items) => {
      if (!items.length) return;
      body.append(edH('h5', null, title, edH('span', null, String(items.length))));
      const g = edH('div', { class: 'edTiles' });
      for (const bi of items) {
        if (bi.kind === 'audio') continue;
        const tile = edTile(bi);
        tile.draggable = false; tile.ondblclick = null; tile.ondragstart = null;
        tile.querySelectorAll('.edTileAdd').forEach(b => b.remove());
        tile.style.cursor = 'pointer';
        tile.onclick = () => { edCloseModal(); edAddItem(bi, { overlay: true, start: ED.t }); };
        g.append(tile);
      }
      body.append(g);
    };
    sec('Project media', proj);
    sec('Library', lib.slice(0, shown));
    if (lib.length > shown) body.append(edH('button', { class: 'wide', onclick: () => { shown += 60; draw(); } }, 'Show more'));
    if (!proj.length && !lib.length) body.append(edH('p', { class: 'hint' }, 'Nothing here yet. Use "Photo / video…" to pick a file.'));
  };
  draw();
}

// ---------- stickers ----------
// Emoji picker; calls onPick(emoji). The file button is only offered when adding a new sticker.
function edPickEmoji(onPick, withFile) {
  if (ED.exporting || ED.rec) return;
  const card = edModal('', 'wide');
  card.innerHTML = `<div class="row imhead"><h3>Stickers</h3><button id="stX">✕</button></div>`;
  card.querySelector('#stX').onclick = edCloseModal;
  for (const [cat, list] of ED_EMOJI) {
    card.append(edH('h5', { class: 'edEmojiCat' }, cat));
    const g = edH('div', { class: 'edEmojiGrid' });
    for (const e of list.split(' ')) g.append(edH('button', { class: 'edEmojiB', title: e, onclick: () => { edCloseModal(); onPick(e); } }, e));
    card.append(g);
  }
  if (withFile) card.append(edH('div', { class: 'row edExFoot' },
    edH('button', { onclick: () => { edCloseModal(); edAddImageSticker(); } }, '🏷 Sticker from an image file…')));
}
function edOpenStickers() { edPickEmoji((e) => edAddLayerClip(edMakeSticker(e, ED.t)), true); }

// A PNG (transparency is kept) or any picture as a small sticker.
async function edAddImageSticker() {
  if (ED.exporting || ED.rec) return;
  const files = await window.booth.editorPickMedia({ title: 'Sticker image (PNG with transparency works best)', kinds: ['image'] });
  if (!files || !files.length) return;
  try {
    const m = await edIngest(files[0]);
    const c = edMakeMediaClip(m);
    c.sticker = true; c.fit = 'fit'; c.tf.s = 0.35;
    c.animIn = { type: 'pop', dur: 0.4 }; c.animOut = { type: 'none', dur: 0.4 };
    edDo(() => { ED.p.clips.push(c); edPlace(c, null, ED.t); ED.sel = [c.id]; ED.selJ = null; });
    edBinRender(); edInspRender(); edTLFollowClip(c);
  } catch (e) { toast(e.message); }
}

// ---------- colour / gradient ----------
function edAddColorLayer(grad) {
  const c = edMakeColor(grad, ED.t);
  c.dur = Math.max(ED_PHOTO, edDurOfMain() - ED.t);   // a background runs to the end of the picture
  edAddLayerClip(c);
}

(function wireLayers() {
  $('#edAddMedia').onclick = edAddOverlayFile;
  $('#edAddLib').onclick = edOpenLibPicker;
  $('#edAddSticker').onclick = edOpenStickers;
  $('#edAddImgSticker').onclick = edAddImageSticker;
  for (const b of $$('#edBin .edShapeB')) b.onclick = () => edAddLayerClip(edMakeShape(b.dataset.shape, ED.t));
  $('#edAddColor').onclick = () => edAddColorLayer(false);
  $('#edAddGrad').onclick = () => edAddColorLayer(true);
  $('#edAddBlur').onclick = () => edAddLayerClip(edMakeBlur(ED.t));
})();
