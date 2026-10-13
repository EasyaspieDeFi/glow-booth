const { app, BrowserWindow, ipcMain, dialog, shell, session, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const streaming = require('./stream-main');
const importer = require('./import-main');
const gopro = require('./gopro-main');
const editor = require('./editor-main');
const sharing = require('./share-main');

// Keep rendering and encoding at full speed while a game or another window covers the app.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

let win;
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
function saveSettings(s) {
  try { fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); } catch (e) { console.error(e); }
}

function defaultFolder() {
  return path.join(app.getPath('pictures'), 'Glow Booth');
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#111014',
    title: 'Glow Booth',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  // Web Bluetooth device picker: choose the GoPro that Windows just paired.
  gopro.attachChooser(win);
  win.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(() => {
  // Camera and mic are local-only; allow them without a prompt.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
    cb(['media', 'mediaKeySystem', 'fullscreen'].includes(permission));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission) =>
    ['media', 'fullscreen'].includes(permission));
  streaming.setup(() => win);
  importer.setup(() => win);
  gopro.setup(() => win);
  editor.setup(() => win);
  sharing.setup(() => win);
  // Bluetooth pairing prompts (GoPro): the user started the pairing, so confirm it.
  session.defaultSession.setBluetoothPairingHandler((details, cb) => {
    cb({ confirmed: details.pairingKind !== 'providePin' });
  });
  createWindow();
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => globalShortcut.unregisterAll());

ipcMain.handle('settings:load', () => {
  const s = loadSettings();
  if (!s.folder) s.folder = defaultFolder();
  return s;
});
ipcMain.handle('settings:save', (e, s) => saveSettings(s));

ipcMain.handle('folder:choose', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('folder:open', (e, folder) => {
  fs.mkdirSync(folder, { recursive: true });
  return shell.openPath(folder);
});

ipcMain.handle('file:show', (e, file) => shell.showItemInFolder(file));
ipcMain.handle('file:open', (e, file) => shell.openPath(file));

ipcMain.handle('editor:pickAudio', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Add music', properties: ['openFile'],
    filters: [{ name: 'Music', extensions: ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'flac', 'mp4'] }],
  });
  if (r.canceled) return null;
  const f = r.filePaths[0];
  return { path: f, name: path.basename(f), url: pathToFileURL(f).href };
});

// ---------- library ----------
const MEDIA = /\.(jpe?g|png|webp|gif|heic|mp4|webm|mov|m4v|360)$/i;
const VIDEO = /\.(mp4|webm|mov|m4v|360)$/i;
const UNPLAYABLE = /\.(360|heic)$/i; // GoPro MAX 360 originals and iPhone HEIC open in other apps

ipcMain.handle('library:list', (e, folder) => {
  let names = [];
  try { names = fs.readdirSync(folder); } catch { return []; }
  const items = [];
  for (const name of names) {
    if (!MEDIA.test(name)) continue;
    const full = path.join(folder, name);
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      items.push({
        name, path: full, size: st.size, time: st.mtimeMs,
        video: VIDEO.test(name),
        unplayable: UNPLAYABLE.test(name),
        url: pathToFileURL(full).href + '?v=' + Math.round(st.mtimeMs),
      });
    } catch { /* file vanished */ }
  }
  return items.sort((a, b) => b.time - a.time);
});

ipcMain.handle('library:trash', async (e, files) => {
  const failed = [];
  for (const f of files) {
    try { await shell.trashItem(f); } catch { failed.push(f); }
  }
  return failed;
});

ipcMain.handle('library:copy', async (e, files) => {
  const r = await dialog.showOpenDialog(win, { title: 'Copy to folder', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return null;
  const dest = r.filePaths[0];
  for (const f of files) {
    let target = path.join(dest, path.basename(f));
    const ext = path.extname(target), base = target.slice(0, -ext.length);
    for (let i = 2; fs.existsSync(target); i++) target = `${base} (${i})${ext}`;
    fs.copyFileSync(f, target);
  }
  return dest;
});

let watcher;
ipcMain.handle('library:watch', (e, folder) => {
  if (watcher) watcher.close();
  watcher = null;
  try {
    fs.mkdirSync(folder, { recursive: true });
    let t;
    watcher = fs.watch(folder, () => {
      clearTimeout(t);
      t = setTimeout(() => win && win.webContents.send('library:changed'), 500);
    });
  } catch { /* folder not watchable; manual refresh still works */ }
});

ipcMain.handle('file:save', async (e, folder, name, data, opts = {}) => {
  fs.mkdirSync(folder, { recursive: true });
  const full = path.join(folder, name);
  fs.writeFileSync(full, Buffer.from(data));
  // Chromium records MP4 audio as Opus; Instagram and others want AAC, so convert the audio track.
  if (opts.toAac) await toAac(full);
  return full;
});

function ffmpegBin() {
  if (process.env.BOOTH_FFMPEG) return process.env.BOOTH_FFMPEG;
  if (app.isPackaged) return path.join(process.resourcesPath, 'ffmpeg.exe');
  return process.platform === 'win32' ? path.join(__dirname, '..', 'vendor', 'ffmpeg.exe') : 'ffmpeg';
}
function toAac(file) {
  return new Promise((resolve) => {
    const tmp = file.replace(/(\.\w+)$/, '.converting$1');
    const p = require('child_process').spawn(ffmpegBin(), ['-hide_banner', '-loglevel', 'error', '-y', '-i', file,
      '-map', '0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', tmp], { windowsHide: true });
    p.on('error', () => resolve(false));
    p.on('exit', (code) => {
      if (code === 0) { try { fs.renameSync(tmp, file); return resolve(true); } catch { /* keep original */ } }
      try { fs.unlinkSync(tmp); } catch { /* none */ }
      resolve(false);
    });
  });
}

// Optional: let the clicker fire even when the app window isn't focused.
ipcMain.handle('shortcuts:set', (e, map) => {
  globalShortcut.unregisterAll();
  const failed = [];
  for (const [action, accel] of Object.entries(map || {})) {
    if (!accel) continue;
    try {
      const ok = globalShortcut.register(accel, () => win && win.webContents.send('shortcut', action));
      if (!ok) failed.push(accel);
    } catch { failed.push(accel); }
  }
  return failed;
});

ipcMain.handle('window:fullscreen', () => {
  win.setFullScreen(!win.isFullScreen());
  return win.isFullScreen();
});
