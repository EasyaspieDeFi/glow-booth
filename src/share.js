// Share: send photos/videos to your phone (QR code), make Story/Feed-sized copies with an @handle
// watermark, copy or drag them into other apps, post to Telegram, Bluesky and Discord, and hand off to X.
// Works on the Library viewer (one file) and the Library selection bar (many files).

const share = {
  files: [],        // originals picked in the Library
  ready: null,      // { key, files } copies made for the current size/watermark
  accounts: null,
  busy: false,
};

const SHARE_PRESETS = [
  ['original', 'Original'],
  ['story', 'Story 9:16'],
  ['feed', 'Feed 4:5'],
  ['square', 'Square'],
  ['wide', 'Wide 16:9'],
];
const PLATFORMS = {
  x: { name: 'X', limit: 280, adultNote: 'X only lets you mark media as sensitive in your X settings (Privacy and safety > Your posts). Turn that on before posting adult content.' },
  telegram: { name: 'Telegram', limit: 1024, adultNote: 'Photos and videos are blurred until tapped.' },
  bluesky: { name: 'Bluesky', limit: 300, adultNote: 'Labelled as adult so Bluesky hides it from people who opted out.' },
  discord: { name: 'Discord', limit: 2000, adultNote: 'Sent as spoilers. Use an age-restricted channel.' },
};
const VIDEO_RE = /\.(mp4|webm|mov|m4v)$/i;
const isVid = (f) => VIDEO_RE.test(f);
const baseName = (f) => f.split(/[\\/]/).pop();

function shareSettings() {
  if (!state.settings.share) state.settings.share = { preset: 'original', handle: '', wmPos: 'br', watermark: false, post: {} };
  return state.settings.share;
}

function shareModalHtml() {
  return `
  <div class="card">
    <div class="shHead">
      <h3 id="shTitle">Share</h3>
      <button id="shClose" title="Close (Esc)">✕</button>
    </div>
    <div id="shThumbs"></div>

    <h4>Size</h4>
    <div class="seg small" id="shPreset">${SHARE_PRESETS.map(([id, l]) => `<button data-p="${id}">${l}</button>`).join('')}</div>
    <label class="shRow"><input type="checkbox" id="shWm"> Add my handle
      <input id="shHandle" type="text" placeholder="@yourname" maxlength="40">
      <select id="shWmPos"><option value="br">Bottom right</option><option value="bl">Bottom left</option><option value="tr">Top right</option><option value="tl">Top left</option></select>
    </label>
    <p class="hint" id="shSizeHint">Story fits Snapchat, Instagram and Facebook Stories, Reels and TikTok. Feed fits the Instagram feed. A new copy is saved next to the original.</p>

    <h4>Send to your phone</h4>
    <div class="shPhone">
      <div id="shQr" class="hidden"></div>
      <div>
        <button id="shQrBtn" class="accent">Show QR code</button>
        <p class="hint" id="shQrHint">Scan with your phone's camera to save these, then share from Snapchat, Instagram or your messages. Your phone has to be on the same Wi-Fi as this PC. Nothing is uploaded.</p>
      </div>
    </div>

    <h4>Other apps on this PC</h4>
    <div class="shRow">
      <button id="shCopy">Copy photo</button>
      <div id="shDrag" draggable="true" title="Drag into WhatsApp, Telegram, Discord or a website's upload box">⇱ Drag me into another app</div>
      <button id="shShow">Show in folder</button>
    </div>

    <div id="shPostBox">
      <h4>Post to</h4>
      <div id="shPlatforms"></div>
      <textarea id="shCaption" rows="3" placeholder="Caption"></textarea>
      <div class="shRow">
        <label><input type="checkbox" id="shAdult"> Adult content</label>
        <select id="shAdultLevel" title="How Bluesky labels it">
          <option value="sexual">Suggestive</option>
          <option value="nudity">Nudity</option>
          <option value="porn">Explicit</option>
        </select>
        <span id="shCount" class="hint"></span>
        <button id="shPost" class="accent">Post</button>
      </div>
      <p class="hint" id="shAdultNote"></p>
      <div id="shResults"></div>
    </div>
    <div id="shConnect" class="hidden"></div>
  </div>`;
}

