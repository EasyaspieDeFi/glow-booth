// Video editor, main-process side: pick media, probe files, waveforms, and the export encoder.
// The renderer draws every frame of the edit exactly (no real-time playback) and streams JPEGs here;
// ffmpeg encodes them to H.264 and mixes the audio straight from the source files.
const { app, ipcMain, dialog } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

function ffmpegBin() {
  if (process.env.BOOTH_FFMPEG) return process.env.BOOTH_FFMPEG;
  if (app.isPackaged) return path.join(process.resourcesPath, 'ffmpeg.exe');
  return process.platform === 'win32' ? path.join(__dirname, '..', 'vendor', 'ffmpeg.exe') : 'ffmpeg';
}

const VIDEO = /\.(mp4|webm|mov|m4v|mkv|avi)$/i;
const IMAGE = /\.(jpe?g|png|webp|gif|bmp)$/i;
const AUDIO = /\.(mp3|m4a|aac|wav|ogg|flac|opus)$/i;
const EXTS = {
  video: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'],
  image: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'],
  audio: ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'flac', 'opus'],
};
const kindOf = (f) => VIDEO.test(f) ? 'video' : IMAGE.test(f) ? 'image' : AUDIO.test(f) ? 'audio' : null;

// Runs ffmpeg and collects stderr (and stdout as a Buffer when asked).
function run(args, { stdout = false } = {}) {
  return new Promise((resolve) => {
    const p = spawn(ffmpegBin(), args, { windowsHide: true });
    let err = '';
    const out = [];
    p.stderr.on('data', d => { err += d; if (err.length > 200000) err = err.slice(-100000); });
    if (stdout) p.stdout.on('data', d => out.push(d));
    p.on('error', (e) => resolve({ code: -1, err: e.message, out: Buffer.alloc(0) }));
    p.on('exit', (code) => resolve({ code, err, out: Buffer.concat(out) }));
  });
}

