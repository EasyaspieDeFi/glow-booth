// Main-process side of sharing: send files to a phone over Wi-Fi (QR code), make platform-sized
// copies with a watermark, post directly to Telegram, Bluesky and Discord, and hand off to X.
// Account logins are stored encrypted on this PC only (safeStorage = Windows DPAPI) and never
// leave the main process; the window only learns whether an account is connected.
const { app, ipcMain, shell, clipboard, nativeImage, safeStorage } = require('electron');
const { spawn } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');
const qrcode = require('./qrcode-generator');

// Booth appliances (photo-booth-kiosk) start through kiosk-main.js. Guests never log in there.
const KIOSK = /kiosk-main\.js$/.test((require.main && require.main.filename) || '') && process.env.GLOWBOOTH_KIOSK !== '0';

function ffmpegPath() {
  if (process.env.BOOTH_FFMPEG) return process.env.BOOTH_FFMPEG;
  if (app.isPackaged) return path.join(process.resourcesPath, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  return process.platform === 'win32' ? path.join(__dirname, '..', 'vendor', 'ffmpeg.exe') : 'ffmpeg';
}
function ffmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', ...args], { windowsHide: true });
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('exit', code => code === 0 ? resolve() : reject(new Error(err.trim().split('\n').pop() || 'ffmpeg failed')));
  });
}
// Width and height of the first video stream, from `ffmpeg -i` (we don't ship ffprobe).
function videoSize(file) {
  return new Promise((resolve) => {
    const p = spawn(ffmpegPath(), ['-hide_banner', '-i', file], { windowsHide: true });
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('error', () => resolve(null));
    p.on('exit', () => {
      const m = /Video:.*?\b(\d{2,5})x(\d{2,5})\b/.exec(err);
      if (!m) return resolve(null);
      let w = +m[1], h = +m[2];
      if (/rotate\s*:\s*-?(90|270)|displaymatrix: rotation of -?(90|270)/.test(err)) [w, h] = [h, w];
      resolve({ width: w, height: h });
    });
  });
}

const VIDEO = /\.(mp4|webm|mov|m4v)$/i;
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };
const mimeOf = (f) => MIME[path.extname(f).toLowerCase()] || 'application/octet-stream';

// ---------- 1. Phone handoff: a one-time web page on this PC's Wi-Fi ----------
// The phone scans the QR code, the page shows the photos/videos with save buttons. Files never
// leave the local network. The link has a random secret, only serves the chosen files, and
// stops after 20 minutes or when the share window closes.
let lan = null; // { server, token, files, timer }

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/^169\.254\./.test(a.address)) continue; // no network (self-assigned)
      if (/vEthernet|VirtualBox|VMware|WSL|Hyper-V|docker|br-|veth/i.test(name)) continue;
      out.push({ name, address: a.address });
    }
  }
  // Prefer home-network ranges, Wi-Fi first.
  const rank = (x) => (/^192\.168\./.test(x.address) ? 0 : /^10\./.test(x.address) ? 1 : 2) + (/wi-?fi|wlan|wireless/i.test(x.name) ? 0 : 0.5);
  return out.sort((a, b) => rank(a) - rank(b));
}

function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }

