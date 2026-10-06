// Main-process side of streaming: screen sources, stream keys, and the ffmpeg process
// that forwards the app's encoded video to Twitch / YouTube / etc.
const { app, ipcMain, desktopCapturer, session, safeStorage } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

function ffmpegPath() {
  if (process.env.BOOTH_FFMPEG) return process.env.BOOTH_FFMPEG;
  if (app.isPackaged) return path.join(process.resourcesPath, 'ffmpeg.exe');
  return process.platform === 'win32' ? path.join(__dirname, '..', 'vendor', 'ffmpeg.exe') : 'ffmpeg';
}

// ---------- stream keys (encrypted with Windows' per-user key) ----------
const secretsFile = () => path.join(app.getPath('userData'), 'stream-keys.json');
function readSecrets() {
  try { return JSON.parse(fs.readFileSync(secretsFile(), 'utf8')); } catch { return {}; }
}
function getKey(id) {
  const v = readSecrets()[id];
  if (!v) return '';
  try {
    return v.enc ? safeStorage.decryptString(Buffer.from(v.data, 'base64')) : v.data;
  } catch { return ''; }
}
function setKey(id, key) {
  const s = readSecrets();
  if (!key) delete s[id];
  else if (safeStorage.isEncryptionAvailable()) s[id] = { enc: true, data: safeStorage.encryptString(key).toString('base64') };
  else s[id] = { enc: false, data: key };
  fs.writeFileSync(secretsFile(), JSON.stringify(s));
}

// ffmpeg's tee muxer splits outputs on '|' and treats \ ' [ ] specially.
const teeEscape = (s) => s.replace(/([|\\'\[\]])/g, '\\$1');

// ---------- screen / window sources ----------
let chosenSource = null;
let wantLoopback = false;

function setup(getWin) {
  session.defaultSession.setDisplayMediaRequestHandler(async (req, cb) => {
    try {
      let src = null;
      const all = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      if (chosenSource) src = all.find(s => s.id === chosenSource);
      if (!src) src = all.find(s => s.id.startsWith('screen')) || all[0];
      const res = { video: src };
      if (wantLoopback && process.platform === 'win32') res.audio = 'loopback';
      cb(res);
    } catch (e) {
      console.error(e);
      cb({});
    }
  });

  ipcMain.handle('capture:sources', async () => {
    const list = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: false });
    return list
      .filter(s => !/Glow Booth/i.test(s.name))
      .map(s => ({ id: s.id, name: s.name, screen: s.id.startsWith('screen'), thumb: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL() }));
  });
  ipcMain.handle('capture:select', (e, id, loopback) => { chosenSource = id; wantLoopback = !!loopback; });

  ipcMain.handle('keys:set', (e, id, key) => setKey(id, key));
  ipcMain.handle('keys:has', (e, ids) => Object.fromEntries(ids.map(id => [id, !!getKey(id)])));

  // ---------- ffmpeg ----------
  let ff = null;
  let stopping = false;

  ipcMain.handle('stream:start', (e, cfg) => {
    if (ff) return { ok: false, error: 'Already live' };
    const outputs = [];
    for (const d of cfg.destinations) {
      const key = getKey(d.id);
      let url = (d.server || '').trim();
      if (!url) continue;
      if (key) url = url.replace(/\/+$/, '') + '/' + key;
      // SRT and custom full URLs are passed through as-is.
      const fmt = url.startsWith('srt://') ? 'mpegts' : 'flv';
      outputs.push(`[f=${fmt}:onfail=ignore]${teeEscape(url)}`);
    }
    if (cfg.recordPath) {
      fs.mkdirSync(path.dirname(cfg.recordPath), { recursive: true });
      outputs.push(`[f=mp4:movflags=+frag_keyframe+empty_moov+default_base_moof:onfail=ignore]${teeEscape(cfg.recordPath.replace(/\\/g, '/'))}`);
    }
    if (!outputs.length) return { ok: false, error: 'No destination has a server address' };

    const args = ['-hide_banner', '-loglevel', 'info', '-stats', '-stats_period', '1',
      // The app's stream already describes its codecs, so skip ffmpeg's slow input probing.
      '-fflags', '+genpts+nobuffer', '-analyzeduration', '500000', '-probesize', '500000',
      '-thread_queue_size', '1024', '-f', 'matroska', '-i', 'pipe:0',
      '-map', '0:v:0', '-map', '0:a:0?'];
    if (cfg.transcode) {
      const kbps = cfg.bitrate;
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
        '-b:v', kbps + 'k', '-maxrate', kbps + 'k', '-bufsize', kbps * 2 + 'k',
        '-g', String(cfg.fps * 2), '-keyint_min', String(cfg.fps * 2), '-sc_threshold', '0', '-r', String(cfg.fps));
    } else {
      args.push('-c:v', 'copy');
    }
    args.push('-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2',
      '-flags', '+global_header', '-f', 'tee', outputs.join('|'));

    stopping = false;
    try {
      ff = spawn(ffmpegPath(), args, { windowsHide: true });
    } catch (err) {
      return { ok: false, error: 'Could not start the streaming engine: ' + err.message };
    }
    const win = getWin();
    let lastErr = '';
    let buf = '';
    ff.stderr.on('data', (d) => {
      buf += d.toString();
      const parts = buf.split(/[\r\n]+/);
      buf = parts.pop();
      for (const line of parts) {
        if (process.env.BOOTH_DEBUG) console.log('FF:', line);
        const t = line.match(/time=\s*(-?[\d:.]+)/);
        if (t && /speed=/.test(line)) {
          const sp = line.match(/speed=\s*([\d.]+)x/);
          win && win.webContents.send('stream:stats', { time: t[1], speed: sp ? +sp[1] : null });
        } else if (/error|failed|refused|denied|invalid|unauthorized|forbidden|timed out/i.test(line)) {
          lastErr = line.trim();
          win && win.webContents.send('stream:log', lastErr);
        }
      }
    });
    ff.stdin.on('error', () => { /* ffmpeg exited; handled in 'exit' */ });
    ff.on('error', (err) => { lastErr = err.message; });
    ff.on('exit', (code) => {
      ff = null;
      win && win.webContents.send('stream:exit', { code, userStopped: stopping, error: lastErr });
    });
    return { ok: true };
  });

  ipcMain.on('stream:chunk', (e, data) => {
    if (ff && ff.stdin.writable) ff.stdin.write(Buffer.from(data));
  });

  ipcMain.handle('stream:stop', () => {
    if (!ff) return;
    stopping = true;
    const p = ff;
    try { p.stdin.end(); } catch { /* already closed */ }
    setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } }, 6000);
  });

  app.on('will-quit', () => { if (ff) try { ff.kill('SIGKILL'); } catch { /* gone */ } });
}

module.exports = { setup };
