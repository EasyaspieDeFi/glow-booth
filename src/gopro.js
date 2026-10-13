// GoPro panel: Bluetooth remote (wake WiFi, shutter) and the WiFi remote
// (live preview, mode, shutter, download to the library). Works with HERO7 Black and MAX.

const GP = {
  CMD: 'b5f90072-aa8d-11e3-9046-0002a5d5c51b',
  WIFI: 'b5f90001-aa8d-11e3-9046-0002a5d5c51b',
  WIFI_SSID: 'b5f90002-aa8d-11e3-9046-0002a5d5c51b',
  WIFI_PASS: 'b5f90003-aa8d-11e3-9046-0002a5d5c51b',
  SERVICES: [0xfea6, 0xfea5, 'b5f90001-aa8d-11e3-9046-0002a5d5c51b', 'b5f90090-aa8d-11e3-9046-0002a5d5c51b'],
};
const gp = { ble: null, cmdChar: null, wifi: false, model: '', mode: null, recording: false, media: [], sel: new Set(), previewing: false };

// ---------- Bluetooth ----------
const PAIR_HINT = 'Put the GoPro in pairing mode (Preferences > Connections > Connect Device > GoPro Quik app) and keep that screen open.';
const isAuthError = (e) => /auth|secur|encrypt|insufficient|not permitted|GATT operation failed/i.test(e && e.message || '');

// Windows has to bond with the camera before it accepts commands; the app does that itself.
async function winPair(name, repair) {
  gpStatus((repair ? 'Re-pairing' : 'Pairing') + ' the GoPro with Windows… ' + PAIR_HINT);
  const r = await (repair ? window.booth.goproWinRepair(name, 30) : window.booth.goproWinPair(name, 30))
    .catch(e => ({ ok: false, error: e.message }));
  if (r.ok) return r.device ? r.device.name : (name || '');
  throw new Error(r.status === 'NotFound'
    ? 'No GoPro in pairing mode was found. ' + PAIR_HINT
    : 'Windows could not pair with the GoPro (' + (r.error || r.status) + '). ' + PAIR_HINT);
}

// repairName: set when Windows is paired but the camera has forgotten the PC; that bond is redone.
async function blePair(repairName) {
  if (!navigator.bluetooth) { toast('Bluetooth is not available on this PC'); return; }
  $('#gpPair').disabled = true;
  let name = '';
  try {
    if (gp.ble?.gatt.connected) gp.ble.gatt.disconnect();
    gp.ble = null; gp.cmdChar = null;
    // Both start inside the click (requestDevice needs it); the app's device chooser waits for the
    // pairing to finish and then picks the camera Windows paired.
    const pairing = winPair(repairName || '', !!repairName);
    const picking = navigator.bluetooth.requestDevice({ filters: [{ namePrefix: 'GoPro' }], optionalServices: GP.SERVICES });
    picking.catch(() => {});
    name = await pairing;
    gpStatus(`Paired with Windows. Connecting to ${name || 'the GoPro'}…`);
    const dev = await picking;
    gp.ble = dev;
    dev.addEventListener('gattserverdisconnected', () => { gp.cmdChar = null; renderGp(); });
    await bleConnect();
    // Turning the camera's WiFi on is the first command; it only succeeds over a properly bonded link.
    await gp.cmdChar.writeValueWithResponse(new Uint8Array([3, 0x17, 1, 1]));
    gpStatus(`Connected to ${dev.name || 'GoPro'} over Bluetooth. Its WiFi is now on.`);
    state.settings.goproBle = dev.name || 'GoPro';
    saveSoon();
    renderGp();
    // Bluetooth only carries commands; the video comes over the camera's WiFi, so join it right away.
    await bleToWifi();
  } catch (e) {
    console.error(e);
    gp.cmdChar = null;
    if (isAuthError(e) && !repairName) {
      // Windows thinks it's paired but the camera forgot us (reset, or paired with a phone since).
      gpStatus('The GoPro has forgotten this PC. Pairing again…');
      $('#gpPair').disabled = false;
      return blePair(name || 'GoPro');
    }
    gpStatus(/cancel|chosen/i.test(e.message) ? 'The GoPro is paired but did not answer over Bluetooth. Turn it on, then press Pair again.' : e.message);
  }
  $('#gpPair').disabled = false;
  renderGp();
}