function phonePage() {
  const items = lan.files.map((f, i) => {
    const name = esc(path.basename(f));
    const src = `/${lan.token}/f/${i}/${encodeURIComponent(path.basename(f))}`;
    const dl = `/${lan.token}/d/${i}/${encodeURIComponent(path.basename(f))}`;
    const media = VIDEO.test(f)
      ? `<video src="${src}" controls playsinline preload="metadata"></video>`
      : `<img src="${src}" alt="${name}">`;
    return `<figure>${media}<a class="btn" href="${dl}" download="${name}">Save ${VIDEO.test(f) ? 'video' : 'photo'}</a></figure>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Glow Booth</title><style>
body{margin:0;background:#111014;color:#f2eef6;font:16px/1.4 system-ui,sans-serif;padding:16px}
h1{font-size:20px;margin:4px 0 4px}p{color:#a49cb0;margin:0 0 16px;font-size:14px}
figure{margin:0 0 22px}img,video{width:100%;border-radius:10px;display:block;background:#000}
.btn{display:block;text-align:center;margin-top:8px;padding:12px;border-radius:24px;background:#ff6fa8;color:#111;font-weight:700;text-decoration:none}
</style></head><body><h1>From Glow Booth</h1>
<p>iPhone: press and hold a photo, then tap "Save to Photos" or "Share" to send it to Snapchat, Instagram or a friend. Android: tap Save, then share from your gallery.</p>
${items}</body></html>`;
}

function lanHandler(req, res) {
  // A malformed link from another device on the network must not crash the app.
  try { serveLan(req, res); } catch { try { res.writeHead(400); res.end('Bad request'); } catch { /* closed */ } }
}
function serveLan(req, res) {
  const parts = decodeURIComponent((req.url || '').split('?')[0]).split('/').filter(Boolean);
  const got = Buffer.from(parts[0] || ''), want = lan ? Buffer.from(lan.token) : null;
  const okToken = want && got.length === want.length && crypto.timingSafeEqual(got, want);
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !okToken) { res.writeHead(404); return res.end('Not found'); }
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (parts.length === 1) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(phonePage());
  }
  const file = lan.files[+parts[2]];
  if (!file || !['f', 'd'].includes(parts[1])) { res.writeHead(404); return res.end('Not found'); }
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404); return res.end('Gone'); }
  const headers = { 'Content-Type': mimeOf(file), 'Accept-Ranges': 'bytes' };
  if (parts[1] === 'd') headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`;
  // Range support so phones can play and seek videos.
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  let start = 0, end = st.size - 1, code = 200;
  if (m) {
    if (m[1] === '') { start = Math.max(0, st.size - +m[2]); } else { start = +m[1]; if (m[2]) end = Math.min(+m[2], end); }
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    code = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(code, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file, { start, end }).pipe(res);
}

function lanStop() {
  if (!lan) return;
  clearTimeout(lan.timer);
  lan.server.close();
  if (lan.server.closeAllConnections) lan.server.closeAllConnections();
  lan = null;
}

async function lanStart(files) {
  lanStop();
  files = files.filter(f => { try { return fs.statSync(f).isFile(); } catch { return false; } });
  if (!files.length) throw new Error('No files to share');
  const addrs = lanAddresses();
  if (!addrs.length) return { error: 'This PC is not on a Wi-Fi or home network right now.' };
  const server = http.createServer(lanHandler);
  // Fixed port first so the Windows firewall rule from the first time keeps working.
  const port = await new Promise((resolve, reject) => {
    const tryPort = (p) => {
      server.once('error', (e) => (e.code === 'EADDRINUSE' && p) ? tryPort(0) : reject(e));
      server.listen(p, '0.0.0.0', () => resolve(server.address().port));
    };
    tryPort(48080);
  });
  lan = { server, token: crypto.randomBytes(12).toString('base64url'), files, timer: null };
  lan.timer = setTimeout(lanStop, 20 * 60 * 1000);
  const links = addrs.map(a => ({ ...a, url: `http://${a.address}:${port}/${lan.token}` }));
  return { links, qr: qrSvg(links[0].url), expiresMin: 20 };
}

function qrSvg(text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
}

// ---------- 2. Platform-sized copies with an optional @handle watermark ----------
const PRESETS = {
  original: null,
  story: { w: 1080, h: 1920, label: 'Story' },  // Snapchat, IG/FB Stories, Reels, TikTok
  feed: { w: 1080, h: 1350, label: 'Feed' },    // Instagram / Facebook feed
  square: { w: 1080, h: 1080, label: 'Square' },
  wide: { w: 1920, h: 1080, label: 'Wide' },    // X / YouTube / Telegram video
};