function ensureShareUi() {
  if ($('#shareModal')) return;
  const m = document.createElement('div');
  m.id = 'shareModal';
  m.className = 'hidden';
  m.innerHTML = shareModalHtml();
  document.body.appendChild(m);
  m.addEventListener('click', (e) => { if (e.target === m) closeShare(); });

  $('#shClose').onclick = closeShare;
  $$('#shPreset button').forEach(b => b.onclick = () => { shareSettings().preset = b.dataset.p; saveSoon(); shareChanged(); });
  $('#shWm').onchange = () => { shareSettings().watermark = $('#shWm').checked; saveSoon(); shareChanged(); };
  $('#shHandle').oninput = () => { shareSettings().handle = $('#shHandle').value.trim(); saveSoon(); shareChanged(); };
  $('#shWmPos').onchange = () => { shareSettings().wmPos = $('#shWmPos').value; saveSoon(); shareChanged(); };
  $('#shQrBtn').onclick = showQr;
  $('#shCopy').onclick = async () => {
    const files = await prepared();
    if (files && await window.booth.shareCopyImage(files[0])) toast('Photo copied. Paste it into any app.');
  };
  $('#shShow').onclick = async () => { const files = await prepared(); if (files) window.booth.showFile(files[0]); };
  $('#shDrag').ondragstart = (e) => {
    e.preventDefault();
    // Drag needs real files, so make the copies first; if they aren't ready yet, drag the originals.
    const files = share.ready && share.ready.key === prepKey() ? share.ready.files : share.files;
    window.booth.shareDrag(files);
    if (!share.ready || share.ready.key !== prepKey()) prepared();
  };
  $('#shCaption').oninput = updateCount;
  $('#shAdult').onchange = updateAdult;
  $('#shAdultLevel').onchange = () => { shareSettings().adultLevel = $('#shAdultLevel').value; saveSoon(); };
  $('#shPost').onclick = postAll;
  window.booth.onShareProgress(({ platform, msg }) => setResult(platform, msg));
}

function injectShareButtons() {
  if (!$('#vShare') && $('#vBar .vact')) {
    const b = document.createElement('button');
    b.id = 'vShare'; b.className = 'accent'; b.title = 'Share (S)'; b.textContent = '↗ Share';
    $('#vBar .vact').prepend(b);
    b.onclick = () => { const it = lib.shown[lib.viewIdx]; if (it) openShare([it]); };
  }
  if (!$('#selShare') && $('#selBar')) {
    const b = document.createElement('button');
    b.id = 'selShare'; b.className = 'accent'; b.textContent = '↗ Share';
    $('#selEdit').after(b);
    b.onclick = () => openShare(lib.items.filter(it => lib.selected.has(it.path)));
  }
}

async function openShare(items) {
  items = items.filter(it => !it.unplayable);
  if (!items.length) return toast('These files can\'t be shared from here');
  ensureShareUi();
  share.files = items.map(it => it.path);
  share.ready = null;
  const s = shareSettings();
  $$('#shPreset button').forEach(b => b.classList.toggle('on', b.dataset.p === s.preset));
  $('#shWm').checked = !!s.watermark;
  $('#shHandle').value = s.handle || '';
  $('#shWmPos').value = s.wmPos || 'br';
  $('#shAdultLevel').value = s.adultLevel || 'sexual';
  const nPhotos = share.files.filter(f => !isVid(f)).length, nVid = share.files.length - nPhotos;
  $('#shTitle').textContent = 'Share ' + [nPhotos && `${nPhotos} photo${nPhotos > 1 ? 's' : ''}`, nVid && `${nVid} video${nVid > 1 ? 's' : ''}`].filter(Boolean).join(' and ');
  $('#shThumbs').innerHTML = '';
  items.slice(0, 8).forEach(it => {
    const el = document.createElement(it.video ? 'video' : 'img');
    el.src = it.url + (it.video ? '#t=0.2' : '');
    if (it.video) el.muted = true;
    $('#shThumbs').appendChild(el);
  });
  if (items.length > 8) $('#shThumbs').insertAdjacentHTML('beforeend', `<span class="hint">+${items.length - 8} more</span>`);
  $('#shCopy').disabled = share.files.length !== 1 || isVid(share.files[0]);
  $('#shQr').classList.add('hidden');
  $('#shQrBtn').textContent = 'Show QR code';
  $('#shResults').innerHTML = '';
  $('#shConnect').classList.add('hidden');
  $('#shareModal').classList.remove('hidden');
  share.accounts = await window.booth.shareAccounts();
  $('#shPostBox').classList.toggle('hidden', !!share.accounts.kiosk);
  renderPlatforms();
  updateAdult();
}

