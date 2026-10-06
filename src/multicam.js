// Multi-camera: extra angles that capture together with the main camera.
// Every press saves one photo per camera, and video records every angle in sync
// (same start moment, same mic) so the clips line up in an editor.

const mc = { cams: [], recs: [] };

function camLabel(i) { return `Cam ${i + 2}`; }

// Calls are chained so quick toggles can't open the same camera twice.
let mcChain = Promise.resolve();
function setExtraCams(ids) {
  mcChain = mcChain.then(() => applyExtraCams(ids)).catch(console.error);
  return mcChain;
}

async function applyExtraCams(ids) {
  // Stop cameras that were removed.
  for (const c of mc.cams.filter(c => !ids.includes(c.id))) {
    c.stream && c.stream.getTracks().forEach(t => t.stop());
    c.wrap.remove();
  }
  mc.cams = mc.cams.filter(c => ids.includes(c.id));
  const [w, h] = ($('#resSel').value || '1920x1080').split('x').map(Number);
  const opens = [];
  for (const id of ids) {
    if (mc.cams.some(c => c.id === id)) continue;
    const cam = { id, video: document.createElement('video'), canvas: document.createElement('canvas') };
    cam.video.muted = true;
    cam.video.playsInline = true;
    cam.wrap = document.createElement('div');
    cam.wrap.className = 'mcTile';
    cam.wrap.appendChild(cam.canvas);
    cam.tag = document.createElement('span');
    cam.wrap.appendChild(cam.tag);
    const tools = document.createElement('div');
    tools.className = 'mcTools';
    cam.syncBtn = document.createElement('button');
    cam.syncBtn.textContent = '●';
    cam.syncBtn.onclick = (e) => { e.stopPropagation(); setSync(id, !syncOn(id)); };
    const offBtn = document.createElement('button');
    offBtn.textContent = '⏻';
    offBtn.title = 'Turn this camera off';
    offBtn.onclick = (e) => {
      e.stopPropagation();
      state.settings.extraCams = (state.settings.extraCams || []).filter(x => x !== id);
      saveSoon();
      setExtraCams(state.settings.extraCams);
      fillExtraCams();
    };
    const mainBtn = document.createElement('button');
    mainBtn.textContent = '⤢';
    mainBtn.title = 'Make this the main camera';
    mainBtn.onclick = (e) => { e.stopPropagation(); swapMain(id); };
    tools.append(cam.syncBtn, mainBtn, offBtn);
    cam.wrap.appendChild(tools);
    $('#camStrip').appendChild(cam.wrap);
    mc.cams.push(cam);
    opens.push(openCam(cam, id, w, h));
  }
  await Promise.all(opens);
  refreshTiles();
  $('#camStrip').classList.toggle('hidden', !mc.cams.length);
  $('#mainCamTag').classList.toggle('hidden', !mc.cams.length);
}

async function openCam(cam, id, w, h) {
    try {
      cam.renderer = new BoothRenderer(cam.canvas);
      cam.stream = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: { exact: id }, width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: 30 } },
      });
      cam.video.srcObject = cam.stream;
      await cam.video.play();
    } catch (e) {
      console.error(e);
      cam.failed = true;
      cam.wrap.classList.add('failed');
      toast(e.name === 'NotReadableError'
        ? 'One extra camera is busy or there is not enough USB bandwidth. Try another USB port.'
        : 'Could not open an extra camera: ' + e.message);
    }
}

function syncOn(id) { const m = state.settings.camSync || {}; return m[id] !== false; }
function liveCams() { return mc.cams.filter(c => !c.failed && c.video.readyState >= 2); }
// Cameras that fire with the shutter: master switch on, and that camera's own switch on.
function captureCams() { return state.settings.multiCapture === false ? [] : liveCams().filter(c => syncOn(c.id)); }

function setSync(id, on) {
  state.settings.camSync = Object.assign({}, state.settings.camSync, { [id]: on });
  saveSoon();
  refreshTiles();
  fillExtraCams();
}
function refreshTiles() {
  const master = state.settings.multiCapture !== false;
  mc.cams.forEach((c, i) => {
    c.tag.textContent = camLabel(i);
    const on = master && syncOn(c.id);
    c.syncBtn.classList.toggle('on', syncOn(c.id));
    c.syncBtn.title = syncOn(c.id) ? 'Captures with the shutter (click to exclude)' : 'Not capturing (click to include)';
    c.wrap.classList.toggle('excluded', !on);
  });
  $$('#multiSeg button').forEach(b => b.classList.toggle('on', (b.dataset.m === 'all') === master));
  $('#multiSeg').classList.toggle('hidden', !mc.cams.length);
}

window.multicamFrame = () => {
  if (!mc.cams.length) return;
  const p = params();
  for (const c of liveCams()) c.renderer.render(c.video, p);
};

window.multicamCount = () => captureCams().length;

