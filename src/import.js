// "Import from camera": pick a memory card, USB camera or folder, choose items, copy into the library.

const im = { src: null, items: [], sel: new Set(), running: false };

function itemKey(it) { return `${it.where}|${it.name}|${it.size}`; }

async function openImport() {
  $('#importModal').classList.remove('hidden');
  $('#imBody').classList.add('hidden');
  await refreshSources();
}

async function refreshSources() {
  const box = $('#imSources');
  box.innerHTML = '<span class="hint">Looking for cameras and memory cards…</span>';
  let sources = [];
  try { sources = await window.booth.importSources(); } catch (e) { console.error(e); }
  box.innerHTML = '';
  for (const s of sources) {
    const b = document.createElement('button');
    b.textContent = (s.kind === 'mtp' ? '📷 ' : '💾 ') + s.name;
    b.onclick = () => pickSource(s, b);
    box.appendChild(b);
  }
  const folder = document.createElement('button');
  folder.textContent = '📁 Choose a folder…';
  folder.onclick = async () => { const s = await window.booth.importChooseFolder(); if (s) pickSource(s, folder); };
  box.appendChild(folder);
  const again = document.createElement('button');
  again.textContent = '↻ Refresh';
  again.onclick = refreshSources;
  box.appendChild(again);
  if (!sources.length) {
    const p = document.createElement('span');
    p.className = 'hint';
    p.textContent = 'No camera or card found yet.';
    box.prepend(p);
  }
  // One camera plugged in: open it straight away.
  if (sources.length === 1) pickSource(sources[0], box.querySelector('button'));
}

async function pickSource(src, btn) {
  if (im.running) return;
  $$('#imSources button').forEach(b => b.classList.toggle('on', b === btn));
  im.src = src;
  $('#imBody').classList.remove('hidden');
  $('#imGrid').innerHTML = `<p class="hint">Reading ${esc(src.name)}…${src.kind === 'mtp' ? ' USB cameras can take a little while.' : ''}</p>`;
  try {
    im.items = await window.booth.importList(src);
  } catch (e) {
    $('#imGrid').innerHTML = `<p class="hint">Couldn't read it: ${esc(e.message)}</p>`;
    return;
  }
  im.sel = new Set(im.items.filter(i => !i.imported).map(itemKey));
  renderImportGrid();
}

function renderImportGrid() {
  const newOnly = $('#imNewOnly').checked;
  const shown = im.items.filter(i => !newOnly || !i.imported);
  const grid = $('#imGrid');
  grid.innerHTML = '';
  const fileUrl = (p) => 'file:///' + p.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:');
  for (const it of shown) {
    const d = document.createElement('div');
    d.className = 'imItem' + (im.sel.has(itemKey(it)) ? ' sel' : '') + (it.imported ? ' done' : '');
    // Drives and folders can show real thumbnails for photos.
    if (it.src && /\.(jpe?g|png)$/i.test(it.name)) {
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.src = fileUrl(it.src);
      d.appendChild(img);
    } else {
      const ph = document.createElement('div');
      ph.className = 'ph';
      ph.textContent = /\.360$/i.test(it.name) ? '360°' : /\.(mp4|mov|m4v|mts|m2ts)$/i.test(it.name) ? '▶ VIDEO' : it.name.split('.').pop().toUpperCase();
      d.appendChild(ph);
    }
    const nm = document.createElement('div');
    nm.className = 'nm';
    nm.textContent = `${it.name} · ${fmtSize(it.size)}${it.imported ? ' · imported' : ''}`;
    d.appendChild(nm);
    d.title = `${it.name}\n${it.time ? new Date(it.time).toLocaleString() : ''}\n${it.where}`;
    d.onclick = () => {
      const k = itemKey(it);
      im.sel.has(k) ? im.sel.delete(k) : im.sel.add(k);
      d.classList.toggle('sel', im.sel.has(k));
      updateImportCount();
    };
    grid.appendChild(d);
  }
  if (!shown.length) grid.innerHTML = `<p class="hint">${im.items.length ? 'Everything here is already in your library.' : 'No photos or videos found.'}</p>`;
  updateImportCount();
}

function updateImportCount() {
  const fresh = im.items.filter(i => !i.imported).length;
  $('#imCount').textContent = `${im.items.length} items, ${fresh} new · ${im.sel.size} selected`;
  $('#imGo').textContent = im.sel.size ? `Import ${im.sel.size} item${im.sel.size === 1 ? '' : 's'}` : 'Import';
  $('#imGo').disabled = !im.sel.size && !im.running;
}

async function runImport() {
  if (im.running) { window.booth.importCancel(); return; }
  const items = im.items.filter(i => im.sel.has(itemKey(i)));
  if (!items.length) return;
  im.running = true;
  $('#imGo').textContent = 'Stop';
  $('#imProgress').classList.remove('hidden');
  $('#imBar').style.width = '0%';
  try {
    const r = await window.booth.importRun(im.src, items, state.settings.folder);
    const parts = [`${r.copied} imported`];
    if (r.skipped) parts.push(`${r.skipped} were already in your library`);
    if (r.failed) parts.push(`${r.failed} failed`);
    $('#imStatus').textContent = (r.cancelled ? 'Stopped. ' : 'Done. ') + parts.join(', ') + '.';
    toast(parts[0]);
  } catch (e) {
    $('#imStatus').textContent = 'Import failed: ' + e.message;
  }
  im.running = false;
  // Reload so finished items show as imported.
  im.items = await window.booth.importList(im.src).catch(() => im.items);
  im.sel = new Set(im.items.filter(i => !i.imported).map(itemKey));
  renderImportGrid();
  if (typeof loadLibrary === 'function' && lib.open) loadLibrary();
}

window.booth.onImportProgress((p) => {
  if (!im.running) return;
  $('#imBar').style.width = (p.total ? (p.done / p.total) * 100 : 0) + '%';
  $('#imStatus').textContent = `${p.done} of ${p.total}${p.current ? ' · ' + p.current : ''}`;
});

(function wireImport() {
  $('#importBtn').onclick = openImport;
  $('#imClose').onclick = () => { if (!im.running) $('#importModal').classList.add('hidden'); };
  $('#imNewOnly').onchange = renderImportGrid;
  $('#imAll').onclick = () => { const newOnly = $('#imNewOnly').checked; im.items.filter(i => !newOnly || !i.imported).forEach(i => im.sel.add(itemKey(i))); renderImportGrid(); };
  $('#imNone').onclick = () => { im.sel.clear(); renderImportGrid(); };
  $('#imGo').onclick = runImport;
})();
