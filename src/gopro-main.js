// GoPro HERO7 Black / MAX over the camera's own WiFi network (legacy GoPro HTTP API at 10.5.5.9):
// join the network, shutter, mode, live preview (UDP MPEG-TS -> JPEG frames), and downloads.
const { app, ipcMain, safeStorage } = require('electron');
const { spawn, execFile } = require('child_process');
const dgram = require('dgram');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const CAM = process.env.BOOTH_GOPRO_HOST || '10.5.5.9';

function ffmpegPath() {
  if (process.env.BOOTH_FFMPEG) return process.env.BOOTH_FFMPEG;
  if (app.isPackaged) return path.join(process.resourcesPath, 'ffmpeg.exe');
  return process.platform === 'win32' ? path.join(__dirname, '..', 'vendor', 'ffmpeg.exe') : 'ffmpeg';
}

// gopro-pair.exe (native/gopro-pair.cs) bonds the camera with Windows. GoPros only take Bluetooth
// commands over an encrypted link, so without this every GATT write fails with an authentication error.
function pairTool() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'gopro-pair.exe');
  return path.join(__dirname, '..', '..', 'gopro-pair.exe');
}
function winPair(cmd, name, seconds) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ ok: true, status: 'NotWindows' });
    const args = cmd === 'scan' ? ['scan', String(seconds || 8)] : [cmd, name || '*', String(seconds || 25)];
    execFile(pairTool(), args, { windowsHide: true, timeout: ((seconds || 25) + 40) * 1000 }, (err, out) => {
      const lines = String(out || '').trim().split(/\r?\n/).filter(Boolean);
      try { resolve(JSON.parse(lines[lines.length - 1])); } catch { resolve({ ok: false, error: err ? err.message : 'Pairing tool gave no answer' }); }
    });
  });
}

// Web Bluetooth device chooser state (see attachChooser).
const chooser = { pairing: false, name: '', failed: false, devices: [], callback: null, timer: null };
function pickDevice() {
  if (!chooser.callback || chooser.pairing) return;
  const done = (id) => { clearTimeout(chooser.timer); const cb = chooser.callback; Object.assign(chooser, { callback: null, timer: null, devices: [], failed: false }); cb(id); };
  if (chooser.failed) return done('');
  const want = chooser.name;
  const cam = want ? chooser.devices.find(d => d.deviceName === want) : chooser.devices.find(d => /gopro/i.test(d.deviceName || ''));
  if (cam) done(cam.deviceId);
}
function attachChooser(win) {
  win.webContents.on('select-bluetooth-device', (event, devices, callback) => {
    event.preventDefault();
    chooser.devices = devices;
    if (chooser.callback !== callback) {
      chooser.callback = callback;
      clearTimeout(chooser.timer);
      // Pairing can take up to ~30 s; give up a while after that.
      chooser.timer = setTimeout(() => { if (chooser.callback === callback) { chooser.callback = null; callback(''); } }, 70000);
    }
    pickDevice();
  });
}

function get(urlPath, { port = 80, timeout = 4000, json = true } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: CAM, port, path: urlPath, timeout }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', d => { body += d; });
      res.on('end', () => {
        if (res.statusCode >= 400) return reject(new Error('Camera said ' + res.statusCode));
        if (!json) return resolve(body);
        try { resolve(JSON.parse(body || '{}')); } catch { resolve({}); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('The camera did not answer')));
    req.on('error', reject);
  });
}

function netsh(args) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve('');
    execFile('netsh', args, { windowsHide: true }, (err, out) => resolve(String(out || '')));
  });
}

let model = '';
let previousSsid = '';
const isMax = () => /max/i.test(model);

async function camInfo() {
  const info = await get('/gp/gpControl', { timeout: 2500 });
  model = info?.info?.model_name || model || 'GoPro';
  return { model, firmware: info?.info?.firmware_version || '' };
}

const xmlEscape = (s) => s.replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