// Saves one photo from every extra camera, rendered right now.
window.multicamPhotos = async (baseName, ext, mime) => {
  const p = params();
  const cams = captureCams();
  cams.forEach(c => c.renderer.render(c.video, p));
  const blobs = await Promise.all(cams.map(c => new Promise(r => c.canvas.toBlob(r, mime, 0.95))));
  for (let i = 0; i < cams.length; i++) {
    const full = await window.booth.saveFile(state.settings.folder, `${baseName} (${camLabel(mc.cams.indexOf(cams[i]))}).${ext}`, await blobs[i].arrayBuffer());
    addThumb(URL.createObjectURL(blobs[i]), full, false);
  }
};

window.multicamStartRecording = (mime, ext, baseName, audioTracks) => {
  mc.recs = captureCams().map((c) => {
    const out = c.canvas.captureStream(30);
    audioTracks.forEach(t => out.addTrack(t.clone()));
    const rec = new MediaRecorder(out, { mimeType: mime, videoBitsPerSecond: 16_000_000, audioBitsPerSecond: 192_000 });
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      const blob = new Blob(chunks, { type: mime || 'video/webm' });
      try {
        if (!blob.size) throw new Error('An extra camera sent no frames, so its video was not saved');
        const full = await window.booth.saveFile(state.settings.folder, `${baseName} (${camLabel(mc.cams.indexOf(c))}).${ext}`, await blob.arrayBuffer(), { toAac: /mp4.*opus/.test(mime || '') });
        addThumb(URL.createObjectURL(blob), full, true);
      } catch (e) { toast('Could not save an extra camera video: ' + e.message); }
      out.getTracks().forEach(t => t.stop());
    };
    return rec;
  });
  // Start them back to back so the clips line up.
  mc.recs.forEach(r => r.start(1000));
};

window.multicamStopRecording = () => {
  mc.recs.forEach(r => { try { r.stop(); } catch { /* already stopped */ } });
  mc.recs = [];
};

async function fillExtraCams() {
  const devs = await navigator.mediaDevices.enumerateDevices();
  const main = $('#camSel').value;
  const cams = devs.filter(d => d.kind === 'videoinput' && d.deviceId !== main);
  const chosen = (state.settings.extraCams || []).filter(id => cams.some(c => c.deviceId === id));
  $('#extraCams').innerHTML = cams.length
    ? cams.map((d, i) => `<div class="xcam">
        <label class="check"><input type="checkbox" value="${d.deviceId}" ${chosen.includes(d.deviceId) ? 'checked' : ''}> ${esc(d.label || 'Camera ' + (i + 2))}</label>
        <label class="check sub"><input type="checkbox" data-sync="${d.deviceId}" ${syncOn(d.deviceId) ? 'checked' : ''}> Captures with the shutter</label>
      </div>`).join('')
    : '<p class="hint">Plug in another camera, capture card or GoPro to shoot from more angles at once.</p>';
  $$('#extraCams [data-sync]').forEach(inp => inp.onchange = () => setSync(inp.dataset.sync, inp.checked));
  $$('#extraCams input:not([data-sync])').forEach(inp => inp.onchange = () => {
    state.settings.extraCams = $$('#extraCams input:not([data-sync])').filter(x => x.checked).map(x => x.value);
    saveSoon();
    setExtraCams(state.settings.extraCams);
  });
  return chosen;
}

// Swap an extra camera with the main one by exchanging the open streams,
// so neither device has to be closed and reopened.
async function swapMain(id) {
  const cam = mc.cams.find(c => c.id === id);
  const oldMain = $('#camSel').value;
  if (!cam || cam.failed || !cam.stream || !state.stream) return;
  const mainStream = state.stream;
  state.stream = cam.stream;
  video.srcObject = cam.stream;
  cam.stream = mainStream;
  cam.id = oldMain;
  cam.video.srcObject = mainStream;
  await Promise.all([video.play(), cam.video.play()]).catch(() => {});
  $('#camSel').value = id;
  state.settings.camId = id;
  state.settings.extraCams = (state.settings.extraCams || []).map(x => (x === id ? oldMain : x));
  const sync = state.settings.camSync || {};
  state.settings.camSync = Object.assign({}, sync, { [oldMain]: sync[id] !== false });
  saveSoon();
  refreshTiles();
  fillExtraCams();
  showFilterName('Main camera switched');
}

(function wireMulticam() {
  $$('#multiSeg button').forEach(b => b.onclick = () => {
    state.settings.multiCapture = b.dataset.m === 'all';
    saveSoon();
    refreshTiles();
    b.blur();
    showFilterName(state.settings.multiCapture ? 'All cameras capture' : 'Main camera only');
  });
  const wait = setInterval(async () => {
    if (!state.settings || !$('#camSel').value) return;
    clearInterval(wait);
    const chosen = await fillExtraCams();
    if (chosen.length) setExtraCams(chosen);
  }, 300);
  navigator.mediaDevices.addEventListener('devicechange', () => setTimeout(fillExtraCams, 500));
  $('#camSel').addEventListener('change', async () => {
    // The new main camera can't also be an extra one.
    state.settings.extraCams = (state.settings.extraCams || []).filter(id => id !== $('#camSel').value);
    await fillExtraCams();
    setExtraCams(state.settings.extraCams);
  });
})();
