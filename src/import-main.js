// Import photos and videos from cameras: SD cards / drives with a DCIM folder,
// USB "portable devices" (GoPro HERO7, MAX) via PowerShell, or any folder.
const { app, ipcMain, dialog } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const IMPORTABLE = /\.(jpe?g|png|heic|mp4|mov|m4v|360|mts|m2ts)$/i;
const CONVERT = /\.(mts|m2ts)$/i; // AVCHD from older Sony cameras: rewrap to MP4 so it plays everywhere

const indexFile = () => path.join(app.getPath('userData'), 'imported.json');
function readIndex() { try { return JSON.parse(fs.readFileSync(indexFile(), 'utf8')); } catch { return {}; } }
function writeIndex(ix) { try { fs.writeFileSync(indexFile(), JSON.stringify(ix)); } catch { /* not fatal */ } }
const idKey = (name, size) => `${name.toLowerCase()}|${size}`;

function ffmpegPath() {
  if (process.env.BOOTH_FFMPEG) return process.env.BOOTH_FFMPEG;
  if (app.isPackaged) return path.join(process.resourcesPath, 'ffmpeg.exe');
  return process.platform === 'win32' ? path.join(__dirname, '..', 'vendor', 'ffmpeg.exe') : 'ffmpeg';
}

// ---------- drives and folders ----------
// Where cameras keep files on a card: DCIM for photos (and GoPro video), PRIVATE for Sony video.
const CARD_DIRS = ['DCIM', 'PRIVATE/M4ROOT/CLIP', 'PRIVATE/AVCHD/BDMV/STREAM'];

function driveRoots() {
  if (process.platform === 'win32') {
    const sys = (process.env.SystemDrive || 'C:').toUpperCase();
    const roots = [];
    for (let c = 68; c <= 90; c++) { // D: to Z:
      const r = String.fromCharCode(c) + ':\\';
      if (r.slice(0, 2) === sys) continue;
      try { if (fs.existsSync(path.join(r, 'DCIM')) || fs.existsSync(path.join(r, 'PRIVATE'))) roots.push(r); } catch { /* not ready */ }
    }
    return roots;
  }
  // Linux/macOS (mainly for testing): mounted volumes.
  const bases = ['/media', '/run/media', '/Volumes', process.env.BOOTH_TEST_MEDIA].filter(Boolean);
  const roots = [];
  for (const b of bases) {
    let items = [];
    try { items = fs.readdirSync(b); } catch { continue; }
    for (const n of items) {
      for (const cand of [path.join(b, n), ...safeList(path.join(b, n)).map(m => path.join(b, n, m))]) {
        if (fs.existsSync(path.join(cand, 'DCIM'))) roots.push(cand);
      }
    }
  }
  return [...new Set(roots)];
}
function safeList(d) { try { return fs.readdirSync(d); } catch { return []; } }

function walkCard(root, folderMode) {
  const out = [];
  const visit = (dir, depth) => {
    for (const n of safeList(dir)) {
      const full = path.join(dir, n);
      let stt;
      try { stt = fs.statSync(full); } catch { continue; }
      if (stt.isDirectory()) { if (depth < 3) visit(full, depth + 1); continue; }
      if (!IMPORTABLE.test(n)) continue;
      out.push({ name: n, size: stt.size, time: stt.mtimeMs, src: full, where: path.relative(root, dir) || '.' });
    }
  };
  if (folderMode) visit(root, 0);
  else for (const d of CARD_DIRS) { const p = path.join(root, ...d.split('/')); if (fs.existsSync(p)) visit(p, 0); }
  return out;
}

function volumeLabel(root) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(path.basename(root));
    const p = spawn('cmd.exe', ['/c', 'vol', root.slice(0, 2)], { windowsHide: true });
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.on('exit', () => {
      const m = out.match(/is (.+)\r?\n/);
      resolve(m && !/has no label/.test(out) ? m[1].trim() : '');
    });
    p.on('error', () => resolve(''));
  });
}

// ---------- MTP (USB cameras with no drive letter) ----------
function runPs(args) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(new Error('Only on Windows'));
    const script = path.join(__dirname, 'import-mtp.ps1');
    const p = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('exit', code => (code === 0 ? resolve(out) : reject(new Error(err.trim() || 'PowerShell failed'))));
  });
}
function parseJson(s, fallback) { try { const v = JSON.parse(s.trim() || 'null'); return v ?? fallback; } catch { return fallback; } }

// ---------- copying ----------
function freeName(folder, name, size) {
  let target = path.join(folder, name);
  const ext = path.extname(name), base = name.slice(0, -ext.length || undefined);
  for (let i = 2; fs.existsSync(target); i++) {
    try { if (fs.statSync(target).size === size) return { target, exists: true }; } catch { /* keep looking */ }
    target = path.join(folder, `${base} (${i})${ext}`);
  }
  return { target, exists: false };
}

function remuxToMp4(src, dest) {
  return new Promise((resolve) => {
    const p = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-i', src,
      '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', dest], { windowsHide: true });
    p.on('exit', code => resolve(code === 0));
    p.on('error', () => resolve(false));
  });
}