function uniquePath(p) {
  const ext = path.extname(p), base = p.slice(0, -ext.length);
  for (let i = 2; fs.existsSync(p); i++) p = `${base} ${i}${ext}`;
  return p;
}

// watermark: PNG bytes drawn by the window (so fonts match the app), or null.
async function makeCopy(file, presetId, watermark, pos = 'br') {
  const preset = PRESETS[presetId];
  if (!preset && !watermark) return file;
  const video = VIDEO.test(file);
  const ext = video ? '.mp4' : '.jpg';
  const tag = preset ? preset.label : 'Watermarked';
  const out = uniquePath(path.join(path.dirname(file), `${path.basename(file, path.extname(file))} (${tag})${ext}`));
  const args = ['-i', file];
  let wmFile = null;
  if (watermark) {
    wmFile = path.join(os.tmpdir(), `glowbooth-wm-${process.pid}-${Date.now()}.png`);
    fs.writeFileSync(wmFile, Buffer.from(watermark));
    args.push('-i', wmFile);
  }
  const chain = [];
  if (preset) {
    const a = preset.w / preset.h;
    // Center-crop to the target shape, then scale to the platform's size.
    chain.push(`[0:v]crop='if(gt(iw/ih,${a}),trunc(ih*${a}/2)*2,iw)':'if(gt(iw/ih,${a}),ih,trunc(iw/${a}/2)*2)',scale=${preset.w}:${preset.h},setsar=1[base]`);
  } else {
    chain.push('[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1[base]');
  }
  let last = 'base';
  if (watermark) {
    // Watermark width = 30% of the picture, 3% margin.
    const size = preset ? { width: preset.w, height: preset.h } : await videoSize(file);
    if (!size) throw new Error('Could not read this file');
    const ww = Math.max(2, Math.round(size.width * 0.3 / 2) * 2);
    chain.push(`[1:v]scale=${ww}:-1[wm]`);
    const x = pos.includes('l') ? 'main_w*0.03' : 'main_w-overlay_w-main_w*0.03';
    const y = pos.includes('t') ? 'main_h*0.03' : 'main_h-overlay_h-main_h*0.03';
    chain.push(`[base][wm]overlay=x='${x}':y='${y}'[out]`);
    last = 'out';
  }
  args.push('-filter_complex', chain.join(';'), '-map', `[${last}]`);
  if (video) {
    args.push('-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart');
  } else {
    args.push('-frames:v', '1', '-q:v', '2');
  }
  args.push(out);
  try { await ffmpeg(args); } finally { if (wmFile) try { fs.unlinkSync(wmFile); } catch { /* gone */ } }
  return out;
}

// JPEG under maxBytes (Bluesky allows ~1 MB per image, X 5 MB).
function jpegUnder(file, maxBytes) {
  let img = nativeImage.createFromPath(file);
  if (img.isEmpty()) throw new Error('Could not read this image');
  if (img.getSize().width > 2048) img = img.resize({ width: 2048, quality: 'best' });
  for (;;) {
    for (const q of [90, 80, 70, 60, 50]) {
      const buf = img.toJPEG(q);
      if (buf.length <= maxBytes) return { buf, ...img.getSize() };
    }
    const w = Math.round(img.getSize().width * 0.75);
    if (w < 400) throw new Error('This image is too large to post');
    img = img.resize({ width: w, quality: 'best' });
  }
}

