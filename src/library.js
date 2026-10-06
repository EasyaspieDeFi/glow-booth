// Library: every photo and video in the save folder, with a full-screen viewer.

const lib = {
  items: [],
  shown: [],
  filter: 'all',
  selecting: false,
  selected: new Set(),
  viewIdx: -1,
  open: false,
};

function favs() {
  if (!Array.isArray(state.settings.favorites)) state.settings.favorites = [];
  return state.settings.favorites;
}
const isFav = (it) => favs().includes(it.name);
function setFav(it, on) {
  const f = favs(), i = f.indexOf(it.name);
  if (on && i < 0) f.push(it.name);
  if (!on && i >= 0) f.splice(i, 1);
  saveSoon();
}

function fmtSize(b) {
  return b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.round(b / 1e3) + ' KB';
}
function dayLabel(t) {
  const d = new Date(t), today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

async function loadLibrary() {
  lib.items = await window.booth.listLibrary(state.settings.folder);
  // Forget favorites and selections for files that no longer exist.
  const names = new Set(lib.items.map(i => i.name));
  for (const p of [...lib.selected]) if (!lib.items.some(i => i.path === p)) lib.selected.delete(p);
  if (favs().some(n => !names.has(n)) && lib.items.length) {
    state.settings.favorites = favs().filter(n => names.has(n));
    saveSoon();
  }
  renderGrid();
}

const videoObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const v = e.target;
    if (!v.src) v.src = v.dataset.src + '#t=0.2';
    videoObserver.unobserve(v);
  }
}, { rootMargin: '300px' });

function renderGrid() {
  const grid = $('#libGrid');
  const f = lib.filter;
  lib.shown = lib.items.filter(it =>
    f === 'all' || (f === 'photo' && !it.video) || (f === 'video' && it.video) || (f === 'fav' && isFav(it)));
  const photos = lib.items.filter(i => !i.video).length;
  $('#libCount').textContent = `${photos} photo${photos === 1 ? '' : 's'}, ${lib.items.length - photos} video${lib.items.length - photos === 1 ? '' : 's'}`;
  $('#libEmpty').classList.toggle('hidden', lib.shown.length > 0);
  $('#libEmpty').textContent = lib.items.length
    ? (f === 'fav' ? 'No favorites yet. Tap the heart on a photo to add it.' : 'Nothing matches this filter.')
    : 'Nothing here yet. Photos and videos you take will show up here.';

  const scroll = grid.scrollTop;
  grid.innerHTML = '';
  let day = null, row = null;
  lib.shown.forEach((it, idx) => {
    const d = dayLabel(it.time);
    if (d !== day) {
      day = d;
      const h = document.createElement('h3');
      h.textContent = d;
      grid.appendChild(h);
      row = document.createElement('div');
      row.className = 'lrow';
      grid.appendChild(row);
    }
    const tile = document.createElement('div');
    tile.className = 'ltile' + (it.video ? ' vid' : '') + (lib.selected.has(it.path) ? ' sel' : '');
    let media;
    if (it.unplayable) {
      media = document.createElement('div');
      media.className = 'lunplay';
      media.textContent = /\.360$/i.test(it.name) ? '360°' : it.name.split('.').pop().toUpperCase();
    } else if (it.video) {
      media = document.createElement('video');
      media.muted = true; media.preload = 'metadata'; media.dataset.src = it.url;
      videoObserver.observe(media);
      tile.onmouseenter = () => { if (media.src) media.play().catch(() => {}); };
      tile.onmouseleave = () => { media.pause(); };
    } else {
      media = document.createElement('img');
      media.loading = 'lazy'; media.decoding = 'async'; media.src = it.url;
    }
    media.draggable = false;
    tile.appendChild(media);
    const heart = document.createElement('button');
    heart.className = 'lheart' + (isFav(it) ? ' on' : '');
    heart.textContent = isFav(it) ? '♥' : '♡';
    heart.title = 'Favorite';
    heart.onclick = (e) => { e.stopPropagation(); setFav(it, !isFav(it)); renderGrid(); };
    tile.appendChild(heart);
    const check = document.createElement('span');
    check.className = 'lcheck';
    tile.appendChild(check);
    if (it.video) {
      const badge = document.createElement('span');
      badge.className = 'lbadge';
      badge.textContent = '▶';
      tile.appendChild(badge);
    }
    tile.title = `${it.name}\n${fmtSize(it.size)}`;
    tile.onclick = (e) => {
      if (lib.selecting || e.ctrlKey || e.shiftKey) {
        if (!lib.selecting) setSelecting(true);
        lib.selected.has(it.path) ? lib.selected.delete(it.path) : lib.selected.add(it.path);
        tile.classList.toggle('sel', lib.selected.has(it.path));
        updateSelBar();
      } else openViewer(idx);
    };
    tile.oncontextmenu = (e) => { e.preventDefault(); window.booth.showFile(it.path); };
    row.appendChild(tile);
  });
  grid.scrollTop = scroll;
  updateSelBar();
}