function closeShare() {
  if (!$('#shareModal') || $('#shareModal').classList.contains('hidden')) return false;
  $('#shareModal').classList.add('hidden');
  $('#shThumbs').innerHTML = '';
  window.booth.shareLanStop();
  return true;
}

function prepKey() {
  const s = shareSettings();
  return [s.preset, s.watermark && s.handle ? s.handle + '|' + s.wmPos : ''].join('#');
}

function shareChanged() {
  $$('#shPreset button').forEach(b => b.classList.toggle('on', b.dataset.p === shareSettings().preset));
  // Anything already handed to the phone/clipboard stays as it was; new actions use the new size.
  if (!$('#shQr').classList.contains('hidden')) { $('#shQr').classList.add('hidden'); $('#shQrBtn').textContent = 'Show QR code'; window.booth.shareLanStop(); }
}

// The @handle as a PNG with a soft shadow; ffmpeg scales it to 30% of the picture's width.
function watermarkPng(text) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const font = '800 120px "Segoe UI", system-ui, sans-serif';
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + 60;
  c.width = w; c.height = 180;
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 4;
  ctx.fillStyle = 'rgba(255,255,255,.88)';
  ctx.fillText(text, 30, 92);
  return new Promise(r => c.toBlob(b => b.arrayBuffer().then(r), 'image/png'));
}

// The files to share for the current size/watermark choice (makes copies once, then reuses them).
async function prepared() {
  const key = prepKey();
  if (share.ready && share.ready.key === key) return share.ready.files;
  if (share.preparing && share.preparing.key === key) return share.preparing.p;
  const s = shareSettings();
  const p = (async () => {
    let wm = null;
    if (s.watermark && s.handle) wm = await watermarkPng(s.handle.startsWith('@') || s.handle.includes('.') ? s.handle : '@' + s.handle);
    if (s.preset === 'original' && !wm) return share.files.slice();
    const out = [];
    for (let i = 0; i < share.files.length; i++) {
      toast(`Making ${SHARE_PRESETS.find(x => x[0] === s.preset)[1]} cop${share.files.length > 1 ? `ies (${i + 1} of ${share.files.length})` : 'y'}…`);
      out.push(await window.booth.shareMakeCopy(share.files[i], s.preset, wm, s.wmPos));
    }
    toast(share.files.length > 1 ? 'Copies saved to your Library' : 'Copy saved to your Library');
    return out;
  })();
  share.preparing = { key, p };
  try {
    const files = await p;
    if (prepKey() === key) share.ready = { key, files };
    return files;
  } catch (e) {
    toast('Couldn\'t make the copy: ' + e.message);
    return null;
  } finally { if (share.preparing && share.preparing.p === p) share.preparing = null; }
}

async function showQr() {
  if (!$('#shQr').classList.contains('hidden')) {
    $('#shQr').classList.add('hidden'); $('#shQrBtn').textContent = 'Show QR code';
    return window.booth.shareLanStop();
  }
  $('#shQrBtn').disabled = true;
  try {
    const files = await prepared();
    if (!files) return;
    const r = await window.booth.shareLanStart(files);
    if (r.error) { toast(r.error); return; }
    $('#shQr').innerHTML = r.qr + `<div class="shUrl">${r.links[0].url.replace(/\/[^/]+$/, '/…')}</div>`;
    $('#shQr').classList.remove('hidden');
    $('#shQrBtn').textContent = 'Stop sharing';
    $('#shQrHint').textContent = `Scan with your phone's camera. It has to be on the same Wi-Fi as this PC. The link stops working in ${r.expiresMin} minutes or when you close this window. If Windows asks, allow Glow Booth on private networks.`;
  } catch (e) { toast('Couldn\'t start phone sharing: ' + e.message); }
  finally { $('#shQrBtn').disabled = false; }
}

