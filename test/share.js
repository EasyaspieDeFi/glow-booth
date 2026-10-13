// Dev-only: exercises sharing end to end with a fake camera. Platform APIs are mocked (fetch is
// replaced in the main process), the phone page is fetched for real over the LAN address.
//   xvfb-run -a npx electron test/share.js
const { app, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
const out = process.env.OUT || '/tmp/booth-share';
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
app.setPath('pictures', out);
app.setPath('userData', path.join(out, 'ud'));

// ---------- mock platform APIs ----------
const calls = [];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
async function describe(init) {
  const b = init && init.body;
  if (!b) return null;
  if (b instanceof FormData) {
    const o = {};
    for (const [k, v] of b.entries()) o[k] = typeof v === 'string' ? v : { file: v.name, size: v.size, type: v.type };
    return o;
  }
  if (typeof b === 'string') { try { return JSON.parse(b); } catch { return b; } }
  if (b instanceof URLSearchParams) return Object.fromEntries(b);
  return { bytes: b.length || b.byteLength };
}
let jobPolls = 0, xStatus = 0;
global.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const body = await describe(init);
  calls.push({ method: init.method || 'GET', host: u.host, path: u.pathname, body });
  const p = u.pathname;
  if (u.host === 'api.telegram.org') {
    if (p.endsWith('/getMe')) return json({ ok: true, result: { username: 'glow_test_bot' } });
    if (p.endsWith('/getChat')) return json({ ok: true, result: { id: -1001234567890, title: 'Glow Test', username: 'glowtest' } });
    if (p.endsWith('/sendMediaGroup')) return json({ ok: true, result: [{ message_id: 77 }] });
    return json({ ok: true, result: { message_id: 42 } });
  }
  if (u.host === 'discord.com') {
    if ((init.method || 'GET') === 'GET') return json({ name: 'booth-drops' });
    return json({ id: '1' });
  }
  if (u.host === 'bsky.social' || u.host === 'pds.example') {
    if (p.endsWith('createSession')) return json({ did: 'did:plc:abc', handle: 'glow.bsky.social', accessJwt: 'jwt', emailConfirmed: true,
      didDoc: { service: [{ id: '#atproto_pds', serviceEndpoint: 'https://pds.example' }] } });
    if (p.endsWith('getServiceAuth')) return json({ token: 'svc' });
    if (p.endsWith('uploadBlob')) return json({ blob: { $type: 'blob', ref: { $link: 'bafy' }, mimeType: 'image/jpeg', size: 1 } });
    if (p.endsWith('createRecord')) return json({ uri: 'at://did:plc:abc/app.bsky.feed.post/3kpost' });
  }
  if (u.host === 'video.bsky.app') {
    if (p.endsWith('uploadVideo')) return json({ jobId: 'job1', state: 'JOB_STATE_CREATED' });
    if (p.endsWith('getJobStatus')) return json({ jobStatus: ++jobPolls < 2 ? { state: 'JOB_STATE_ENCODING', progress: 50 } : { state: 'JOB_STATE_COMPLETED', blob: { $type: 'blob', ref: { $link: 'bafyvid' } } } });
  }
  if (u.host === 'api.x.com') {
    if (p === '/2/oauth2/token') return json({ access_token: 'xa', refresh_token: 'xr', expires_in: 7200 });
    if (p === '/2/users/me') return json({ data: { username: 'glowcreator' } });
    if (p === '/2/media/upload/initialize') return json({ data: { id: '999' } });
    if (/\/append$/.test(p)) return new Response(null, { status: 204 });
    if (/\/finalize$/.test(p)) return json({ data: { id: '999', processing_info: { state: 'pending', check_after_secs: 1 } } });
    if (p === '/2/media/upload') return json({ data: { processing_info: ++xStatus < 2 ? { state: 'in_progress', check_after_secs: 1, progress_percent: 40 } : { state: 'succeeded' } } });
    if (p === '/2/tweets') return json({ data: { id: '1850' } });
  }
  return json({ error: 'unmocked ' + url }, 500);
};
// X hand-off: record the browser URL instead of opening it.
const opened = [];
shell.openExternal = async (url) => { opened.push(url); };
shell.showItemInFolder = (f) => { opened.push('folder:' + f); };

const get = (url, headers = {}) => new Promise((resolve, reject) => {
  http.get(url, { headers }, (r) => { const c = []; r.on('data', d => c.push(d)); r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(c) })); }).on('error', reject);
});
function dims(f) {
  try { execFileSync('ffmpeg', ['-hide_banner', '-i', f], { stdio: 'pipe' }); } catch (e) {
    const m = /Video:.*?(\d{2,5})x(\d{2,5})/.exec(e.stderr.toString());
    return m ? `${m[1]}x${m[2]}` : '?';
  }
}

let failures = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) failures++; };