const probeCache = new Map();
async function probe(file) {
  let st;
  try { st = fs.statSync(file); } catch { return { path: file, hasAudio: false, duration: 0, width: 0, height: 0, fps: 0, error: 'missing' }; }
  const key = file + '|' + st.mtimeMs + '|' + st.size;
  if (probeCache.has(key)) return probeCache.get(key);
  const { err } = await run(['-hide_banner', '-i', file]);
  const dur = err.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
  const v = err.match(/Stream #\S+.*Video: .*?(\d{2,5})x(\d{2,5})/);
  const fps = err.match(/Video: .*?([\d.]+) fps/) || err.match(/Video: .*?([\d.]+) tbr/);
  const rot = err.match(/rotation of (-?[\d.]+) degrees|rotate\s*:\s*(-?\d+)/);
  let w = v ? +v[1] : 0, h = v ? +v[2] : 0;
  if (rot && Math.abs(Math.round(+(rot[1] || rot[2]))) % 180 === 90) [w, h] = [h, w];
  const r = {
    path: file,
    hasAudio: /Stream #\S+.*Audio:/.test(err),
    duration: dur ? +dur[1] * 3600 + +dur[2] * 60 + +dur[3] : 0,
    width: w, height: h, fps: fps ? +fps[1] : 0,
  };
  probeCache.set(key, r);
  return r;
}

const waveCache = new Map();
async function waveform(file, buckets) {
  buckets = Math.max(1, Math.min(20000, buckets | 0));
  const key = file + '|' + buckets;
  if (waveCache.has(key)) return waveCache.get(key);
  const info = await probe(file);
  if (!info.hasAudio) return [];
  // Decode at a low rate to mono float samples: plenty for drawing peaks.
  const { out } = await run(['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '4000', '-f', 'f32le', 'pipe:1'], { stdout: true });
  const n = Math.floor(out.length / 4);
  if (!n) return [];
  const peaks = new Array(buckets).fill(0);
  const per = n / buckets;
  for (let i = 0; i < n; i++) {
    const v = Math.abs(out.readFloatLE(i * 4));
    const b = Math.min(buckets - 1, Math.floor(i / per));
    if (v > peaks[b]) peaks[b] = v;
  }
  const max = Math.max(0.05, ...peaks);
  const res = peaks.map(p => Math.min(1, p / max));
  waveCache.set(key, res);
  return res;
}

// atempo only takes 0.5..2 per stage (newer builds allow up to 100, but chaining is safe everywhere).
function atempoChain(speed) {
  const parts = [];
  let s = speed;
  while (s > 2) { parts.push('atempo=2'); s /= 2; }
  while (s < 0.5) { parts.push('atempo=0.5'); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-4) parts.push(`atempo=${s.toFixed(5)}`);
  return parts;
}

let job = null; // { proc, file, tmp, err, failed, done }

async function exportStart(cfg) {
  if (job) exportCancel();
  const fps = Math.max(1, Math.min(120, +cfg.fps || 30));
  const width = Math.round((+cfg.width || 1080) / 2) * 2;
  const height = Math.round((+cfg.height || 1920) / 2) * 2;
  const duration = Math.max(0.05, +cfg.duration || 0);
  const file = cfg.file;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file.replace(/(\.\w+)$/, '.exporting$1');

  const args = ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', 'pipe:0'];
  // Audio: every audible clip piece is trimmed, sped up, faded, delayed into place and mixed.
  const pieces = [];
  for (const a of cfg.audio || []) {
    if (!a || !a.path || !(a.srcOut > a.srcIn) || !(a.volume > 0)) continue;
    const info = await probe(a.path);
    if (info.hasAudio) pieces.push(a);
  }
  const inputs = [...new Set(pieces.map(p => p.path))];
  for (const f of inputs) args.push('-i', f);
  args.push('-f', 'lavfi', '-t', duration.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo');
  const silence = inputs.length + 1;
  const chains = [];
  const labels = [];
  pieces.forEach((p, k) => {
    const idx = inputs.indexOf(p.path) + 1;
    const speed = Math.max(0.1, Math.min(16, +p.speed || 1));
    const len = (p.srcOut - p.srcIn) / speed; // seconds on the timeline
    const f = [`atrim=start=${p.srcIn.toFixed(4)}:end=${p.srcOut.toFixed(4)}`, 'asetpts=PTS-STARTPTS',
      'aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo', ...atempoChain(speed),
      `volume=${(+p.volume).toFixed(3)}`];
    if (p.fadeIn > 0) f.push(`afade=t=in:st=0:d=${Math.min(p.fadeIn, len).toFixed(3)}`);
    if (p.fadeOut > 0) f.push(`afade=t=out:st=${Math.max(0, len - p.fadeOut).toFixed(3)}:d=${Math.min(p.fadeOut, len).toFixed(3)}`);
    const ms = Math.max(0, Math.round((+p.start || 0) * 1000));
    if (ms) f.push(`adelay=${ms}|${ms}`);
    // Music under a voiceover: after the delay the filter clock is timeline time, so the dip lines up with the voice.
    if (p.duck && p.duck.spans && p.duck.spans.length) {
      const R = Math.max(0.01, +p.duck.ramp || 0.2), L = Math.max(0, Math.min(1, +p.duck.level));
      const parts = p.duck.spans.slice(0, 60).map(([a, b]) => `(1-(1-${L})*clip(min((t-${(a - R).toFixed(3)})/${R},(${(b + R).toFixed(3)}-t)/${R}),0,1))`);
      let expr = parts[0];
      for (let i = 1; i < parts.length; i++) expr = `min(${expr},${parts[i]})`;
      f.push(`volume='${expr}':eval=frame`);
    }
    chains.push(`[${idx}:a]${f.join(',')}[a${k}]`);
    labels.push(`[a${k}]`);
  });
  chains.push(`[${silence}:a]aformat=sample_fmts=fltp:channel_layouts=stereo[sil]`);
  labels.push('[sil]');
  chains.push(`${labels.join('')}amix=inputs=${labels.length}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.98,atrim=end=${duration.toFixed(3)}[aout]`);
  const crf = { good: 23, high: 19, best: 16 }[cfg.quality] || 19;
  args.push('-filter_complex', chains.join(';'), '-map', '0:v', '-map', '[aout]',
    '-vf', `scale=${width}:${height}:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p`,
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-c:v', 'libx264', '-preset', cfg.quality === 'best' ? 'medium' : 'veryfast', '-crf', String(crf),
    '-r', String(fps), '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-t', duration.toFixed(3), '-movflags', '+faststart', tmp);

  const proc = spawn(ffmpegBin(), args, { windowsHide: true });
  job = { proc, file, tmp, err: '', failed: null, exited: null };
  const j = job;
  proc.stderr.on('data', d => { j.err = (j.err + d).slice(-8000); });
  proc.stdin.on('error', (e) => { j.failed = j.failed || e.message; });
  j.exited = new Promise((resolve) => {
    proc.on('error', (e) => { j.failed = e.message; resolve(-1); });
    proc.on('exit', (code) => resolve(code));
  });
  return { ok: true, file };
}

function exportFrame(data) {
  const j = job;
  if (!j) return Promise.resolve({ ok: false, error: 'No export running' });
  if (j.failed) return Promise.resolve({ ok: false, error: j.err.trim().split('\n').pop() || j.failed });
  return new Promise((resolve) => {
    const ok = j.proc.stdin.write(Buffer.from(data));
    if (ok) resolve({ ok: true });
    else j.proc.stdin.once('drain', () => resolve({ ok: true }));
  });
}

async function exportFinish() {
  const j = job;
  if (!j) return { ok: false, error: 'No export running' };
  try { j.proc.stdin.end(); } catch { /* closed */ }
  const code = await j.exited;
  job = null;
  if (code !== 0) {
    try { fs.unlinkSync(j.tmp); } catch { /* none */ }
    return { ok: false, error: (j.err.trim().split('\n').pop() || j.failed || 'ffmpeg failed') };
  }
  let file = j.file;
  const ext = path.extname(file), base = file.slice(0, -ext.length);
  for (let i = 2; fs.existsSync(file); i++) file = `${base} (${i})${ext}`;
  fs.renameSync(j.tmp, file);
  return { ok: true, file };
}

function exportCancel() {
  const j = job;
  job = null;
  if (!j) return;
  try { j.proc.stdin.destroy(); } catch { /* closed */ }
  try { j.proc.kill('SIGKILL'); } catch { /* gone */ }
  j.exited.then(() => { try { fs.unlinkSync(j.tmp); } catch { /* none */ } });
}

// Writes a recorded take (WebM/Opus bytes from MediaRecorder) and converts it to .m4a with ffmpeg, which gives
// it a real duration and makes it seekable. If the conversion fails the .webm is kept (ffmpeg reads it fine).
async function saveRecording(data, projectId) {
  const buf = Buffer.from(data);
  if (!buf.length) return { ok: false, error: 'The recording was empty' };
  const dir = path.join(app.getPath('userData'), 'editor-recordings', String(projectId || 'project').replace(/[^\w-]/g, '_').slice(0, 60));
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
  const stem = `Voiceover ${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`;
  let webm = path.join(dir, stem + '.webm');
  for (let i = 2; fs.existsSync(webm); i++) webm = path.join(dir, `${stem} (${i}).webm`);
  fs.writeFileSync(webm, buf);
  const m4a = webm.replace(/\.webm$/, '.m4a');
  const r = await run(['-hide_banner', '-loglevel', 'error', '-y', '-i', webm, '-vn', '-c:a', 'aac', '-b:a', '192k', m4a]);
  let file = webm;
  if (r.code === 0 && fs.existsSync(m4a) && fs.statSync(m4a).size > 0) { file = m4a; try { fs.unlinkSync(webm); } catch { /* keep both */ } }
  else try { fs.unlinkSync(m4a); } catch { /* none */ }
  return { ok: true, path: file, name: path.basename(file), url: pathToFileURL(file).href };
}

function setup(getWin) {
  // opts (optional): { title, kinds: ['video'|'image'|'audio'...] } limits the dialog to those kinds of file.
  ipcMain.handle('editor:pickMedia', async (e, opts) => {
    const kinds = Array.isArray(opts && opts.kinds) && opts.kinds.length ? opts.kinds.filter(k => EXTS[k]) : null;
    const exts = kinds ? kinds.flatMap(k => EXTS[k]) : Object.values(EXTS).flat();
    const label = kinds ? kinds.map(k => ({ video: 'Video', image: 'Photos', audio: 'Audio' }[k])).join(', ') : 'Video, photos and audio';
    const r = await dialog.showOpenDialog(getWin(), {
      title: (opts && String(opts.title)) || 'Import media', properties: ['openFile', 'multiSelections'],
      filters: [{ name: label, extensions: exts }, { name: 'All files', extensions: ['*'] }],
    });
    if (r.canceled) return null;
    return r.filePaths.filter(f => kindOf(f) && (!kinds || kinds.includes(kindOf(f))))
      .map(f => ({ path: f, name: path.basename(f), url: pathToFileURL(f).href, kind: kindOf(f) }));
  });
  // Voiceover takes: written under userData/editor-recordings/<project>/ (never the Library or the app folder).
  ipcMain.handle('editor:saveRecording', (e, data, projectId) => saveRecording(data, projectId).catch(err => ({ ok: false, error: err.message })));
  ipcMain.handle('editor:probe', (e, paths) => Promise.all((paths || []).map(probe)));
  ipcMain.handle('editor:waveform', (e, file, buckets) => waveform(file, buckets));
  ipcMain.handle('editor:exportStart', (e, cfg) => exportStart(cfg).catch(err => ({ ok: false, error: err.message })));
  ipcMain.handle('editor:exportFrame', (e, data) => exportFrame(data));
  ipcMain.handle('editor:exportFinish', () => exportFinish());
  ipcMain.handle('editor:exportCancel', () => exportCancel());
  app.on('will-quit', exportCancel);
}

module.exports = { setup, probe, waveform };