function setSelecting(on) {
  lib.selecting = on;
  if (!on) lib.selected.clear();
  $('#library').classList.toggle('selecting', on);
  $('#selBar').classList.toggle('hidden', !on);
  $('#libSelectBtn').classList.toggle('hidden', on);
  $$('.ltile.sel').forEach(t => { if (!on) t.classList.remove('sel'); });
  updateSelBar();
}
function updateSelBar() {
  $('#selCount').textContent = `${lib.selected.size} selected`;
  ['#selFav', '#selCopy', '#selTrash'].forEach(s => $(s).disabled = lib.selected.size === 0);
  $('#selEdit').disabled = !lib.items.some(it => lib.selected.has(it.path) && it.video && !it.unplayable);
}

async function trash(paths) {
  if (!paths.length) return;
  const n = paths.length;
  if (!confirm(`Move ${n === 1 ? 'this file' : n + ' files'} to the Recycle Bin?`)) return false;
  const failed = await window.booth.trashFiles(paths);
  paths.forEach(p => lib.selected.delete(p));
  if (failed.length) toast(`Couldn't delete ${failed.length} file(s)`);
  else toast(n === 1 ? 'Moved to Recycle Bin' : `${n} files moved to Recycle Bin`);
  await loadLibrary();
  return true;
}

// ---------- viewer ----------
function openViewer(idx) {
  lib.viewIdx = idx;
  $('#viewer').classList.remove('hidden');
  showInViewer();
}
function closeViewer() {
  const v = $('#vMedia video');
  if (v) v.pause();
  $('#vMedia').innerHTML = '';
  $('#viewer').classList.add('hidden');
  lib.viewIdx = -1;
}
function showInViewer() {
  const it = lib.shown[lib.viewIdx];
  if (!it) return closeViewer();
  const box = $('#vMedia');
  box.innerHTML = '';
  let el;
  if (it.unplayable) {
    el = document.createElement('div');
    el.className = 'vUnplay';
    el.innerHTML = /\.360$/i.test(it.name)
      ? '<b>360° video from your GoPro MAX</b><p>Glow Booth keeps the original. Click "Open with…" to view it in GoPro Player, or shoot in HERO mode for regular videos.</p>'
      : '<b>This file type can\'t be previewed here</b><p>Click "Open with…" to view it in another app.</p>';
  } else if (it.video) {
    el = document.createElement('video');
    el.src = it.url; el.controls = true; el.autoplay = true; el.loop = true;
  } else {
    el = document.createElement('img');
    el.src = it.url;
  }
  box.appendChild(el);
  const d = new Date(it.time);
  $('#vName').textContent = `${it.name}  ·  ${d.toLocaleString()}  ·  ${fmtSize(it.size)}  ·  ${lib.viewIdx + 1} of ${lib.shown.length}`;
  $('#vEdit').classList.toggle('hidden', !it.video || !!it.unplayable);
  $('#vFav').textContent = isFav(it) ? '♥' : '♡';
  $('#vFav').classList.toggle('on', isFav(it));
  $('#vPrev').style.visibility = lib.viewIdx > 0 ? '' : 'hidden';
  $('#vNext').style.visibility = lib.viewIdx < lib.shown.length - 1 ? '' : 'hidden';
}
function step(d) {
  const n = lib.viewIdx + d;
  if (n >= 0 && n < lib.shown.length) { lib.viewIdx = n; showInViewer(); }
}
async function trashCurrent() {
  const it = lib.shown[lib.viewIdx];
  if (!it) return;
  const keep = lib.viewIdx;
  if (await trash([it.path])) {
    if (!lib.shown.length) return closeViewer();
    lib.viewIdx = Math.min(keep, lib.shown.length - 1);
    showInViewer();
  }
}

// Called from the camera's recent-captures strip.
window.openInViewer = async (file) => {
  if (!lib.open) await showLibrary(true);
  lib.filter = 'all';
  $$('#libFilter button').forEach(b => b.classList.toggle('on', b.dataset.f === 'all'));
  renderGrid();
  const i = lib.shown.findIndex(it => it.path === file);
  if (i >= 0) openViewer(i); else window.booth.openFile(file);
};