// ---------- posting ----------
function renderPlatforms() {
  const box = $('#shPlatforms');
  box.innerHTML = '';
  const s = shareSettings();
  for (const [id, p] of Object.entries(PLATFORMS)) {
    const acct = share.accounts[id];
    const row = document.createElement('div');
    row.className = 'shPlat' + (acct ? ' on' : '');
    if (acct) {
      row.innerHTML = `<label><input type="checkbox" data-plat="${id}"> <b>${p.name}</b> <span class="hint"></span></label>` +
        (acct.free ? '' : `<button class="link" data-dis="${id}">Disconnect</button>`);
      row.querySelector('.hint').textContent = acct.name;
      const cb = row.querySelector('input');
      cb.checked = !!(s.post && s.post[id]);
      cb.onchange = () => { s.post = s.post || {}; s.post[id] = cb.checked; saveSoon(); updateCount(); updateAdult(); };
      if (!acct.free) row.querySelector('[data-dis]').onclick = async () => {
        if (!confirm(`Disconnect ${p.name}? Glow Booth will forget this login.`)) return;
        share.accounts = await window.booth.shareDisconnect(id); renderPlatforms();
      };
    } else {
      row.innerHTML = `<span><b>${p.name}</b> <span class="hint">not connected</span></span><button data-con="${id}">Connect</button>`;
      row.querySelector('button').onclick = () => showConnect(id);
    }
    box.appendChild(row);
  }
  if (!share.accounts.encrypted) box.insertAdjacentHTML('beforeend', '<p class="hint">Note: this PC can\'t encrypt saved logins, so they are stored as plain text in Glow Booth\'s settings folder.</p>');
  updateCount();
}

function chosenPlatforms() {
  return $$('#shPlatforms input[data-plat]').filter(c => c.checked).map(c => c.dataset.plat);
}
function updateCount() {
  const n = [...$('#shCaption').value].length;
  const lims = chosenPlatforms().map(p => PLATFORMS[p]);
  const tight = lims.sort((a, b) => a.limit - b.limit)[0];
  $('#shCount').textContent = tight ? `${n}/${tight.limit}${n > tight.limit ? ` (too long for ${tight.name})` : ''}` : '';
  $('#shCount').classList.toggle('bad', !!tight && n > tight.limit);
  $('#shPost').disabled = !lims.length || share.busy;
}
function updateAdult() {
  const on = $('#shAdult').checked;
  $('#shAdultLevel').classList.toggle('hidden', !on || !chosenPlatforms().includes('bluesky'));
  $('#shAdultNote').textContent = on ? chosenPlatforms().map(p => `${PLATFORMS[p].name}: ${PLATFORMS[p].adultNote}`).join(' ') : '';
}

function setResult(platform, html, cls) {
  let el = $(`#shResults [data-r="${platform}"]`);
  if (!el) { el = document.createElement('div'); el.dataset.r = platform; $('#shResults').appendChild(el); }
  el.className = 'shRes ' + (cls || '');
  el.innerHTML = `<b>${PLATFORMS[platform].name}</b> <span></span>`;
  const span = el.querySelector('span');
  if (html instanceof Node) span.appendChild(html); else span.textContent = html;
}