// Reads the camera's WiFi name and password over Bluetooth, joins that network and starts the preview.
async function bleToWifi() {
  if (gp.wifi) { if (!gp.previewing) await toggleGpPreview(); return; }
  let ssid = '', pass = '';
  try {
    const svc = await gp.ble.gatt.getPrimaryService(GP.WIFI);
    const dec = new TextDecoder();
    ssid = dec.decode(await (await svc.getCharacteristic(GP.WIFI_SSID)).readValue()).replace(/\0+$/, '');
    pass = dec.decode(await (await svc.getCharacteristic(GP.WIFI_PASS)).readValue()).replace(/\0+$/, '');
  } catch (e) { console.error(e); }
  if (!ssid) { gpStatus('Bluetooth connected. Pick the GoPro\'s WiFi below and press Connect for live video.'); wifiNetworks(); return; }
  const sel = $('#gpSsid');
  if (![...sel.options].some(o => o.value === ssid)) sel.add(new Option(ssid, ssid));
  sel.value = ssid;
  $('#gpPass').value = pass;
  await wifiConnect(ssid, pass);
  if (gp.wifi && !gp.previewing) await toggleGpPreview();
}

async function bleConnect() {
  if (gp.cmdChar && gp.ble?.gatt.connected) return gp.cmdChar;
  const server = await gp.ble.gatt.connect();
  for (const svc of await server.getPrimaryServices()) {
    try { gp.cmdChar = await svc.getCharacteristic(GP.CMD); break; } catch { /* not in this service */ }
  }
  if (!gp.cmdChar) throw new Error('This camera did not offer the GoPro remote control service');
  return gp.cmdChar;
}

async function bleSend(bytes) {
  if (!gp.ble) return false;
  try {
    const ch = await bleConnect();
    await ch.writeValueWithResponse(new Uint8Array(bytes));
    return true;
  } catch (e) {
    console.error(e);
    gpStatus(isAuthError(e)
      ? 'The GoPro rejected the command (Bluetooth authentication). Press "Pair" to pair it with Windows again.'
      : 'Bluetooth command failed: ' + e.message);
    return false;
  }
}

// ---------- unified remote (Bluetooth if paired, otherwise WiFi) ----------
async function gpMode(mode) {
  if (gp.mode === mode) return;
  if (gp.ble) await bleSend([3, 2, 1, mode === 'video' ? 0 : 1]);
  else if (gp.wifi) await window.booth.goproMode(mode).catch(e => gpStatus(e.message));
  gp.mode = mode;
  await sleep(400); // the camera needs a moment to switch
}
async function gpShutter(on) {
  if (gp.ble) return bleSend([3, 1, 1, on ? 1 : 0]);
  if (gp.wifi) return window.booth.goproShutter(on).then(() => true, e => { gpStatus(e.message); return false; });
  return false;
}
const gpReady = () => !!(gp.ble || gp.wifi);

// Fire the GoPro together with the app's own shutter when that option is on.
window.goproOnShutter = async (what) => {
  if (state.settings.goproOff || !state.settings.goproSync || !gpReady()) return;
  if (what === 'photo') { await gpMode('photo'); await gpShutter(true); }
  if (what === 'videoStart') { await gpMode('video'); gp.recording = !!(await gpShutter(true)); }
  if (what === 'videoStop' && gp.recording) { await gpShutter(false); gp.recording = false; }
};

// ---------- WiFi ----------
async function wifiNetworks() {
  const sel = $('#gpSsid');
  sel.innerHTML = '<option value="">Scanning…</option>';
  const nets = await window.booth.goproNetworks().catch(() => []);
  sel.innerHTML = nets.length
    ? nets.map(n => `<option>${esc(n)}</option>`).join('')
    : '<option value="">No networks found. Turn on the GoPro\'s WiFi, then Refresh.</option>';
  if (state.settings.goproSsid && nets.includes(state.settings.goproSsid)) sel.value = state.settings.goproSsid;
}