app.on('browser-window-created', (e, win) => {
  win.webContents.on('console-message', (ev) => { if (ev.level === 'error' || /TEST/.test(ev.message)) console.log('[renderer]', ev.message); });
  win.webContents.on('did-finish-load', async () => {
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const js = (s) => win.webContents.executeJavaScript(s);
    const shot = async (n) => fs.writeFileSync(path.join(out, n), (await win.capturePage()).toPNG());
    const waitFor = async (expr, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (await js(expr)) return true; await wait(250); } return false; };
    try {
      await wait(3000);
      await js('window.confirm = () => true; 0');
      await js('takePhotos()'); await wait(2500);
      await js('toggleVideo()'); await wait(3000); await js('stopVideo()'); await wait(4000);
      await js(`document.querySelector('#libBtn').click()`); await wait(1500);

      // --- single photo from the viewer ---
      await js(`openViewer(lib.shown.findIndex(i => !i.video))`); await wait(800);
      check(await js(`!!document.querySelector('#vShare')`), 'Share button in the viewer');
      await js(`document.querySelector('#vShare').click()`); await wait(800);
      check(await js(`!document.querySelector('#shareModal').classList.contains('hidden')`), 'Share window opens');
      await shot('share-open.png');

      // Story size + watermark, then QR.
      await js(`document.querySelector('#shPreset [data-p=story]').click(); document.querySelector('#shWm').checked = true; document.querySelector('#shWm').onchange();
                const h = document.querySelector('#shHandle'); h.value = '@glowcreator'; h.oninput(); 0`);
      await js(`document.querySelector('#shQrBtn').click()`);
      check(await waitFor(`!document.querySelector('#shQr').classList.contains('hidden')`), 'QR code shows');
      const ready = await js('share.ready && share.ready.files');
      check(ready && ready.length === 1 && /\(Story\)\.jpg$/.test(ready[0]) && fs.existsSync(ready[0]), 'Story copy saved: ' + (ready && path.basename(ready[0])));
      check(ready && dims(ready[0]) === '1080x1920', 'Story copy is 1080x1920: ' + (ready && dims(ready[0])));
      fs.copyFileSync(ready[0], path.join(out, 'story-copy.jpg'));
      await shot('share-qr.png');

      // Phone page over the LAN address.
      const r = await js(`window.booth.shareLanStart(share.ready.files)`);
      const url = r.links[0].url;
      check(/^http:\/\/\d+\.\d+\.\d+\.\d+:\d+\/[\w-]{16}$/.test(url), 'LAN link ' + url);
      const page = await get(url);
      check(page.status === 200 && /Save photo/.test(page.body), 'Phone page loads');
      const img = /src="([^"]+)"/.exec(page.body.toString())[1];
      const file = await get(new URL(img, url).href);
      check(file.status === 200 && file.body.length === fs.statSync(ready[0]).size, 'Phone gets the photo (' + file.body.length + ' bytes)');
      const range = await get(new URL(img, url).href, { Range: 'bytes=0-99' });
      check(range.status === 206 && range.body.length === 100, 'Range requests work (videos can seek)');
      const bad = await get(url.replace(/\/[\w-]+$/, '/wrongtokenwrongtk'));
      check(bad.status === 404, 'Wrong link is refused');
      const traversal = await get(url + '/f/5/x');
      check(traversal.status === 404, 'Only chosen files are served');

      // --- connect accounts ---
      const connect = (p, form) => js(`window.booth.shareConnect('${p}', ${JSON.stringify(form)}).then(n => n, e => 'ERR ' + e.message)`);
      check(/Glow Test/.test(await connect('telegram', { token: '123456:' + 'A'.repeat(35), chat: 't.me/glowtest' })), 'Telegram connects');
      check(/ERR/.test(await connect('telegram', { token: 'nope', chat: '@x' })), 'Bad Telegram token rejected');
      check(/booth-drops/.test(await connect('discord', { url: 'https://discord.com/api/webhooks/123/abcDEF_-' })), 'Discord connects');
      check(/ERR.*app password/.test(await connect('bluesky', { handle: 'glow', password: 'my real password' })), 'Bluesky main password rejected');
      check(/glow\.bsky\.social/.test(await connect('bluesky', { handle: 'glow', password: 'abcd-efgh-ijkl-mnop' })), 'Bluesky connects');

      const saved = fs.readFileSync(path.join(out, 'ud', 'share-accounts.json'), 'utf8');
      if (JSON.parse(saved).enc) check(!/abcd-efgh|AAAAAAAAAA|webhooks|xa"/.test(saved), 'Saved logins are encrypted');
      else console.log('NOTE no OS keyring in this test machine, so logins were saved unencrypted (Windows always has DPAPI)');
      const summary = await js('window.booth.shareAccounts()');
      check(!/abcd-efgh|AAAAAAAAAA|webhooks/.test(JSON.stringify(summary)), 'Window only sees account names');

      // --- post the photo everywhere through the UI ---
      await js(`(async () => { share.accounts = await window.booth.shareAccounts(); renderPlatforms();
                document.querySelectorAll('#shPlatforms input[data-plat]').forEach(c => { c.checked = true; c.onchange(); });
                document.querySelector('#shCaption').value = 'New set tonight 💖'; document.querySelector('#shCaption').oninput();
                document.querySelector('#shAdult').checked = true; document.querySelector('#shAdult').onchange(); })()`);
      await shot('share-post-ready.png');
      calls.length = 0;
      await js(`document.querySelector('#shPost').click()`);
      check(await waitFor(`document.querySelectorAll('#shResults .shRes.ok').length + document.querySelectorAll('#shResults .shRes.bad').length === 4`), 'All four posts finish');
      console.log('TEST results', await js(`[...document.querySelectorAll('#shResults .shRes')].map(e => e.textContent).join(' | ')`));
      check(await js(`document.querySelectorAll('#shResults .shRes.ok').length`) === 4, 'All four posted OK');
      await shot('share-posted.png');
      const tg = calls.find(c => c.path.endsWith('/sendPhoto'));
      check(tg && tg.body.has_spoiler === 'true' && tg.body.caption.startsWith('New set'), 'Telegram: photo with caption, blurred');
      const dc = calls.find(c => c.host === 'discord.com' && c.method === 'POST');
      check(dc && /^SPOILER_/.test(dc.body['files[0]'].file), 'Discord: sent as spoiler');
      const bs = calls.find(c => c.path.endsWith('createRecord'));
      check(bs && bs.body.record.labels.values[0].val === 'sexual' && bs.body.record.embed.$type === 'app.bsky.embed.images', 'Bluesky: image post with adult label');
      const blob = calls.find(c => c.path.endsWith('uploadBlob'));
      check(blob && blob.body.bytes <= 950000, 'Bluesky: image under 1 MB (' + (blob && blob.body.bytes) + ')');
      check(!calls.some(c => c.host === 'api.x.com'), 'X: no paid API calls');
      const intent = opened.find(u => /^https:\/\/x\.com\/intent\/post/.test(u));
      check(intent && new URL(intent).searchParams.get('text').startsWith('New set'), 'X: post box opened with caption');
      check(!require('electron').clipboard.readImage().isEmpty(), 'X: photo is on the clipboard to paste');

      // --- the video, Feed size, posted to Bluesky + X + Telegram ---
      await js(`closeShare(); closeViewer(); 0`);
      const vid = await js(`lib.items.find(i => i.video)`);
      await js(`shareSettings().preset = 'feed'; shareSettings().watermark = false; openShare([lib.items.find(i => i.video)])`); await wait(800);
      calls.length = 0; jobPolls = 0; xStatus = 0;
      const res = await js(`prepared().then(f => Promise.all(['bluesky','x','telegram'].map(p => window.booth.sharePost(p, f, 'clip', { adult: true, adultLevel: 'porn' }).catch(e => 'ERR ' + e.message))).then(r => ({ f, r })))`);
      console.log('TEST video results', JSON.stringify(res.r));
      check(/\(Feed\)\.mp4$/.test(res.f[0]) && dims(res.f[0]) === '1080x1350', 'Feed video copy is 1080x1350: ' + dims(res.f[0]));
      check(res.r.every(x => !/^ERR/.test(x)), 'Video posted to Bluesky and Telegram, X hand-off ok');
      check(res.r[1] && /Drag the video/.test(res.r[1].note) && opened.some(u => u.startsWith('folder:')), 'X: video shown in folder to drag in');
      const bv = calls.find(c => c.path.endsWith('createRecord'));
      check(bv && bv.body.record.embed.$type === 'app.bsky.embed.video' && bv.body.record.embed.aspectRatio.height === 1350 && bv.body.record.labels.values[0].val === 'porn', 'Bluesky: video embed with size and label');
      check(calls.some(c => c.path.endsWith('/sendVideo')), 'Telegram: sendVideo');

      // --- selection of several photos -> Telegram album ---
      await js(`closeShare(); 0`);
      calls.length = 0;
      const photos = await js(`lib.items.filter(i => !i.video).slice(0, 3).map(i => i.path)`);
      if (photos.length > 1) {
        const link = await js(`window.booth.sharePost('telegram', ${JSON.stringify(photos)}, 'album', {})`);
        check(calls.some(c => c.path.endsWith('/sendMediaGroup')) && /t\.me\/glowtest\/77/.test(link), 'Telegram: several photos as an album');
      }
      // Selection bar button
      await js(`setSelecting(true); 0`);
      check(await js(`!!document.querySelector('#selShare')`), 'Share button in the selection bar');
      await js(`setSelecting(false); 0`);
    } catch (err) { console.error('TEST ERROR', err); failures++; }
    console.log(failures ? `TEST ${failures} FAILED` : 'TEST ALL PASSED');
    app.exit(failures ? 1 : 0);
  });
});
require('../src/main.js');