async function placeFile(srcPath, item, folder, opts) {
  // Returns the final path in the library, converting AVCHD to MP4.
  let name = item.name;
  if (CONVERT.test(name)) name = name.replace(CONVERT, '.mp4');
  const { target, exists } = freeName(folder, name, CONVERT.test(item.name) ? -1 : item.size);
  if (exists) return { path: target, skipped: true };
  if (CONVERT.test(item.name)) {
    const ok = await remuxToMp4(srcPath, target);
    if (!ok) { name = item.name; const f = freeName(folder, name, item.size); await fs.promises.copyFile(srcPath, f.target); return { path: f.target }; }
  } else if (opts.move) {
    for (let i = 0; ; i++) {
      try { await fs.promises.rename(srcPath, target); break; } catch (e) {
        if (e.code === 'EXDEV') { await fs.promises.copyFile(srcPath, target); await fs.promises.unlink(srcPath); break; }
        if (i > 20) throw e;
        await new Promise(r => setTimeout(r, 250)); // file may still be closing
      }
    }
  } else {
    await fs.promises.copyFile(srcPath, target);
  }
  // Keep the camera's capture time so the library sorts by when it was shot.
  if (item.time) { const t = new Date(item.time); try { fs.utimesSync(target, t, t); } catch { /* fine */ } }
  return { path: target };
}

function setup(getWin) {
  ipcMain.handle('import:sources', async () => {
    const sources = [];
    for (const r of driveRoots()) {
      const label = await volumeLabel(r);
      sources.push({ kind: 'drive', id: r, name: `${label || 'Memory card'} (${r.replace(/\\$/, '')})` });
    }
    if (process.platform === 'win32') {
      try {
        const devs = parseJson(await runPs(['-Mode', 'devices']), []);
        for (const d of [].concat(devs)) sources.push({ kind: 'mtp', id: d, name: `${d} (USB)` });
      } catch (e) { console.error('MTP scan failed', e.message); }
    }
    return sources;
  });

  ipcMain.handle('import:chooseFolder', async () => {
    const r = await dialog.showOpenDialog(getWin(), { title: 'Import from folder', properties: ['openDirectory'] });
    return r.canceled ? null : { kind: 'folder', id: r.filePaths[0], name: r.filePaths[0] };
  });

  ipcMain.handle('import:list', async (e, src) => {
    const ix = readIndex();
    let items;
    if (src.kind === 'mtp') {
      items = parseJson(await runPs(['-Mode', 'list', '-Device', src.id]), []);
      items = [].concat(items).filter(i => IMPORTABLE.test(i.name)).map(i => ({ ...i, time: i.time ? Date.parse(i.time) : null }));
    } else {
      items = walkCard(src.id, src.kind === 'folder');
    }
    for (const it of items) it.imported = !!ix[idKey(it.name, it.size)];
    return items.sort((a, b) => (b.time || 0) - (a.time || 0));
  });

  let cancel = false;
  ipcMain.handle('import:cancel', () => { cancel = true; });

  ipcMain.handle('import:run', async (e, src, items, folder) => {
    cancel = false;
    const win = getWin();
    const ix = readIndex();
    fs.mkdirSync(folder, { recursive: true });
    const progress = (done, current) => win && win.webContents.send('import:progress', { done, total: items.length, current });
    let done = 0, copied = 0, skipped = 0, failed = 0;
    const record = (it, r) => {
      ix[idKey(it.name, it.size)] = Date.now();
      if (r.skipped) skipped++; else copied++;
    };

    if (src.kind === 'mtp') {
      const staging = path.join(os.tmpdir(), 'glowbooth-import');
      fs.mkdirSync(staging, { recursive: true });
      const listFile = path.join(staging, 'want.json');
      const byKey = new Map(items.map(it => [`${it.where}|${it.name}`, it]));
      fs.writeFileSync(listFile, JSON.stringify([...byKey.keys()]));
      const pending = [];
      progress(0, items[0]?.name);
      await new Promise((resolve) => {
        const script = path.join(__dirname, 'import-mtp.ps1');
        const p = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', script,
          '-Mode', 'copy', '-Device', src.id, '-Dest', staging, '-ListFile', listFile], { windowsHide: true });
        let buf = '';
        p.stdout.on('data', (d) => {
          buf += d;
          const lines = buf.split(/\r?\n/);
          buf = lines.pop();
          for (const line of lines) {
            const m = parseJson(line, null);
            if (!m || !m.key) continue;
            const it = byKey.get(m.key);
            if (!it) continue;
            pending.push((async () => {
              try {
                if (!m.ok) throw new Error('copy timed out');
                record(it, await placeFile(m.path, it, folder, { move: true }));
              } catch (err) { failed++; console.error(err); }
              progress(++done, it.name);
            })());
            if (cancel) p.kill();
          }
        });
        p.on('exit', resolve);
        p.on('error', () => { failed = items.length; resolve(); });
      });
      await Promise.all(pending);
    } else {
      for (const it of items) {
        if (cancel) break;
        progress(done, it.name);
        try { record(it, await placeFile(it.src, it, folder, { move: false })); } catch (err) { failed++; console.error(err); }
        done++;
      }
      progress(done, '');
    }
    writeIndex(ix);
    return { copied, skipped, failed, cancelled: cancel };
  });
}

module.exports = { setup };