async function postAll() {
  const plats = chosenPlatforms();
  if (!plats.length || share.busy) return;
  const caption = $('#shCaption').value.trim();
  const tooLong = plats.find(p => [...caption].length > PLATFORMS[p].limit);
  if (tooLong) return toast(`The caption is too long for ${PLATFORMS[tooLong].name}`);
  share.busy = true; updateCount();
  $('#shResults').innerHTML = '';
  try {
    const files = await prepared();
    if (!files) return;
    plats.forEach(p => setResult(p, 'Posting…'));
    await Promise.all(plats.map(async (p) => {
      try {
        const link = await window.booth.sharePost(p, files, caption, { adult: $('#shAdult').checked, adultLevel: $('#shAdultLevel').value });
        if (link && link.note) setResult(p, link.note, 'ok');
        else if (link) {
          const a = document.createElement('a');
          a.href = '#'; a.textContent = 'Posted. Open post';
          a.onclick = (e) => { e.preventDefault(); window.booth.shareOpenLink(link); };
          setResult(p, a, 'ok');
        } else setResult(p, 'Posted.', 'ok');
      } catch (e) {
        setResult(p, cleanErr(e), 'bad');
      }
    }));
  } finally { share.busy = false; updateCount(); }
}
const cleanErr = (e) => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// ---------- connecting accounts ----------
const CONNECT_FORMS = {
  telegram: {
    intro: 'Posts go to your Telegram channel through your own bot. In Telegram, message <b>@BotFather</b>, send /newbot and copy the token it gives you. Then add the bot to your channel as an admin that can post.',
    fields: [['token', 'Bot token', 'password', '123456789:AA…'], ['chat', 'Channel', 'text', '@yourchannel or t.me/yourchannel']],
  },
  discord: {
    intro: 'In Discord, open the channel\'s settings, then Integrations, Webhooks, New Webhook, and Copy Webhook URL.',
    fields: [['url', 'Webhook URL', 'password', 'https://discord.com/api/webhooks/…']],
  },
  bluesky: {
    intro: 'Use an app password, not your real password. In Bluesky go to Settings, Privacy and security, App passwords, and add one.',
    fields: [['handle', 'Handle', 'text', 'you.bsky.social'], ['password', 'App password', 'password', 'abcd-efgh-ijkl-mnop']],
  },
};

function showConnect(id) {
  const f = CONNECT_FORMS[id];
  const box = $('#shConnect');
  box.innerHTML = `<h4>Connect ${PLATFORMS[id].name}</h4><p class="hint">${f.intro}</p>` +
    f.fields.map(([k, label, type, ph]) => `<label class="shField">${label}<input data-k="${k}" type="${type}" placeholder="${ph}" autocomplete="off" spellcheck="false"></label>`).join('') +
    `<p class="hint">Saved encrypted on this PC only. Glow Booth never sends it anywhere except ${PLATFORMS[id].name}.</p>
     <div class="shRow"><button id="shConGo" class="accent">Connect</button><button id="shConCancel">Cancel</button><span id="shConMsg" class="hint"></span></div>`;
  box.classList.remove('hidden');
  box.querySelector('input').focus();
  $('#shConCancel').onclick = () => box.classList.add('hidden');
  $('#shConGo').onclick = async () => {
    const form = {};
    box.querySelectorAll('input[data-k]').forEach(i => form[i.dataset.k] = i.value);
    $('#shConGo').disabled = true;
    $('#shConMsg').textContent = 'Checking…';
    try {
      const name = await window.booth.shareConnect(id, form);
      const s = shareSettings(); s.post = s.post || {}; s.post[id] = true; saveSoon();
      share.accounts = await window.booth.shareAccounts();
      box.classList.add('hidden');
      renderPlatforms(); updateAdult();
      toast(`${PLATFORMS[id].name} connected: ${name}`);
    } catch (e) {
      $('#shConMsg').textContent = cleanErr(e);
      $('#shConGo').disabled = false;
    }
  };
}

// ---------- wiring ----------
injectShareButtons();
// Called first by app.js's key handler (like editorKeys); true means the key was handled here.
window.shareKeys = (e) => {
  if ($('#shareModal') && !$('#shareModal').classList.contains('hidden')) {
    if (e.key === 'Escape') { e.preventDefault(); closeShare(); }
    return true; // typing a caption must not trigger camera/library keys (Space is the shutter)
  }
  if (lib.viewIdx >= 0 && $('#library') && !$('#library').classList.contains('hidden') && e.key.toLowerCase() === 's' &&
      !e.ctrlKey && !e.altKey && !/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) {
    e.preventDefault();
    $('#vShare').click();
    return true;
  }
  return false;
};