// ---------- 3. Accounts (encrypted on this PC) ----------
const accountsFile = () => path.join(app.getPath('userData'), 'share-accounts.json');
function readAccounts() {
  try {
    const raw = JSON.parse(fs.readFileSync(accountsFile(), 'utf8'));
    const json = raw.enc ? safeStorage.decryptString(Buffer.from(raw.data, 'base64')) : raw.data;
    return JSON.parse(json);
  } catch { return {}; }
}
function writeAccounts(a) {
  const json = JSON.stringify(a);
  const raw = safeStorage.isEncryptionAvailable()
    ? { enc: true, data: safeStorage.encryptString(json).toString('base64') }
    : { enc: false, data: json };
  fs.writeFileSync(accountsFile(), JSON.stringify(raw), { mode: 0o600 });
}
function setAccount(id, v) {
  const a = readAccounts();
  if (v) a[id] = v; else delete a[id];
  writeAccounts(a);
}
// What the window may see: names only, never tokens or passwords.
function accountSummary() {
  const a = readAccounts();
  return {
    kiosk: KIOSK,
    x: { name: 'opens in your browser, free', free: true },
    telegram: a.telegram ? { name: a.telegram.title || a.telegram.chat } : null,
    bluesky: a.bluesky ? { name: '@' + a.bluesky.handle } : null,
    discord: a.discord ? { name: a.discord.name || 'Webhook' } : null,
    encrypted: safeStorage.isEncryptionAvailable(),
  };
}