// Returns true when the library used the key, so the camera ignores it.
window.libraryKeys = (e) => {
  if (e.target.tagName === 'INPUT' && /^(text|password|search|url)$/.test(e.target.type)) return false;
  if (lib.viewIdx >= 0) {
    if (e.key === 'Escape') closeViewer();
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'Delete') trashCurrent();
    else if (e.key.toLowerCase() === 'f') $('#vFav').click();
    else if (e.key === ' ' && $('#vMedia video')) { const v = $('#vMedia video'); v.paused ? v.play() : v.pause(); }
    else return false;
    e.preventDefault();
    return true;
  }
  if (lib.open && e.key === 'Escape') {
    if (lib.selecting) setSelecting(false); else showLibrary(false);
    e.preventDefault();
    return true;
  }
  if (lib.open && e.key === 'Delete' && lib.selected.size) { trash([...lib.selected]); return true; }
  if (e.key.toLowerCase() === 'l' && !e.ctrlKey && !e.altKey && !state.assigning &&
      !(state.settings.keys && Object.values(state.settings.keys).flat().includes(e.code))) {
    showLibrary(!lib.open);
    e.preventDefault();
    return true;
  }
  return false;
};

async function showLibrary(on) {
  lib.open = on;
  $('#library').classList.toggle('hidden', !on);
  $('#libBtn').classList.toggle('on', on);
  if (on) await loadLibrary();
  else { closeViewer(); setSelecting(false); }
}

// ---------- wiring ----------
(function wireLibrary() {
  $('#libBtn').onclick = () => showLibrary(!lib.open);
  $('#libBack').onclick = () => showLibrary(false);
  $$('#libFilter button').forEach(b => b.onclick = () => {
    lib.filter = b.dataset.f;
    $$('#libFilter button').forEach(x => x.classList.toggle('on', x === b));
    renderGrid();
  });
  $$('#libSize button').forEach(b => b.onclick = () => {
    $$('#libSize button').forEach(x => x.classList.toggle('on', x === b));
    $('#libGrid').dataset.size = b.dataset.s;
  });
  $('#libGrid').dataset.size = 'm';
  $('#libSelectBtn').onclick = () => setSelecting(true);
  $('#selDone').onclick = () => setSelecting(false);
  $('#selAll').onclick = () => { lib.shown.forEach(it => lib.selected.add(it.path)); renderGrid(); };
  $('#selFav').onclick = () => {
    const sel = lib.items.filter(it => lib.selected.has(it.path));
    const allFav = sel.every(isFav);
    sel.forEach(it => setFav(it, !allFav));
    renderGrid();
  };
  $('#selCopy').onclick = async () => {
    const files = lib.items.filter(it => lib.selected.has(it.path)).map(it => it.path);
    const dest = await window.booth.copyFiles(files);
    if (dest) { toast(`Copied ${files.length} file(s)`); window.booth.openFolder(dest); }
  };
  $('#selTrash').onclick = () => trash([...lib.selected]);
  $('#selEdit').onclick = () => {
    const items = lib.items.filter(it => lib.selected.has(it.path));
    setSelecting(false);
    window.openEditor(items);
  };
  $('#vEdit').onclick = () => {
    const it = lib.shown[lib.viewIdx];
    if (!it) return;
    closeViewer();
    window.openEditor([it]);
  };

  $('#vClose').onclick = closeViewer;
  $('#vPrev').onclick = () => step(-1);
  $('#vNext').onclick = () => step(1);
  $('#vTrash').onclick = trashCurrent;
  $('#vShow').onclick = () => { const it = lib.shown[lib.viewIdx]; if (it) window.booth.showFile(it.path); };
  $('#vOpen').onclick = () => { const it = lib.shown[lib.viewIdx]; if (it) window.booth.openFile(it.path); };
  $('#vFav').onclick = () => {
    const it = lib.shown[lib.viewIdx];
    if (!it) return;
    setFav(it, !isFav(it));
    showInViewer();
    renderGrid();
  };
  $('#vMedia').onclick = (e) => { if (e.target.id === 'vMedia') closeViewer(); };

  window.booth.onLibraryChanged(() => { if (lib.open) loadLibrary(); });
  const watchFolder = () => state.settings && window.booth.watchLibrary(state.settings.folder);
  // Settings load asynchronously in app.js; start watching once they're in.
  const wait = setInterval(() => { if (state.settings) { clearInterval(wait); watchFolder(); } }, 200);
})();