async function wifiConnect(ssidArg, passArg) {
  if (gp.wifi) {
    gpStatus('Disconnecting and going back to your normal WiFi…');
    stopGpPreview();
    await window.booth.goproDisconnect();
    gp.wifi = false;
    gpStatus('Disconnected.');
    renderGp();
    return;
  }
  const ssid = typeof ssidArg === 'string' ? ssidArg : $('#gpSsid').value;
  const pass = typeof passArg === 'string' ? passArg : $('#gpPass').value;
  if (gp.ble) { gpStatus('Turning on the GoPro\'s WiFi over Bluetooth…'); await bleSend([3, 0x17, 1, 1]); await sleep(2500); }
  gpStatus('Connecting to the GoPro\'s WiFi. Your PC will be offline on this WiFi adapter until you disconnect.');
  $('#gpConnect').disabled = true;
  const r = await window.booth.goproConnect(ssid, pass);
  $('#gpConnect').disabled = false;
  if (!r.ok) { gpStatus(r.error); return; }
  gp.wifi = true;
  gp.model = r.model;
  state.settings.goproSsid = ssid;
  if (pass) window.booth.goproSetPass(pass); // the camera's own WiFi password, kept encrypted outside settings
  saveSoon();
  gpStatus(`Connected to ${r.model}.`);
  renderGp();
}

// ---------- preview ----------
let gpLastFrame = 0;
window.booth.onGoproFrame(async (bytes) => {
  if (!gp.previewing) return;
  const now = performance.now();
  if (now - gpLastFrame < 40) return;
  gpLastFrame = now;
  try {
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    const c = $('#gpPreview');
    if (c.width !== bmp.width) { c.width = bmp.width; c.height = bmp.height; }
    c.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close();
  } catch { /* partial frame */ }
});
async function toggleGpPreview() {
  if (gp.previewing) return stopGpPreview();
  const r = await window.booth.goproPreview(true);
  if (!r.ok) { gpStatus('Preview failed: ' + r.error); return; }
  gp.previewing = true;
  renderGp();
}
function stopGpPreview() {
  if (!gp.previewing) return;
  gp.previewing = false;
  window.booth.goproPreview(false);
  renderGp();
}

// ---------- media ----------
async function loadGpMedia() {
  $('#gpGrid').innerHTML = '<p class="hint">Reading the memory card…</p>';
  try { gp.media = await window.booth.goproMedia(); } catch (e) { $('#gpGrid').innerHTML = `<p class="hint">${esc(e.message)}</p>`; return; }
  const have = new Set((lib.items.length ? lib.items : await window.booth.listLibrary(state.settings.folder)).map(i => i.name.toLowerCase() + '|' + i.size));
  gp.media.forEach(m => { m.have = have.has(m.name.toLowerCase() + '|' + m.size); });
  gp.sel = new Set(gp.media.filter(m => !m.have && !/\.(lrv|thm)$/i.test(m.name)).map(m => m.dir + '/' + m.name));
  const grid = $('#gpGrid');
  grid.innerHTML = '';
  for (const m of gp.media) {
    if (/\.(lrv|thm)$/i.test(m.name)) continue;
    const k = m.dir + '/' + m.name;
    const d = document.createElement('div');
    d.className = 'imItem' + (gp.sel.has(k) ? ' sel' : '') + (m.have ? ' done' : '');
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.src = m.thumb;
    img.onerror = () => img.replaceWith(Object.assign(document.createElement('div'), { className: 'ph', textContent: /\.360$/i.test(m.name) ? '360°' : '▶' }));
    const nm = document.createElement('div');
    nm.className = 'nm';
    nm.textContent = `${m.name} · ${fmtSize(m.size)}${m.have ? ' · in library' : ''}`;
    d.append(img, nm);
    d.onclick = () => { gp.sel.has(k) ? gp.sel.delete(k) : gp.sel.add(k); d.classList.toggle('sel', gp.sel.has(k)); gpCount(); };
    grid.appendChild(d);
  }
  if (!grid.children.length) grid.innerHTML = '<p class="hint">The memory card is empty.</p>';
  gpCount();
}
function gpCount() { $('#gpDl').textContent = gp.sel.size ? `Download ${gp.sel.size} to library` : 'Download'; $('#gpDl').disabled = !gp.sel.size; }
async function gpDownload() {
  const items = gp.media.filter(m => gp.sel.has(m.dir + '/' + m.name));
  $('#gpDl').disabled = true;
  stopGpPreview(); // downloads are much faster without the preview stream
  gp.downloading = true;
  const r = await window.booth.goproDownload(items, state.settings.folder);
  gp.downloading = false;
  gpStatus(`Downloaded ${r.done - r.failed} file(s)${r.failed ? `, ${r.failed} failed` : ''}. They're in your Library.`);
  loadGpMedia();
  if (lib.open) loadLibrary();
}
window.booth.onGoproProgress((p) => {
  if (!p.current || !gp.downloading) return;
  const pct = p.size ? ` (${Math.round(p.bytes / p.size * 100)}%)` : '';
  gpStatus(`Downloading ${p.done + 1} of ${p.total}: ${p.current}${pct}`);
});