async function readJson(res) {
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text }; }
  if (!res.ok) {
    const msg = body.detail || body.description || body.message || body.error_description || body.error ||
      (body.errors && body.errors[0] && (body.errors[0].message || body.errors[0].detail)) || body.title || text.slice(0, 200);
    const err = new Error(`${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
    err.status = res.status;
    throw err;
  }
  return body;
}
const fileBlob = (file, type) => new Blob([fs.readFileSync(file)], { type: type || mimeOf(file) });

// ----- Telegram: a bot the creator made with @BotFather posts to their channel -----
async function telegramConnect({ token, chat }) {
  token = (token || '').trim(); chat = (chat || '').trim();
  if (!/^\d+:[\w-]{30,}$/.test(token)) throw new Error('That bot token doesn\'t look right. Copy it from @BotFather.');
  if (/^https?:\/\/t\.me\//.test(chat)) chat = '@' + chat.split('/').pop();
  if (/^[a-z]\w{3,}$/i.test(chat)) chat = '@' + chat;
  const me = await readJson(await fetch(`https://api.telegram.org/bot${token}/getMe`));
  const c = await readJson(await fetch(`https://api.telegram.org/bot${token}/getChat?chat_id=${encodeURIComponent(chat)}`));
  const title = c.result.title || (c.result.username && '@' + c.result.username) || chat;
  setAccount('telegram', { token, chat: String(c.result.id), title, username: c.result.username || '', bot: me.result.username });
  return title;
}
async function telegramPost(files, caption, adult) {
  const t = readAccounts().telegram;
  if (!t) throw new Error('Connect Telegram first');
  const MAX = 50 * 1024 * 1024;
  for (const f of files) if (fs.statSync(f).size > MAX) throw new Error(`${path.basename(f)} is over Telegram's 50 MB limit for bots. Try a Story/Feed copy.`);
  const api = (m) => `https://api.telegram.org/bot${t.token}/${m}`;
  const one = async (f, i) => {
    const fd = new FormData();
    fd.append('chat_id', t.chat);
    if (i === 0 && caption) fd.append('caption', caption.slice(0, 1024));
    if (adult) fd.append('has_spoiler', 'true'); // blurred until tapped
    const video = VIDEO.test(f);
    if (!video && fs.statSync(f).size > 10 * 1024 * 1024) {
      fd.append('photo', new Blob([jpegUnder(f, 9.5 * 1024 * 1024).buf], { type: 'image/jpeg' }), 'photo.jpg');
    } else fd.append(video ? 'video' : 'photo', fileBlob(f), path.basename(f));
    if (video) fd.append('supports_streaming', 'true');
    return readJson(await fetch(api(video ? 'sendVideo' : 'sendPhoto'), { method: 'POST', body: fd }));
  };
  if (files.length === 1) {
    const r = await one(files[0], 0);
    return linkTelegram(t, r.result.message_id);
  }
  // Albums: up to 10 per message.
  let first = null;
  for (let s = 0; s < files.length; s += 10) {
    const group = files.slice(s, s + 10);
    const fd = new FormData();
    fd.append('chat_id', t.chat);
    fd.append('media', JSON.stringify(group.map((f, i) => ({
      type: VIDEO.test(f) ? 'video' : 'photo', media: `attach://f${i}`,
      ...(s === 0 && i === 0 && caption ? { caption: caption.slice(0, 1024) } : {}),
      ...(adult ? { has_spoiler: true } : {}),
    }))));
    group.forEach((f, i) => fd.append(`f${i}`, fileBlob(f), path.basename(f)));
    const r = await readJson(await fetch(api('sendMediaGroup'), { method: 'POST', body: fd }));
    if (!first) first = r.result[0].message_id;
  }
  return linkTelegram(t, first);
}
function linkTelegram(t, id) {
  if (t.username) return `https://t.me/${t.username}/${id}`;
  if (/^-100\d+$/.test(t.chat)) return `https://t.me/c/${t.chat.slice(4)}/${id}`;
  return null;
}

// ----- Discord: a channel webhook -----
async function discordConnect({ url }) {
  url = (url || '').trim();
  if (!/^https:\/\/(discord|discordapp|ptb\.discord|canary\.discord)\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(url)) {
    throw new Error('Paste the webhook URL from Discord: Channel settings > Integrations > Webhooks > Copy URL.');
  }
  const info = await readJson(await fetch(url));
  const name = info.name ? `${info.name}` : 'Webhook';
  setAccount('discord', { url, name });
  return name;
}
async function discordPost(files, caption, adult) {
  const d = readAccounts().discord;
  if (!d) throw new Error('Connect Discord first');
  const MAX = 10 * 1024 * 1024;
  for (const f of files) if (fs.statSync(f).size > MAX) throw new Error(`${path.basename(f)} is over Discord's 10 MB upload limit. Try a smaller copy.`);
  for (let s = 0; s < files.length; s += 10) {
    const group = files.slice(s, s + 10);
    const fd = new FormData();
    fd.append('payload_json', JSON.stringify({ content: s === 0 ? (caption || '').slice(0, 2000) : '' }));
    group.forEach((f, i) => fd.append(`files[${i}]`, fileBlob(f), (adult ? 'SPOILER_' : '') + path.basename(f)));
    await readJson(await fetch(d.url + '?wait=true', { method: 'POST', body: fd }));
  }
  return null;
}

// ----- Bluesky: handle + app password (Settings > Privacy and security > App passwords) -----
async function bskySession(b) {
  const r = await readJson(await fetch(`${b.service}/xrpc/com.atproto.server.createSession`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: b.handle, password: b.password }),
  }));
  const svc = ((r.didDoc && r.didDoc.service) || []).find(s => s.id === '#atproto_pds');
  return { did: r.did, handle: r.handle, jwt: r.accessJwt, pds: (svc && svc.serviceEndpoint) || b.service, emailConfirmed: r.emailConfirmed };
}
async function blueskyConnect({ handle, password, service }) {
  handle = (handle || '').trim().replace(/^@/, '');
  if (handle && !handle.includes('.')) handle += '.bsky.social';
  password = (password || '').trim();
  service = (service || 'https://bsky.social').trim().replace(/\/$/, '');
  if (!/^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i.test(password)) {
    throw new Error('Use an app password (looks like abcd-efgh-ijkl-mnop), not your main password. Make one in Bluesky: Settings > Privacy and security > App passwords.');
  }
  const s = await bskySession({ handle, password, service });
  setAccount('bluesky', { handle: s.handle, password, service });
  return '@' + s.handle;
}
async function blueskyPost(files, caption, adultLevel, onProgress) {
  const b = readAccounts().bluesky;
  if (!b) throw new Error('Connect Bluesky first');
  const s = await bskySession(b);
  const auth = { Authorization: `Bearer ${s.jwt}` };
  const videos = files.filter(f => VIDEO.test(f)), photos = files.filter(f => !VIDEO.test(f));
  if (videos.length > 1 || (videos.length && photos.length)) throw new Error('Bluesky posts hold one video, or up to 4 photos.');
  if (photos.length > 4) throw new Error('Bluesky posts hold up to 4 photos. Select fewer.');
  let embed;
  if (videos.length) {
    const f = videos[0];
    if (fs.statSync(f).size > 100 * 1024 * 1024) throw new Error('Bluesky videos must be under 100 MB.');
    if (s.emailConfirmed === false) throw new Error('Bluesky needs you to verify your email before you can post videos.');
    const host = new URL(s.pds).host;
    const sa = await readJson(await fetch(`${s.pds}/xrpc/com.atproto.server.getServiceAuth?aud=${encodeURIComponent('did:web:' + host)}&lxm=com.atproto.repo.uploadBlob&exp=${Math.floor(Date.now() / 1000) + 1800}`, { headers: auth }));
    const body = fs.readFileSync(f);
    onProgress && onProgress('Uploading video to Bluesky…');
    let job = await fetch(`https://video.bsky.app/xrpc/app.bsky.video.uploadVideo?did=${encodeURIComponent(s.did)}&name=${encodeURIComponent(crypto.randomBytes(6).toString('hex') + '.mp4')}`, {
      method: 'POST', headers: { Authorization: `Bearer ${sa.token}`, 'Content-Type': 'video/mp4' }, body,
    }).then(r => r.json());
    let blob = job.blob || (job.jobStatus && job.jobStatus.blob);
    const jobId = job.jobId || (job.jobStatus && job.jobStatus.jobId);
    if (!blob && !jobId) throw new Error(job.message || job.error || 'Bluesky did not accept the video');
    for (let i = 0; !blob && i < 600; i++) {
      await new Promise(r => setTimeout(r, 1000));
      const st = await fetch(`https://video.bsky.app/xrpc/app.bsky.video.getJobStatus?jobId=${encodeURIComponent(jobId)}`, { headers: auth }).then(r => r.json());
      const js = st.jobStatus || {};
      if (js.blob) blob = js.blob;
      else if (js.state === 'JOB_STATE_FAILED') throw new Error(js.error || js.message || 'Bluesky could not process the video');
      else onProgress && onProgress(`Bluesky is processing the video… ${js.progress || 0}%`);
    }
    if (!blob) throw new Error('Bluesky took too long to process the video');
    const size = await videoSize(f) || { width: 1080, height: 1920 };
    embed = { $type: 'app.bsky.embed.video', video: blob, aspectRatio: size };
  } else if (photos.length) {
    const images = [];
    for (const f of photos) {
      const j = jpegUnder(f, 950 * 1000);
      const up = await readJson(await fetch(`${s.pds}/xrpc/com.atproto.repo.uploadBlob`, {
        method: 'POST', headers: { ...auth, 'Content-Type': 'image/jpeg' }, body: j.buf,
      }));
      images.push({ alt: '', image: up.blob, aspectRatio: { width: j.width, height: j.height } });
    }
    embed = { $type: 'app.bsky.embed.images', images };
  }
  const record = {
    $type: 'app.bsky.feed.post',
    text: [...(caption || '')].slice(0, 300).join(''),
    createdAt: new Date().toISOString(),
    ...(embed ? { embed } : {}),
  };
  // Adult self-label so Bluesky hides/blurs it for people who opted out.
  if (adultLevel) record.labels = { $type: 'com.atproto.label.defs#selfLabels', values: [{ val: adultLevel }] };
  const r = await readJson(await fetch(`${s.pds}/xrpc/com.atproto.repo.createRecord`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: s.did, collection: 'app.bsky.feed.post', record }),
  }));
  return `https://bsky.app/profile/${s.handle}/post/${r.uri.split('/').pop()}`;
}