function setup(getWin) {
  const send = (ch, data) => { const w = getWin(); w && w.webContents.send(ch, data); };

  // The camera's WiFi password, encrypted with the Windows user's key (like the stream keys).
  const passFile = () => path.join(app.getPath('userData'), 'gopro-wifi.json');
  ipcMain.handle('gopro:getPass', () => {
    try {
      const v = JSON.parse(fs.readFileSync(passFile(), 'utf8'));
      return v.enc ? safeStorage.decryptString(Buffer.from(v.data, 'base64')) : (v.data || '');
    } catch { return ''; }
  });
  ipcMain.handle('gopro:setPass', (e, pass) => {
    if (!pass) { try { fs.unlinkSync(passFile()); } catch { /* none */ } return; }
    const v = safeStorage.isEncryptionAvailable()
      ? { enc: true, data: safeStorage.encryptString(pass).toString('base64') }
      : { enc: false, data: pass };
    fs.writeFileSync(passFile(), JSON.stringify(v));
  });

  ipcMain.handle('gopro:winScan', (e, seconds) => winPair('scan', '', seconds));
  // While Windows pairs, the Web Bluetooth chooser (opened at the same time, inside the click) waits
  // and then picks exactly the camera that was paired.
  const pairWith = async (cmd, name, seconds) => {
    chooser.pairing = true;
    chooser.name = '';
    const r = await winPair(cmd, name, seconds);
    chooser.pairing = false;
    chooser.name = r.ok && r.device ? r.device.name : '';
    chooser.failed = !r.ok;
    pickDevice();
    // Paired but not seen over Bluetooth yet: the camera is probably off, so don't keep the user waiting long.
    if (chooser.callback) {
      const cb = chooser.callback;
      clearTimeout(chooser.timer);
      chooser.timer = setTimeout(() => { if (chooser.callback === cb) { chooser.callback = null; cb(''); } }, 20000);
    }
    return r;
  };
  ipcMain.handle('gopro:winPair', (e, name, seconds) => pairWith('pair', name, seconds));
  ipcMain.handle('gopro:winRepair', (e, name, seconds) => pairWith('repair', name, seconds));

  ipcMain.handle('gopro:networks', async () => {
    const out = await netsh(['wlan', 'show', 'networks']);
    const ssids = [...out.matchAll(/^SSID \d+ : (.+)$/gm)].map(m => m[1].trim()).filter(Boolean);
    // GoPro networks look like "GP12345678" or carry the model name.
    return [...new Set(ssids)].sort((a, b) => (/^GP|gopro|hero|max/i.test(b) ? 1 : 0) - (/^GP|gopro|hero|max/i.test(a) ? 1 : 0));
  });

  ipcMain.handle('gopro:connect', async (e, ssid, password) => {
    // Already on the camera's network?
    try { return { ok: true, ...(await camInfo()) }; } catch { /* not yet */ }
    if (process.platform !== 'win32') return { ok: false, error: 'Joining WiFi from the app only works on Windows' };
    if (!ssid) return { ok: false, error: 'Pick your GoPro\'s WiFi network first' };
    const iface = await netsh(['wlan', 'show', 'interfaces']);
    const cur = iface.match(/^\s*SSID\s*: (.+)$/m);
    if (cur && cur[1].trim() !== ssid) previousSsid = cur[1].trim();
    const profile = `<?xml version="1.0"?>
<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">
  <name>${xmlEscape(ssid)}</name>
  <SSIDConfig><SSID><name>${xmlEscape(ssid)}</name></SSID></SSIDConfig>
  <connectionType>ESS</connectionType>
  <connectionMode>manual</connectionMode>
  <MSM><security>
    <authEncryption><authentication>WPA2PSK</authentication><encryption>AES</encryption><useOneX>false</useOneX></authEncryption>
    <sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>${xmlEscape(password || '')}</keyMaterial></sharedKey>
  </security></MSM>
</WLANProfile>`;
    const file = path.join(os.tmpdir(), 'glowbooth-gopro-wifi.xml');
    fs.writeFileSync(file, profile);
    await netsh(['wlan', 'add', 'profile', `filename=${file}`, 'user=current']);
    try { fs.unlinkSync(file); } catch { /* fine */ }
    // The camera's WiFi can take a few seconds to appear after it's switched on, so keep asking.
    for (let i = 0; i < 30; i++) {
      if (i % 6 === 0) await netsh(['wlan', 'connect', `name=${ssid}`, `ssid=${ssid}`]);
      await new Promise(r => setTimeout(r, 1000));
      try { return { ok: true, ...(await camInfo()) }; } catch { /* keep waiting */ }
    }
    return { ok: false, error: 'Could not reach the camera. Check the password and that the GoPro\'s WiFi (Connections > Connect Device > GoPro App) is on.' };
  });

  ipcMain.handle('gopro:disconnect', async () => {
    stopPreview();
    if (process.platform !== 'win32') return;
    await netsh(['wlan', 'disconnect']);
    if (previousSsid) await netsh(['wlan', 'connect', `name=${previousSsid}`]);
  });

  ipcMain.handle('gopro:status', async () => {
    try { return { ok: true, ...(await camInfo()) }; } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('gopro:shutter', async (e, on) => {
    await get(`/gp/gpControl/command/shutter?p=${on ? 1 : 0}`);
  });

  ipcMain.handle('gopro:mode', async (e, mode) => {
    const n = { video: 0, photo: 1, burst: 2 }[mode] ?? 1;
    await get(isMax() ? `/gp/gpControl/command/set_mode?p=${1000 + n}` : `/gp/gpControl/command/mode?p=${n}`);
  });

  ipcMain.handle('gopro:media', async () => {
    const list = await get('/gp/gpMediaList', { port: 8080, timeout: 10000 });
    const items = [];
    for (const dir of list.media || []) {
      for (const f of dir.fs || []) {
        items.push({
          dir: dir.d, name: f.n, size: +f.s || 0, time: f.mod ? +f.mod * 1000 : null,
          thumb: `http://${CAM}/gp/gpMediaMetadata?p=${encodeURIComponent(dir.d + '/' + f.n)}`,
        });
      }
    }
    return items.sort((a, b) => (b.time || 0) - (a.time || 0));
  });

  ipcMain.handle('gopro:download', async (e, items, folder) => {
    fs.mkdirSync(folder, { recursive: true });
    let done = 0, failed = 0;
    for (const it of items) {
      send('gopro:progress', { done, total: items.length, current: it.name });
      let target = path.join(folder, it.name);
      const ext = path.extname(it.name), base = it.name.slice(0, -ext.length);
      for (let i = 2; fs.existsSync(target); i++) {
        if (fs.statSync(target).size === it.size) break;
        target = path.join(folder, `${base} (${i})${ext}`);
      }
      if (fs.existsSync(target) && fs.statSync(target).size === it.size) { done++; continue; }
      try {
        await new Promise((resolve, reject) => {
          const tmp = target + '.part';
          const req = http.get({ host: CAM, port: 8080, path: `/videos/DCIM/${it.dir}/${encodeURIComponent(it.name)}`, timeout: 15000 }, (res) => {
            if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
            const out = fs.createWriteStream(tmp);
            let got = 0, last = 0;
            res.on('data', (d) => {
              got += d.length;
              if (Date.now() - last > 300) { last = Date.now(); send('gopro:progress', { done, total: items.length, current: it.name, bytes: got, size: it.size }); }
            });
            res.pipe(out);
            out.on('finish', () => { fs.renameSync(tmp, target); resolve(); });
            out.on('error', reject);
          });
          req.on('timeout', () => req.destroy(new Error('Download stalled')));
          req.on('error', reject);
        });
        if (it.time) { const t = new Date(it.time); try { fs.utimesSync(target, t, t); } catch { /* fine */ } }
      } catch (err) { failed++; console.error(err); }
      done++;
    }
    send('gopro:progress', { done, total: items.length, current: '' });
    return { done, failed };
  });

  // ---------- live preview ----------
  let ff = null, keepAlive = null, sock = null;
  function stopPreview() {
    clearInterval(keepAlive); keepAlive = null;
    if (sock) { try { sock.close(); } catch { /* closed */ } sock = null; }
    if (ff) { try { ff.kill('SIGKILL'); } catch { /* gone */ } ff = null; }
    get(`/gp/gpControl/execute?p1=gpStream&c1=stop`).catch(() => {});
  }
  ipcMain.handle('gopro:preview', async (e, on) => {
    stopPreview();
    if (!on) return { ok: true };
    try {
      await get(isMax() ? '/gp/gpControl/execute?p1=gpStream&c1=restart' : '/gp/gpControl/execute?p1=gpStream&a1=proto_v2&c1=restart');
    } catch (err) { return { ok: false, error: err.message }; }
    // The camera stops streaming unless it hears from us every few seconds. The stream is received on
    // the same socket the keep-alives go out of (port 8554), so Windows Firewall treats it as a reply
    // instead of blocking it as unsolicited incoming traffic, and the packets are fed to ffmpeg's stdin.
    ff = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-fflags', 'nobuffer', '-flags', 'low_delay',
      '-probesize', '65536', '-analyzeduration', '1000000', '-f', 'mpegts', '-i', 'pipe:0',
      '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '5', '-r', '20', 'pipe:1'], { windowsHide: true });
    ff.stdin.on('error', () => { /* ffmpeg exited */ });
    sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('message', (msg) => { if (ff && ff.stdin.writable) ff.stdin.write(msg); });
    sock.on('error', (err) => console.error('gopro preview socket', err));
    await new Promise((resolve) => { sock.once('listening', resolve); sock.once('error', resolve); sock.bind(8554); });
    const ping = () => sock && sock.send('_GPHD_:0:0:2:0.000000\n', 8554, CAM, () => {});
    ping();
    keepAlive = setInterval(ping, 2500);
    let buf = Buffer.alloc(0);
    ff.stdout.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      // Split the MJPEG stream into individual JPEG frames (FFD8 ... FFD9).
      for (;;) {
        const start = buf.indexOf(Buffer.from([0xff, 0xd8]));
        if (start < 0) { buf = Buffer.alloc(0); break; }
        const end = buf.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
        if (end < 0) { buf = buf.subarray(start); break; }
        send('gopro:frame', buf.subarray(start, end + 2));
        buf = buf.subarray(end + 2);
      }
    });
    const proc = ff;
    proc.on('exit', () => { if (ff === proc) ff = null; });
    return { ok: true };
  });

  app.on('will-quit', stopPreview);
}

module.exports = { setup, attachChooser };