// ---------- panel ----------
function gpStatus(t) { $('#gpStatus').textContent = t; }
function renderGp() {
  const bleOn = !!(gp.ble && gp.cmdChar);
  $('#gpBleState').textContent = bleOn ? `Paired: ${gp.ble.name || 'GoPro'}` : 'Not connected';
  $('#gpWake').disabled = !bleOn;
  $('#gpConnect').textContent = gp.wifi ? 'Disconnect' : 'Connect';
  $('#gpWifiOn').classList.toggle('hidden', !gp.wifi);
  $('#gpRemote').classList.toggle('hidden', !gpReady());
  $('#gpPrevBtn').textContent = gp.previewing ? 'Stop preview' : 'Start live preview';
  $('#gpPreview').classList.toggle('hidden', !gp.previewing);
  $('#gpRec').textContent = gp.recording ? '■ Stop video' : '● Start video';
}

// "Use GoPros" off: drop the Bluetooth link, leave the GoPro's WiFi (back to your normal network)
// and stop firing the cameras with the booth shutter until it's switched back on.
async function goproUse(on) {
  state.settings.goproOff = !on;
  saveSoon();
  $('#goproUse').checked = on;
  $('#goproBtn').disabled = !on;
  if (on) return;
  stopGpPreview();
  $('#goproModal').classList.add('hidden');
  if (gp.recording) { await gpShutter(false).catch(() => {}); gp.recording = false; }
  if (gp.ble?.gatt.connected) gp.ble.gatt.disconnect();
  gp.ble = null; gp.cmdChar = null;
  if (gp.wifi) { gp.wifi = false; await window.booth.goproDisconnect().catch(() => {}); }
  renderGp();
}

(function wireGopro() {
  const wait = setInterval(() => {
    if (!state.settings) return;
    clearInterval(wait);
    $('#goproUse').checked = !state.settings.goproOff;
    $('#goproBtn').disabled = !!state.settings.goproOff;
    $('#gpSync').checked = !!state.settings.goproSync;
    // Older versions kept the password in plain settings; move it into the encrypted store.
    if (state.settings.goproPass) {
      window.booth.goproSetPass(state.settings.goproPass);
      delete state.settings.goproPass;
      saveSoon();
    }
    window.booth.goproGetPass().then(p => { if (p && !$('#gpPass').value) $('#gpPass').value = p; });
  }, 200);
  const open = () => { $('#goproModal').classList.remove('hidden'); renderGp(); if (!gp.wifi) wifiNetworks(); };
  $('#goproBtn').onclick = open;
  $('#imGopro').onclick = () => { $('#importModal').classList.add('hidden'); open(); };
  $('#gpClose').onclick = () => { stopGpPreview(); $('#goproModal').classList.add('hidden'); };
  $('#gpPair').onclick = () => blePair('');
  $('#gpWake').onclick = async () => { if (await bleSend([3, 0x17, 1, 1])) gpStatus('WiFi turned on. Pick the GoPro network below and Connect.'); setTimeout(wifiNetworks, 3000); };
  $('#gpRefresh').onclick = wifiNetworks;
  $('#gpConnect').onclick = wifiConnect;
  $('#gpPrevBtn').onclick = toggleGpPreview;
  $('#gpPhoto').onclick = async () => { await gpMode('photo'); if (await gpShutter(true)) gpStatus('Photo taken on the GoPro.'); };
  $('#gpRec').onclick = async () => {
    if (gp.recording) { await gpShutter(false); gp.recording = false; }
    else { await gpMode('video'); gp.recording = !!(await gpShutter(true)); }
    renderGp();
  };
  $('#gpBrowse').onclick = loadGpMedia;
  $('#gpDl').onclick = gpDownload;
  $('#goproUse').onchange = () => goproUse($('#goproUse').checked);
  $('#gpSync').onchange = () => { state.settings.goproSync = $('#gpSync').checked; saveSoon(); };
})();