// ----- X: free route. The X API now charges per post, so instead open X's post box in the browser
// with the caption filled in, and put the photo on the clipboard (Ctrl+V adds it). Videos are
// shown in their folder to drag into the post box.
function xCompose(files, caption) {
  const photo = files.find(f => !VIDEO.test(f));
  const video = files.find(f => VIDEO.test(f));
  let note;
  if (files.length === 1 && photo) {
    const img = nativeImage.createFromPath(photo);
    if (!img.isEmpty()) clipboard.writeImage(img);
    note = 'X is open in your browser. Press Ctrl+V in the post box to add the photo, then Post.';
  } else {
    shell.showItemInFolder(video || photo);
    note = `X is open in your browser. Drag the ${files.length > 1 ? 'files' : 'video'} from the folder that just opened into the post box, then Post.`;
  }
  const u = new URL('https://x.com/intent/post');
  if (caption) u.searchParams.set('text', caption);
  shell.openExternal(u.href);
  return { note };
}

// ---------- IPC ----------
function setup(getWin) {
  const send = (ch, d) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send(ch, d); };

  ipcMain.handle('share:lanStart', (e, files) => lanStart(files));
  ipcMain.handle('share:lanStop', () => lanStop());
  ipcMain.handle('share:makeCopy', (e, file, preset, watermark, pos) => makeCopy(file, preset, watermark, pos));
  ipcMain.handle('share:copyImage', (e, file) => {
    const img = nativeImage.createFromPath(file);
    if (img.isEmpty()) return false;
    clipboard.writeImage(img);
    return true;
  });
  ipcMain.on('share:drag', (e, files) => {
    const list = (files || []).filter(f => fs.existsSync(f));
    if (!list.length) return;
    const icon = nativeImage.createFromPath(list.find(f => !VIDEO.test(f)) || '').resize({ width: 96 });
    const fallback = nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR42mP4//8/AyWYYdQAhtEwGA2D0TAYDAMAJ7gf8WzP1u8AAAAASUVORK5CYII=');
    e.sender.startDrag({ file: list[0], files: list, icon: icon.isEmpty() ? fallback : icon });
  });
  ipcMain.handle('share:accounts', () => accountSummary());
  ipcMain.handle('share:connect', async (e, platform, form) => {
    if (KIOSK) throw new Error('Accounts are turned off on booths');
    if (platform === 'telegram') return telegramConnect(form);
    if (platform === 'discord') return discordConnect(form);
    if (platform === 'bluesky') return blueskyConnect(form);
    throw new Error('Unknown platform');
  });
  ipcMain.handle('share:disconnect', (e, platform) => {
    setAccount(platform, null);
    return accountSummary();
  });
  ipcMain.handle('share:post', async (e, platform, files, caption, opts = {}) => {
    if (KIOSK) throw new Error('Posting is turned off on booths');
    files = files.filter(f => fs.existsSync(f));
    if (!files.length) throw new Error('No files to post');
    const progress = (msg) => send('share:progress', { platform, msg });
    if (platform === 'telegram') return telegramPost(files, caption, !!opts.adult);
    if (platform === 'discord') return discordPost(files, caption, !!opts.adult);
    if (platform === 'bluesky') return blueskyPost(files, caption, opts.adult ? (opts.adultLevel || 'sexual') : null, progress);
    if (platform === 'x') return xCompose(files, caption);
    throw new Error('Unknown platform');
  });
  ipcMain.handle('share:openLink', (e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
  app.on('will-quit', lanStop);
}

module.exports = { setup, PRESETS, _test: { makeCopy, lanStart, lanStop, jpegUnder, readAccounts, writeAccounts } };
