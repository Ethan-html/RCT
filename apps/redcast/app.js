// app.js - operator screen: camera, Setup, streaming, status lights, dialogs, autosave
const $ = (id) => document.getElementById(id);
const previewCanvas = $('previewCanvas');
const liveCanvas = $('liveCanvas');
const pctx = previewCanvas.getContext('2d');
const lctx = liveCanvas.getContext('2d');

// ---------- small helpers ----------
function log(msg) {
  try { window.api.logLine(msg); } catch (e) { /* the on-screen log still works */ }
  const el = $('log');
  el.textContent += `[${new Date().toLocaleTimeString()}] ${msg}\n`;
  if (el.textContent.length > 20000) el.textContent = el.textContent.slice(-15000);
  el.scrollTop = el.scrollHeight;
}
function banner(msg) { $('bannerText').textContent = msg; $('banner').hidden = false; log('ALERT: ' + msg); }
$('bannerClose').onclick = () => { $('banner').hidden = true; };
function setStatus(id, text, cls) { const el = $(id); el.textContent = text; el.className = 'status ' + (cls || ''); }
function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function showModal(title, html, buttons, wide) {
  document.querySelector('#modal .dialog').classList.toggle('wide', !!wide);
  $('mTitle').textContent = title;
  $('mBody').innerHTML = html;
  const box = $('mBtns');
  box.innerHTML = '';
  buttons.forEach((b) => {
    const el = document.createElement('button');
    el.textContent = b.label;
    if (b.cls) el.className = b.cls;
    el.onclick = () => { closeModal(); if (b.onClick) b.onClick(); };
    box.appendChild(el);
  });
  $('modal').hidden = false;
}
function closeModal() { $('modal').hidden = true; }

// ---------- saved settings ----------
const SAVE_IDS = ['destMode', 'url', 'key', 'encoder', 'bitrate', 'fps', 'outMode', 'testClock', 'ytTitle', 'ytDesc', 'ytPrivacy', 'ytLatency', 'ytDvr', 'ytUpcomingOutside', 'bibleFollow', 'endTv', 'endStream', 'cLoop', 'qAuto', 'capEnable', 'cam2Enable'];
function readStore(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (e) { return fallback; } }
const saved = readStore('settings', {});
SAVE_IDS.forEach((id) => {
  if (saved[id] === undefined) return;
  const el = $(id);
  if (el.type === 'checkbox') el.checked = !!saved[id]; else el.value = saved[id];
});
function saveSettings() {
  const s = {};
  SAVE_IDS.forEach((id) => { const el = $(id); s[id] = el.type === 'checkbox' ? el.checked : el.value; });
  s.target = (typeof pb !== 'undefined') ? pb.target : 'stream';
  localStorage.setItem('settings', JSON.stringify(s));
}
document.addEventListener('change', saveSettings);
document.addEventListener('input', saveSettings);

// Camera & sound settings: changes work right away, but they are only remembered after the Save button on that page.
const CAM_DEFAULTS = { cam: saved.cam || '', aud: saved.aud === undefined ? '' : saved.aud, gain: 0, delay: 0, vidAudio: saved.vidAudio || 'video', vidSpeakers: false, spk: '', spkVol: 100, gate: false, gateDb: -45, autoVol: false, capSource: null, capFit: 'fit', cam2Source: 'pc', cam2Dev: '', cam2Fit: 'fit', cropLock: false, crop: { l: 0, t: 0, r: 0, b: 0 } };
const camPrefs = Object.assign({}, CAM_DEFAULTS, readStore('camPrefs', {})); // what is saved
const camDraft = JSON.parse(JSON.stringify(camPrefs));                       // what is on the page now
const camKeys = Object.keys(CAM_DEFAULTS);
const camDirty = () => camKeys.some((k) => JSON.stringify(camDraft[k]) !== JSON.stringify(camPrefs[k]));
function writeCamPrefs() { try { localStorage.setItem('camPrefs', JSON.stringify(camPrefs)); } catch (e) { /* ignore */ } }
function commitCamKey(k) { camPrefs[k] = JSON.parse(JSON.stringify(camDraft[k])); writeCamPrefs(); updateSaveBar(); } // for switches that are not on the Save page
function updateSaveBar() {
  const d = camDirty();
  $('camSaveInfo').textContent = d ? 'You have changes that are not saved yet' : (updateSaveBar.justSaved ? 'Saved' : 'Nothing changed');
  $('btnCamSave').closest('.savebar').classList.toggle('dirty', d);
  $('btnCamSave').textContent = d ? 'Save changes' : 'Save';
  if (d) updateSaveBar.justSaved = false;
}
function saveCam() {
  camKeys.forEach((k) => { camPrefs[k] = JSON.parse(JSON.stringify(camDraft[k])); });
  camPrefs.cam = $('camSel').value || camPrefs.cam; camPrefs.aud = $('audSel').value;
  camDraft.cam = camPrefs.cam; camDraft.aud = camPrefs.aud;
  writeCamPrefs();
  updateSaveBar.justSaved = true; updateSaveBar();
  const wasCam = camStream && camStream.getVideoTracks()[0] && camStream.getVideoTracks()[0].getSettings().deviceId;
  const audNow = audioTrack ? (audioTrack.getSettings().deviceId || '') : '';
  if (!camStream || wasCam !== camPrefs.cam || audNow !== camPrefs.aud) startCamera(); // a different camera or audio source: start it now
  log('Camera & sound settings saved');
}

// ---------- camera and audio ----------
let camStream = null, audioTrack = null;
let camFrames = 0, camGaps = 0, lastCamT = 0, camNominal = 30, camVfc = 0;
function countCamFrame(now) {
  camFrames++;
  if (lastCamT && now - lastCamT > (1000 / camNominal) * 1.7) camGaps++;
  lastCamT = now;
  camVfc = video.requestVideoFrameCallback(countCamFrame);
}

async function refreshDevices() {
  let devs = await navigator.mediaDevices.enumerateDevices();
  // The one-off permission probe opens the camera, which is slow with a capture card. It is only needed when the names are hidden.
  if (!devs.some((d) => (d.kind === 'videoinput' || d.kind === 'audioinput') && d.label)) {
    try { (await navigator.mediaDevices.getUserMedia({ video: true, audio: true })).getTracks().forEach((t) => t.stop()); }
    catch (e) { log('Device permission probe: ' + e.message); }
    devs = await navigator.mediaDevices.enumerateDevices();
  }
  const cam = $('camSel'), aud = $('audSel'), spk = $('spkSel');
  cam.innerHTML = ''; aud.innerHTML = ''; spk.innerHTML = '';
  devs.filter((d) => d.kind === 'videoinput').forEach((d) => cam.add(new Option(d.label || 'Camera ' + (cam.length + 1), d.deviceId)));
  aud.add(new Option('(no audio)', ''));
  devs.filter((d) => d.kind === 'audioinput').forEach((d) => aud.add(new Option(d.label || 'Audio ' + aud.length, d.deviceId)));
  spk.add(new Option('Default speakers', ''));
  devs.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications').forEach((d) => spk.add(new Option(d.label || 'Speakers ' + spk.length, d.deviceId)));
  if (camDraft.cam && [...cam.options].some((o) => o.value === camDraft.cam)) cam.value = camDraft.cam;
  if ([...aud.options].some((o) => o.value === camDraft.aud)) aud.value = camDraft.aud;
  if ([...spk.options].some((o) => o.value === camDraft.spk)) spk.value = camDraft.spk;
  try { fillCam2Devices(devs); } catch (e) { /* Camera 2 is optional */ }
  log(`Found ${cam.length} camera(s) and ${aud.length - 1} audio input(s).`);
}
$('btnRefresh').onclick = refreshDevices;
$('camSel').addEventListener('change', () => { camDraft.cam = $('camSel').value; updateSaveBar(); });
$('audSel').addEventListener('change', () => { camDraft.aud = $('audSel').value; updateSaveBar(); });
$('spkSel').addEventListener('change', () => { camDraft.spk = $('spkSel').value; applyMonitor(); updateSaveBar(); });

function stopCamera() {
  if (camStream) camStream.getTracks().forEach((t) => t.stop());
  camStream = null; audioTrack = null; videoReady = false;
}

// ----- reconnecting without a blank screen -----
// A capture card can only be opened by one program, so the old picture has to be let go before the new one can start.
// To cover that gap the last picture is kept and drawn in place of "No camera" (for up to 10 seconds), so the stream never goes black.
let camHold = null, camHoldAt = 0, camRefreshing = false, camStartedAt = 0, camNoRelease = false;
function holdFrame() {
  try {
    if (!videoReady || !video.videoWidth) return;
    if (!camHold) camHold = document.createElement('canvas');
    camHold.width = video.videoWidth; camHold.height = video.videoHeight;
    camHold.getContext('2d').drawImage(video, 0, 0);
    camHoldAt = Date.now();
  } catch (e) { /* nothing to hold */ }
}
function camHoldOk() { return !!camHold && camHoldAt > 0 && Date.now() - camHoldAt < 10000; }
function showRecon(on) { const el = $('camReconnect'); if (el) el.hidden = !on; }
async function refreshCamera(why) {
  if (camStarting) return;
  holdFrame(); camRefreshing = true; camNoRelease = true; showRecon(true); // Redcast already owns the card, so no need to ask Redcam to let go (saves time)
  log('Camera refresh (' + why + ')');
  try { await startCamera(true); } catch (e) { /* handled below */ }
  camRefreshing = false; camNoRelease = false;
  if (videoReady) { camHold = null; camHoldAt = 0; showRecon(false); }
  else { camLostNow(); } // it did not come back: keep trying by itself
}
// Freeze watchdog: a camera that stops sending pictures without being unplugged is reconnected by itself.
// It only acts when no new picture has arrived for 2 seconds AND the video clock has stopped too (so a minimised window does not trigger it).
{
  let lastCT = -1, lastCTChange = performance.now(), lastAuto = 0, tries = 0;
  setInterval(() => {
    const now = performance.now();
    if (video.currentTime !== lastCT) { lastCT = video.currentTime; lastCTChange = now; }
    if (!videoReady || camStarting || camLost || camRefreshing || document.hidden || !lastCamT) return;
    if (now - camStartedAt < 8000) return;                               // just started
    const gap = now - lastCamT, still = now - lastCTChange;
    if (gap < 1500) { tries = 0; return; }
    if (gap < 2000 || still < 2000) return;
    if (Date.now() - lastAuto < Math.min(15000 * Math.max(1, tries), 60000)) return; // 15 s apart, slowing to once a minute, but it never gives up
    lastAuto = Date.now(); tries++;
    const vt = camStream && camStream.getVideoTracks()[0];
    log(`Camera froze for ${(gap / 1000).toFixed(1)} s (track: ${vt ? vt.readyState + (vt.muted ? ', muted' : '') : 'none'}). Reconnecting by itself (try ${tries}).`);
    refreshCamera('froze');
  }, 1000);
}
// Right-click a picture (Preview or Output) for Refresh camera.
{
  let menu = null;
  const closeMenu = () => { if (menu) { menu.remove(); menu = null; } };
  [previewCanvas, liveCanvas].forEach((cv) => cv.addEventListener('contextmenu', (e) => {
    if (cv === liveCanvas) { const b = liveBaseItem(); if (b && b.type === 'web') return; } // a web page gets its own right-click
    e.preventDefault(); closeMenu();
    menu = document.createElement('div'); menu.className = 'ctxmenu';
    menu.innerHTML = '<button type="button"><span>Refresh camera</span><small>Reconnects the camera without a blank screen</small></button>';
    menu.style.left = Math.min(e.clientX, window.innerWidth - 240) + 'px'; menu.style.top = Math.min(e.clientY, window.innerHeight - 80) + 'px';
    menu.firstChild.onclick = () => { closeMenu(); refreshCamera('by hand'); };
    document.body.appendChild(menu);
  }));
  document.addEventListener('mousedown', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  window.addEventListener('blur', closeMenu);
}
// If the camera is lost (capture card unplugged or reset) Redcast keeps trying by itself every few seconds, with no screen to deal with.
let camLost = false, camRecoverTimer = null, camStarting = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function camLostNow() {
  holdFrame(); camLost = true; videoReady = false; $('camReconnect').textContent = 'Reconnecting camera...'; showRecon(true);
  setStatus('camInfo', 'Camera lost. Reconnecting...', 'warn');
  banner('Camera lost. Redcast is trying to reconnect by itself. Check the capture card cable if this stays.');
  if (!camRecoverTimer) camRecoverTimer = setInterval(() => { if (!camLost) { clearInterval(camRecoverTimer); camRecoverTimer = null; return; } if (!camStarting) startCamera(true); }, 4000);
}
navigator.mediaDevices.addEventListener('devicechange', () => {
  navigator.mediaDevices.enumerateDevices().then((d) => log('DEVICES CHANGED: ' + d.filter((x) => x.kind !== 'audiooutput').map((x) => x.kind.replace('input', '') + ':' + (x.label || '?')).join(' | '))).catch(() => {});
  if (camLost && !camStarting) startCamera(true);
});
document.addEventListener('visibilitychange', () => log('Window ' + (document.hidden ? 'hidden (minimised or covered)' : 'visible again')));

// A camera that is in a bad state (a USB hiccup, a driver that is stuck) can leave getUserMedia waiting for ever, with no error.
// Without a time limit the "starting" flag stayed on, and every later try (the 4 second retry, Start camera, Refresh camera, picking another camera)
// quietly did nothing until Redcast was closed. Now every open has a time limit, a late answer is thrown away, and a start that is somehow
// still stuck after 25 seconds is abandoned so the next try can go ahead.
let camGen = 0, camStartBegan = 0, camTimeouts = 0;
function gumTimed(constraints, ms, what) {
  return new Promise((resolve, reject) => {
    let done = false;
    const t = setTimeout(() => { done = true; const e = new Error((what || 'The camera') + ' did not answer'); e.name = 'TimeoutError'; reject(e); }, ms);
    navigator.mediaDevices.getUserMedia(constraints).then((st) => {
      if (done) { st.getTracks().forEach((x) => x.stop()); return; } // it answered after we gave up: let it go
      done = true; clearTimeout(t); resolve(st);
    }, (e) => { if (done) return; done = true; clearTimeout(t); reject(e); });
  });
}
const playTimed = (v, ms) => Promise.race([v.play(), sleep(ms)]).catch(() => {});
async function startCamera(quiet) {
  if (camStarting) {
    if (Date.now() - camStartBegan < 25000) return; // a start really is in progress
    log(`Camera start was stuck for ${Math.round((Date.now() - camStartBegan) / 1000)} s. Abandoning it and trying again.`);
  }
  const my = ++camGen; camStarting = true; camStartBegan = Date.now();
  try { await startCameraNow(quiet === true, my); }
  catch (e) { log('Camera start failed: ' + e.message); }
  finally { if (my === camGen) camStarting = false; }
}
async function startCameraNow(quiet, gen) {
  stopCamera();
  const camId = $('camSel').value, audId = $('audSel').value, fps = Number($('fps').value);
  camDraft.cam = camId; camDraft.aud = audId;
  if (!camId) { setStatus('camInfo', 'No camera found', 'bad'); updateSaveBar(); return; }
  // Redcast gets the capture card first: if Redcam is holding it, Redcam lets go (and then shows Redcast's picture instead).
  if (!camNoRelease) { try { const r = await window.api.camRelease(); if (r && r.released) await sleep(900); } catch (e) { /* Redcam is not open */ } }
  const want = {
    video: { deviceId: { exact: camId }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: fps } },
    audio: audId ? { deviceId: { exact: audId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2, sampleRate: 48000 } : false,
  };
  try {
    const gumAt = Date.now(); log(`Opening camera (${camId.slice(0, 8)}...)`);
    try { camStream = await gumTimed(want, 7000, 'The camera'); log(`Camera opened in ${Date.now() - gumAt} ms`); }
    catch (e1) { // busy: ask Redcam to let go once more and try again
      if (e1 && e1.name !== 'NotReadableError') throw e1;
      try { await window.api.camRelease(); } catch (e2) { /* ignore */ }
      await sleep(1500);
      camStream = await gumTimed(want, 7000, 'The camera');
    }
    if (gen !== camGen) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; return; } // a newer start took over
    camTimeouts = 0;
  } catch (e) {
    if (gen !== camGen) return;
    if (e && e.name === 'TimeoutError') {
      log(`Camera did not answer (${++camTimeouts} in a row).`);
      if (camTimeouts === 3) banner('The camera is not answering. Unplug the capture card or camera USB cable, plug it back in, and Redcast will pick it up by itself.');
    }
    if (quiet) { setStatus('camInfo', 'Camera lost. Reconnecting...', 'warn'); return; }
    setStatus('camInfo', 'Could not open camera: ' + e.message, 'bad');
    banner('Could not open the camera. Close any other program using it (XSplit, OBS, Camera app), then try again in Settings.');
    return;
  }
  video.srcObject = camStream;
  await playTimed(video, 5000);
  if (gen !== camGen) return;
  const vt = camStream.getVideoTracks()[0];
  const s = vt.getSettings();
  vt.onended = () => { log(`CAMERA TRACK ENDED (${vt.label}, window ${document.hidden ? 'hidden' : 'visible'})`); camLostNow(); };
  vt.onmute = () => log('CAMERA TRACK MUTED (the device stopped sending pictures)');
  vt.onunmute = () => log('Camera track unmuted');
  if (camStream.getAudioTracks()[0]) { const at = camStream.getAudioTracks()[0]; at.onended = () => log(`AUDIO TRACK ENDED (${at.label})`); at.onmute = () => log('AUDIO TRACK MUTED'); at.onunmute = () => log('Audio track unmuted'); }
  if (camLost) { camLost = false; log('Camera reconnected'); if (!$('banner').hidden && /^Camera lost/.test($('bannerText').textContent)) $('banner').hidden = true; }
  audioTrack = camStream.getAudioTracks()[0] || null;
  videoReady = true;
  camHold = null; camHoldAt = 0; if (!bootBusy) showRecon(false);
  camFrames = 0; camGaps = 0; lastCamT = 0; camNominal = Math.round(s.frameRate) || 30;
  if (camVfc) { try { video.cancelVideoFrameCallback(camVfc); } catch (e) { /* ignore */ } }
  camVfc = video.requestVideoFrameCallback(countCamFrame);
  camStartedAt = performance.now();
  setStatus('camInfo', `Camera OK: ${s.width}x${s.height} at ${Math.round(s.frameRate)} fps${audioTrack ? ', audio on' : ', no audio'}`, 'good');
  log(`Camera started: ${vt.label} (${s.width}x${s.height} at ${Math.round(s.frameRate)} fps requested ${fps}${audioTrack ? ', with audio' : ''})`); // the real settings, for working out freezes
  connectCamAudio();
  updateSaveBar();
  onSceneChange();
}
$('btnCam').onclick = () => startCamera();

// ----- the sound mixer -----
// Everything heard on the stream goes through one mixer: the microphone / mixer input (with its gain) plus any video playing to the Stream.
// A video's sound for an external screen has its own output. Only the video's sound (never the microphone) can also go to this PC's speakers.
let techActive = false, streamAudio = null;
let techStage = 'idle', techGuardReset = () => {}; // Tech error guard: idle -> armed (pressed once) -> holding (held, filling) -> on
let audioDb = -100, silentSince = null, silentWarned = false;
let userMuted = false; // the Mute button in the audio panel. Never saved: Redcast always starts with sound on.
const effectiveMuted = () => techActive || userMuted; // cuts what the stream and the recording hear
function applyMute() {
  const m = effectiveMuted();
  if (mx) mx.master.gain.value = m ? 0 : 1;
  const mb = $('aMute');
  if (mb) { mb.textContent = userMuted ? 'Unmute audio' : 'Mute audio'; mb.classList.toggle('active', userMuted); mb.setAttribute('aria-pressed', userMuted ? 'true' : 'false'); }
  if (techActive && techStage !== 'idle') techGuardReset(); // switched on another way (the remote page): drop any half-finished press
  $('btnTech').classList.toggle('active', techActive);
  $('btnTech').textContent = techActive ? 'END TECH ERROR' : techStage === 'armed' ? 'HOLD 2 SEC' : techStage === 'holding' ? 'KEEP HOLDING' : 'TECH ERROR';
}
let mx = null, camSrcNode = null;
function mkTap(ctx, node) { // two level readers (left, right) on a point in the mixer
  const sp = ctx.createChannelSplitter(2), L = ctx.createAnalyser(), R = ctx.createAnalyser();
  L.fftSize = 4096; R.fftSize = 4096;
  node.connect(sp); sp.connect(L, 0); sp.connect(R, 1);
  return { L, R, bL: new Float32Array(4096), bR: new Float32Array(4096) };
}
function tapPeaks(t) { // the loudest sample in each channel since the last look, in dB
  const pk = (an, buf) => { an.getFloatTimeDomainData(buf); let m = 0; for (let i = 0; i < buf.length; i++) { const v = buf[i] < 0 ? -buf[i] : buf[i]; if (v > m) m = v; } return sampleDb(m); };
  const l = pk(t.L, t.bL); let r = pk(t.R, t.bR);
  if (r < -90 && l > -80) r = l; // a mono source only fills the left channel
  return [l, r];
}
function softClipCurve() { // identity up to -2 dB, then it rounds off instead of clipping hard
  const n = 4096, c = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1, a = Math.abs(x); c[i] = a < 0.8 ? x : Math.sign(x) * (0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2)); }
  return c;
}
function ensureMixer() {
  if (mx) return mx;
  const ctx = new AudioContext();
  const o = { ctx, sink: '' };
  o.streamDest = ctx.createMediaStreamDestination();
  o.master = ctx.createGain();
  // After the meter: turn the stream up, and round off anything that would now clip.
  o.boost = ctx.createGain(); o.boost.gain.value = dbToGain(STREAM_BOOST_DB);
  o.limit = ctx.createWaveShaper(); o.limit.curve = softClipCurve();
  o.master.connect(o.boost); o.boost.connect(o.limit); o.limit.connect(o.streamDest);
  o.inGain = ctx.createGain(); o.inGain.gain.value = dbToGain(camDraft.gain); // input volume
  o.clip = ctx.createWaveShaper(); o.clip.curve = softClipCurve();            // a high gain rounds off at the top instead of crackling
  o.cam = ctx.createGain(); o.inGain.connect(o.clip);
  o.bypass = ctx.createGain(); o.clip.connect(o.bypass); o.bypass.connect(o.cam);            // the normal route; the noise gate route (loadGate) takes over while the gate is on
  o.delay = ctx.createDelay(1.0); o.delay.delayTime.value = (camDraft.delay || 0) / 1000; // audio delay: lines the sound up with a late picture
  o.auto = ctx.createGain(); o.cam.connect(o.auto); o.auto.connect(o.delay); o.delay.connect(o.master); // o.auto: automatic volume (1 when off)
  o.inTap = mkTap(ctx, o.clip);                                                // what the microphone meter shows (after the gain)
  o.vidStream = ctx.createGain(); o.vidStream.gain.value = 0;
  o.vidTrim = ctx.createGain(); o.vidTrim.gain.value = dbToGain(-STREAM_BOOST_DB); // videos are already mixed loud: the boost leaves them as they were
  o.vidStream.connect(o.vidTrim); o.vidTrim.connect(o.master);
  o.tvDest = ctx.createMediaStreamDestination();
  o.vidTv = ctx.createGain(); o.vidTv.gain.value = 0; o.vidTv.connect(o.tvDest);
  o.mon = ctx.createGain(); o.mon.gain.value = 0; o.mon.connect(ctx.destination); // this PC's speakers
  o.bus = ctx.createGain(); o.bus.connect(o.vidStream); o.bus.connect(o.vidTv); o.bus.connect(o.mon);
  o.outTap = mkTap(ctx, o.master);                                             // what the Output meter shows: the real mix that is streamed
  players.forEach((p) => { p.node = ctx.createMediaElementSource(p.el); p.node.connect(o.bus); });
  mx = o;
  ctx.resume().catch(() => {});
  applyMute(); applyMonitor();
  loadGate(o);
  return o;
}
// ---------- Noise gate (off unless switched on in the Audio panel) ----------
// It turns the sound down 30 dB while nobody is speaking (never fully silent) and opens before a word starts, because it looks 6 ms ahead.
// It runs on the audio thread as a small script, so it cannot stutter when the screen is busy. If the script cannot load, the switch is
// disabled and the sound is left exactly as it was.
const GATE_WORKLET = `
class RedcastGate extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'threshold', defaultValue: -45, minValue: -90, maxValue: 0, automationRate: 'k-rate' }]; }
  constructor() {
    super();
    this.look = Math.max(1, Math.round(sampleRate * 0.006));
    this.buf = [new Float32Array(this.look), new Float32Array(this.look)];
    this.w = 0; this.env = 0; this.gain = 0.0316; this.open = false; this.hold = 0; this.told = null;
    this.closed = 0.0316;                                      // closed = 30 dB quieter
    this.atk = 1 - Math.exp(-1 / (sampleRate * 0.003));        // opens in about 3 ms
    this.rel = 1 - Math.exp(-1 / (sampleRate * 0.180));        // closes over about 180 ms
    this.decay = Math.exp(-1 / (sampleRate * 0.040));          // the level follower lets go of a peak after about 40 ms
    this.holdN = Math.round(sampleRate * 0.25);                // stays open 250 ms after the sound drops
  }
  process(inputs, outputs, parameters) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length || !out || !out.length) return true;
    const n = inp[0].length, chs = Math.min(inp.length, out.length, 2);
    const thr = Math.pow(10, parameters.threshold[0] / 20), thrClose = thr * 0.63; // closes 4 dB below where it opens
    for (let i = 0; i < n; i++) {
      let pk = 0;
      for (let c = 0; c < chs; c++) { const a = Math.abs(inp[c][i]); if (a > pk) pk = a; }
      this.env = pk > this.env ? pk : this.env * this.decay;
      if (this.env >= thr) { this.open = true; this.hold = this.holdN; }
      else if (this.open && this.env < thrClose) { if (--this.hold <= 0) this.open = false; }
      const target = this.open ? 1 : this.closed;
      this.gain += (target - this.gain) * (target > this.gain ? this.atk : this.rel);
      for (let c = 0; c < chs; c++) { const b = this.buf[c], d = b[this.w]; b[this.w] = inp[c][i]; out[c][i] = d * this.gain; }
      this.w = (this.w + 1) % this.look;
    }
    for (let c = 2; c < Math.min(inp.length, out.length); c++) out[c].set(inp[c]);
    if (this.told !== this.open) { this.told = this.open; this.port.postMessage({ open: this.open }); }
    return true;
  }
}
registerProcessor('redcast-gate', RedcastGate);
`;
async function loadGate(o) {
  try {
    await o.ctx.audioWorklet.addModule('data:application/javascript;base64,' + btoa(GATE_WORKLET));
    o.gate = new AudioWorkletNode(o.ctx, 'redcast-gate');
    o.gateOut = o.ctx.createGain(); o.gateOut.gain.value = 0;
    o.clip.connect(o.gate); o.gate.connect(o.gateOut); o.gateOut.connect(o.cam);
    o.gate.port.onmessage = (e) => { o.gateOpen = !!(e.data && e.data.open); syncGateUi(); };
  } catch (e) {
    o.gateFailed = true;
    log('Audio: the noise gate could not start (' + (e && e.message ? e.message : e) + '). The sound is not affected.');
  }
  applyGate(); syncGateUi();
}
function applyGate() { // gate switched on or off, or the threshold changed: a short crossfade so there is no click
  if (!mx || !mx.gate) return;
  const t = mx.ctx.currentTime, on = !!camDraft.gate;
  mx.gate.parameters.get('threshold').setTargetAtTime(camDraft.gateDb, t, 0.01);
  mx.bypass.gain.setTargetAtTime(on ? 0 : 1, t, 0.015);
  mx.gateOut.gain.setTargetAtTime(on ? 1 : 0, t, 0.015);
}
function syncGateUi() {
  if (!audioPane) return;
  const db = camDraft.gateDb, failed = !!(mx && mx.gateFailed);
  audioPane.classList.toggle('gateon', !!camDraft.gate && !failed);
  audioPane.classList.toggle('gatefail', failed);
  $('aGate').checked = !!camDraft.gate; $('aGate').disabled = failed;
  $('aGateDb').value = db; $('aGateVal').textContent = db + ' dB';
  $('aGateMark').style.left = ((db + 60) / 60 * 100) + '%';
  $('aGateDot').classList.toggle('on', !!(mx && mx.gateOpen));
  $('aGateNote').textContent = failed ? 'The noise gate cannot start on this computer. The sound is not affected.' : '';
}
function setGateDb(db) { camDraft.gateDb = Math.max(-60, Math.min(-20, Math.round(db))); applyGate(); commitCamKey('gateDb'); syncGateUi(); }
let gateLearning = null;
function learnGate() { // stay quiet for 4 seconds: the threshold goes just above the loudest the room gets
  if (gateLearning || !mx) { if (!mx) $('aGateNote').textContent = 'No sound is coming in yet. Is the camera running?'; return; }
  const btn = $('aGateLearn'), label = btn.textContent, t0 = performance.now(); let peak = -120;
  btn.disabled = true; $('aGateNote').textContent = '';
  gateLearning = setInterval(() => {
    const [l, r] = tapPeaks(mx.inTap); peak = Math.max(peak, l, r);
    btn.textContent = 'Listening... ' + Math.max(0, Math.ceil((4000 - (performance.now() - t0)) / 1000));
    if (performance.now() - t0 < 4000) return;
    clearInterval(gateLearning); gateLearning = null; btn.disabled = false; btn.textContent = label;
    if (peak < -85) { $('aGateNote').textContent = 'No sound came in, so nothing was changed. Is the microphone connected?'; return; }
    setGateDb(peak + 6);
    $('aGateNote').textContent = 'Set to ' + camDraft.gateDb + ' dB, just above the room sound (' + Math.round(peak) + ' dB).';
  }, 100);
}
function connectCamAudio() {
  const m = ensureMixer();
  if (camSrcNode) { try { camSrcNode.disconnect(); } catch (e) { /* ignore */ } camSrcNode = null; }
  if (audioTrack) { camSrcNode = m.ctx.createMediaStreamSource(new MediaStream([audioTrack])); camSrcNode.connect(m.inGain); }
}
function applyDelay() { if (mx) mx.delay.delayTime.setTargetAtTime((camDraft.delay || 0) / 1000, mx.ctx.currentTime, 0.05); }
function applyGain() { if (mx) mx.inGain.gain.setTargetAtTime(dbToGain(camDraft.gain), mx.ctx.currentTime, 0.02); }
function applyMonitor() {
  $('vidSpeakers').checked = !!camDraft.vidSpeakers; $('vidSpeakersQuick').checked = !!camDraft.vidSpeakers;
  $('spkVol').value = camDraft.spkVol; $('spkVolVal').textContent = camDraft.spkVol + '%';
  if (!mx) return;
  mx.mon.gain.value = camDraft.vidSpeakers ? camDraft.spkVol / 100 : 0;
  const want = camDraft.spk || '';
  if (mx.sink !== want && mx.ctx.setSinkId) { mx.sink = want; mx.ctx.setSinkId(want).catch((e) => log('Could not use that speaker output: ' + e.message)); }
}
$('vidSpeakers').onchange = () => { camDraft.vidSpeakers = $('vidSpeakers').checked; applyMonitor(); updateSaveBar(); };
$('vidSpeakersQuick').onchange = () => { camDraft.vidSpeakers = $('vidSpeakersQuick').checked; commitCamKey('vidSpeakers'); applyMonitor(); }; // a live switch on the Show page: remembered at once
$('spkVol').oninput = () => { camDraft.spkVol = Number($('spkVol').value); applyMonitor(); updateSaveBar(); };

// ----- the expanded audio panel (double-click an audio bar) -----
// It opens in the bottom section. In the "Livestream only" layout (no bottom section) or when the picture is zoomed it slides up as a sheet instead.
let audioPane = null, audioPrevTab = '';
const audioPaneOpen = () => !!audioPane && !audioPane.hidden && view === 'Show';
function buildAudioPane() {
  const el = document.createElement('div');
  el.id = 'paneAudio'; el.className = 'audiopane'; el.hidden = true;
  el.innerHTML = `
    <div class="ahead"><b>Audio</b><span class="small">Microphone and camera sound</span><button type="button" id="aClose">Close</button></div>
    <section class="atop">
      <div class="alabel"><span>Microphone level</span><b id="aDb">-</b><i id="aClip" class="clipdot" title="Lights up if the sound is clipping">CLIP</i><button type="button" id="aMute" class="amute" title="Silences the stream and the recording until you press it again">Mute audio</button><button type="button" id="aClose2" class="aclose2" title="Close the audio panel (Esc)">Close</button></div>
      <div class="lvl big"><div class="lvlbar" id="aBar"><i id="aBarPk"></i></div><span class="gatemark" id="aGateMark" title="The noise gate opens above this line"></span>
        <div class="lvlscale"><span style="left:0%">-60</span><span style="left:33.3%">-40</span><span style="left:66.7%">-20</span><span style="left:85%">-9</span><span style="right:0">0 dB</span></div></div>
      <div class="zones"><span class="zq">Quiet</span><span class="zg" title="Good for speaking">Good for speaking</span><span class="zl">Loud</span></div>
    </section>
    <div class="abottom">
      <section class="asec ain">
        <h4>Input settings</h4>
        <div class="ainner">
          <div>
            <div class="alabel"><span>Input volume</span><b id="aGainVal">0 dB</b></div>
            <div class="arow"><button type="button" id="aGainDn">&minus;1</button><input type="range" id="aGain" class="bigslider" min="-20" max="30" step="0.5" value="0"><button type="button" id="aGainUp">+1</button></div>
            <div class="arow2"><button type="button" id="aGainReset">Back to 0 dB</button><button type="button" id="aSmart" class="primary">Smart set (talk for 8 seconds)</button></div>
          </div>
          <div>
            <div class="alabel" title="Holds the sound back so it lines up with a picture that arrives late. If you hear the voice before the lips move, add delay. It applies to the stream and the recording."><span>Audio delay</span><b id="aDelayVal">0 ms</b></div>
            <div class="arow"><button type="button" id="aDelayDn">&minus;10</button><input type="range" id="aDelay" class="bigslider" min="0" max="1000" step="10" value="0"><button type="button" id="aDelayUp">+10</button></div>
            <div class="alabel" style="margin-top:10px"><span>What the stream hears</span></div>
            <div class="obars"><div class="mbar" id="aL"><i id="aLPk"></i></div><div class="mbar" id="aR"><i id="aRPk"></i></div></div>
          </div>
        </div>
      </section>
      <section class="asec aplay">
        <h4>Also play video</h4>
        <label class="switch"><input type="checkbox" id="aSpk"><span class="track" aria-hidden="true"></span><span class="swtext"><b>Play video sound on this PC's speakers</b><small>For the people in the room. It never goes to the stream.</small></span></label>
        <div class="alabel" style="margin-top:12px"><span>Speaker volume</span><b id="aSpkVal">100%</b></div>
        <input type="range" id="aSpkVol" class="bigslider" min="0" max="100" step="5" value="100">
      </section>
      <section class="asec agate">
        <h4>Noise gate</h4>
        <label class="switch" title="Turns the sound down while nobody is speaking, and back up the moment someone does. It applies to the stream and the recording."><input type="checkbox" id="aGate"><span class="track" aria-hidden="true"></span><span class="swtext"><b>Quiet the room between words</b></span></label>
        <div class="alabel" style="margin-top:6px"><span>Opens above</span><b id="aGateVal">-45 dB</b><i id="aGateDot" class="gatedot" title="Lit while the gate is open and sound is getting through">OPEN</i><button type="button" id="aGateLearn" title="Stay quiet for 4 seconds and the gate sets itself just above the room sound">Set from the room</button></div>
        <input type="range" id="aGateDb" class="bigslider" min="-60" max="-20" step="1" value="-45">
        <p class="small" id="aGateNote"></p>
      </section>
    </div>`;
  $('dockPanel').appendChild(el);
  audioPane = el;
  const gain = (d) => { setGain(camDraft.gain + d); commitCamKey('gain'); };
  $('aGain').oninput = () => { setGain(Number($('aGain').value)); commitCamKey('gain'); };
  $('aGainDn').onclick = () => gain(-1); $('aGainUp').onclick = () => gain(1);
  $('aGainReset').onclick = () => { setGain(0); commitCamKey('gain'); };
  $('aSmart').onclick = () => $('btnSmart').click();
  const delay = (ms) => { camDraft.delay = Math.max(0, Math.min(1000, Math.round(ms / 10) * 10)); applyDelay(); commitCamKey('delay'); syncAudioPanel(); };
  $('aDelay').oninput = () => delay(Number($('aDelay').value));
  $('aDelayDn').onclick = () => delay((camDraft.delay || 0) - 10); $('aDelayUp').onclick = () => delay((camDraft.delay || 0) + 10);
  $('aSpk').onchange = () => { camDraft.vidSpeakers = $('aSpk').checked; audioPane.classList.toggle('spkoff', !camDraft.vidSpeakers); applyMonitor(); commitCamKey('vidSpeakers'); };
  $('aGate').onchange = () => { camDraft.gate = $('aGate').checked; applyGate(); commitCamKey('gate'); syncGateUi(); };
  $('aGateDb').oninput = () => setGateDb(Number($('aGateDb').value));
  $('aGateLearn').onclick = learnGate;
  $('aSpkVol').oninput = () => { camDraft.spkVol = Number($('aSpkVol').value); $('aSpkVal').textContent = camDraft.spkVol + '%'; applyMonitor(); commitCamKey('spkVol'); };
  $('aMute').onclick = () => { userMuted = !userMuted; applyMute(); updatePills(); log(userMuted ? 'Audio muted' : 'Audio unmuted'); };
  applyMute();
  $('aClose').onclick = closeAudioPanel; $('aClose2').onclick = closeAudioPanel;
}
function syncAudioPanel() {
  if (!audioPane) return;
  const g = camDraft.gain, d = camDraft.delay || 0;
  $('aGain').value = g; $('aGainVal').textContent = (g > 0 ? '+' : '') + g + ' dB';
  $('aDelay').value = d; $('aDelayVal').textContent = d + ' ms';
  $('aSpk').checked = !!camDraft.vidSpeakers; $('aSpkVol').value = camDraft.spkVol; $('aSpkVal').textContent = camDraft.spkVol + '%';
  audioPane.classList.toggle('spkoff', !camDraft.vidSpeakers);
  syncGateUi();
}
function paintAudioPanel() {
  paintBar($('aBar'), $('aBarPk'), lv.inL, lv.inPk);
  paintBar($('aL'), $('aLPk'), lv.l, lv.pkL); paintBar($('aR'), $('aRPk'), lv.r, lv.pkR);
  $('aDb').textContent = audioTrack ? `${Math.round(lv.inL)} dB` : 'no audio source';
  $('aClip').classList.toggle('on', lv.inPk > -1.5);
  $('aSmart').textContent = $('btnSmart').textContent;
}
function openAudioPanel() {
  if (view !== 'Show') return;
  if (!audioPane) buildAudioPane();
  if (dockTab !== 'Audio') audioPrevTab = dockTab;
  const dockVisible = $('dock').offsetParent !== null;
  setDock('Audio');
  if (dockVisible) { audioPane.classList.remove('float'); if (audioPane.parentNode !== $('dockPanel')) $('dockPanel').appendChild(audioPane); }
  else { audioPane.classList.add('float'); document.body.appendChild(audioPane); }
  audioPane.hidden = false; syncAudioPanel();
}
function closeAudioPanel() {
  if (!audioPane) return;
  audioPane.hidden = true; audioPane.classList.remove('float'); if (audioPane.parentNode !== $('dockPanel')) $('dockPanel').appendChild(audioPane);
  setDock(audioPrevTab || '');
}
// Double-click any audio bar: the Output bars at the top, or the microphone level bar in Settings.
[document.querySelector('.meters'), $('meterBar') && $('meterBar').closest('.lvl')].forEach((el) => {
  if (!el) return;
  el.addEventListener('dblclick', () => { if (view === 'Settings') setView('Show'); openAudioPanel(); });
  el.title = (el.title ? el.title + ' - ' : '') + 'Double-click for the audio panel';
});
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && audioPane && !audioPane.hidden) closeAudioPanel(); });

// ----- input volume (gain) and the smart set -----
function setGain(db) {
  db = Math.max(-20, Math.min(30, Math.round(db * 2) / 2));
  camDraft.gain = db; $('gainRange').value = db;
  $('gainVal').textContent = (db > 0 ? '+' : '') + db + ' dB';
  applyGain(); updateSaveBar(); if (typeof syncAudioPanel === 'function') syncAudioPanel();
}
$('gainRange').oninput = () => setGain(Number($('gainRange').value));
$('btnGainReset').onclick = () => setGain(0);
let smart = null;
function smartFinish() {
  const r = computeSmartGain(smart.samples);
  smart = null; $('btnSmart').disabled = false; $('btnSmart').textContent = 'Smart set (listen 8 seconds)';
  if (!r.ok) { $('smartInfo').textContent = 'I did not hear enough speech. Ask the speaker to talk at their normal volume for the whole 8 seconds, then try again.'; return; }
  setGain(r.gain);
  $('smartInfo').textContent = `Done: the gain is now ${r.gain > 0 ? '+' : ''}${r.gain} dB. The loud parts of speech now reach about ${Math.round(r.loud + r.gain)} dB, where green meets yellow. It stays at this value. Press Save to keep it.`;
  log('Smart gain: ' + r.gain + ' dB');
}
$('btnSmart').onclick = () => {
  if (smart) return;
  if (!audioTrack || !mx) { $('smartInfo').textContent = 'Start the camera with an audio source first.'; return; }
  smart = { start: performance.now(), samples: [] };
  $('btnSmart').disabled = true; $('smartInfo').textContent = 'Listening... ask the speaker to talk normally.';
};

// ----- automatic volume -----
// Follows the speech peaks: quick to turn down, slow to turn up, and it holds still in pauses so room noise is not pumped up.
let autoLevel = null;
function autoTick(inNow) {
  if (!camDraft.autoVol) { autoLevel = null; mx.auto.gain.setTargetAtTime(1, mx.ctx.currentTime, 0.05); return; }
  if (inNow < -45) return;
  autoLevel = autoLevel === null || inNow > autoLevel ? inNow : Math.max(inNow, autoLevel - 0.3);
  const db = autoOffset(autoLevel), now = dbToGain(db);
  mx.auto.gain.setTargetAtTime(now, mx.ctx.currentTime, now < mx.auto.gain.value ? 0.05 : 1);
  $('smartInfo').textContent = `Automatic: ${db >= 0 ? 'adding +' : 'turning down '}${Math.round(db)} dB right now.`;
}
function syncAutoVol() {
  const on = !!camDraft.autoVol;
  $('autoVol').checked = on; $('gainRange').disabled = on; $('btnGainReset').disabled = on; $('btnSmart').disabled = on;
  $('smartInfo').textContent = on ? 'Automatic volume is on.' : 'Smart set listens while the speaker talks normally, picks one gain and keeps it. It never changes by itself afterwards.';
}
$('autoVol').onchange = () => { camDraft.autoVol = $('autoVol').checked; if (camDraft.autoVol) smart = null; $('btnSmart').textContent = 'Smart set (listen 8 seconds)'; commitCamKey('autoVol'); syncAutoVol(); };

// ----- the meters -----
const lv = { inL: -100, inPk: -100, inPkT: 0, l: -100, r: -100, pkL: -100, pkR: -100, pkLT: 0, pkRT: 0 };
const DECAY_DB = 0.71; // falls about 20 dB in 1.7 seconds, like a broadcast meter
const fall = (shown, now) => (now >= shown ? now : Math.max(now, shown - DECAY_DB));
function paintBar(fillEl, pkEl, level, peak) {
  fillEl.style.clipPath = `inset(0 ${100 - meterPct(level)}% 0 0)`;
  pkEl.style.left = `calc(${meterPct(peak)}% - 1px)`; pkEl.style.opacity = peak > -58 ? '.9' : '0';
}
const holdPeak = (peak, t0, now, nowMs) => (now >= peak || nowMs - t0 > 1800 ? [now, nowMs] : [peak, t0]);
function meterTick() {
  const nowMs = performance.now();
  if (!mx) { $('meterDb').textContent = 'Audio level: start the camera to see it'; return; }
  const [il, ir] = tapPeaks(mx.inTap), inNow = Math.max(il, ir);
  audioDb = inNow;
  autoTick(inNow);
  lv.inL = fall(lv.inL, inNow); [lv.inPk, lv.inPkT] = holdPeak(lv.inPk, lv.inPkT, inNow, nowMs);
  const [ol, or] = tapPeaks(mx.outTap);
  lv.l = fall(lv.l, ol); lv.r = fall(lv.r, or);
  [lv.pkL, lv.pkLT] = holdPeak(lv.pkL, lv.pkLT, ol, nowMs); [lv.pkR, lv.pkRT] = holdPeak(lv.pkR, lv.pkRT, or, nowMs);
  paintBar($('mL'), $('pkL'), lv.l, lv.pkL); paintBar($('mR'), $('pkR'), lv.r, lv.pkR);
  if (audioPaneOpen()) paintAudioPanel();
  if (view === 'Settings' && settingsPage === 'cam') {
    paintBar($('meterBar'), $('meterPk'), lv.inL, lv.inPk);
    const zone = lv.inL > METER.red ? 'too loud' : lv.inL > METER.target - 4 ? 'good' : lv.inL > -50 ? 'low' : 'very quiet';
    $('meterDb').textContent = audioTrack ? `Audio level: ${Math.round(lv.inL)} dB (${zone})` : 'Audio level: no audio source';
  }
  if (smart) {
    smart.samples.push(inNow - camDraft.gain); // measured as if the gain were 0 dB
    const left = 8 - (nowMs - smart.start) / 1000;
    $('btnSmart').textContent = left > 0 ? `Listening... ${Math.ceil(left)}` : 'Working...';
    if (left <= 0) smartFinish();
  }
  const m = effectiveMuted();
  if (streaming && !m && inNow < -75) {
    if (!silentSince) silentSince = Date.now();
    else if (Date.now() - silentSince > 15000 && !silentWarned && audioTrack) { silentWarned = true; banner('No audio for 15 seconds - check the audio source.'); }
  } else { silentSince = null; silentWarned = false; }
}
setInterval(meterTick, 60);


// ----- screen capture: a window or a whole monitor as the main picture, with a crop -----
let capStream = null;
function updateCapUI() {
  const cs = camDraft.capSource, on = screenCap.ready;
  setStatus('capInfo', on ? `Showing: ${screenCap.name}` : cs ? `Not running. Last used: ${cs.name}. Press Choose to start it again.` : 'No screen or window chosen', on ? 'good' : cs ? 'warn' : '');
  $('btnCapStop').disabled = !on; $('btnCapPreview').disabled = !on;
}
function stopScreenCapture() {
  if (capStream) capStream.getTracks().forEach((t) => t.stop());
  capStream = null; screenVideo.srcObject = null; screenCap.ready = false;
  updateCapUI(); onSceneChange();
}
async function startScreenCapture(src) {
  if (capStream) { capStream.getTracks().forEach((t) => t.stop()); capStream = null; screenCap.ready = false; }
  const fps = Number($('fps').value) || 30;
  try {
    capStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: src.id, maxWidth: 3840, maxHeight: 2160, maxFrameRate: fps } } });
  } catch (e) {
    try { await window.api.captureSelect(src.id); capStream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: fps }, audio: false }); }
    catch (e2) { setStatus('capInfo', 'Could not capture that: ' + e2.message, 'bad'); banner('Could not capture that window or monitor: ' + e2.message); return false; }
  }
  screenVideo.srcObject = capStream;
  try { await screenVideo.play(); } catch (e) { /* the first frame arrives anyway */ }
  capStream.getVideoTracks()[0].onended = () => { screenCap.ready = false; updateCapUI(); banner('The captured window was closed or stopped. Choose it again in Settings > Camera & sound.'); };
  screenCap.ready = true; screenCap.name = src.name;
  camDraft.capSource = { kind: src.kind, name: src.name, displayId: src.displayId || '' };
  log('Screen capture started: ' + src.name);
  updateCapUI(); updateSaveBar(); onSceneChange();
  return true;
}
async function restoreCapture() {
  if (!$('capEnable').checked) return; // reconnects to the window or monitor that was saved (a window is found again by its title)
  const cs = camPrefs.capSource;
  if (!cs || screenCap.ready) return;
  try {
    const list = await window.api.captureSources(true);
    const hit = list.find((x) => x.kind === cs.kind && (cs.kind === 'screen' ? !!cs.displayId && String(x.displayId) === String(cs.displayId) : x.name === cs.name));
    if (hit) await startScreenCapture(hit); else updateCapUI();
  } catch (e) { log('Screen capture: ' + e.message); }
}
async function chooseCapture() {
  let list = [];
  try { list = await window.api.captureSources(false); } catch (e) { banner('Could not list the screens and windows: ' + e.message); return; }
  const cs = camDraft.capSource; let kind = cs && cs.kind === 'window' ? 'window' : 'screen';
  showModal('Choose what to show', '<div class="seg" id="capTabs"><button data-k="screen">Monitors</button><button data-k="window">Windows</button></div><div id="capGrid" class="capgrid"></div><div class="small">Redcast\'s own windows are not listed. A minimised window shows as a blank picture until it is opened again.</div>',
    [{ label: 'Refresh', onClick: chooseCapture }, { label: 'Cancel', cls: 'ghost' }], true);
  const draw = () => {
    document.querySelectorAll('#capTabs button').forEach((b) => b.classList.toggle('on', b.dataset.k === kind));
    const grid = $('capGrid'); grid.innerHTML = '';
    const items = list.filter((x) => x.kind === kind);
    if (!items.length) { grid.innerHTML = '<div class="msg">Nothing to show here.</div>'; return; }
    items.forEach((src) => {
      const b = mk('button', 'captile', `${src.thumb ? `<img src="${src.thumb}" alt="">` : '<div class="ph"></div>'}<span title="${esc(src.name)}">${esc(src.name)}</span>`);
      b.onclick = () => { closeModal(); startScreenCapture(src); };
      grid.appendChild(b);
    });
  };
  document.querySelectorAll('#capTabs button').forEach((b) => { b.onclick = () => { kind = b.dataset.k; draw(); }; });
  draw();
}
$('btnCapChoose').onclick = chooseCapture;
$('btnCapStop').onclick = stopScreenCapture;
$('btnCapPreview').onclick = () => pickPicture('screen');
// Settings > Camera & sound > Screen capture on/off. Off = no capture, its settings are hidden and the Camera / Screen switch on the Show page is gone.
function applyCapEnabled(first) {
  const on = $('capEnable').checked;
  $('capBody').hidden = !on; $('capOffNote').hidden = on; syncPicSrc();
  if (on) { if (!first) restoreCapture(); return; }
  stopScreenCapture();
  const pb = preview.items.find((i) => isBase(i.type));
  if (pb && pb.type === 'screen') setPreviewBase('camera');
  const lb = typeof liveBase === 'function' ? liveBase() : null;
  if (lb && lb.type === 'screen') setLiveBase('camera', null, true, true);
}
$('capEnable').addEventListener('change', () => { applyCapEnabled(false); try { saveSettings(); } catch (e) { /* ignore */ } });
async function pickPicture(type) { // puts the camera, Camera 2 or the screen in Preview (SEND then puts it on the Output)
  if (type === 'camera2' && !cam2.ready) {
    showModal('Camera 2 is not connected', '<p>' + (cam2Source() === 'phone' ? 'The phone is not sending a picture yet. Open Settings > Camera & sound to connect it.' : 'Camera 2 is not running. Open Settings > Camera & sound to choose it.') + '</p>', [{ label: 'Cancel', cls: 'ghost' }, { label: 'Open Settings', cls: 'primary', onClick: () => openSettings('cam') }]);
    return;
  }
  if (type === 'screen' && !screenCap.ready) {
    await restoreCapture();
    if (!screenCap.ready) {
      showModal('Choose a screen first', '<p>Pick the window or monitor to show first.</p>', [{ label: 'Cancel', cls: 'ghost' }, { label: 'Choose...', cls: 'primary', onClick: () => { openSettings('cam'); chooseCapture(); } }]);
      return;
    }
  }
  setPreviewBase(type);
  log('Preview picture: ' + (type === 'screen' ? 'screen' : type === 'camera2' ? 'camera 2' : 'camera'));
}
document.querySelectorAll('#picSeg button').forEach((b) => { b.onclick = () => pickPicture(b.dataset.p); });
function syncPicSeg() {
  const pbase = preview.items.find((i) => isBase(i.type));
  document.querySelectorAll('#picSeg button').forEach((b) => b.classList.toggle('on', !!pbase && b.dataset.p === pbase.type));
}
$('capFit').onchange = () => { camDraft.capFit = $('capFit').value; screenCap.fit = camDraft.capFit; updateSaveBar(); };

// ----- Camera 2 (optional): another camera on this PC, or a phone, as a second picture -----
// Off unless switched on in Settings > Camera & sound. While it is off nothing here runs: no second camera is opened, no phone server is started,
// and the Camera 2 button is not on the Show page. It is a plain picture for Preview and the Output (like Camera and Screen); the sound is never taken from it.
let cam2Stream = null, cam2Pc = null, cam2Seq = 0, cam2Phone = null, cam2Retry = null, cam2Fallback = null, cam2Starting = false;
const cam2On = () => $('cam2Enable').checked;
const cam2Source = () => (camDraft.cam2Source === 'phone' ? 'phone' : 'pc');
function syncPicSrc() { // the Show page's "Picture to Preview" box: only the pictures that are switched on get a button
  const cap = $('capEnable').checked, c2 = cam2On();
  $('picSrcBox').hidden = !(cap || c2);
  const sb = document.querySelector('#picSeg [data-p="screen"]'); if (sb) sb.hidden = !cap;
  $('picCam2').hidden = !c2;
}
function cam2Text() {
  if (!cam2On()) return ['', ''];
  const phone = cam2Source() === 'phone';
  if (cam2.ready) return [phone ? 'Phone connected: Camera 2 is live.' : `Camera 2 is live: ${cam2.name}`, 'good'];
  if (cam2Starting) return ['Starting Camera 2...', 'warn'];
  if (cam2.lostAt) return [phone ? 'The phone stopped sending. Check that its page is open and the screen is on. Redcast will pick it up again by itself.' : 'Camera 2 stopped. Redcast is trying to reconnect by itself.', 'warn'];
  if (phone) return [cam2Phone && cam2Phone.ok === false ? 'Could not start the phone link: ' + cam2Phone.error : 'Waiting for the phone. Press Connect a phone and scan the code.', cam2Phone && cam2Phone.ok === false ? 'bad' : ''];
  return [$('cam2Sel').value ? 'Camera 2 is not running' : 'No other camera found on this PC', $('cam2Sel').value ? '' : 'warn'];
}
function updateCam2UI() {
  const [t, c] = cam2Text();
  if ($('cam2Info')) setStatus('cam2Info', t || 'Camera 2 is off', c);
  const pi = $('cam2PairInfo'); if (pi) { pi.textContent = cam2.ready ? 'Connected. You can press Done.' : (cam2.lostAt ? 'The phone stopped sending...' : 'Waiting for the phone...'); pi.className = 'status ' + (cam2.ready ? 'good' : ''); }
  $('btnCam2Preview').disabled = !cam2.ready;
  const phone = cam2Source() === 'phone';
  document.querySelectorAll('#cam2Body .c2pc').forEach((e) => { e.hidden = phone; }); document.querySelectorAll('#cam2Body .c2ph').forEach((e) => { e.hidden = !phone; });
}
function cam2Mark(ready) { // ready = pictures are arriving. When Camera 2 is on the Output and drops for 5 seconds, the Output goes back to Camera 1 by itself.
  if (ready === cam2.ready) return;
  cam2.ready = ready;
  if (ready) { cam2.lostAt = 0; clearTimeout(cam2Fallback); cam2Fallback = null; log('Camera 2 is live' + (cam2.name ? ': ' + cam2.name : '')); }
  else {
    cam2.lostAt = Date.now(); log('Camera 2 stopped sending pictures');
    const lb = liveBaseItem();
    if (lb && lb.type === 'camera2' && !cam2Fallback) cam2Fallback = setTimeout(() => {
      cam2Fallback = null; const b = liveBaseItem();
      if (!cam2.ready && b && b.type === 'camera2') { setLiveBase('camera', null, true, true); banner('Camera 2 was lost, so the Output faded back to Camera 1. Press SEND again when Camera 2 is back.'); }
    }, 600);
  }
  updateCam2UI(); onSceneChange();
}
{ // the pictures are only believed while new frames really arrive (a connection can look fine while the phone page is asleep, and a stream's clock keeps running with no frames)
  let lastFrame = 0;
  const onFrame = () => { lastFrame = performance.now(); cam2Video.requestVideoFrameCallback(onFrame); };
  cam2Video.requestVideoFrameCallback(onFrame);
  setInterval(() => {
    if (!cam2On() || document.hidden) return;
    const age = performance.now() - lastFrame;
    if (!cam2.ready) { if (age < 500 && cam2Video.videoWidth && cam2Video.srcObject) cam2Mark(true); }
    else if (age > 1200) cam2Mark(false); // no new picture for 1.2 seconds
  }, 250);
}
{ // The other way round: Camera 1 is on the Output, its picture is lost for 4 seconds and Camera 2 is live, so the Output fades to Camera 2.
  let since = 0, seen = false; // seen: Camera 1 has really been live this time (so a slow start-up never counts as lost)
  setInterval(() => {
    if (videoReady) seen = true;
    if (!cam2On() || !cam2.ready) { since = 0; return; }
    const b = liveBaseItem(), c1Down = seen && !videoReady && (camLost || camRefreshing);
    if (!(b && b.type === 'camera' && c1Down)) { since = 0; return; }
    if (!since) since = Date.now();
    if (Date.now() - since > 4000) { since = 0; setLiveBase('camera2', null, true, true); banner('Camera 1 was lost, so the Output faded to Camera 2. Press SEND to go back to Camera 1 when it returns.'); }
  }, 500);
}
let cam2AirSent = null;
function cam2NotifyAir() { // tells the phone whether Camera 2 is on the Output right now (its LIVE light follows this)
  const b = liveBaseItem(), on = !!(b && b.type === 'camera2' && cam2On());
  if (on !== cam2AirSent) { cam2AirSent = on; try { window.api.phonecamOnAir(on); } catch (e) { /* ignore */ } }
}
setInterval(cam2NotifyAir, 400);
function closeCam2Pc() { if (cam2Pc) { try { cam2Pc.onconnectionstatechange = null; cam2Pc.ontrack = null; cam2Pc.close(); } catch (e) { /* ignore */ } cam2Pc = null; } }
function stopCam2Picture() {
  clearTimeout(cam2Retry); cam2Retry = null; cam2Seq++;
  closeCam2Pc();
  if (cam2Stream) cam2Stream.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  cam2Stream = null; cam2Video.srcObject = null; cam2.ready = false; cam2.lostAt = 0; cam2.name = '';
}
async function stopCam2() {
  stopCam2Picture();
  if (cam2Phone) { try { await window.api.phonecamStop(); } catch (e) { /* ignore */ } } // the phone server was only started if a phone was ever chosen this time
  cam2Phone = null; updateCam2UI(); onSceneChange();
}
async function startCam2Pc(quiet) { // a second camera on this PC
  const id = $('cam2Sel').value, my = ++cam2Seq;
  if (cam2Starting) return; cam2Starting = true;
  try {
    stopCam2Picture(); cam2Seq = my;
    if (!id) { updateCam2UI(); return; }
    if (id === $('camSel').value) { cam2Phone = null; setStatus('cam2Info', 'That is the main camera. Pick a different one for Camera 2.', 'bad'); return; }
    for (let w = 0; camStarting && w < 60; w++) await sleep(250); // never open two cameras at the same moment: that is when a USB camera is most likely to stall
    if (my !== cam2Seq) return;
    try {
      // 720p is plenty for a second picture, and two 1080p cameras on one USB port can run out of bandwidth and make the first camera cut out
      cam2Stream = await gumTimed({ audio: false, video: { deviceId: { exact: id }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } }, 7000, 'Camera 2');
    } catch (e) {
      if (!quiet) banner('Could not open Camera 2: ' + e.message);
      setStatus('cam2Info', 'Could not open that camera: ' + e.message + '. Another program may be using it.', 'bad');
      clearTimeout(cam2Retry); cam2Retry = setTimeout(() => { if (cam2On() && cam2Source() === 'pc' && !cam2.ready) startCam2Pc(true); }, 6000);
      return;
    }
    if (my !== cam2Seq) { cam2Stream.getTracks().forEach((t) => t.stop()); cam2Stream = null; return; }
    const tr = cam2Stream.getVideoTracks()[0]; cam2.name = tr.label || 'second camera';
    tr.onended = () => { if (cam2Stream && cam2On()) { cam2Mark(false); clearTimeout(cam2Retry); cam2Retry = setTimeout(() => { if (cam2On() && cam2Source() === 'pc') startCam2Pc(true); }, 4000); } };
    cam2Video.srcObject = cam2Stream; await playTimed(cam2Video, 5000); // the first picture arrives anyway
  } finally { cam2Starting = false; updateCam2UI(); }
}
async function startCam2Phone() { // a phone: start the secure link, then wait for the phone to call in
  stopCam2Picture();
  const r = await window.api.phonecamStart().catch((e) => ({ ok: false, error: e.message }));
  cam2Phone = r; if (!r.ok) log('Phone camera: ' + r.error);
  updateCam2UI();
}
async function startCam2() {
  if (!cam2On()) return;
  cam2.fit = camDraft.cam2Fit || 'fit';
  if (cam2Source() === 'phone') await startCam2Phone(); else { if (cam2Phone) { try { await window.api.phonecamStop(); } catch (e) { /* ignore */ } } cam2Phone = null; await startCam2Pc(false); }
  updateCam2UI();
}
// The phone calls in: its offer comes from the main process; the answer goes back the same way.
async function cam2Answer(sdp) {
  const my = ++cam2Seq;
  if (cam2Stream) { cam2Stream.getTracks().forEach((t) => { t.onended = null; t.stop(); }); cam2Stream = null; }
  closeCam2Pc();
  const pc = new RTCPeerConnection({ iceServers: [] }); cam2Pc = pc;
  pc.ontrack = (ev) => { if (pc !== cam2Pc) return; const ms = ev.streams && ev.streams[0] ? ev.streams[0] : new MediaStream([ev.track]); cam2Video.srcObject = ms; cam2.name = 'phone'; cam2Video.play().catch(() => {}); };
  pc.onconnectionstatechange = () => { if (pc !== cam2Pc) return; log('Phone camera link: ' + pc.connectionState); if (pc.connectionState === 'failed' || pc.connectionState === 'closed') cam2Mark(false); };
  await pc.setRemoteDescription({ type: 'offer', sdp });
  const ans = await pc.createAnswer(); await pc.setLocalDescription(ans);
  await new Promise((res) => { if (pc.iceGatheringState === 'complete') return res(); const t = setTimeout(res, 2500); pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } }); });
  if (my !== cam2Seq || pc !== cam2Pc) return null;
  return { sdp: pc.localDescription.sdp };
}
window.api.on('phonecam:offer', async (msg) => {
  let out = null;
  try { if (cam2On() && cam2Source() === 'phone') out = await cam2Answer(String(msg.sdp || '')); } catch (e) { log('Phone camera: ' + e.message); }
  window.api.remoteReply(msg.id, out);
});
window.api.on('phonecam:bye', () => { if (cam2Source() === 'phone') { cam2Mark(false); closeCam2Pc(); if (cam2Stream) { cam2Stream.getTracks().forEach((t) => t.stop()); cam2Stream = null; } updateCam2UI(); onSceneChange(); } }); // the phone pressed Stop: that is known at once, so the fall-back starts at once
function fillCam2Devices(devs) { // the list for "Which camera" (the main camera is left out)
  const sel = $('cam2Sel'), keep = camDraft.cam2Dev || sel.value; sel.innerHTML = '';
  devs.filter((d) => d.kind === 'videoinput' && d.deviceId !== $('camSel').value).forEach((d) => sel.add(new Option(d.label || 'Camera ' + (sel.length + 1), d.deviceId)));
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
  if (sel.value) camDraft.cam2Dev = sel.value;
}
function applyCam2Enabled(first) {
  const on = cam2On();
  $('cam2Body').hidden = !on; $('cam2OffNote').hidden = on; syncPicSrc();
  $('cam2Source').value = cam2Source(); $('cam2Fit').value = camDraft.cam2Fit || 'fit'; cam2.fit = camDraft.cam2Fit || 'fit';
  if (on) { updateCam2UI(); if (!first) navigator.mediaDevices.enumerateDevices().then(fillCam2Devices).then(startCam2).catch(() => {}); return; }
  stopCam2();
  const pb = preview.items.find((i) => isBase(i.type));
  if (pb && pb.type === 'camera2') setPreviewBase('camera');
  const lb = liveBaseItem();
  if (lb && lb.type === 'camera2') setLiveBase('camera', null, true, true);
  clearTimeout(cam2Fallback); cam2Fallback = null;
}
$('cam2Enable').addEventListener('change', () => { applyCam2Enabled(false); try { saveSettings(); } catch (e) { /* ignore */ } });
$('cam2Source').onchange = () => { camDraft.cam2Source = $('cam2Source').value; updateSaveBar(); startCam2(); };
$('cam2Sel').onchange = () => { camDraft.cam2Dev = $('cam2Sel').value; updateSaveBar(); startCam2(); };
$('cam2Fit').onchange = () => { camDraft.cam2Fit = $('cam2Fit').value; cam2.fit = camDraft.cam2Fit; updateSaveBar(); onSceneChange(); };
$('btnCam2Preview').onclick = () => pickPicture('camera2');
$('btnCam2Forget').onclick = async () => { await window.api.phonecamReset(); stopCam2Picture(); updateCam2UI(); onSceneChange(); log('Phone camera: the phone was forgotten (new code).'); };
async function openCam2Pair() {
  if (cam2Source() !== 'phone') { camDraft.cam2Source = 'phone'; $('cam2Source').value = 'phone'; updateSaveBar(); }
  const r = await window.api.phonecamStart().catch((e) => ({ ok: false, error: e.message })); cam2Phone = r;
  if (!r.ok) { updateCam2UI(); showModal('Could not start', '<p>' + esc(r.error || 'The phone link could not start.') + '</p>', [{ label: 'Close', cls: 'ghost' }]); return; }
  if (!r.url) { showModal('No network found', '<p>This PC is not on a network. Connect it to the church Wi-Fi or cable and try again.</p>', [{ label: 'Close', cls: 'ghost' }]); return; }
  showModal('Connect a phone as Camera 2',
    '<div style="display:flex;gap:20px;align-items:flex-start;flex-wrap:wrap"><div style="flex:none"><canvas id="cam2Qr" width="220" height="220" style="border-radius:8px;display:block"></canvas>' +
    '<div class="small" id="cam2Addr" style="margin-top:6px;text-align:center"></div><button id="cam2NextAddr" style="margin-top:6px;width:100%" hidden>Wrong address? Try another</button></div>' +
    '<ol class="small" style="margin:0;padding-left:18px;flex:1;min-width:230px;line-height:1.55"><li>Put the phone on the same Wi-Fi as this PC.</li><li>Scan this code with the phone\'s camera and open the link.</li>' +
    '<li>The phone may say the connection is not private. That is normal: this PC made its own secure link. Tap <b>Advanced</b> (or <b>Details</b>), then <b>Continue</b> / <b>Visit this website</b>.</li>' +
    '<li>Press <b>Start the camera</b> and allow the camera. Turn the phone sideways.</li>' +
    '<li>If the page will not open, the code may hold the address of a different network card. Press <b>Wrong address?</b> and scan again.</li></ol></div>' +
    '<div class="status" id="cam2PairInfo" style="margin-top:12px">Waiting for the phone...</div><div class="small" style="margin-top:6px">Anyone who can see this code can use it as a camera, so keep it to yourself. <b>Forget this phone</b> in Settings makes a new code.</div>',
    [{ label: 'Done', cls: 'primary', onClick: () => { updateCam2UI(); } }], true);
  const paint = (x) => {
    const cv = $('cam2Qr'); if (!cv) return;
    cv.getContext('2d').clearRect(0, 0, cv.width, cv.height); drawQr(cv.getContext('2d'), x.url, 0, 0, cv.width);
    $('cam2Addr').textContent = x.host + ' (address ' + (Math.max(0, (x.ips || []).indexOf(x.host)) + 1) + ' of ' + (x.ips || []).length + ')';
    $('cam2NextAddr').hidden = (x.ips || []).length < 2;
  };
  paint(r);
  $('cam2NextAddr').onclick = async () => { const x = await window.api.phonecamNextHost().catch(() => null); if (x && x.url) paint(x); };
  updateCam2UI();
}
$('btnCam2Pair').onclick = openCam2Pair;
async function restoreCam2() { if (cam2On()) { try { fillCam2Devices(await navigator.mediaDevices.enumerateDevices()); } catch (e) { /* ignore */ } await startCam2(); } }

// the crop box editor
const cropCv = $('cropCanvas'), cctx = cropCv.getContext('2d');
let cropDrag = null;
function cropFrame() { // where the whole captured picture sits inside the editor
  const vw = screenVideo.videoWidth || 16, vh = screenVideo.videoHeight || 9;
  const k = Math.min(cropCv.width / vw, cropCv.height / vh), w = vw * k, h = vh * k;
  return { x: (cropCv.width - w) / 2, y: (cropCv.height - h) / 2, w, h, vw, vh };
}
function cropPoint(e, f) {
  const r = cropCv.getBoundingClientRect();
  return { x: ((e.clientX - r.left) * cropCv.width / r.width - f.x) / f.w, y: ((e.clientY - r.top) * cropCv.height / r.height - f.y) / f.h };
}
function setCrop(c) { camDraft.crop = cropNorm(c); screenCap.crop = camDraft.crop; updateSaveBar(); }
function drawCropEditor() {
  const f = cropFrame(), c = camDraft.crop;
  cctx.fillStyle = '#000'; cctx.fillRect(0, 0, cropCv.width, cropCv.height);
  if (!screenCap.ready || screenVideo.readyState < 2) {
    cctx.fillStyle = '#777'; cctx.textAlign = 'center'; cctx.font = '20px "Segoe UI", Arial'; cctx.fillText('Choose a window or monitor to set the crop', cropCv.width / 2, cropCv.height / 2); cctx.textAlign = 'left';
    return;
  }
  cctx.drawImage(screenVideo, f.x, f.y, f.w, f.h);
  const bx = f.x + c.l * f.w, by = f.y + c.t * f.h, bw = f.w * (1 - c.l - c.r), bh = f.h * (1 - c.t - c.b);
  cctx.fillStyle = 'rgba(0,0,0,.62)';
  cctx.fillRect(f.x, f.y, f.w, by - f.y); cctx.fillRect(f.x, by + bh, f.w, f.y + f.h - by - bh);
  cctx.fillRect(f.x, by, bx - f.x, bh); cctx.fillRect(bx + bw, by, f.x + f.w - bx - bw, bh);
  cctx.strokeStyle = '#f5b800'; cctx.lineWidth = 2; cctx.strokeRect(bx, by, bw, bh);
  cctx.fillStyle = '#f5b800';
  [[bx, by], [bx + bw / 2, by], [bx + bw, by], [bx, by + bh / 2], [bx + bw, by + bh / 2], [bx, by + bh], [bx + bw / 2, by + bh], [bx + bw, by + bh]].forEach(([x, y]) => cctx.fillRect(x - 5, y - 5, 10, 10));
}
const CROP_CURSOR = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize', move: 'move' };
cropCv.addEventListener('pointerdown', (e) => {
  if (!screenCap.ready) return;
  const f = cropFrame(), p = cropPoint(e, f), hit = cropHit(camDraft.crop, p.x, p.y, 14 / Math.min(f.w, f.h));
  if (!hit) return;
  cropDrag = { hit, start: p, crop: Object.assign({}, camDraft.crop) };
  cropCv.setPointerCapture(e.pointerId); e.preventDefault();
});
cropCv.addEventListener('pointermove', (e) => {
  const f = cropFrame(), p = cropPoint(e, f);
  if (!cropDrag) { const h = screenCap.ready ? cropHit(camDraft.crop, p.x, p.y, 14 / Math.min(f.w, f.h)) : null; cropCv.style.cursor = h ? CROP_CURSOR[h] : 'default'; return; }
  if (cropDrag.hit === 'move') setCrop(cropMove(cropDrag.crop, p.x - cropDrag.start.x, p.y - cropDrag.start.y));
  else setCrop(cropResize(camDraft.crop, cropDrag.hit, p.x, p.y, f.vw, f.vh, $('cropLock').checked));
});
const endCropDrag = () => { cropDrag = null; };
cropCv.addEventListener('pointerup', endCropDrag); cropCv.addEventListener('pointercancel', endCropDrag);
$('btnCropReset').onclick = () => setCrop({ l: 0, t: 0, r: 0, b: 0 });
$('cropLock').onchange = () => {
  camDraft.cropLock = $('cropLock').checked;
  if (camDraft.cropLock) { const f = cropFrame(), c = camDraft.crop; setCrop(cropResize(c, 'se', 1 - c.r, 1 - c.b, f.vw, f.vh, true)); } // snap the box to 16:9
  else updateSaveBar();
};

// ---------- Bible: books > chapters > verses ----------
const BOOKS = [
  ['Genesis',50],['Exodus',40],['Leviticus',27],['Numbers',36],['Deuteronomy',34],['Joshua',24],['Judges',21],['Ruth',4],
  ['1 Samuel',31],['2 Samuel',24],['1 Kings',22],['2 Kings',25],['1 Chronicles',29],['2 Chronicles',36],['Ezra',10],
  ['Nehemiah',13],['Esther',10],['Job',42],['Psalms',150],['Proverbs',31],['Ecclesiastes',12],['Song of Solomon',8],
  ['Isaiah',66],['Jeremiah',52],['Lamentations',5],['Ezekiel',48],['Daniel',12],['Hosea',14],['Joel',3],['Amos',9],
  ['Obadiah',1],['Jonah',4],['Micah',7],['Nahum',3],['Habakkuk',3],['Zephaniah',3],['Haggai',2],['Zechariah',14],['Malachi',4],
  ['Matthew',28],['Mark',16],['Luke',24],['John',21],['Acts',28],['Romans',16],['1 Corinthians',16],['2 Corinthians',13],
  ['Galatians',6],['Ephesians',6],['Philippians',4],['Colossians',4],['1 Thessalonians',5],['2 Thessalonians',3],
  ['1 Timothy',6],['2 Timothy',4],['Titus',3],['Philemon',1],['Hebrews',13],['James',5],['1 Peter',5],['2 Peter',3],
  ['1 John',5],['2 John',1],['3 John',1],['Jude',1],['Revelation',22],
];
const OT_COUNT = 39;
const bible = { book: '', chapter: 0, verses: [], a: 0, b: 0, token: 0 };
const chapterCache = new Map();
let savedVerses = []; // kept only until the app closes, so each service starts fresh

function renderBooks() {
  const box = $('bookList');
  box.innerHTML = '';
  BOOKS.forEach(([name], i) => {
    if (i === 0 || i === OT_COUNT) {
      const h = document.createElement('div');
      h.className = 'testament'; h.textContent = i === 0 ? 'Old Testament' : 'New Testament';
      box.appendChild(h);
    }
    const b = document.createElement('button');
    b.className = 'bookrow' + (name === bible.book ? ' sel' : '');
    b.textContent = name;
    b.onclick = () => selectBook(name);
    box.appendChild(b);
  });
}
function renderChapters() {
  const box = $('chapList');
  box.innerHTML = '';
  const entry = BOOKS.find((x) => x[0] === bible.book);
  $('chHead').textContent = entry ? bible.book : 'Chapters';
  if (!entry) { box.innerHTML = '<div class="msg" style="grid-column:1/-1">Pick a book.</div>'; return; }
  for (let n = 1; n <= entry[1]; n++) {
    const b = document.createElement('button');
    b.textContent = n;
    if (n === bible.chapter) b.className = 'sel';
    b.onclick = () => selectChapter(n);
    box.appendChild(b);
  }
}
function selectBook(name) {
  bible.book = name; bible.chapter = 0; bible.verses = []; bible.a = bible.b = 0; bible.token++;
  renderBooks(); renderChapters(); renderVerses();
}
async function selectChapter(n, pick) {
  bible.chapter = n; bible.a = bible.b = 0;
  renderChapters();
  await loadVerses();
  if (pick && bible.verses.length) {
    bible.a = bible.b = pick === 'last' ? bible.verses[bible.verses.length - 1].verse : 1;
    updateVerseSel(); sendSelection(); scrollToVerse(bible.a);
  }
}
function scrollToVerse(n) { // moves only the verse list, never the page around it
  const list = $('verseList'), row = list.querySelector(`.verserow[data-v="${n}"]`);
  if (!row) return;
  const lr = list.getBoundingClientRect(), rr = row.getBoundingClientRect();
  if (rr.top < lr.top) list.scrollTop -= lr.top - rr.top + 8;
  else if (rr.bottom > lr.bottom) list.scrollTop += rr.bottom - lr.bottom + 8;
}
// Arrow keys: one verse at a time, rolling over into the next or previous chapter and book.
async function stepVerse(d) {
  if (!bible.a || !bible.chapter) return;
  const n = (d > 0 ? bible.b : bible.a) + d;
  const last = bible.verses.length ? bible.verses[bible.verses.length - 1].verse : 0;
  const bi = BOOKS.findIndex((x) => x[0] === bible.book);
  if (n > last) {
    if (bible.chapter < BOOKS[bi][1]) await selectChapter(bible.chapter + 1, 'first');
    else if (bi + 1 < BOOKS.length) { selectBook(BOOKS[bi + 1][0]); await selectChapter(1, 'first'); }
  } else if (n < 1) {
    if (bible.chapter > 1) await selectChapter(bible.chapter - 1, 'last');
    else if (bi > 0) { selectBook(BOOKS[bi - 1][0]); await selectChapter(BOOKS[bi - 1][1], 'last'); }
  } else {
    bible.a = bible.b = n;
    updateVerseSel(); sendSelection(); scrollToVerse(n);
  }
}
async function loadVerses() {
  const trans = $('bibleTrans').value;
  const key = `${trans}|${bible.book}|${bible.chapter}`;
  const tok = ++bible.token;
  $('verHead').textContent = `${bible.book} ${bible.chapter}`;
  if (chapterCache.has(key)) { bible.verses = chapterCache.get(key); renderVerses(); return; }
  $('verseList').innerHTML = '<div class="msg">Loading...</div>';
  const r = await window.api.bibleFetch(`${bible.book} ${bible.chapter}`, trans);
  if (tok !== bible.token) return; // a newer pick replaced this one
  if (!r.ok) { $('verseList').innerHTML = `<div class="msg">${esc(r.error)}</div>`; return; }
  chapterCache.set(key, r.verses);
  bible.verses = r.verses;
  renderVerses();
}
function renderVerses() {
  const box = $('verseList');
  box.innerHTML = '';
  $('verHead').textContent = bible.chapter ? `${bible.book} ${bible.chapter}` : 'Verses';
  if (!bible.chapter) {
    box.innerHTML = '<div class="msg">Pick a book, then a chapter, then tap a verse. It goes to Preview.<br>Tap Next verse to add more, or hold Shift and tap to pick a range.</div>';
  } else {
    bible.verses.forEach((v) => {
      const row = document.createElement('div');
      row.className = 'verserow'; row.dataset.v = v.verse;
      row.innerHTML = `<b>${v.verse}</b><span${v.text ? '' : ' class="omit"'}>${v.text ? esc(v.text) : '(this verse is not in this translation)'}</span>`;
      row.onclick = (e) => onVerse(v.verse, e);
      box.appendChild(row);
    });
  }
  updateVerseSel();
}
function updateVerseSel() {
  document.querySelectorAll('#verseList .verserow').forEach((r) => {
    const n = Number(r.dataset.v);
    r.classList.toggle('sel', bible.a > 0 && n >= bible.a && n <= bible.b);
  });
  $('btnVerseSave').disabled = !bible.a;
  const last = bible.verses.length ? bible.verses[bible.verses.length - 1].verse : 0;
  $('btnVerseNext').disabled = !bible.a || bible.b >= last;
}
function selectionPayload() {
  if (!bible.a) return null;
  const vs = bible.verses.filter((x) => x.verse >= bible.a && x.verse <= bible.b && x.text);
  if (!vs.length) return null;
  return {
    ref: `${bible.book} ${bible.chapter}:${bible.a}${bible.b > bible.a ? '-' + bible.b : ''}`,
    text: vs.map((x) => x.text).join(' '),
    trans: $('bibleTrans').value.toUpperCase(),
  };
}
// A verse already on the Output is swapped in place (no SEND); otherwise it goes to Preview as before.
function pushVerse(ref, text, trans) {
  noteVerseUse(ref, trans);
  if ($('bibleFollow').checked && liveHasVerse()) followLiveVerse(ref, text, trans);
  else addVerse(ref, text, trans);
}
function sendSelection() { const p = selectionPayload(); if (p) pushVerse(p.ref, p.text, p.trans); }
function onVerse(v, e) {
  if ((e.shiftKey || e.ctrlKey || e.metaKey) && bible.a) { bible.a = Math.min(bible.a, v); bible.b = Math.max(bible.b, v); }
  else { bible.a = bible.b = v; }
  updateVerseSel();
  sendSelection();
}
$('btnVerseNext').onclick = () => {
  bible.b++;
  updateVerseSel(); sendSelection();
  const row = document.querySelector(`#verseList .verserow[data-v="${bible.b}"]`);
  if (row) row.scrollIntoView({ block: 'nearest' });
};
$('bibleTrans').onchange = async () => {
  if (!bible.chapter) return;
  await loadVerses();
  if (bible.a) sendSelection();
};
// ----- Bible translations: download the ones you want, and choose which ones show in the finder -----
// The list comes from the main process: every translation that exists, and whether it is on this computer (downloaded) or only online.
// A translation can only be shown once it is usable: downloaded, or one of the four the online service has.
const BIBLE_USUAL = ['KJV', 'WEB', 'ASV', 'BBE', 'EHV', 'NIV'];
let bibleCatalog = [];
const bibleBusy = new Set();
const bibleUsable = () => bibleCatalog.filter((t) => t.offline || t.online);
function visibleBibleIds() {
  const have = bibleUsable().map((t) => t.id), stored = readStore('bibleVisible', null);
  let ids = Array.isArray(stored) ? stored.filter((id) => have.includes(id)) : BIBLE_USUAL.filter((id) => have.includes(id));
  if (!ids.length && have.length) ids = [have.includes('KJV') ? 'KJV' : have[0]];
  return ids;
}
function rebuildBibleTrans() {
  const sel = $('bibleTrans');
  if (!sel || !bibleCatalog.length) return;
  const ids = visibleBibleIds(), cur = String(sel.value || '').toUpperCase();
  sel.innerHTML = '';
  ids.forEach((id) => { const t = bibleCatalog.find((x) => x.id === id), o = document.createElement('option'); o.value = id.toLowerCase(); o.textContent = id; o.title = t ? t.name : id; sel.appendChild(o); });
  const keep = ids.includes(cur) ? cur : ids[0];
  sel.value = keep.toLowerCase();
  if (keep !== cur && bible.chapter) loadVerses().catch(() => {});
}
function saveBibleVisible(ids) { try { localStorage.setItem('bibleVisible', JSON.stringify(ids)); } catch (e) { /* ignore */ } }
function setBibleVisible(ids) { saveBibleVisible(ids); rebuildBibleTrans(); renderBibleSettings(); }
async function refreshBibles() {
  try { const r = await window.api.biblesList(); if (r && r.ok) { bibleCatalog = r.translations; rebuildBibleTrans(); renderBibleSettings(); } } catch (e) { /* keep the built-in four */ }
}
const bibleInfo = (t) => { const el = $('bibleAddInfo'); if (el) el.textContent = t; };
async function downloadBible(id) { // one translation, from GitHub. It starts showing straight away, because it was picked on purpose.
  if (bibleBusy.has(id)) return false;
  bibleBusy.add(id); renderBibleSettings();
  let r = null; try { r = await window.api.biblesDownload(id); } catch (e) { r = { ok: false, error: e.message }; }
  bibleBusy.delete(id);
  if (!r || !r.ok) { bibleInfo(`${id}: ${(r && r.error) || 'the download did not work.'}`); renderBibleSettings(); return false; }
  saveBibleVisible([...new Set(visibleBibleIds().concat(id))]);
  await refreshBibles();
  bibleInfo(`${id} downloaded. It is now showing in the Bible finder.`);
  return true;
}
let bibleFilter = '';
function renderBibleSettings() {
  const box = $('bibleList'); if (!box) return;
  const vis = new Set(visibleBibleIds()), q = bibleFilter.trim().toLowerCase();
  box.innerHTML = '';
  const section = (title, list) => {
    if (!list.length) return;
    const h = document.createElement('div'); h.className = 'bsec'; h.innerHTML = `<span>${esc(title)}</span><i>${list.length}</i>`; box.appendChild(h);
    const grid = document.createElement('div'); grid.className = 'bgrid'; box.appendChild(grid);
    list.forEach((t) => grid.appendChild(bibleTile(t, vis)));
  };
  const shown = bibleCatalog.filter((t) => !q || t.id.toLowerCase().includes(q) || String(t.name || '').toLowerCase().includes(q));
  section('Ready to use', shown.filter((t) => t.offline || t.online));
  section('Available to download', shown.filter((t) => !(t.offline || t.online)));
  if (q && !shown.length) { const n = document.createElement('div'); n.className = 'small bnone'; n.textContent = 'No translation matches "' + bibleFilter.trim() + '".'; box.appendChild(n); }
  const all = $('btnBibleDlAll'); if (all) { const n = bibleCatalog.filter((t) => !t.offline && t.inRepo).length; all.disabled = !n || bibleBusy.size > 0; all.textContent = n ? `Download all (${n} more, about ${n * 5} MB)` : 'Everything is downloaded'; }
  const info = $('bibleAddInfo'); if (info && !info.textContent) info.textContent = `${bibleCatalog.filter((t) => t.offline).length} translations are on this computer. ${vis.size} showing.`;
}
function bibleTile(t, vis) {
  const usable = t.offline || t.online, busy = bibleBusy.has(t.id), on = vis.has(t.id);
  const lab = document.createElement('label'); lab.className = 'btile' + (on ? ' on' : '') + (usable ? '' : ' gone');
  lab.title = t.name + (t.pd ? ' (public domain)' : ' (copyrighted)');
  const tags = (t.offline ? '<span class="tag off">ON THIS PC</span>' : t.online ? '<span class="tag">ONLINE</span>' : '<span class="tag">NOT DOWNLOADED</span>') + (t.pd ? ' <span class="tag pd">PUBLIC DOMAIN</span>' : '');
  lab.innerHTML = `<input type="checkbox" ${on ? 'checked' : ''} ${usable ? '' : 'disabled'}><span class="init">${esc(t.id)}</span><span class="info"><span class="nm">${esc(t.name)}</span><span class="tags">${tags}</span></span><span class="act">${!t.offline && t.inRepo ? `<button type="button" class="dl" ${busy ? 'disabled' : ''}>${busy ? 'Downloading...' : 'Download'}</button>` : ''}${usable ? '<span class="track" aria-hidden="true"></span>' : ''}</span>`;
  const cb = lab.querySelector('input'); cb.onchange = (e) => {
    const now = new Set(visibleBibleIds());
    if (e.target.checked) now.add(t.id); else now.delete(t.id);
    if (!now.size) { e.target.checked = true; return; } // at least one must stay
    setBibleVisible(bibleUsable().map((x) => x.id).filter((id) => now.has(id)));
  };
  const dl = lab.querySelector('.dl'); if (dl) { dl.dataset.id = t.id; dl.onclick = (e) => { e.preventDefault(); e.stopPropagation(); downloadBible(t.id); }; }
  return lab;
}
$('bibleFind').addEventListener('input', () => { bibleFilter = $('bibleFind').value; renderBibleSettings(); });
window.api.on('bibles:progress', (p) => {
  if (p && p.pct !== undefined) { const b = document.querySelector(`#bibleList .dl[data-id="${p.id}"]`); if (b) b.textContent = p.pct >= 100 ? 'Saving...' : `${p.pct}%`; }
  else if (p && p.total) bibleInfo(`Adding ${p.done} of ${p.total} (${p.id})...`);
});
$('btnBibleUsual').onclick = () => setBibleVisible(BIBLE_USUAL.filter((id) => bibleUsable().some((t) => t.id === id)));
$('btnBibleAll').onclick = () => setBibleVisible(bibleUsable().map((t) => t.id));
$('btnBibleDlAll').onclick = async () => {
  const todo = bibleCatalog.filter((t) => !t.offline && t.inRepo).map((t) => t.id);
  let ok = 0, bad = 0;
  for (const id of todo) { bibleInfo(`Downloading ${id} (${ok + bad + 1} of ${todo.length})...`); if (await downloadBible(id)) ok++; else { bad++; if (bad >= 3) break; } } // stop if it keeps failing
  bibleInfo(`${ok} downloaded${bad ? `, ${bad} did not work (see the message above, then try again)` : ''}. Tick the ones you want showing.`);
};
$('btnBibleAdd').onclick = async () => { // the same thing from a folder on this computer, for when there is no internet
  const btn = $('btnBibleAdd');
  btn.disabled = true; bibleInfo('Choose the folder...');
  let r = null; try { r = await window.api.biblesImport(); } catch (e) { r = { ok: false, error: e.message }; }
  btn.disabled = false;
  if (!r || !r.ok) { bibleInfo('That did not work: ' + ((r && r.error) || 'unknown problem')); return; }
  if (r.canceled) { bibleInfo(''); renderBibleSettings(); return; }
  if (!r.found) { bibleInfo('No Bible files were found in that folder. Pick the folder that holds the translation folders (like KJV, NIV, EHV).'); return; }
  saveBibleVisible([...new Set(visibleBibleIds().concat((r.added || []).filter((id) => BIBLE_USUAL.includes(id))))]); // a folder can hold many: only the usual ones start out showing
  await refreshBibles();
  bibleInfo(`Added ${r.added.length} translation${r.added.length === 1 ? '' : 's'}${r.skipped.length ? ` (${r.skipped.length} could not be used: ${r.skipped.map((x) => x.id).join(', ')})` : ''}. Showing: ${visibleBibleIds().join(', ')}.`);
};
// The EHV may be quoted up to 1,000 verses without written permission. Count the different EHV verses shown in a service and say so near the limit.
const ehvSeen = new Set(); let ehvWarned = 0;
function noteVerseUse(ref, trans, n) {
  if (String(trans || '').toUpperCase() !== 'EHV') return;
  const m = /^(.+?)\s+(\d+):(\d+)(?:-(?:(\d+):)?(\d+))?$/.exec(String(ref || '').replace(/\s*\(.*\)\s*$/, '').trim());
  if (m && (!m[4] || Number(m[4]) === Number(m[2]))) { const v2 = m[5] ? Number(m[5]) : Number(m[3]); for (let v = Number(m[3]); v <= v2 && v < Number(m[3]) + 200; v++) ehvSeen.add(`${m[1]} ${m[2]}:${v}`); }
  else for (let i = 0; i < (n || 1); i++) ehvSeen.add(`${ref}#${i}`);
  const c = ehvSeen.size;
  if (c >= 1000 && ehvWarned < 2) { ehvWarned = 2; banner(`EHV: about ${c} different verses have been shown this service. The EHV allows up to 1,000 without written permission, so stop using it for the rest of this service.`); }
  else if (c >= 900 && ehvWarned < 1) { ehvWarned = 1; banner(`EHV: about ${c} different verses shown this service. The EHV allows up to 1,000 without written permission.`); }
}
refreshBibles();
// Picking a saved verse also moves the finder (translation, book, chapter and the verses) to that passage.
async function goToSaved(v) {
  try {
    const m = /^(.+?)\s+(\d+):(\d+)(?:-(\d+))?$/.exec(String(v.ref || '').trim());
    if (!m) return;
    const book = BOOKS.find((x) => x[0].toLowerCase() === m[1].toLowerCase());
    if (!book) return;
    const sel = $('bibleTrans'), opt = [...sel.options].find((o) => o.value.toLowerCase() === String(v.trans || '').toLowerCase());
    if (opt) sel.value = opt.value;
    if (bible.book !== book[0]) selectBook(book[0]);
    await selectChapter(Number(m[2]));
    bible.a = Number(m[3]); bible.b = m[4] ? Math.max(Number(m[4]), bible.a) : bible.a;
    updateVerseSel(); scrollToVerse(bible.a);
    const bk = $('bookList').querySelector('.bookrow.sel'); if (bk) bk.scrollIntoView({ block: 'nearest' });
    const ch = $('chapList').querySelector('button.sel'); if (ch) ch.scrollIntoView({ block: 'nearest' });
  } catch (e) { /* the verse still went to Preview */ }
}
function renderSaved() {
  const box = $('savedList');
  box.innerHTML = '';
  if (!savedVerses.length) { box.innerHTML = '<div class="msg">Press Save verse to keep a verse here for this service.</div>'; return; }
  savedVerses.forEach((v, idx) => {
    const row = document.createElement('div');
    row.className = 'savedrow';
    row.innerHTML = `<b>${esc(v.ref)} (${esc(v.trans)})</b><span>${esc(v.text)}</span><i title="Remove">x</i>`;
    row.onclick = (e) => {
      if (e.target.tagName === 'I') { savedVerses.splice(idx, 1); renderSaved(); return; }
      pushVerse(v.ref, v.text, v.trans);
      goToSaved(v); // and the finder moves to that passage, so the next verses are right there
    };
    box.appendChild(row);
  });
}
$('btnVerseSave').onclick = () => {
  const p = selectionPayload();
  if (!p) return;
  if (!savedVerses.some((v) => v.ref === p.ref && v.trans === p.trans)) savedVerses.push(p);
  renderSaved();
  const b = $('btnVerseSave'); b.textContent = 'Saved'; setTimeout(() => { b.textContent = 'Save verse'; }, 900);
};

// ---------- bottom dock: Bible, Videos & Photos, Lower Thirds, TV, Bible Look ----------
// A short slide when a menu or page appears. dir: 1 = comes in from the right (moving on), -1 = from the left (going back), 0 = up from the bottom.
// Only real changes slide, never the first page at start-up. Reduced-motion computers get no slide.
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const SLIDE_CLASSES = ['slide-r', 'slide-l', 'slide-u'];
function slideIn(el, dir) {
  if (!el || reduceMotion.matches) return;
  el.classList.remove(...SLIDE_CLASSES);
  void el.offsetWidth; // so it starts again if the last slide was still running
  el.classList.add(dir > 0 ? 'slide-r' : dir < 0 ? 'slide-l' : 'slide-u');
}
['animationend', 'animationcancel'].forEach((ev) => document.addEventListener(ev, (e) => { if (/^slideIn/.test(e.animationName)) e.target.classList.remove(...SLIDE_CLASSES); }));
const slideDir = (order, from, to) => (order.indexOf(to) >= order.indexOf(from) ? 1 : -1);

let dockTab = '';
const DOCK_ORDER = ['Bible', 'Media', 'Lower', 'Web'];
function setDock(tab) {
  const prevTab = dockTab;
  dockTab = tab;
  ['Bible', 'Media', 'Lower', 'Web'].forEach((t) => { $('pane' + t).hidden = dockTab !== t; });
  const ap = document.getElementById('paneAudio'); if (ap && tab !== 'Audio') ap.hidden = true;
  document.querySelectorAll('#dockTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === dockTab));
  if (dockTab === 'Lower') $('msgA').focus();
  if (tab === 'Audio' && prevTab !== 'Audio') slideIn(document.getElementById('paneAudio'), 0);                  // the audio panel comes up from the bottom
  else if (tab && DOCK_ORDER.includes(tab) && prevTab && prevTab !== 'Audio' && tab !== prevTab) slideIn($('pane' + tab), slideDir(DOCK_ORDER, prevTab, tab));
}
// Views: Show (the service screen), TV, Looks. Keys only act in Show, like the real thing on Sunday.
let view = 'Show';
let easyOn = !!readStore('easyBtn', false), easyFrom = readStore('easyFrom', ''), easyPressing = false; // the Easy button (see below, after setLayout)
if (!['A', 'C'].includes(easyFrom)) easyFrom = '';
const VIEW_ORDER = ['Show', 'TV', 'Settings'];
let lastViewChange = 0;
function setView(v) {
  const prevView = view;
  view = v;
  ['Show', 'TV', 'Settings'].forEach((n) => { $('view' + n).hidden = v !== n; });
  document.querySelectorAll('#viewTabs button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  if (v === 'Show') fitAll();
  if (v === 'TV') { refreshScreens(); updateMediaUI(); try { fitTv(); } catch (e) { /* start-up */ } }
  if (v === 'Settings') showPage(settingsPage);
  if (v !== prevView) { lastViewChange = performance.now(); slideIn($('view' + v), slideDir(VIEW_ORDER, prevView, v)); }
  syncEasy();
}
let settingsPage = 'cards';
function showPage(p) {
  const prevPage = settingsPage;
  settingsPage = p;
  document.querySelectorAll('.spage').forEach((s) => { s.hidden = s.dataset.page !== p; });
  document.querySelectorAll('.settingsnav button').forEach((b) => b.classList.toggle('on', b.dataset.page === p));
  lookReplay.verse = lookReplay.name = lookReplay.card = performance.now() - 5000;
  if (p === 'media') showMediaSettings();
  if (p === 'screens') renderScreenManager();
  if (p === 'qr') loadQrFields();
  if (p === 'bible') renderBibleSettings();
  if (p !== prevPage && performance.now() - lastViewChange > 80) { // the page slides only when you move between pages, not together with the whole Settings screen
    const order = Array.from(document.querySelectorAll('.settingsnav button')).map((b) => b.dataset.page);
    const el = document.querySelector('.spage[data-page="' + p + '"]');
    slideIn(el, slideDir(order, prevPage, p));
  }
}
function openSettings(p) { setView('Settings'); showPage(p || settingsPage); }
document.querySelectorAll('.settingsnav button').forEach((b) => { b.onclick = () => showPage(b.dataset.page); });
document.querySelectorAll('#viewTabs button').forEach((b) => { b.onclick = () => setView(b.dataset.view); });
window.addEventListener('keydown', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  const v = { 1: 'Show', 2: 'TV', 3: 'Settings' }[e.key];
  if (v) { setView(v); e.preventDefault(); }
});
document.querySelectorAll('#dockTabs button').forEach((b) => { b.onclick = () => setDock(b.dataset.tab); });

// ---------- fill the window: size the two pictures to the space they have ----------
const RAIL_MIN = 220, STRIP = 44, TABS = 45, PANEL_MIN = 240;
const SPLIT_H = 0;      // no drag bar on the Show page: the boxes size themselves to the window
let zoomed = null; // 'preview' | 'live' | null: one box filling the whole Show page
let layout = readStore('layout', 'A'); // A standard, B livestream only, C stacked
if (!['A', 'B', 'C'].includes(layout)) layout = 'A';
const colPreview = previewCanvas.closest('.col'), colLive = liveCanvas.closest('.col');
function fitAll() {
  const st = $('stage');
  const mw = document.documentElement.clientWidth, mh = $('viewShow').clientHeight;
  if (mw <= 0 || mh <= 0) return;
  if (zoomed) { // one box fills the page
    let w = mw, h = Math.round(w * 9 / 16);
    if (h > mh - STRIP) { h = Math.max(100, mh - STRIP); w = Math.floor(h * 16 / 9); }
    st.style.gridTemplateColumns = w + 'px'; st.style.height = '';
    const c = zoomed === 'preview' ? previewCanvas : liveCanvas;
    [previewCanvas, liveCanvas].forEach((cv) => { cv.style.width = w + 'px'; cv.style.height = h + 'px'; });
    c.style.width = w + 'px';
    return;
  }
  const vs = $('viewShow');
  vs.style.gridTemplateColumns = '';
  if (layout === 'B') { // the Output as big as the window allows, with a slim bar of buttons under it
    // The bar's height depends on its width, and its width depends on the picture. Coming from another layout it is still squeezed into the old
    // narrow column (500+ px tall) on the first look, which left the picture a third of the size it should be. So measure again until it settles.
    let barH = 62;
    for (let i = 0; i < 4; i++) {
      let bh = Math.max(120, Math.floor(mh - STRIP - barH)), bw = Math.floor(bh * 16 / 9);
      if (bw > mw) { bw = mw; bh = Math.round(bw * 9 / 16); }
      st.style.gridTemplateColumns = `${bw}px`; st.style.justifyContent = 'center'; st.style.height = '';
      [previewCanvas, liveCanvas].forEach((c) => { c.style.width = bw + 'px'; c.style.height = bh + 'px'; });
      const now = ($('rail').scrollHeight || 60) + 2;
      if (Math.abs(now - barH) < 2) break;
      barH = now;
    }
    return;
  }
  if (layout === 'C') { // Preview over Output on the left, SEND between them, the tabs on the right
    const railH = ($('rail').scrollHeight || 150) + 4; // its natural height, not the squeezed one
    let ch = Math.floor((mh - railH - 2 * STRIP) / 2), cw = Math.floor(ch * 16 / 9);
    const maxW = Math.floor(mw * 0.5);
    if (cw > maxW) cw = maxW;
    if (cw < 320) cw = 320;
    ch = Math.round(cw * 9 / 16);
    vs.style.gridTemplateColumns = `${cw}px minmax(0, 1fr)`; st.style.height = '';
    [previewCanvas, liveCanvas].forEach((c) => { c.style.width = cw + 'px'; c.style.height = ch + 'px'; });
    return;
  }
  let w = Math.floor((mw - RAIL_MIN) / 2);
  let h = Math.round(w * 9 / 16);
  const maxStage = mh - TABS - PANEL_MIN - SPLIT_H;
  if (h + STRIP > maxStage) { h = Math.max(160, maxStage - STRIP); w = Math.floor(h * 16 / 9); }
  st.style.gridTemplateColumns = `${w}px 1fr ${w}px`;
  st.style.justifyContent = '';
  st.style.height = (h + STRIP) + 'px';
  [previewCanvas, liveCanvas].forEach((c) => { c.style.width = w + 'px'; c.style.height = h + 'px'; });
}
window.addEventListener('resize', fitAll);
// ----- double-click a box to see it full size; double-click again (or Esc) to go back -----
function setZoom(which) {
  zoomed = which;
  const v = $('viewShow');
  v.classList.toggle('zoomed', !!which); v.classList.toggle('zp', which === 'preview');
  colPreview.classList.toggle('hide', which === 'live'); colLive.classList.toggle('hide', which === 'preview');
  fitAll();
}
previewCanvas.addEventListener('dblclick', () => { if (!zoomed && preview.sel) return; setZoom(zoomed ? null : 'preview'); }); // double-clicking a box in Preview (a photo, a lower third) is not a zoom
liveCanvas.addEventListener('dblclick', () => { if (layout === 'B' && !zoomed) return; setZoom(zoomed ? null : 'live'); });
function setLayout(l, noSave) {
  layout = ['A', 'B', 'C'].includes(l) ? l : 'A';
  const v = $('viewShow');
  v.classList.remove('lay-a', 'lay-b', 'lay-c'); v.classList.add('lay-' + layout.toLowerCase());
  if (zoomed) setZoom(null);
  if (!noSave) { try { localStorage.setItem('layout', JSON.stringify(layout)); } catch (e) { /* ignore */ } try { window.api.setLayout(layout); } catch (e) { /* ignore */ } }
  document.querySelectorAll('.layopt').forEach((b) => b.classList.toggle('on', b.dataset.lay === layout));
  if (!noSave && !easyPressing && easyFrom) { easyFrom = ''; saveEasy(); } // the layout was changed some other way: the one the Easy button would return to is forgotten
  syncEasy();
  fitAll();
}
document.querySelectorAll('.layopt').forEach((b) => { b.onclick = () => setLayout(b.dataset.lay); });
// ---------- Easy button ----------
// Off unless switched on in Settings > Window layout. One press on the Show page goes to Livestream only (the simplest screen, for someone who does not
// need the rest); the next press goes back to the layout it was pressed from, which is remembered (also after a restart).
// It cannot be switched on while already on Livestream only, because then there would be no layout to go back to.
const EASY_ICON = { in: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>', out: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>' };
function saveEasy() { try { localStorage.setItem('easyBtn', JSON.stringify(easyOn)); localStorage.setItem('easyFrom', JSON.stringify(easyFrom)); } catch (e) { /* ignore */ } }
function syncEasy() {
  const b = $('btnEasy'), sw = $('easyOn');
  if (!b || !sw) return;
  const simple = layout === 'B';
  b.hidden = !(easyOn && view === 'Show');
  b.innerHTML = (simple ? EASY_ICON.out : EASY_ICON.in) + '<span class="lf">' + (simple ? 'Full view' : 'Easy view') + '</span><span class="ls">' + (simple ? 'Full' : 'Easy') + '</span>';
  b.title = simple ? 'Go back to the layout you were using' : 'Clear the screen: just the picture and the stream buttons';
  b.classList.toggle('on', simple);
  sw.checked = easyOn; sw.disabled = simple && !easyOn;
  $('easyNote').textContent = simple && !easyOn ? 'You are on Livestream only right now. Switch to Standard or Stacked first, then turn this on, so there is a layout to go back to.' : '';
  fitEasy();
}
function fitEasy() { // on a narrow window, with long status lights, the label gets shorter (Easy view > Easy > just the icon) so it never runs into them
  const b = $('btnEasy'), lights = document.querySelector('#topbar .topright');
  if (!b || b.hidden || !lights) return;
  b.classList.remove('short', 'icon');
  const clash = () => b.getBoundingClientRect().right > lights.getBoundingClientRect().left - 5;
  if (clash()) { b.classList.add('short'); if (clash()) { b.classList.remove('short'); b.classList.add('icon'); } }
}
if (window.ResizeObserver) new ResizeObserver(() => fitEasy()).observe($('topbar'));
new ResizeObserver(() => fitEasy()).observe(document.querySelector('#topbar .topright'));
$('btnEasy').onclick = () => {
  easyPressing = true;
  try {
    if (layout === 'B') { const back = easyFrom || 'A'; easyFrom = ''; saveEasy(); setLayout(back); }
    else { easyFrom = layout; saveEasy(); setLayout('B'); }
  } finally { easyPressing = false; }
};
$('easyOn').onchange = () => {
  if (layout === 'B' && $('easyOn').checked) { $('easyOn').checked = false; syncEasy(); return; }
  easyOn = $('easyOn').checked; if (!easyOn) easyFrom = '';
  saveEasy(); syncEasy();
};
document.querySelectorAll('.card.adv > h3').forEach((h) => { h.onclick = () => h.parentElement.classList.toggle('open'); }); // technical cards stay folded until asked for
document.querySelectorAll('.zExit').forEach((b) => { b.onclick = () => setZoom(null); });
$('zSend').onclick = () => $('btnGo').click();
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && zoomed && $('modal').hidden) setZoom(null); });


$('btnUndo').onclick = undo;
$('btnRedo').onclick = redo;
$('btnRemoveSel').onclick = removeSelected;
function endTech(restore) {
  if (!techActive) return;
  techActive = false;
  if (restore) restoreLive();
  applyMute();
}
$('btnGo').onclick = () => { endTech(false); goLive(); log('SEND'); };
$('btnClear').onclick = () => { endTech(false); stopOnClear(); clearAll(); log('CLEAR ALL'); };
$('btnTech').onclick = () => {
  if (techActive) { endTech(true); log('TECH ERROR ended'); }
  else { techActive = true; techNow(); applyMute(); log('TECH ERROR (audio cut)'); }
};
// Tech error protection: it cuts the audio and covers the picture, so a stray click must never do it.
// Step 1: press and release (the button arms and says HOLD 2 SEC). Step 2: press and hold for 2 seconds (a fill shows the progress).
// Ending the tech error is still one tap. Only real mouse / touch / keyboard presses are guarded: the remote page presses this
// button from code (a click that is not "trusted"), so it behaves exactly as before.
{
  const btn = $('btnTech'), HOLD_MS = 2000, ARM_MS = 5000;
  let armTimer = null, raf = 0, t0 = 0, swallow = null, frac = 0, unRaf = 0;
  const setFill = (k) => { frac = k; btn.style.setProperty('--hold', (k * 100).toFixed(1) + '%'); };
  const stopUnfill = () => { cancelAnimationFrame(unRaf); unRaf = 0; };
  const stage = (st) => {
    techStage = st; btn.dataset.stage = st;
    btn.title = st === 'armed' ? 'Now press and hold for 2 seconds to switch the Tech error screen on' : 'Shows the “We’ll be right back” screen and cuts the audio. Press once, then press and hold for 2 seconds.';
    applyMute();
  };
  const disarm = () => { clearTimeout(armTimer); armTimer = null; cancelAnimationFrame(raf); raf = 0; stopUnfill(); setFill(0); if (techStage !== 'idle') stage('idle'); };
  techGuardReset = disarm;
  const arm = () => { clearTimeout(armTimer); stage('armed'); armTimer = setTimeout(disarm, ARM_MS); };
  const unfill = () => { // let go too early: the fill drains away slowly (not a snap), and pressing again carries on from wherever it is
    stopUnfill(); const from = frac, dur = Math.max(400, from * 1800), s0 = performance.now();
    const step = () => { const k = Math.min(1, (performance.now() - s0) / dur); setFill(from * (1 - k)); unRaf = k < 1 ? requestAnimationFrame(step) : 0; };
    unRaf = requestAnimationFrame(step);
  };
  const cancelHold = () => { if (techStage !== 'holding') return; cancelAnimationFrame(raf); raf = 0; arm(); unfill(); }; // stays armed, try again
  const tick = () => {
    const k = Math.min(1, (performance.now() - t0) / HOLD_MS);
    setFill(k);
    if (k < 1) { raf = requestAnimationFrame(tick); return; }
    raf = 0; clearTimeout(armTimer); armTimer = null;
    swallow = setTimeout(() => { swallow = null; }, 700); // the click that follows letting go must not end it again at once
    stage('idle'); setFill(0); btn.click(); // the real action, through the original handler
  };
  const startHold = () => { if (techActive || techStage !== 'armed') return; clearTimeout(armTimer); armTimer = null; stopUnfill(); t0 = performance.now() - frac * HOLD_MS; stage('holding'); raf = requestAnimationFrame(tick); };
  btn.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    if (swallow) { clearTimeout(swallow); swallow = null; e.stopImmediatePropagation(); e.preventDefault(); return; }
    if (techActive) return; // ending it is one tap
    e.stopImmediatePropagation(); e.preventDefault();
    if (techStage === 'idle') arm();
  }, true);
  btn.addEventListener('pointerdown', (e) => { if (e.button === 0) startHold(); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, cancelHold));
  btn.addEventListener('blur', () => { cancelHold(); });
  btn.addEventListener('keydown', (e) => { if (e.key !== 'Enter' && e.key !== ' ') return; if (techActive) return; if (techStage !== 'idle') { e.preventDefault(); if (!e.repeat) startHold(); } });
  btn.addEventListener('keyup', (e) => { if (e.key !== 'Enter' && e.key !== ' ') return; if (techStage === 'holding') { e.preventDefault(); cancelHold(); } else if (techStage === 'armed' && !swallow) e.preventDefault(); });
}
// Remote control page (local network only, PIN): the page asks for a small picture of the Output, and presses things for you.
// Everything it does goes straight to the Output, the same as the matching button here.
{
  const snap = document.createElement('canvas'); snap.width = 640; snap.height = 360;
  window.api.on('remote:snap', (m) => {
    let d = null;
    try { snap.getContext('2d').drawImage($('liveCanvas'), 0, 0, 640, 360); d = snap.toDataURL('image/jpeg', 0.6); } catch (e) { /* send nothing */ }
    window.api.remoteReply(m.id, d);
  });
  const CARDS = ['welcome', 'thanks', 'countdown', 'service', 'follow', 'give'];
  const say = (t) => ({ ok: false, error: t });
  const remoteImgCache = new Map(); // clip pictures already made for the phone
  const OPS = {
    state: () => ({
      ok: true, tech: !!techActive, viewers: viewerCount, minutes: Number($('cardMinutes').value) || 5,
      service: !$('qcService').hidden, give: !$('qcGive').hidden,
      translations: visibleBibleIds().map((id) => ({ id: id.toLowerCase(), label: id })),
      clips: clips.filter((c) => c.ready && !c.bad).map((c) => ({ id: c.id, name: c.name, kind: c.kind })),
      video: playback.state(), // what is playing (the phone's video bar also asks for this alone, once a second, through video.state)
    }),
    // A picture of one clip for the phone's Media tab (a photo, or a still from a video), scaled to fit w pixels wide, same shape as the original.
    clipimage: (a) => {
      const c = clipById(Number(a.id)), w = Math.max(80, Math.min(1600, Number(a.w) || 640)), key = c ? c.id + ':' + w : '';
      if (!c || !c.thumb) return { ok: false };
      if (remoteImgCache.has(key)) return { ok: true, data: remoteImgCache.get(key) };
      const im = c.thumb, iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height;
      if (!iw || !ih) return { ok: false };
      const k = Math.min(1, w / iw), cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(iw * k)); cv.height = Math.max(1, Math.round(ih * k));
      const x = cv.getContext('2d'); x.fillStyle = '#000'; x.fillRect(0, 0, cv.width, cv.height); x.drawImage(im, 0, 0, cv.width, cv.height);
      const data = cv.toDataURL('image/jpeg', 0.82);
      if (remoteImgCache.size > 80) remoteImgCache.delete(remoteImgCache.keys().next().value);
      remoteImgCache.set(key, data); return { ok: true, data };
    },
    clear: () => { $('btnClear').click(); return { ok: true }; },
    tech: () => { $('btnTech').click(); return { ok: true, tech: !!techActive }; },
    card: (a) => {
      const kind = String(a.kind || '');
      if (!CARDS.includes(kind)) return say('Unknown card.');
      if (kind === 'service' && !String(cardCfg.serviceTime || '').trim()) return say('Set the service start time in Settings first.');
      if (kind === 'give' && !String(cardCfg.giveUrl || '').trim()) return say('Set the Give link in Settings first.');
      const f = cardFields(kind);
      if (kind === 'countdown') f.minutes = Math.max(1, Math.min(120, Math.round(Number(a.minutes) || f.minutes)));
      endTech(false); showCardNow(f); log('REMOTE card: ' + kind);
      return { ok: true };
    },
    message: (a) => {
      const big = String(a.a || '').trim().slice(0, 120), small = String(a.b || '').trim().slice(0, 120);
      if (!big) return say('Type the big line first.');
      endTech(false);
      if (a.type === 'slide') sendItemNow(addName(big, small)); else showCardNow({ slot: 'message', kind: 'message', a: big, b: small });
      log('REMOTE message'); return { ok: true };
    },
    verse: async (a) => {
      const ok = visibleBibleIds().map((x) => x.toLowerCase()); if (!ok.length) ok.push('kjv');
      const ref = String(a.ref || '').trim().slice(0, 80), trans = ok.includes(a.trans) ? a.trans : ok[0];
      if (!ref) return say('Type a verse first.');
      const r = await window.api.bibleFetch(ref, trans);
      if (!r || !r.ok) return say((r && r.error) || 'Could not find that verse.');
      const d = r.data || r; // the answer may come wrapped
      const text = d.text, label = d.reference || ref, tr = d.translation || trans.toUpperCase();
      if (!text) return say('Could not find that verse.');
      endTech(false); noteVerseUse(label, tr, Array.isArray(d.verses) ? d.verses.length : 1);
      if (liveHasVerse()) followLiveVerse(label, text, tr);
      else { addVerse(label, text, tr); const it = preview.items.find((i) => i.type === 'verse'); if (it) sendItemNow(it); }
      log('REMOTE verse: ' + label); return { ok: true };
    },
    play: (a) => {
      const c = clipById(Number(a.id));
      if (!c || !c.ready || c.bad) return say('That file is not ready.');
      endTech(false);
      if (c.kind === 'video') { playTarget('stream', c.id); }
      else { preview.items = preview.items.filter((i) => i.type !== 'photo'); selectClip(c.id); putPhotoUp(c.id); goLive(); } // the phone sends just this photo
      log('REMOTE play: ' + c.name); return { ok: true };
    },
    stopvideo: () => { stopPlayback(); return { ok: true }; },
  };
  ['video.state', 'video.play', 'video.pause', 'video.resume', 'video.toggle', 'video.stop', 'video.restart', 'video.next', 'video.seek', 'video.loop'].forEach((op) => { OPS[op] = (a) => playback.call(op, a); }); // the playback service by name (the phone's video bar uses them); playback exists by the time one is called
  window.api.on('remote:call', async (m) => {
    let out;
    try { out = OPS[m.op] ? await OPS[m.op](m.args || {}) : say('Unknown button.'); }
    catch (e) { out = say('That did not work: ' + e.message); }
    window.api.remoteReply(m.id, out);
  });
  // After a crash the recording that was being written is repaired in the background; say so once, calmly.
window.api.on('recording:repaired', (m) => { const n = (m && m.files) || []; if (n.length) banner(`Redcast was closed in the middle of a recording last time. ${n.length > 1 ? 'The recordings were' : 'The recording was'} saved and fixed so you can skip through ${n.length > 1 ? 'them' : 'it'}: ${n.join(', ')}`); });
// Camera share for Redcam: while Redcam is watching, send it a small live copy of the raw camera picture (about 15 a second).
// When nobody is watching this does nothing at all.
{
  const cs = document.createElement('canvas'); cs.width = 640; cs.height = 360;
  const cx = cs.getContext('2d');
  let want = false, running = false;
  const loop = () => {
    if (!want) { running = false; return; }
    try {
      if (videoReady && video.videoWidth) { cx.drawImage(video, 0, 0, 640, 360); window.api.camShareFrame(cs.toDataURL('image/jpeg', 0.7)); }
    } catch (e) { /* skip this picture */ }
    setTimeout(loop, 66);
  };
  window.api.on('camshare:want', (w) => { want = !!w; if (want && !running) { running = true; loop(); } });
  window.api.on('camshare:status', (m) => window.api.remoteReply(m.id, { camera: !!(videoReady && video.videoWidth) }));
}
// The PIN lives in Settings (Troubleshooting). A new one is made the first time, and the page is told whenever it changes.
  const pinBox = () => $('remotePin');
  let remotePin = ''; try { remotePin = localStorage.getItem('remotePin') || ''; } catch (e) { /* ignore */ }
  if (!/^\d{4}$/.test(remotePin)) { remotePin = String(1000 + Math.floor(Math.random() * 9000)); try { localStorage.setItem('remotePin', remotePin); } catch (e) { /* ignore */ } }
  window.api.remoteSetPin(remotePin);
  if (pinBox()) {
    pinBox().value = remotePin;
    pinBox().oninput = () => {
      const v = pinBox().value.replace(/\D/g, '').slice(0, 4); pinBox().value = v;
      if (/^\d{4}$/.test(v)) { remotePin = v; try { localStorage.setItem('remotePin', v); } catch (e) { /* ignore */ } window.api.remoteSetPin(v); if (typeof refreshRemoteInfo === 'function') refreshRemoteInfo(); }
    };
  }
}
attachPreviewMouse(previewCanvas);

document.addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase();
  if (['input', 'select', 'textarea'].includes(tag) || !$('modal').hidden || view !== 'Show') return;
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.key.toLowerCase() === 'z' && !e.shiftKey) { undo(); e.preventDefault(); }
  else if (ctrl && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { redo(); e.preventDefault(); }
  else if (e.key === 'Delete' || e.key === 'Backspace') { removeSelected(); e.preventDefault(); }
  else if (dockTab === 'Bible' && bible.a && !e.altKey && ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'PageUp', 'PageDown'].includes(e.key)) {
    stepVerse(['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key) ? -1 : 1);
    e.preventDefault();
  }
  else if (dockTab === 'Media' && !e.altKey && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
    stepClip(e.key === 'ArrowLeft' ? -1 : 1);
    e.preventDefault();
  }
  else if (e.key.startsWith('Arrow')) {
    const d = e.shiftKey ? 40 : 10;
    nudge(e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0, e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0);
    e.preventDefault();
  }
});

function describe(it) {
  if (it.type === 'camera') return 'Camera';
  if (it.type === 'camera2') return 'Camera 2';
  if (it.type === 'screen') return 'Screen' + (screenCap.name ? ': ' + screenCap.name : '');
  if (it.type === 'tech') return 'Tech Difficulties screen';
  if (it.type === 'photo') { const c = clipById(it.clipId); return 'Photo: ' + (c ? c.name : ''); }
  if (it.type === 'media') { const c = clipById(it.clipId); return 'Video: ' + (c ? c.name : ''); }
  if (it.type === 'web') return 'Web page' + (web.title ? ': ' + web.title : '');
  if (it.type === 'verse') return 'Verse: ' + (it.ref || '');
  if (it.type === 'card') return (SLOT_NAMES[it.slot] || 'Card') + (it.a ? ': ' + it.a : '');
  return 'Name: ' + (it.name || '');
}
function refreshMainUI() {
  try { playback.notify(); } catch (e) { /* start-up */ } // a video taken off the Output by CLEAR ALL / SEND is no longer "on air"
  const differs = previewDiffers(), clears = sendWouldClear();
  $('btnGo').classList.toggle('ready', differs); // lit only while Preview differs from the Output; after a SEND it is back to normal (when a blank Preview would clear the Output, the small text says so)
  $('btnGo').querySelector('small').textContent = clears ? 'Blank Preview clears the lower third and photo' : 'Preview to Output';
  previewCanvas.classList.toggle('pending', differs);
  $('btnUndo').disabled = !canUndo();
  $('btnRedo').disabled = !canRedo();
  const sel = selected();
  $('btnRemoveSel').disabled = !sel || isBase(sel.type);
  syncPicSeg();
  const pbs = preview.items.find((i) => isBase(i.type)), picOk = pbs && pbs.type === 'screen' ? screenCap.ready : pbs && pbs.type === 'camera2' ? cam2.ready : videoReady;
  $('hint').textContent = !picOk ? (pbs && pbs.type === 'screen' ? 'The screen picture is not running. Open Settings to choose a window or monitor.' : pbs && pbs.type === 'camera2' ? 'Camera 2 is not connected. Open Settings to connect it, or pick Camera.' : 'The camera is not running. Open Settings to choose the camera.')
    : differs ? 'Press SEND to put this Preview on the Output.'
      : clears ? 'Preview is blank. Press SEND to take the lower third and photo off the Output.'
      : 'Preview and Output match. Pick a verse or name to build the next look.';
  const box = $('onnow');
  box.innerHTML = '';
  live.items.forEach((it) => {
    const c = document.createElement('span');
    c.className = 'chip';
    c.title = describe(it);
    c.innerHTML = `<span>${esc(describe(it))}</span>` + (isBase(it.type) ? '' : ' <b title="Take off screen">x</b>');
    if (!isBase(it.type)) c.querySelector('b').onclick = () => removeLiveItem(it.id);
    box.appendChild(c);
  });
  const strip = (id, list) => { const b = $(id); b.innerHTML = ''; list.forEach((it) => { const c = mk('span', 'chip', `<span>${esc(describe(it))}</span>`); c.title = describe(it); b.appendChild(c); }); };
  strip('engLive', live.items); strip('engPrev', preview.items);
  applyAudioMode();
  checkAutoHide();
  try { updateWebUI(); } catch (e) { /* the web page code is not loaded yet at start-up */ } // the page may have been taken off by CLEAR ALL or SEND
}
onSceneChange = () => { refreshMainUI(); saveScene(); };
$('onnow').addEventListener('wheel', (e) => { e.currentTarget.scrollLeft += e.deltaY + e.deltaX; e.preventDefault(); }, { passive: false }); // more bubbles than fit: the wheel moves along them

function saveScene() { /* the app always starts clean: plain camera, nothing on screen */ }

// ---------- status lights ----------

function setPill(id, cls, text) { const el = $(id); el.className = 'pill ' + cls; el.querySelector('span').textContent = text; }
// ffmpeg's "speed" is an average since it started, so any small start-up delay keeps it under 0.95 for many seconds (about 20x the delay).
// That is not a real problem, so for the first 30 seconds after each (re)start only "ffmpeg stopped" counts as trouble.
let sendStartedAt = 0;
const STARTUP_GRACE_MS = 30000;
function streamHealthy(ff) {
  if (!ff || !ff.running) return false;
  return ff.speed > 0.95 || (sendStartedAt > 0 && Date.now() - sendStartedAt < STARTUP_GRACE_MS);
}
// One line of red text in the top bar while on air, like XSplit's title bar: what it is doing, where to, how long, and how healthy it is.
function updateLiveStats() {
  const box = $('liveStats');
  if (!streaming) { box.hidden = true; box.textContent = ''; document.title = 'Redcast'; return; }
  const ff = latestMetrics.ff || {}, cpu = latestMetrics.cpu || 0;
  const rec = currentDest === 'record', test = currentDest === 'file';
  const where = currentDest === 'youtube' ? 'YouTube' + (ytState.channel ? ' - ' + ytState.channel : '') : currentDest === 'rtmp' ? 'Custom stream address' : '';
  const what = rec ? 'Recording' : test ? 'Test recording' : 'On Air';
  const healthy = streamHealthy(ff);
  const head = `${healthy ? what : (rec ? 'Recording trouble' : 'Stream trouble')}${where ? ' - ' + where : ''}`;
  // What an operator needs while live: the state, how long, and how many are watching. The numbers appear on their own only when something is wrong.
  const simple = [head, fmtTime((Date.now() - streamStart) / 1000)];
  if (viewerCount !== null && !rec && !test) simple.push(`Watching ${viewerCount}`);
  const tech = [];
  if (ff.running) {
    if (!rec && !test) tech.push(`Upload ${(Math.round(ff.bitrate || 0) / 1000).toFixed(1)} Mbps`);
    tech.push(`${Math.round(ff.fps || 0)} fps`, `Lost frames: ${ff.drop || 0}`);
  }
  tech.push(`Computer ${Math.round(cpu)}%`);
  if (outMode() === 'both' && !rec && !test) tech.push('Backup saving');
  const busy = cpu >= 90;
  const shown = healthy ? (busy ? simple.concat(['Computer busy']) : simple) : simple.concat(tech);
  const line = shown.join('   ');
  box.textContent = line; box.title = simple.concat(tech).join('   '); // the full numbers are still there when you hover
  box.classList.toggle('trouble', !healthy || busy); box.hidden = false;
  document.title = 'Redcast - ' + line;
}
function updatePills() {
  $('liveBadge').textContent = streaming ? 'ON AIR' : 'OUTPUT';
  $('outDot').className = 'dot' + (streaming ? ' red' : '');
  setPill('pCam', videoReady ? 'ok' : 'bad', videoReady ? 'Camera OK' : 'Camera off');
  if (userMuted) setPill('pAud', 'bad', 'Audio muted'); // stays in view after the panel is closed
  else if (!audioTrack) setPill('pAud', 'warn', 'No audio');
  else setPill('pAud', audioDb > -70 ? 'ok' : 'warn', audioDb > -70 ? 'Audio OK' : 'Audio quiet');
  { const n = [...screens.values()].filter((s) => s.open).length; setPill('pTv', n ? 'ok' : '', n ? `External: ${n} on` : 'External off'); }
  if (streaming) {
    const ff = latestMetrics.ff || {};
    const healthy = streamHealthy(ff);
    const rec = currentDest === 'record';
    setPill('pStream', healthy ? 'onair' : 'warn', healthy ? (rec ? 'REC ' : 'LIVE ') + fmtTime((Date.now() - streamStart) / 1000) : rec ? 'Recording trouble' : 'Stream trouble');
  } else setPill('pStream', '', recordOnly() ? 'Not recording' : 'Off air');
}

// ---------- drawing loop ----------
let lastT = 0, liveLast = 0, liveFrameNo = 0;
let fpsCount = 0, renderFps = 0, longFrames = 0, longFramesTotal = 0, lastFpsT = performance.now();
let camFpsNow = 0, lastCamFrames = 0;

function loop(now) {
  requestAnimationFrame(loop);
  if (lastT) { fpsCount++; if (now - lastT > 40) { longFrames++; longFramesTotal++; } }
  lastT = now;
  renderPreview(pctx, previewCanvas.width, previewCanvas.height);
  const target = Number($('fps').value) || 30;
  if (now - liveLast >= 1000 / target - 3) {
    liveLast = now; liveFrameNo++;
    drawList(lctx, liveList(now), liveCanvas.width, liveCanvas.height);
    if ($('testClock').checked) drawTestClock(lctx);
  }
  drawDisplayFrames(now);
  if (now - lastFpsT >= 1000) {
    renderFps = Math.round(fpsCount * 1000 / (now - lastFpsT));
    fpsCount = 0; lastFpsT = now;
    camFpsNow = camFrames - lastCamFrames; lastCamFrames = camFrames;
  }
}
function drawTestClock(ctx) {
  const d = new Date();
  const txt = d.toLocaleTimeString([], { hour12: false }) + '.' + String(d.getMilliseconds()).padStart(3, '0') + '  f' + (liveFrameNo % 100000);
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.75)'; ctx.fillRect(W - 640, 20, 620, 90);
  ctx.fillStyle = '#0f0'; ctx.font = 'bold 58px Consolas, monospace'; ctx.textBaseline = 'top';
  ctx.fillText(txt, W - 625, 34);
  ctx.restore();
}
requestAnimationFrame(loop);

// ---------- Settings: how lower thirds look. Every kind has its own look. ----------
const FONT_LIST = ['Segoe UI', 'Figtree', 'Arial', 'Verdana', 'Trebuchet MS', 'Tahoma', 'Calibri', 'Georgia', 'Times New Roman', 'Impact'];
const FONT_OPTS = FONT_LIST.map((f) => [f, f]);
const ANIM_OPTS = [['fade', 'Fade'], ['rise', 'Rise up'], ['slide', 'Slide in from the left'], ['slideR', 'Slide in from the right'], ['wipe', 'Wipe across'], ['curtain', 'Open outward from the middle'], ['drop', 'Lower in from above'], ['tilt', 'Tilt up'], ['zoom', 'Zoom in'], ['bounce', 'Drop in and bounce'], ['unfold', 'Unfold from the middle'], ['flip', 'Swing up'], ['typewriter', 'Type the words on'], ['spring', 'Spring in from the left'], ['grow', 'Grow out from the left'], ['wipeR', 'Wipe in from the right'], ['focus', 'Come into focus'], ['blinds', 'Open like blinds'], ['zoomout', 'Zoom out into place'], ['glitch', 'Quick glitch'], ['none', 'Cut (no animation)']];
const ANIM_OPTS_NAME = [...ANIM_OPTS.slice(0, -1), ['line', 'Line stretches out, words rise and drop away'], ['blocks', 'Blocks slide in one after the other'], ['pop', 'Pop out from the left'], ['diag', 'Slide in along the slant'], ['flicker', 'Flicker on (neon)'], ['none', 'Cut (no animation)']];
const ALIGN_OPTS = [['left', 'Left'], ['center', 'Centred']];
const WEIGHT_OPTS = [['normal', 'Regular'], ['bold', 'Bold']];
const R = (k, l, min, max, step) => ({ k, l, t: 'range', min, max, step });
const S = (k, l, opts) => ({ k, l, t: 'select', opts });
const C = (k, l) => ({ k, l, t: 'color' });
const K = (k, l) => ({ k, l, t: 'check' });
const SEC = {
  gallery: { title: 'Design library', gallery: true },
  shape: { title: 'Shape', shape: true },
  bgPlate: { title: 'Colours', items: [C('bg', 'Main colour'), R('opacity', 'Strength (see-through)', 20, 100, 5), C('accent', 'Accent colour')] },
  bg: { title: 'Background', items: [C('bg', 'Colour'), R('opacity', 'Strength (see-through)', 20, 100, 5), C('accent', 'Accent colour'), R('radius', 'Round the corners', 0, 60, 2)] },
  verse: { title: 'Verse text', items: [S('font', 'Font', FONT_OPTS), C('textColor', 'Colour'), R('textScale', 'Size', 60, 140, 5), S('textWeight', 'Weight', WEIGHT_OPTS), R('lineGap', 'Space between lines', 100, 180, 5), S('align', 'Line up', ALIGN_OPTS), R('pad', 'Space around the text', 50, 200, 10), K('shadow', 'Soft shadow behind the text')] },
  ref: { title: 'Book and verse (the reference)', items: [S('refPos', 'Where it goes', [['above', 'Above the verse'], ['below', 'Below the verse']]), C('refColor', 'Colour'), R('refScale', 'Size', 60, 160, 5), K('refCaps', 'Capital letters')] },
  big: { title: 'Big words', items: [S('font', 'Font (all the words)', FONT_OPTS), C('nameColor', 'Colour'), R('nameScale', 'Size', 50, 160, 5), S('nameWeight', 'Weight', WEIGHT_OPTS), K('nameCaps', 'Capital letters')] },
  small: { title: 'Small words', items: [C('titleColor', 'Colour'), R('titleScale', 'Size', 50, 160, 5), S('titleWeight', 'Weight', WEIGHT_OPTS)] },
  posSlide: { title: 'Words position', items: [S('align', 'Line up', ALIGN_OPTS), R('pad', 'Space around the text', 50, 200, 10), R('textX', 'Move text sideways', -30, 30, 1), R('textY', 'Move text up or down', -30, 30, 1), K('shadow', 'Soft shadow behind the text')] },
  posCard: { title: 'Words position', items: [R('textY', 'Move text up or down', -30, 30, 1), K('shadow', 'Soft shadow behind the text')] },
  sizeFull: { title: 'Size and place', items: [R('boxH', 'Height', 120, 460, 10), R('boxBottom', 'Distance from the bottom', 0, 300, 10)], apply: true, note: 'Full lower thirds always fill the screen from left to right and stay in this place.' },
  sizeSlide: { title: 'Size and place', items: [R('boxH', 'Height', 100, 300, 10), R('boxX', 'Distance from the left', 0, 1500, 10), R('boxBottom', 'Distance from the bottom', 0, 600, 10)], apply: true, note: 'The width fits the words. Drag it anywhere in Preview and it remembers where you put it.' },
  animV: { title: 'When it appears', items: [S('anim', 'Animation', ANIM_OPTS), R('animMs', 'Speed (slower to the right)', 100, 1500, 50), K('shine', 'A light sweep as it appears')], note: 'When you change verse, only the words cross-fade. The bar stays. The words always come in a moment after the bar.' },
  animC: { title: 'When it appears', items: [S('anim', 'Animation', ANIM_OPTS), R('animMs', 'Speed (slower to the right)', 100, 1500, 50), K('shine', 'A light sweep as it appears'), R('autoHide', 'Take it off by itself after (seconds, 0 = stay)', 0, 60, 1)] },
  animN: { title: 'When it appears', items: [S('anim', 'Animation', ANIM_OPTS_NAME), R('animMs', 'Speed (slower to the right)', 100, 1500, 50), K('shine', 'A light sweep as it appears'), R('autoHide', 'Take it off by itself after (seconds, 0 = stay)', 0, 60, 1)], note: 'The "line stretches out" animation suits the Underline plate best: the line grows from the left while the words rise, and on the way out the words drop away as the line pulls back.' },
};
const LOOK_SPEC = {
  verse: [SEC.gallery, SEC.shape, SEC.bg, SEC.verse, SEC.ref, SEC.sizeFull, SEC.animV],
  name: [SEC.gallery, SEC.shape, SEC.bgPlate, SEC.big, SEC.small, SEC.posSlide, SEC.sizeSlide, SEC.animN],
  card: [SEC.gallery, SEC.shape, SEC.bg, SEC.big, SEC.small, SEC.posCard, SEC.sizeFull, SEC.animC],
};
const specKey = (slot) => (slot === 'verse' ? 'verse' : slot === 'name' ? 'name' : 'card');
const pageOf = (slot) => (slot === 'name' ? 'name' : 'card');
const SAMPLE_CANVAS = { name: 'lsSample', card: 'qcSample' };
const lookReplay = { verse: 0, name: 0, card: 0 };
const thumbs = {};
const lookKey = (t) => t;
let qcKind = 'verse';

function saveLook(slot) {
  setLook(slot, looks[slot]);
  try { localStorage.setItem('look.' + slot, JSON.stringify(looks[slot])); } catch (e) { /* ignore */ }
  lookReplay[pageOf(slot)] = performance.now() - 5000; // show the finished look while adjusting
  if (slot === 'name') refreshPlateWidths();
}
onLookGeom = (slot) => saveLook(slot); // the slide-in remembers where you put it
function loadLooks() {
  // Version 3: every kind now has its own different animation and no light sweep by default, so older saved animation choices are dropped once.
  let tidy = false;
  try { tidy = localStorage.getItem('looksVersion') !== '3'; } catch (e) { /* ignore */ }
  let fullCd = true;
  try { fullCd = localStorage.getItem('cdFullV') === '1'; } catch (e) { /* ignore */ }
  let tidyName = false;
  try { tidyName = localStorage.getItem('nameAnimV') !== '1'; localStorage.setItem('nameAnimV', '1'); } catch (e) { /* ignore */ }
  Object.keys(LOOK_DEFAULTS).forEach((sl) => {
    const o = readStore('look.' + sl, {});
    if (tidy) { delete o.anim; delete o.animMs; delete o.shine; }
    if (tidyName && sl === 'name') { // the slide-in used to ignore its design's animation: give a saved one the animation of its shape
      const d = DESIGNS_NAME.find((x) => x.s.preset === o.preset && x.s.accent === o.accent) || DESIGNS_NAME.find((x) => x.s.preset === (o.preset || LOOK_DEFAULTS.name.preset));
      delete o.anim; delete o.animMs; delete o.shine;
      if (d) { o.anim = d.s.anim; if (d.s.animMs) o.animMs = d.s.animMs; }
    }
    if (sl === 'countdown' && !fullCd && o.boxH === 150) delete o.boxH; // the compact countdown of an earlier version goes back to the normal lower third size (once); a height the operator chose is kept
    setLook(sl, o); // old saved looks are tidied by setLook
  });
  // The countdown used to have its own cyan fill. Once, an untouched one takes the fill of the other lower thirds (the Bible verse look); a fill the operator chose is kept.
  let fillDone = true;
  try { fillDone = localStorage.getItem('cdFillV') === '1'; } catch (e) { /* ignore */ }
  if (!fillDone) {
    const neon = DESIGNS_FULL.find((d) => d.id === 'neon-cyan'), c = looks.countdown, v = looks.verse;
    if (neon && c.preset === neon.s.preset && c.bg === neon.s.bg && c.accent === neon.s.accent) {
      ['preset', 'bg', 'opacity', 'accent', 'radius', 'bgId', 'imageFit', 'shadow', 'nameColor', 'titleColor'].forEach((k) => { c[k] = v[k]; });
      setLook('countdown', c);
    }
    try { localStorage.setItem('cdFillV', '1'); localStorage.setItem('look.countdown', JSON.stringify(looks.countdown)); } catch (e) { /* ignore */ }
  }
  if (!fullCd) { try { localStorage.setItem('cdFullV', '1'); localStorage.setItem('look.countdown', JSON.stringify(looks.countdown)); } catch (e) { /* ignore */ } }
  if (tidy || tidyName) { try { localStorage.setItem('looksVersion', '3'); Object.keys(LOOK_DEFAULTS).forEach((sl) => localStorage.setItem('look.' + sl, JSON.stringify(looks[sl]))); } catch (e) { /* ignore */ } }
  buildLookControls('name');
}
function mk(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; }
function rootFor(slot) {
  return slot === 'name' ? $('lsSampleControls') : $('qcLook');
}

function ctlEl(slot, spec) {
  // Saving a look replaces the look object with a fresh copy, so a control must never hold on to the object it saw when it was built:
  // it always reads and writes looks[slot] as it is right now. (Holding on to the old one made most changes after the first one vanish.)
  const wrap = mk('div', 'ctl');
  let input;
  if (spec.t === 'check') {
    const l = mk('label', 'check'); input = mk('input'); input.type = 'checkbox'; input.checked = !!looks[slot][spec.k];
    l.appendChild(input); l.appendChild(document.createTextNode(' ' + spec.l)); wrap.appendChild(l);
    input.onchange = () => { looks[slot][spec.k] = input.checked; saveLook(slot); };
    return wrap;
  }
  wrap.appendChild(mk('label', '', spec.l));
  if (spec.t === 'select') {
    input = mk('select'); spec.opts.forEach(([v, n]) => input.add(new Option(n, v))); input.value = looks[slot][spec.k] === null ? '' : looks[slot][spec.k];
    input.onchange = () => { looks[slot][spec.k] = input.value; saveLook(slot); };
  } else if (spec.t === 'range') {
    input = mk('input'); input.type = 'range'; input.min = spec.min; input.max = spec.max; input.step = spec.step; input.value = looks[slot][spec.k];
    input.oninput = () => { looks[slot][spec.k] = Number(input.value); saveLook(slot); };
  } else {
    input = mk('input'); input.type = 'color'; input.value = looks[slot][spec.k];
    input.oninput = () => { looks[slot][spec.k] = input.value; saveLook(slot); };
  }
  wrap.appendChild(input);
  return wrap;
}
// ----- the design library: pick a look and the kind takes it on (colours, shape, text style, animation) -----
const THUMB_ITEM = (slot) => {
  if (slot === 'verse') return { id: -11, type: 'verse', ref: 'John 3:16', text: 'For God so loved the world, that he gave his only begotten Son.' };
  if (slot === 'name') return { id: -12, type: 'name', name: 'Pastor John Smith', title: 'Senior Pastor' };
  return Object.assign({ id: -13, type: 'card' }, cardFields(slot, true));
};
function drawDesignThumb(cv, slot, style) {
  const ctx = cv.getContext('2d'), g = ctx.createLinearGradient(0, 0, 0, cv.height);
  g.addColorStop(0, '#6a8199'); g.addColorStop(1, '#2a3541'); ctx.fillStyle = g; ctx.fillRect(0, 0, cv.width, cv.height);
  const st = Object.assign({}, style);
  withStyle(slot, st, () => {
    ctx.save();
    if (slot === 'name') { const k = cv.width / 880; ctx.scale(k, k); ctx.translate(-40, -585); } else { ctx.scale(cv.width / W, cv.height / 540); ctx.translate(0, -540); } // only the bottom half of the screen matters
    const box = lookBox(slot), it = Object.assign(THUMB_ITEM(slot), box);
    if (slot !== 'name') { it.h = box.h; it.y = H - box.h - looks[slot].boxBottom; it.x = 0; it.w = 1920; }
    else it.w = plateLayout(ctx, looks.name, it.name, it.title, it.h).W;
    drawItem(ctx, it, 1, 0, null);
    ctx.restore();
  });
}
// Choosing a design. LOWER_THIRD_STYLE_SCOPE (looks.js) decides whether it restyles every full lower third or only this one.
function applyDesign(slot, d, all) {
  const everyFull = LOWER_THIRD_STYLE_SCOPE === 'all' || all;
  const slots = slot === 'name' ? ['name'] : everyFull ? FULL_SLOTS : [slot];
  slots.forEach((s) => {
    const st = looks[s], p = PRESETS.find((x) => x.id === d.s.preset);
    const own = Object.assign({}, d.s);
    if ((STYLE_KEEPS_OWN_ANIMATION && s !== 'name') || (all && s !== slot)) { delete own.anim; delete own.animMs; delete own.shine; } // full lower thirds keep their own way of moving; a slide-in moves the way its shape does
    plainGeometry(s);
    Object.assign(st, own);
    st.radius = p ? p.radius : 0; st.showText = true;
    if (s !== 'name') { st.boxX = 0; st.boxW = 1920; if (st.boxH < 200 || st.boxH > 400) st.boxH = LOOK_DEFAULTS[s].boxH; }
    saveLook(s); resetLookGeometry(s);
  });
  buildLookControls(slot);
}
// ----- picture backgrounds: ready-made and imported (imported ones are permanent and shared by every project) -----
// Loads a picture the same way the Output will, so "imported" always means "can be shown".
function probePicture(url) {
  return new Promise((resolve, reject) => {
    const im = new Image(), timer = setTimeout(() => reject(new Error('it took too long to open')), 20000);
    im.crossOrigin = 'anonymous';
    im.onload = () => {
      clearTimeout(timer);
      try {
        if (!im.naturalWidth || !im.naturalHeight) throw new Error('it has no size');
        const cv = document.createElement('canvas'); cv.width = cv.height = 8;
        const c = cv.getContext('2d'); c.drawImage(im, 0, 0, 8, 8); c.getImageData(0, 0, 1, 1); // a picture that would block streaming throws here
        resolve({ w: im.naturalWidth, h: im.naturalHeight });
      } catch (e) { reject(new Error(e.name === 'SecurityError' ? 'it links to things outside the file' : e.message)); }
    };
    im.onerror = () => { clearTimeout(timer); reject(new Error('it is damaged, too large, or not really a picture')); };
    im.src = url;
  });
}
// One place for every library change: whatever goes wrong is shown to the person.
async function ltCall(what, call) {
  let r;
  try { r = await call(); } catch (e) { r = { ok: false, error: e.message, items: null }; }
  if (r.items) setCustomBgs(r.items);
  if (!r.ok) banner(what + ': ' + r.error);
  return r;
}
async function loadLtLibrary() { await ltCall('Could not read the lower-third pictures', () => window.api.ltList()); }
function applyPicture(slot, e, all) {
  const everyFull = LOWER_THIRD_STYLE_SCOPE === 'all' || all;
  const slots = everyFull ? FULL_SLOTS : [slot];
  slots.forEach((s) => {
    const st = looks[s], light = e.tone === 'light';
    plainGeometry(s);
    Object.assign(st, { preset: 'image', bgId: e.id, imageFit: 'stretch', radius: 0, showText: !e.hasText, opacity: 100 });
    Object.assign(st, light ? { nameColor: '#14161a', textColor: '#14161a', titleColor: '#4a5266' } : { nameColor: '#ffffff', textColor: '#ffffff', titleColor: '#d6dbe6' });
    st.boxX = 0; st.boxW = 1920; st.boxH = Math.max(120, Math.min(1080, bandHeight(e))); // never squashed: a tall picture gets a tall area
    if (bandHeight(e) > 460) st.boxBottom = 0;
    if (bandHeight(e) > 1080) st.imageFit = 'fit';
    saveLook(s); resetLookGeometry(s);
  });
  buildLookControls(slot);
}
let ltImporting = false;
async function importPictures(slot) {
  if (ltImporting) return;
  ltImporting = true;
  try {
    const r = await ltCall('Could not import', () => window.api.ltImport());
    if (r.canceled) return;
    const failed = (r.failed || []).map((f) => `${f.name} (${f.reason})`), good = [];
    for (const id of r.added || []) {
      const e = bgEntry(id);
      if (!e) continue;
      try {
        const size = await probePicture(e.src);
        const saved = await ltCall('Could not import ' + e.name, () => window.api.ltSize(id, size.w, size.h));
        if (saved.ok) good.push(id);
      } catch (err) {
        failed.push(`${e.name} (${err.message})`);
        await ltCall('Could not clean up', () => window.api.ltRemove(id));
      }
    }
    if (failed.length) banner('Could not import: ' + failed.join(', '));
    if (good.length) log('Imported ' + good.length + ' lower-third picture(s)');
    buildLookControls(slot);
    if (good.length === 1 && bgEntry(good[0])) openZoneEditor(slot, bgEntry(good[0]));
  } finally { ltImporting = false; }
}
async function removePicture(slot, e) {
  const r = await ltCall('Could not remove the picture', () => window.api.ltRemove(e.id));
  if (r.ok) FULL_SLOTS.forEach((s) => { if (looks[s].bgId === e.id) { plainGeometry(s); setLook(s, looks[s]); saveLook(s); resetLookGeometry(s); } }); // anything using it goes back to its own design
  buildLookControls(slot);
}
// A tall picture uses a taller bar; put the usual size back when it is no longer used.
function plainGeometry(s) { if (looks[s].boxH > 460) { looks[s].boxH = LOOK_DEFAULTS[s].boxH; looks[s].boxBottom = LOOK_DEFAULTS[s].boxBottom; } }

// ----- the text zone editor: draw boxes on a picture to say where the words go. Its outlines exist only here, never on the Output. -----
let zed = null;
const zClamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
function buildZoneEditor() {
  const el = mk('div'); el.id = 'zoneModal'; el.tabIndex = -1; el.hidden = true;
  el.innerHTML = `<div class="zsheet" role="dialog" aria-label="Text zones">
    <h3 id="zTitle">Text zones</h3>
    <p class="small">Drag on the picture to draw a box. Drag a box to move it, or a corner to resize it. The boxes are never shown on the Output.</p>
    <div class="zstage" id="zStage"><canvas id="zCanvas"></canvas><div id="zBoxes"></div></div>
    <div class="row zprops" id="zProps">
      <label>Shows <select id="zRole"><option value="a">Big line</option><option value="b">Small line</option><option value="x">Its own words</option></select></label>
      <input type="text" id="zText" maxlength="300" placeholder="Words for this box">
      <label>Line up <select id="zAlign"><option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option></select></label>
      <label>Colour <input type="color" id="zColor"></label>
      <button type="button" id="zColorAuto">Usual colour</button>
      <button type="button" id="zDelete">Delete box</button>
    </div>
    <div class="row ztry"><input type="text" id="zTryA" value="Your big line goes here" aria-label="Try a big line"><input type="text" id="zTryB" value="A smaller line under it" aria-label="Try a small line"></div>
    <div class="small zerr" id="zErr" role="alert"></div>
    <div class="row"><button type="button" id="zCancel">Cancel</button><button type="button" class="primary" id="zSave">Save zones</button></div>
  </div>`;
  document.body.appendChild(el);
  el.addEventListener('keydown', (e) => { // keys stay in here: the Show page shortcuts must not fire behind the editor
    e.stopPropagation();
    if (e.key === 'Escape') closeZoneEditor();
    else if ((e.key === 'Delete' || e.key === 'Backspace') && !/INPUT|SELECT/.test(e.target.tagName)) { e.preventDefault(); deleteZone(); }
  });
  const stage = $('zStage');
  const at = (ev) => { const r = stage.getBoundingClientRect(); return { x: zClamp((ev.clientX - r.left) / r.width, 0, 1), y: zClamp((ev.clientY - r.top) / r.height, 0, 1) }; };
  stage.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault(); el.focus();
    const p = at(ev), box = ev.target.closest('.zbox'), corner = ev.target.dataset.corner;
    if (box) {
      zed.sel = Number(box.dataset.i);
      const z = zed.zones[zed.sel];
      zed.drag = corner ? { kind: 'size', ax: corner.includes('w') ? z.x + z.w : z.x, ay: corner.includes('n') ? z.y + z.h : z.y } : { kind: 'move', dx: p.x - z.x, dy: p.y - z.y };
    } else {
      if (zed.zones.length >= 12) return;
      const role = !zed.zones.some((z) => z.role === 'a') ? 'a' : !zed.zones.some((z) => z.role === 'b') ? 'b' : 'x';
      zed.zones.push({ x: p.x, y: p.y, w: 0, h: 0, role, align: 'center', color: '', text: '' });
      zed.sel = zed.zones.length - 1;
      zed.drag = { kind: 'size', ax: p.x, ay: p.y, fresh: true };
    }
    stage.setPointerCapture(ev.pointerId);
    paintZoneEditor();
  });
  stage.addEventListener('pointermove', (ev) => {
    const d = zed && zed.drag; if (!d) return;
    const p = at(ev), z = zed.zones[zed.sel];
    if (d.kind === 'move') { z.x = zClamp(p.x - d.dx, 0, 1 - z.w); z.y = zClamp(p.y - d.dy, 0, 1 - z.h); }
    else { z.x = Math.min(p.x, d.ax); z.y = Math.min(p.y, d.ay); z.w = Math.abs(p.x - d.ax); z.h = Math.abs(p.y - d.ay); }
    paintZoneEditor();
  });
  const end = () => {
    if (!zed || !zed.drag) return;
    const z = zed.zones[zed.sel];
    if (zed.drag.fresh && (z.w < 0.02 || z.h < 0.05)) deleteZone(); // a click, not a box
    else { z.w = Math.max(z.w, 0.02); z.h = Math.max(z.h, 0.05); z.x = Math.min(z.x, 1 - z.w); z.y = Math.min(z.y, 1 - z.h); }
    zed.drag = null; paintZoneEditor();
  };
  stage.addEventListener('pointerup', end); stage.addEventListener('pointercancel', end);
  const set = (k, v) => { const z = zed.zones[zed.sel]; if (z) { z[k] = v; paintZoneEditor(); } };
  $('zRole').onchange = () => set('role', $('zRole').value);
  $('zAlign').onchange = () => set('align', $('zAlign').value);
  $('zColor').oninput = () => set('color', $('zColor').value);
  $('zColorAuto').onclick = () => set('color', '');
  $('zText').oninput = () => set('text', $('zText').value);
  $('zDelete').onclick = deleteZone;
  $('zTryA').oninput = $('zTryB').oninput = paintZoneEditor;
  $('zCancel').onclick = closeZoneEditor;
  $('zSave').onclick = async () => {
    const r = await ltCall('Could not save the text zones', () => window.api.ltZones(zed.id, zed.zones));
    if (!r.ok) { $('zErr').textContent = 'Not saved: ' + r.error; return; } // the editor stays open, so nothing is lost
    const slot = zed.slot; closeZoneEditor(); buildLookControls(slot); log('Text zones saved');
  };
}
function deleteZone() { if (!zed || zed.sel < 0) return; zed.zones.splice(zed.sel, 1); zed.sel = -1; zed.drag = null; paintZoneEditor(); }
function paintZoneEditor() {
  if (!zed) return;
  const cv = $('zCanvas'), ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cv.width, cv.height);
  if (zed.img.complete && zed.img.naturalWidth) ctx.drawImage(zed.img, 0, 0, cv.width, cv.height);
  const st = Object.assign({}, looks[zed.slot], { preset: 'image' });
  if (zed.zones.length) drawZones(ctx, { x: 0, y: 0, w: cv.width, h: cv.height }, st, zed.zones.filter((z) => z.w > 0 && z.h > 0), $('zTryA').value, $('zTryB').value, 1);
  const boxes = $('zBoxes'); boxes.innerHTML = '';
  zed.zones.forEach((z, i) => {
    const b = mk('div', 'zbox' + (i === zed.sel ? ' on' : ''), `<span>${i + 1}</span>` + ['nw', 'ne', 'sw', 'se'].map((c) => `<i class="${c}" data-corner="${c}"></i>`).join(''));
    b.dataset.i = i; Object.assign(b.style, { left: z.x * 100 + '%', top: z.y * 100 + '%', width: z.w * 100 + '%', height: z.h * 100 + '%' });
    boxes.appendChild(b);
  });
  const z = zed.zones[zed.sel];
  $('zProps').style.visibility = z ? 'visible' : 'hidden';
  if (z) { $('zRole').value = z.role; $('zAlign').value = z.align; $('zColor').value = z.color || looks[zed.slot].nameColor || '#ffffff'; $('zText').style.visibility = z.role === 'x' ? 'inherit' : 'hidden'; if ($('zText').value !== z.text) $('zText').value = z.text; }
}
function openZoneEditor(slot, e) {
  if (!$('zoneModal')) buildZoneEditor();
  const img = bgImage(e.id);
  zed = { slot, id: e.id, img, zones: JSON.parse(JSON.stringify(e.zones || [])), sel: -1, drag: null };
  const cv = $('zCanvas'); cv.width = 1920; cv.height = Math.max(1, bandHeight(e));
  $('zStage').style.maxWidth = `calc(46vh * ${cv.width / cv.height})`;
  $('zTitle').textContent = 'Text zones: ' + e.name; $('zErr').textContent = '';
  $('zoneModal').hidden = false; $('zoneModal').focus();
  if (!img.complete) img.addEventListener('load', paintZoneEditor, { once: true });
  img.addEventListener('error', () => { if ($('zErr')) $('zErr').textContent = 'This picture could not be loaded.'; }, { once: true });
  paintZoneEditor();
}
function closeZoneEditor() { zed = null; $('zoneModal').hidden = true; }
function galleryEl(slot) {
  const wrap = mk('div'), isName = slot === 'name';
  let all = false;
  if (!isName && LOWER_THIRD_STYLE_SCOPE !== 'all') {
    const l = mk('label', 'check'), cb = mk('input'); cb.type = 'checkbox';
    l.appendChild(cb); l.appendChild(document.createTextNode(' Use the design I click for ALL full lower thirds (each one keeps its own animation)'));
    cb.onchange = () => { all = cb.checked; }; wrap.appendChild(l);
  } else if (!isName) wrap.appendChild(mk('div', 'small', 'Choosing a design here restyles every full lower third. Each one keeps its own animation.'));
  const designs = isName ? DESIGNS_NAME : DESIGNS_FULL, st = looks[slot];
  const groups = [...new Set(designs.map((d) => d.group))];
  const tile = (name, on, paint, onclick) => {
    const b = mk('button', 'gitem' + (on ? ' on' : '')), cv = mk('canvas'); cv.width = 240; cv.height = slot === 'name' ? 135 : 76;
    b.appendChild(cv); b.appendChild(mk('span', '', esc(name))); b.onclick = onclick; paint(cv); return b;
  };
  groups.forEach((gname) => {
    wrap.appendChild(mk('div', 'ilabel gl', gname));
    const g = mk('div', 'gallery');
    designs.filter((d) => d.group === gname).forEach((d) => {
      const on = st.preset === d.s.preset && st.bg === d.s.bg && st.accent === d.s.accent;
      g.appendChild(tile(d.name, on, (cv) => drawDesignThumb(cv, slot, d.s), () => applyDesign(slot, d, all)));
    });
    wrap.appendChild(g);
  });
  if (!isName) {
    wrap.appendChild(mk('div', 'ilabel gl', 'Pictures'));
    const g = mk('div', 'gallery');
    bgLib.forEach((e) => {
      const on = st.preset === 'image' && st.bgId === e.id;
      const b = tile(e.name, on, (cv) => {
        const draw = () => {
          const ctx = cv.getContext('2d'), gr = ctx.createLinearGradient(0, 0, 0, cv.height);
          gr.addColorStop(0, '#6a8199'); gr.addColorStop(1, '#2a3541'); ctx.fillStyle = gr; ctx.fillRect(0, 0, cv.width, cv.height);
          const im = bgImage(e.id), k = cv.width / 1920;
          if (im && im.complete && im.naturalWidth) { const sh = Math.min(bandHeight(e) * k, cv.height), sw = sh * e.w / e.h; ctx.drawImage(im, (cv.width - sw) / 2, cv.height - sh, sw, sh); }
        };
        draw();
        const im = bgImage(e.id); if (im && !im.complete) im.addEventListener('load', draw, { once: true });
      }, () => applyPicture(slot, e, all));
      if (e.custom) {
        const x = mk('span', 'gx', 'Remove'); x.title = 'Remove this picture from the library';
        x.onclick = (ev) => { ev.stopPropagation(); if (x.dataset.sure) { removePicture(slot, e); return; } x.dataset.sure = '1'; x.textContent = 'Click again to remove'; setTimeout(() => { x.dataset.sure = ''; x.textContent = 'Remove'; }, 3000); };
        b.appendChild(x);
        const tz = mk('span', 'gx gz', e.zones && e.zones.length ? `Text zones (${e.zones.length})` : 'Add text zones');
        tz.onclick = (ev) => { ev.stopPropagation(); openZoneEditor(slot, e); };
        b.appendChild(tz);
      }
      g.appendChild(b);
    });
    wrap.appendChild(g);
    const row = mk('div', 'row');
    const imp = mk('button', 'primary', 'Import picture...'); imp.onclick = () => importPictures(slot);
    const opn = mk('button', '', 'Open pictures folder'); opn.onclick = () => window.api.ltOpen();
    row.appendChild(imp); row.appendChild(opn); wrap.appendChild(row);
    wrap.appendChild(mk('div', 'small', 'Imported pictures are kept by the app (not in your media folder) and are there every time you open it. PNG, JPG, WebP, GIF (first picture only), BMP and SVG work. Best size: 1920 wide, 200 to 460 tall.'));
  }
  return wrap;
}
function shapeEl(slot) {
  const isName = slot === 'name';
  const opts = (isName ? NAME_PRESETS : PRESETS).map((p) => [p.id, p.name]);
  const wrap = mk('div', 'ctl'); wrap.appendChild(mk('label', '', isName ? 'Plate layout' : 'Shape of the bar'));
  if (looks[slot].preset === 'image') opts.unshift(['image', 'Picture']);
  const sel = mk('select'); opts.forEach(([v, n]) => sel.add(new Option(n, v))); sel.value = looks[slot].preset;
  sel.onchange = () => {
    const st = looks[slot]; // the look as it is now, not as it was when this control was built
    if (st.preset === 'image' && sel.value !== 'image') { plainGeometry(slot); st.bgId = null; st.showText = true; st.opacity = LOOK_DEFAULTS[slot].opacity; }
    st.preset = sel.value; const p = PRESETS.find((x) => x.id === sel.value); st.radius = p ? p.radius : 0;
    if (isName && SHAPE_ANIM[sel.value]) st.anim = SHAPE_ANIM[sel.value]; // each shape arrives its own way (change it below if you like)
    saveLook(slot); buildLookControls(slot);
  };
  wrap.appendChild(sel);
  wrap.appendChild(mk('div', 'small', isName ? 'Pick a ready-made design above, or change the layout here and then the colours.' : 'Mix your own: pick any shape, then change the colours below.'));
  return wrap;
}
function buildLookControls(slot) {
  const root = rootFor(slot);
  if (!root) return;
  root.innerHTML = '';
  LOOK_SPEC[specKey(slot)].forEach((sec) => {
    const card = mk('div', 'card'); card.appendChild(mk('h3', '', sec.title));
    if (sec.gallery) card.appendChild(galleryEl(slot));
    else if (sec.shape) card.appendChild(shapeEl(slot));
    else {
      const grid = mk('div', 'ctlgrid');
      sec.items.forEach((it) => grid.appendChild(ctlEl(slot, it)));
      card.appendChild(grid);
      if (sec.apply) {
        const row = mk('div', 'row');
        const a = mk('button', 'primary', 'Apply to what is in Preview'); a.onclick = () => resetLookGeometry(slot);
        row.appendChild(a); card.appendChild(row);
      }
      if (sec.note) card.appendChild(mk('div', 'small', sec.note));
    }
    root.appendChild(card);
  });
}
function drawLookSample(page, now) {
  const cv = $(SAMPLE_CANVAS[page]), ctx = cv.getContext('2d');
  const slot = page === 'card' ? qcKind : page, st = looks[slot];
  const g = ctx.createLinearGradient(0, 0, 0, cv.height);
  g.addColorStop(0, '#6a8199'); g.addColorStop(1, '#2a3541'); ctx.fillStyle = g; ctx.fillRect(0, 0, cv.width, cv.height);
  const b = lookBox(slot);
  let it;
  if (slot === 'verse') it = Object.assign({ id: -1, type: 'verse', ref: 'John 3:16 (KJV)', text: 'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.' }, b);
  else if (slot === 'name') it = Object.assign({ id: -2, type: 'name', name: 'Pastor John Smith', title: 'Senior Pastor' }, b, { w: slideWidth('Pastor John Smith', 'Senior Pastor') });
  else it = Object.assign({ id: -3, type: 'card' }, b, cardFields(qcKind, true));
  appearAt[it.id] = lookReplay[page]; // so the sample replays the staggered entrance
  // Replay shows the way in, a short hold, then the way out, and then the finished look stays up while you adjust it.
  const dur = st.anim === 'none' ? 1 : st.animMs, t = now - lookReplay[page], hold = 1800;
  let p = 1, dir = 'in', draw = true;
  if (t < dur) p = t / dur;
  else if (t >= dur + hold && t < dur * 2 + hold) { p = (t - dur - hold) / dur; dir = 'out'; }
  ctx.save(); ctx.scale(cv.width / W, cv.height / H);
  if (draw) drawItem(ctx, it, p, 0, { p, dir });
  ctx.restore();
}
$('lsSampleReplay').onclick = () => { lookReplay.name = performance.now(); };
$('lsSampleReset').onclick = () => { setLook('name', {}); saveLook('name'); buildLookControls('name'); };
$('btnLowerLook').onclick = () => { openSettings('cards'); };

// ---------- Quick cards and the QR code ----------
const CARD_DEFAULTS = {
  welcomeA: 'Welcome', welcomeB: 'Thanks for joining us',
  thanksA: 'Thank you for joining us', thanksB: 'See you next week',
  soonLabel: 'Service starts in', soonMinutes: 5, serviceTime: '',
  followTitle: 'Follow us', yt: '', fb: '', ig: '',
  giveA: 'Give', giveB: 'Scan to give', giveUrl: '',
};
let cardCfg = Object.assign({}, CARD_DEFAULTS, readStore('cards', {}));
const saveCards = () => { try { localStorage.setItem('cards', JSON.stringify(cardCfg)); } catch (e) { /* ignore */ } };
function cardFields(kind, forSample) {
  const c = cardCfg, demo = (v, d) => (v || (forSample ? d : ''));
  switch (kind) {
    case 'welcome': return { slot: 'welcome', kind: 'message', a: c.welcomeA, b: c.welcomeB };
    case 'thanks': return { slot: 'thanks', kind: 'message', a: c.thanksA, b: c.thanksB };
    case 'countdown': return { slot: 'countdown', kind: 'countdown', mode: 'minutes', a: c.soonLabel, minutes: Number($('cardMinutes').value) || c.soonMinutes };
    case 'service': return { slot: 'countdown', kind: 'countdown', mode: 'service', a: c.soonLabel };
    case 'follow': return { slot: 'follow', kind: 'follow', a: c.followTitle, items: [{ icon: 'youtube', text: demo(c.yt, '@yourchurch') }, { icon: 'facebook', text: demo(c.fb, '/yourchurch') }, { icon: 'instagram', text: demo(c.ig, '@yourchurch') }] };
    case 'verse': return { slot: 'verse' };
    case 'give': return { slot: 'give', kind: 'give', a: c.giveA, b: c.giveB, url: demo(c.giveUrl.trim(), 'https://example.com/give') };
    default: return { slot: 'message', kind: 'message', a: forSample ? 'Your message here' : '', b: forSample ? 'A smaller line under it' : '' };
  }
}
// One tap, or Preview then SEND: the tick box decides. Only one lower third is ever on screen.
function afterAdd(it) { if ($('cardDirect').checked) sendItemNow(it); }
function pushCard(fields) { afterAdd(addCard(fields)); }
function pushName(name, title) { afterAdd(addName(name, title)); }
// The service start time (set once in Settings) so "Until service starts" is one tap.
function serviceEndAt() {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(cardCfg.serviceTime || '').trim());
  if (!m) return null;
  const d = new Date(); d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (d.getTime() < Date.now() - 30 * 60 * 1000) d.setDate(d.getDate() + 1); // long past: it means the next one
  return d.getTime();
}
getServiceEnd = serviceEndAt;
// The Until-service and Give buttons only show when Settings has what they need (a start time, a QR link).
function updateServiceLabel() { $('serviceTimeLabel').textContent = cardCfg.serviceTime ? 'Counts down to ' + cardCfg.serviceTime : ''; updateQuickButtons(); }
function updateQuickButtons() {
  $('qcService').hidden = !String(cardCfg.serviceTime || '').trim();
  $('qcGive').hidden = !String(cardCfg.giveUrl || '').trim();
}
document.querySelectorAll('.qcard').forEach((b) => {
  b.onclick = (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (b.dataset.card === 'service' && !cardCfg.serviceTime) { qcKind = 'countdown'; openSettings('cards'); buildCardsPage(); banner('Set the time the service starts, then come back and press this again.'); return; }
    pushCard(cardFields(b.dataset.card));
  };
});
updateServiceLabel();
$('btnMsgAdd').onclick = () => {
  const a = $('msgA').value.trim();
  if (!a) { $('msgA').focus(); return; }
  const b = $('msgB').value.trim();
  if ($('msgType').value === 'slide') pushName(a, b); else pushCard({ slot: 'message', kind: 'message', a, b });
};
$('cardMinutes').value = cardCfg.soonMinutes;
$('cardMinutes').onchange = () => { cardCfg.soonMinutes = Number($('cardMinutes').value) || 5; saveCards(); };
// QR code: the words and the link are set in Settings > QR code. The Give (QR) button on the Lower Thirds tab shows once a link is set.
function loadQrFields() { $('qrLabel').value = cardCfg.giveA || ''; $('qrSmall').value = cardCfg.giveB || ''; $('qrUrl').value = cardCfg.giveUrl || ''; }
[['qrLabel', 'giveA'], ['qrSmall', 'giveB'], ['qrUrl', 'giveUrl']].forEach(([id, key]) => {
  $(id).addEventListener('input', () => { cardCfg[key] = $(id).value; saveCards(); updateQuickButtons(); lookReplay.card = performance.now() - 5000; });
});
$('btnQrLook').onclick = () => { qcKind = 'give'; lookReplay.card = performance.now(); openSettings('cards'); buildCardsPage(); };
loadQrFields(); updateQuickButtons();
const CARD_KINDS = [['verse', 'Bible verse'], ['welcome', 'Welcome'], ['thanks', 'Thank you'], ['countdown', 'Service starting'], ['follow', 'Follow us'], ['give', 'Give (QR)'], ['message', 'Your own message']];
const CARD_TEXT = {
  verse: [],
  welcome: [['welcomeA', 'Big line'], ['welcomeB', 'Small line']],
  thanks: [['thanksA', 'Big line'], ['thanksB', 'Small line']],
  countdown: [['soonLabel', 'Words above the countdown'], ['serviceTime', 'Time the service starts (leave empty to hide the Until service starts button)', 'time']],
  follow: [['followTitle', 'Title'], ['yt', 'YouTube name (leave empty to skip)'], ['fb', 'Facebook name'], ['ig', 'Instagram name']],
  give: [],
  message: [],
};
function buildCardsPage() {
  const root = $('qcSampleControls');
  root.innerHTML = '';
  const textCard = mk('div', 'card'); textCard.appendChild(mk('h3', '', 'Words for: ' + SLOT_NAMES[qcKind]));
  if (qcKind === 'give') {
    textCard.appendChild(mk('div', 'small', 'The words and the link for the QR code are set in Settings > QR code. Here you choose how the card looks and moves.'));
    const row = mk('div', 'row'), go = mk('button', '', 'Open the QR code settings...'); go.onclick = () => openSettings('qr'); row.appendChild(go); textCard.appendChild(row);
  } else if (!CARD_TEXT[qcKind].length) textCard.appendChild(mk('div', 'small', qcKind === 'verse' ? 'The words come from the Bible tab. Here you choose how the verse looks.' : 'You type this one on the Lower Thirds tab each time you use it.'));
  CARD_TEXT[qcKind].forEach(([key, label, kind]) => {
    const w = mk('div', 'ctl'); w.appendChild(mk('label', '', label));
    const inp = mk('input'); inp.type = kind || 'text'; inp.value = cardCfg[key] || '';
    inp.oninput = () => { cardCfg[key] = inp.value; if (key === 'serviceTime') updateServiceLabel(); saveCards(); lookReplay.card = performance.now() - 5000; };
    w.appendChild(inp); textCard.appendChild(w);
  });
  root.appendChild(textCard);
  const lk = mk('div', 'lookctl'); lk.id = 'qcLook'; root.appendChild(lk);
  buildLookControls(qcKind);
  const kinds = $('qcKinds'); kinds.innerHTML = '';
  CARD_KINDS.forEach(([id, n]) => {
    const b = mk('button', 'small' + (qcKind === id ? ' primary' : ''), n); b.onclick = () => { qcKind = id; lookReplay.card = performance.now(); buildCardsPage(); }; kinds.appendChild(b);
  });
  const rp = mk('button', 'small', 'Replay animation'); rp.onclick = () => { lookReplay.card = performance.now(); }; kinds.appendChild(rp);
  const rs = mk('button', 'small', 'Reset this look'); rs.onclick = () => { setLook(qcKind, {}); saveLook(qcKind); buildCardsPage(); }; kinds.appendChild(rs);
}
const buildCardControls = buildCardsPage;

// Take a lower third off by itself after a while, if Settings says so.
const hideTimers = {};
function checkAutoHide() {
  live.items.forEach((it) => {
    if (!(it.type === 'name' || (it.type === 'card' && it.kind !== 'countdown')) || lookOfItem(it).autoHide <= 0 || hideTimers[it.id]) return;
    hideTimers[it.id] = setTimeout(() => { delete hideTimers[it.id]; if (live.items.some((i) => i.id === it.id)) removeLiveItem(it.id); }, lookOfItem(it).autoHide * 1000);
  });
}

// When a Countdown or Until-service-starts card reaches zero, clear everything and leave only the camera. No operator action.
function checkCountdownZero() {
  const cd = live.items.find((it) => it.type === 'card' && it.kind === 'countdown');
  if (!cd || !countdownText(cd).over) return;
  endTech(false); stopOnClear(); clearAll(); log('Countdown reached zero: camera only');
}
setInterval(checkCountdownZero, 500);

// ---------- sound when a video plays on the stream ----------
function applyAudioMode() {
  try {
    if (!mx) return;
    const onStream = !!(liveBase() && liveBase().type === 'media'), mode = $('vidAudio').value;
    mx.cam.gain.value = onStream && mode === 'video' ? 0 : 1;      // the video replaces the microphone
    mx.vidStream.gain.value = onStream && mode !== 'device' ? 1 : 0; // or the microphone stays and the video is not sent
    mx.vidTv.gain.value = openScreens().some((s) => s.sent === 'media') ? 1 : 0; // screens showing the video hear it (each screen can turn its sound off)
  } catch (e) { /* not ready yet */ }
}
$('vidAudio').addEventListener('change', () => { camDraft.vidAudio = $('vidAudio').value; applyAudioMode(); updateSaveBar(); });

// ---------- media engine: shelf, Play (Stream / TV / Both), queue, end-of-video ----------
function mkPlayer() {
  const el = document.createElement('video');
  el.playsInline = true; el.preload = 'auto'; el.crossOrigin = 'anonymous'; // files from the media folder need this so the Output stays clean
  const p = { el, clip: null, node: null };
  el.addEventListener('ended', () => { if (p === curPlayer()) onClipEnded(); });
  ['play', 'pause', 'timeupdate', 'loadedmetadata'].forEach((ev) => el.addEventListener(ev, () => { if (p === curPlayer()) updateMediaUI(); }));
  el.addEventListener('error', () => { if (p.clip) banner('That video could not be opened. MP4 (H.264) files work best.'); });
  return p;
}
const players = [mkPlayer(), mkPlayer()]; // the second one preloads the next video in the queue so there is no gap
let curP = 0;
const curPlayer = () => players[curP];
const clips = [];
let mediaState = { dir: '', exists: false, count: 0, folders: [] };
let mediaPath = ''; // the folder the shelf is showing: '' is the main media folder, otherwise 'Sunday school' or 'Easter/Kids'
let dragClipId = null; // the tile being dragged onto a folder
const dirOf = (rel) => { const i = String(rel).lastIndexOf('/'); return i < 0 ? '' : rel.slice(0, i); };
let clipSeq = 1, qSeq = 1, qi = -1, selClipId = null;
const queue = [];
const pb = { clip: null, target: saved.target || 'stream', started: false }; // started: a video was started with Play and has not been stopped or finished
const clipById = (id) => clips.find((c) => c.id === id) || null;
const liveBase = () => live.items.find((i) => isBase(i.type)) || null;
// ----- the playback service (playback.js): the one place that knows what video is playing and that controls it. The Stop / progress bar in the middle
// column draws from it, and the remote bridge (OPS "video.*" below) uses the same thing. -----
const playback = createPlaybackService({
  read() {
    try {
      const p = curPlayer(), c = p.clip ? clipById(p.clip) : null;
      if (!c || c.kind !== 'video') return { target: pb.target, loop: $('cLoop').checked, queueIndex: qi, queueLength: queue.length };
      const b = liveBase(), el = p.el;
      return {
        clipId: c.id, name: c.name, started: pb.started, paused: el.paused, ended: el.ended, position: el.currentTime || 0, duration: el.duration || c.dur || 0,
        loop: !!el.loop, target: pb.target, onStream: !!(b && b.type === 'media' && b.clipId === c.id),
        screens: openScreens().filter((s) => s.sent === 'media' && !s.img).map(screenName), queueIndex: qi, queueLength: queue.length,
      };
    } catch (e) { return {}; } // start-up: not everything exists yet
  },
  play: (id, target) => playTarget(target || pb.target, id),
  pause: () => { try { curPlayer().el.pause(); } catch (e) { /* ignore */ } },
  resume: () => { const p = curPlayer(); p.el.play().catch((e) => banner('Could not play this file: ' + e.message)); },
  stop: () => stopPlayback(),
  seek: (sec) => { try { curPlayer().el.currentTime = sec; } catch (e) { /* ignore */ } },
  setLoop: (on) => { $('cLoop').checked = !!on; applyLoop(); },
  next: () => skipQueue(),
});
const isPlayingNow = () => { const p = curPlayer(); return !!pb.clip && p.clip === pb.clip && !p.el.paused && !p.el.ended; };

// Draws a clip fitted inside a box: the live frame if it is the loaded video, otherwise its still picture.
// seal: the box is rounded to whole pixels, so its shape can be a hair off the picture's. Cover the box then, instead of leaving a hairline.
function drawClipFrame(ctx, clipId, x, y, w, h, seal) {
  const c = clipById(clipId);
  if (!c) return;
  const p = curPlayer();
  let el = null, sw = 0, sh = 0;
  if (c.kind === 'video' && p.clip === clipId && p.el.readyState >= 2 && p.el.videoWidth) { el = p.el; sw = el.videoWidth; sh = el.videoHeight; }
  else if (c.thumb && c.thumb.naturalWidth) { el = c.thumb; sw = el.naturalWidth; sh = el.naturalHeight; }
  if (!el) return;
  let k = Math.min(w / sw, h / sh);
  const cover = Math.max(w / sw, h / sh);
  if (seal && sw * cover - w <= 2 && sh * cover - h <= 2) k = cover; // only for rounding leftovers, never for a really different shape
  ctx.drawImage(el, x + (w - sw * k) / 2, y + (h - sh * k) / 2, sw * k, sh * k);
}
drawMediaItem = (ctx, it) => drawClipFrame(ctx, it.clipId, it.x, it.y, it.w, it.h, it.type === 'photo');

function loadClip(id) {
  const cur = curPlayer();
  if (cur.clip === id) { pb.clip = id; applyLoop(); return cur; }
  try { cur.el.pause(); } catch (e) { /* ignore */ }
  pb.started = false; // a different video is being loaded: nothing started yet
  if (players[1 - curP].clip === id) curP = 1 - curP; // it was already preloaded
  else setPlayerClip(cur, id);
  pb.clip = id; applyLoop();
  return curPlayer();
}
function setPlayerClip(p, id) {
  const c = clipById(id);
  p.clip = id;
  if (c && c.kind === 'video') p.el.src = c.url; else p.el.removeAttribute('src');
  p.el.load();
}
function applyLoop() { players.forEach((p, i) => { p.el.loop = i === curP && $('cLoop').checked; }); }
$('cLoop').addEventListener('change', applyLoop);
function preloadNext() {
  if (qi < 0 || qi + 1 >= queue.length) return;
  const id = queue[qi + 1].clipId, o = players[1 - curP], c = clipById(id);
  if (c && c.kind === 'video' && o.clip !== id) setPlayerClip(o, id);
}

// Play: puts the video where the chosen target is and starts it, all in one press. Nothing plays until this is pressed.
async function playTarget(target, clipId, fromQueue) {
  const c = clipById(clipId || selClipId);
  if (!c || c.kind !== 'video') { showModal('Pick a video', '<p>Pick a video from the shelf first (Videos &amp; Photos tab).</p>', [{ label: 'OK', cls: 'primary' }]); return; }
  const toTv = target === 'tv' || target === 'both', toStream = target === 'stream' || target === 'both';
  const sc = activeScreen();
  if (toTv && !sc) { screenNotOpen(sc); return; }
  if (toTv && !sc.open) { selClipId = c.id; sc.armed = 'media'; if (!(await ensureScreenOpen(sc))) return; } // the screen opens by itself
  const m = ensureMixer();
  try { await m.ctx.resume(); } catch (e) { /* the browser wakes it on its own */ }
  pb.target = target; applyTargetSeg(); saveSettings();
  if (!fromQueue) qi = -1;
  if (selClipId !== c.id) { selClipId = c.id; renderClips(); }
  const p = loadClip(c.id);
  if (toStream) {
    endTech(false);
    const b = liveBase();
    if (!(b && b.type === 'media' && b.clipId === c.id)) setLiveBase('media', { clipId: c.id }, true, true); // the video goes to the Output only, never to Preview, and gets the whole screen
  }
  if (toTv) {
    if (!(sc.sent === 'media' && !sc.img)) sc.before = { src: sc.sent, img: sc.img }; // remember what was up (a photo, the Output...) so the end of the video can put it back
    sc.armed = 'media'; sendScreen(sc);
  }
  pb.started = true;
  { try { await p.el.play(); } catch (e) { banner('Could not play this file: ' + e.message); pb.started = false; } }
  preloadNext();
  applyAudioMode();
  renderQueue(); updateMediaUI(); updateDispUI();
  log(`PLAY ${c.name} -> ${target}`);
}
function applyEnd(which) { // what happens when a video is over (or stopped)
  if (which.stream) {
    const b = liveBase();
    if (b && b.type === 'media' && $('endStream').value === 'camera') setLiveBase(plainBaseType(), null, true, true); // the plain picture again (camera or screen)
  }
  if (which.tv) {
    const mode = $('endTv').value;
    openScreens().filter((s) => s.sent === 'media' && !s.img).forEach((s) => { // only screens that are showing the video, not a photo
      if (mode === 'black') { s.armed = 'black'; sendScreen(s); }
      else if (mode === 'back') restoreScreen(s);
    });
  }
}
// Puts back what was on the screen before the video started (a photo, the Output, a test pattern...). If there was nothing, black.
function restoreScreen(s) {
  const b = s.before; s.before = null;
  if (b && b.src === 'media' && b.img && clipById(b.img)) { // a photo: it is shown again straight away
    s.img = b.img; s.armed = 'media'; s.sent = 'media';
    pushScreen(s); if (!s.link.pc) startLink(s);
    applyAudioMode(); updatePills(); renderScreens(); updateDispUI(); updateMediaUI();
    log(`External display ${screenName(s)}: back to the photo`);
    return;
  }
  s.armed = b && ['live', 'preview', 'pattern', 'web'].includes(b.src) ? b.src : 'black'; // (a web page that was up goes back up too; if it has been closed since, applyScreen falls back to black)
  applyScreen(s, false);
}
function onClipEnded() {
  if ($('qAuto').checked && qi >= 0 && qi + 1 < queue.length) { qi++; playTarget(pb.target, queue[qi].clipId, true); return; }
  qi = -1; renderQueue(); pb.started = false;
  applyEnd({ stream: true, tv: true });
  updateMediaUI();
}
function stopPlayback() {
  const p = curPlayer();
  try { p.el.pause(); p.el.currentTime = 0; } catch (e) { /* ignore */ }
  qi = -1; renderQueue(); pb.started = false;
  applyEnd({ stream: true, tv: true });
  updateMediaUI();
}
function stopOnClear() { // CLEAR ALL also stops a video that is on the Output
  const b = liveBase();
  if (!b || b.type !== 'media') return;
  try { curPlayer().el.pause(); } catch (e) { /* ignore */ }
  qi = -1; renderQueue(); pb.started = false;
  applyEnd({ stream: false, tv: true });
  updateMediaUI();
}
function skipQueue() {
  if (qi >= 0 && qi + 1 < queue.length) { qi++; playTarget(pb.target, queue[qi].clipId, true); }
  else stopPlayback();
}

// ----- shelf -----
function makeThumb(c) {
  return new Promise((res) => {
    if (c.kind === 'image') { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => { c.thumb = im; res(); }; im.onerror = () => { c.bad = true; res(); }; im.src = c.url; return; }
    const v = document.createElement('video');
    v.muted = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
    v.onloadedmetadata = () => { c.dur = v.duration; v.currentTime = Math.min(0.1, (v.duration || 1) / 2); };
    v.onseeked = () => {
      const cv = document.createElement('canvas'); cv.width = 640; cv.height = 360;
      const x = cv.getContext('2d'); x.fillStyle = '#000'; x.fillRect(0, 0, 640, 360);
      const k = Math.min(640 / v.videoWidth, 360 / v.videoHeight);
      x.drawImage(v, (640 - v.videoWidth * k) / 2, (360 - v.videoHeight * k) / 2, v.videoWidth * k, v.videoHeight * k);
      const im = new Image(); im.onload = () => { c.thumb = im; res(); }; im.src = cv.toDataURL('image/jpeg', 0.85);
      v.removeAttribute('src'); v.load();
    };
    v.onerror = () => { c.bad = true; res(); };
    v.src = c.url;
  });
}
function addClipFile(f, pickMe, ext) {
  const c = { id: clipSeq++, name: f.name.replace(/\.[^.]+$/, ''), kind: f.type.startsWith('video/') ? 'video' : 'image', url: URL.createObjectURL(f), dur: 0, thumb: null, ready: false, bad: false };
  clips.push(c);
  renderClips();
  makeThumb(c).then(() => { c.ready = true; renderClips(); if (pickMe && !c.bad) { if (ext) pickClipForScreen(c.id); else selectClip(c.id); } });
}
// Videos and photos added by hand go on the shelf too (they stay until the app closes).
function addFiles(list, ext) {
  const files = [...list].filter((f) => f.type.startsWith('video/') || f.type.startsWith('image/'));
  files.forEach((f, i) => addClipFile(f, i === 0, ext));
}
function selectClip(id) { // picking a file only selects it. A photo goes up on Preview when it is double-clicked or Add to Preview is pressed (putPhotoUp).
  selClipId = id;
  renderClips(); updateMediaUI(); try { updateDispUI(); } catch (e) { /* screens are not set up yet */ }
}
function putPhotoUp(id) { // a photo goes on Preview as an overlay; more than one can be there at the same time
  const c = clipById(id);
  if (!c || c.kind !== 'image' || !c.thumb || !c.ready || c.bad) return;
  addPhoto(c.id, c.thumb.naturalWidth, c.thumb.naturalHeight);
}
function stepClip(d) {
  const ready = clips.filter((c) => c.ready && !c.bad);
  if (!ready.length) return;
  const i = ready.findIndex((c) => c.id === selClipId);
  selectClip(ready[Math.max(0, Math.min(ready.length - 1, i < 0 ? 0 : i + d))].id);
}
const clipInUse = (id) => pb.clip === id || live.items.some((i) => i.clipId === id);
function dropClip(id) {
  const c = clipById(id);
  if (!c) return;
  if (!c.fromFolder) URL.revokeObjectURL(c.url);
  clips.splice(clips.indexOf(c), 1);
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].clipId === id) queue.splice(i, 1);
  players.forEach((p) => { if (p.clip === id) p.clip = null; });
  if (preview.items.some((i) => i.clipId === id)) { preview.items = preview.items.filter((i) => i.clipId !== id); preview.sel = null; commit(); }
  if (selClipId === id) selClipId = null;
}
async function removeClip(id) {
  const c = clipById(id);
  if (!c) return;
  if (clipInUse(id)) { showModal('That one is in use', '<p>Stop it and press CLEAR ALL first, then remove it.</p>', [{ label: 'OK', cls: 'primary' }]); return; }
  const rel = c.fromFolder ? c.rel : null, name = c.name;
  dropClip(id);
  renderClips(); renderQueue(); updateMediaUI();
  if (rel == null) return;                            // added just for now: there is no copy on disk to delete
  const r = await window.api.mediaDelete(rel);        // a saved copy in the media folder: it goes to the Recycle Bin
  if (!r || !r.ok) {
    showModal('Could not remove it', `<p>${esc((r && r.error) || 'Something went wrong.')}</p><p>It is still in the media folder.</p>`, [{ label: 'OK', cls: 'primary' }]);
    try { syncFolder(await window.api.mediaScan()); } catch (e) { /* the next scan brings it back */ }
    return;
  }
  syncFolder(r.scan);
  log(`Media: removed "${name}" from the media folder (Recycle Bin)`);
}
function clipTile(c, ext) { // ext = the smaller pick-list on the External page (no queue or remove buttons there)
  const t = document.createElement('div');
  t.className = 'clip' + (c.id === selClipId ? ' sel' : '');
  t.dataset.id = c.id;
  t.dataset.kind = c.kind; // the coloured bar along the top: photo = blue, video = red (it replaces the old VIDEO / PHOTO text tags)
  const pic = `<div class="cpic">${c.thumb ? `<img src="${c.thumb.src}" alt="">` : '<div class="ph">Loading...</div>'}</div>`;
  t.innerHTML = `${pic}<div class="cname" title="${esc(c.name)}">${esc(c.name)}</div>${c.bad ? '<div class="cmeta bad">Could not open</div>' : ''}${!ext && c.kind === 'video' ? '<button class="cq">+ Queue</button>' : ''}${!ext ? `<i title="${c.fromFolder ? 'Delete this file from the media folder (it goes to the Recycle Bin)' : 'Remove from the shelf'}">x</i>` : ''}<span class="onscr">On screen</span>`;
  if (!ext && c.fromFolder) { // drag it onto a folder to file it there
    t.draggable = true;
    t.ondragstart = (e) => { dragClipId = c.id; t.classList.add('dragging'); try { e.dataTransfer.setData('text/plain', c.name); e.dataTransfer.effectAllowed = 'move'; } catch (x) { /* ignore */ } };
    t.ondragend = () => { dragClipId = null; t.classList.remove('dragging'); document.querySelectorAll('.clip.folder.drop').forEach((f) => f.classList.remove('drop')); };
  }
  t.onclick = (e) => {
    if (!ext && e.target.tagName === 'I') { // a saved copy asks twice (press again within 3 seconds); a just-for-now file goes at once
      const x = e.target;
      if (!c.fromFolder || x.dataset.sure) { removeClip(c.id); return; }
      x.dataset.sure = '1'; x.classList.add('sure'); x.textContent = 'Delete?';
      setTimeout(() => { if (x.isConnected) { x.dataset.sure = ''; x.classList.remove('sure'); x.textContent = 'x'; } }, 3000);
      return;
    }
    if (!ext && e.target.classList.contains('cq')) { addToQueue(c.id); return; }
    if (c.ready && !c.bad) { if (ext) pickClipForScreen(c.id); else selectClip(c.id); }
  };
  if (!ext && c.kind === 'image') t.ondblclick = (e) => { if (e.target.tagName === 'I' || e.target.classList.contains('cq')) return; selectClip(c.id); putPhotoUp(c.id); }; // double-click: up on Preview
  return t;
}
const FOLDER_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h4.1c.5 0 1 .2 1.3.6L12.3 6H18.5A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/></svg>';
const BACK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 6l-6 6 6 6"/></svg>';
const folderPath = (rel) => rel.split('/').join(' / ');
function folderTile(f, ext, up) { // a folder on the shelf (or, with up, the Back tile). Drop a photo or video on it to move it in (or out, for Back).
  const t = document.createElement('div');
  t.className = 'clip folder' + (up ? ' up' : '');
  t.dataset.folder = up ? '..' : f.rel;
  const label = up ? 'Back' : f.name;
  t.innerHTML = `<div class="fpic">${up ? BACK_ICON : FOLDER_ICON}</div><div class="cname" title="${esc(up ? 'Back to ' + (dirOf(mediaPath) || 'the main folder') : f.rel)}">${esc(label)}</div>`;
  t.onclick = () => openMediaFolder(up ? dirOf(mediaPath) : f.rel);
  if (!ext) {
    const target = up ? dirOf(mediaPath) : f.rel;
    t.ondragover = (e) => { if (dragClipId == null) return; e.preventDefault(); t.classList.add('drop'); try { e.dataTransfer.dropEffect = 'move'; } catch (x) { /* ignore */ } };
    t.ondragleave = () => t.classList.remove('drop');
    t.ondrop = (e) => { e.preventDefault(); t.classList.remove('drop'); dropOnFolder(target); };
  }
  return t;
}
function renderClips(resetScroll) {
  const empty = '<div class="msg" style="grid-column:1/-1">Choose a media folder in Settings and its photos and videos appear here by themselves. Or press Add files for one-off files (they stay until the app closes).</div>';
  const subs = mediaState.exists ? mediaState.folders.filter((f) => f.parent === mediaPath) : [];
  const here = clips.filter((c) => (c.fromFolder ? dirOf(c.rel) === mediaPath : mediaPath === '')); // files added by hand (just for now) show in the main folder
  [['clipList', false], ['tvClipList', true]].forEach(([id, ext]) => {
    const box = $(id);
    if (!box) return;
    const keep = resetScroll ? 0 : box.scrollTop;
    box.innerHTML = '';
    if (!clips.length && !subs.length && !mediaPath) { box.innerHTML = empty; return; }
    if (mediaPath) box.appendChild(folderTile(null, ext, true));
    subs.forEach((f) => box.appendChild(folderTile(f, ext)));
    here.forEach((c) => box.appendChild(clipTile(c, ext)));
    if (mediaPath && !here.length && !subs.length) box.insertAdjacentHTML('beforeend', '<div class="msg" style="grid-column:1/-1">This folder is empty. Drag a photo or video onto its tile in the main folder, or onto Back from another folder, to put it here.</div>');
    box.scrollTop = keep;
  });
  markOnScreen();
}
function openMediaFolder(rel) {
  mediaPath = rel || '';
  renderClips(true); updateMediaFolderUI();
}
async function dropOnFolder(toRel) { // the tile that was being dragged goes into that folder
  const id = dragClipId; dragClipId = null;
  const c = id == null ? null : clipById(id);
  if (!c || !c.fromFolder || dirOf(c.rel) === toRel) return;
  if (clipInUse(c.id)) { showModal('That one is in use', '<p>Stop it and press CLEAR ALL first, then move it.</p>', [{ label: 'OK', cls: 'primary' }]); return; }
  const r = await window.api.mediaMove(c.rel, toRel);
  if (!r.ok) { showModal('Could not move it', `<p>${esc(r.error || 'Something went wrong.')}</p>`, [{ label: 'OK', cls: 'primary' }]); return; }
  syncFolder(r.scan);
  log(`Media: moved "${c.name}" to ${toRel ? toRel : 'the main folder'}`);
}
// Picking on the External page: choose what the selected screen will show, without adding a photo to the Preview.
function pickClipForScreen(id) {
  selClipId = id;
  const s = activeScreen();
  if (s) { s.armed = 'media'; s.picked = true; }
  renderClips(); updateMediaUI(); updateDispUI();
}
function markOnScreen() { // a small tag on the tile that is up on the selected screen right now
  let cid = null;
  try { const s = activeScreen(); cid = s && s.open && s.sent === 'media' ? screenClip(s) : null; } catch (e) { /* screens not set up yet */ }
  document.querySelectorAll('#tvClipList .clip').forEach((t) => t.classList.toggle('ison', cid != null && Number(t.dataset.id) === cid));
  const c = clipById(selClipId);
  const nm = $('tvPickName'); if (nm) nm.textContent = c ? c.name : '';
}

// ----- media folder: everything in the chosen folder is on the shelf, and it is remembered between runs -----
let thumbActive = 0;
const thumbWaiting = [];
let thumbsHeld = true; // held until start-up has finished
function releaseThumbs() { thumbsHeld = false; queueThumb(null); }
function queueThumb(c) { // a few at a time, so a big folder does not freeze the app
  const next = () => {
    while (!thumbsHeld && thumbActive < 3 && thumbWaiting.length) {
      const k = thumbWaiting.shift();
      if (!clipById(k.id)) continue;
      thumbActive++;
      makeThumb(k).then(() => { k.ready = true; }).finally(() => { thumbActive--; renderClips(); next(); });
    }
  };
  if (c) thumbWaiting.push(c);
  next();
}
function syncFolder(r) {
  r = r || {};
  mediaState = { dir: r.dir || '', exists: !!r.exists, count: (r.files || []).length, folders: r.folders || [] };
  while (mediaPath && !mediaState.folders.some((f) => f.rel === mediaPath)) mediaPath = dirOf(mediaPath); // the folder being looked at was removed or renamed: go up
  $('btnFolderNew').hidden = !(mediaState.dir && mediaState.exists); // there is nothing to make a folder in until a media folder is chosen
  const want = new Map((r.files || []).map((f, i) => [f.rel, Object.assign({ order: i }, f)]));
  clips.filter((c) => c.fromFolder && (c.dir !== mediaState.dir || !want.has(c.rel)) && !clipInUse(c.id)).forEach((c) => dropClip(c.id)); // gone from the folder (one that is playing stays until it is stopped)
  want.forEach((f) => {
    const have = clips.find((c) => c.fromFolder && c.rel === f.rel && c.dir === mediaState.dir);
    if (have) { have.order = f.order; return; }
    const c = { id: clipSeq++, name: f.name, kind: f.kind, url: f.url, rel: f.rel, dir: mediaState.dir, fromFolder: true, order: f.order, dur: 0, thumb: null, ready: false, bad: false };
    clips.push(c); queueThumb(c);
  });
  clips.sort((a, b) => (a.fromFolder ? a.order : 1e6 + a.id) - (b.fromFolder ? b.order : 1e6 + b.id));
  renderClips(); renderQueue(); updateMediaUI(); updateMediaFolderUI();
}
function updateMediaFolderUI() {
  const m = mediaState;
  const nHere = clips.filter((c) => c.fromFolder && dirOf(c.rel) === mediaPath).length, nMore = Math.max(0, m.count - nHere);
  const at = m.dir + (mediaPath ? '\\' + mediaPath.split('/').join('\\') : '');
  $('mediaFolderNow').textContent = !m.dir ? 'No media folder chosen yet.' : !m.exists ? 'Folder not found: ' + m.dir
    : !mediaPath && !m.folders.length ? `Folder: ${m.dir}  -  ${m.count} photo${m.count === 1 ? '' : 's'} and video${m.count === 1 ? '' : 's'} found`
    : `Folder: ${at}  -  ${nHere} photo${nHere === 1 ? '' : 's'} and video${nHere === 1 ? '' : 's'}${nMore ? `, ${nMore} more in other folders` : ''}`;
  $('btnMediaFolderGo').textContent = m.dir ? 'Change in Settings' : 'Choose a folder in Settings';
  if (settingsPage === 'media') showMediaSettings();
}
function showMediaSettings() {
  const m = mediaState, st = $('mediaDirText');
  st.textContent = !m.dir ? 'No folder chosen yet' : !m.exists ? 'Folder not found: ' + m.dir + '  (is the drive connected?)' : m.dir;
  st.className = 'status ' + (!m.dir ? '' : m.exists ? 'good' : 'bad');
  const vids = clips.filter((c) => c.fromFolder && c.kind === 'video').length, pics = clips.filter((c) => c.fromFolder && c.kind === 'image').length;
  $('mediaCount').textContent = m.dir && m.exists ? `Found ${vids} video${vids === 1 ? '' : 's'} and ${pics} photo${pics === 1 ? '' : 's'}.` : '';
  $('btnMediaOpen').disabled = !m.dir || !m.exists; $('btnMediaClear').disabled = !m.dir; $('btnMediaRescan').disabled = !m.dir;
}
$('btnMediaChoose').onclick = async () => { const r = await window.api.mediaChoose(); if (!r.canceled) { syncFolder(r); log('Media folder: ' + (r.dir || 'none')); } };
$('btnMediaClear').onclick = async () => { syncFolder(await window.api.mediaClear()); log('Media folder cleared'); };
$('btnMediaRescan').onclick = async () => syncFolder(await window.api.mediaScan());
$('btnMediaOpen').onclick = () => window.api.mediaOpen();
$('btnMediaFolderGo').onclick = () => openSettings('media');
window.api.on('media:changed', (r) => syncFolder(r)); // files were added or removed in the folder
async function initMedia() { syncFolder(await window.api.mediaGet()); }

// ----- queue -----
function addToQueue(id) { const c = clipById(id || selClipId); if (!c || c.bad || c.kind !== 'video') return; queue.push({ q: qSeq++, clipId: c.id }); renderQueue(); }
function renderQueue() {
  const box = $('queueList');
  box.innerHTML = '';
  if (!queue.length) box.innerHTML = '<div class="msg">Press + Queue on a video to line them up. They play one after another with no gap.</div>';
  queue.forEach((e, idx) => {
    const c = clipById(e.clipId);
    const row = document.createElement('div');
    row.className = 'qrow' + (idx === qi ? ' now' : '');
    row.innerHTML = `<b>${idx + 1}</b><span>${esc(c ? c.name : '?')}${idx === qi ? ' (playing)' : ''}</span><i title="Remove">x</i>`;
    row.onclick = (ev) => {
      if (ev.target.tagName === 'I') { queue.splice(idx, 1); if (qi >= idx) qi--; renderQueue(); return; }
      qi = idx; playTarget(pb.target, e.clipId, true);
    };
    box.appendChild(row);
  });
  const nxt = qi >= 0 && queue[qi + 1] ? clipById(queue[qi + 1].clipId) : null;
  $('qInfo').textContent = nxt ? 'Up next: ' + nxt.name : '';
  applyQueueOpen();
}
let qOpen = localStorage.getItem('qOpen') !== '0';
function applyQueueOpen() {
  $('queueCol').classList.toggle('closed', !qOpen);
  document.querySelector('#paneMedia .content').classList.toggle('qclosed', !qOpen);
  $('btnQueueToggle').innerHTML = (qOpen ? '&#9662; ' : '&#9656; ') + 'Queue' + (!qOpen && queue.length ? ` (${queue.length})` : '');
}
$('btnQueueToggle').onclick = () => { qOpen = !qOpen; try { localStorage.setItem('qOpen', qOpen ? '1' : '0'); } catch (e) { /* ignore */ } applyQueueOpen(); };
$('qPlay').onclick = () => { if (!queue.length) return; qi = 0; playTarget(pb.target, queue[0].clipId, true); };
$('qSkip').onclick = skipQueue;
$('qClear').onclick = () => { queue.length = 0; qi = -1; renderQueue(); };
$('cQueueAdd').onclick = () => addToQueue();

// ----- Content tab controls -----
// The Stream / External / Both choice: a highlight that glides from one button to the next instead of snapping.
// The buttons keep doing exactly what they did (they only change their "on" class); this just follows that class.
function glideSeg(seg) {
  if (!seg || seg.querySelector(':scope > .gthumb')) return;
  const th = document.createElement('span'); th.className = 'gthumb'; th.setAttribute('aria-hidden', 'true');
  seg.classList.add('glide'); seg.insertBefore(th, seg.firstChild);
  let placed = false;
  const place = () => {
    const on = seg.querySelector('button.on');
    if (!on || !on.offsetWidth) { th.style.opacity = '0'; placed = false; return; }   // hidden right now: place it when it shows
    if (!placed) { th.style.transition = 'none'; }
    th.style.opacity = '1';
    th.style.width = on.offsetWidth + 'px'; th.style.height = on.offsetHeight + 'px';
    th.style.transform = 'translate(' + on.offsetLeft + 'px, ' + on.offsetTop + 'px)';
    if (!placed) { void th.offsetWidth; th.style.transition = ''; placed = true; }
  };
  new MutationObserver(place).observe(seg, { attributes: true, attributeFilter: ['class'], subtree: true });
  if (window.ResizeObserver) new ResizeObserver(place).observe(seg);
  place();
}
document.querySelectorAll('.tseg').forEach(glideSeg);
function applyTargetSeg() { document.querySelectorAll('#targetSeg button').forEach((b) => b.classList.toggle('on', b.dataset.t === pb.target)); }
document.querySelectorAll('#targetSeg button').forEach((b) => { b.onclick = () => { pb.target = b.dataset.t; applyTargetSeg(); saveSettings(); }; });
let addFromExt = false; // the Add button on the External page picks the file for the screen, not for Preview
$('btnClipAdd').onclick = () => { addFromExt = false; $('clipFile').click(); };
$('tvClipAdd').onclick = () => { addFromExt = true; $('clipFile').click(); };
$('clipFile').onchange = () => {
  const list = [...$('clipFile').files].filter((f) => f.type.startsWith('video/') || f.type.startsWith('image/')), ext = addFromExt;
  addFromExt = false; $('clipFile').value = '';
  offerFiles(list, ext);
};
// Dragging files in from Windows does exactly what the Add files button does (same Keep a copy / Just for now question).
function offerFiles(list, ext) {
  if (!list.length) return;
  if (!mediaState.dir || !mediaState.exists) { addFiles(list, ext); return; } // no media folder to keep them in: just for now, as always
  const n = list.length;
  showModal('Keep ' + (n === 1 ? 'this file' : 'these ' + n + ' files') + '?',
    '<p>Keep a copy in your media folder, or use ' + (n === 1 ? 'it' : 'them') + ' just for this service?</p>'
    + '<p class="small"><b>Keep a copy</b> puts a copy in the main media folder (the original is left alone). Then you can drag it into one of your folders.<br><b>Just for now</b> copies nothing, and ' + (n === 1 ? 'it disappears' : 'they disappear') + ' when RedCast is closed.</p>',
    [{ label: 'Keep a copy', cls: 'primary', onClick: () => keepFiles(list, ext) }, { label: 'Just for now', onClick: () => addFiles(list, ext) }, { label: 'Cancel' }]);
}
(function dropFilesIn() {
  const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
  const zone = (el, ext) => {
    if (!el) return;
    let depth = 0;
    el.addEventListener('dragenter', (e) => { if (!hasFiles(e) || dragClipId != null) return; depth++; el.classList.add('filedrop'); });
    el.addEventListener('dragover', (e) => { if (!hasFiles(e) || dragClipId != null) return; e.preventDefault(); try { e.dataTransfer.dropEffect = 'copy'; } catch (x) { /* ignore */ } });
    el.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) el.classList.remove('filedrop'); });
    el.addEventListener('drop', (e) => {
      if (!hasFiles(e) || dragClipId != null) return;
      e.preventDefault(); e.stopPropagation(); depth = 0; el.classList.remove('filedrop');
      offerFiles([...e.dataTransfer.files].filter((f) => f.type.startsWith('video/') || f.type.startsWith('image/')), ext);
    });
  };
  zone($('clipList').closest('.bcol'), false);        // the Videos and photos box
  zone(document.querySelector('.tvshelf'), true);     // the External page's list
  // anywhere else on the window a dropped file must not make Redcast open it as a page
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (hasFiles(e)) e.preventDefault(); });
})();
async function keepFiles(list, ext) { // copy them into the main media folder, then they are on the shelf like everything else
  const paths = list.map((f) => ({ path: window.api.pathForFile ? window.api.pathForFile(f) : '', name: f.name }));
  if (paths.some((p) => !p.path)) { addFiles(list, ext); banner('RedCast could not find where those files are, so they are here just for now.'); return; }
  log(`Media: copying ${list.length} file${list.length === 1 ? '' : 's'} into the media folder...`);
  const r = await window.api.mediaImport(paths);
  if (!r.ok) {
    showModal('Could not keep them', `<p>${esc(r.error || 'The copy did not work.')}</p><p>You can still use ${list.length === 1 ? 'it' : 'them'} just for now.</p>`, [{ label: 'Use just for now', cls: 'primary', onClick: () => addFiles(list, ext) }, { label: 'Cancel' }]);
    return;
  }
  mediaPath = ''; syncFolder(r.scan);
  log(`Media: kept ${r.copied.length} file${r.copied.length === 1 ? '' : 's'} in the media folder`);
  if (r.skipped.length) showModal('Some files were not copied', '<p>' + r.skipped.map((x) => esc(x.name) + ' (' + esc(x.reason) + ')').join('<br>') + '</p>', [{ label: 'OK', cls: 'primary' }]);
  if (r.copied.length) pickWhenReady(r.copied[0].rel, ext);
}
function pickWhenReady(rel, ext) { // like Add files does: the first new file is picked as soon as its picture has loaded
  let tries = 0;
  const look = () => {
    const c = clips.find((k) => k.fromFolder && k.rel === rel);
    if (c && c.ready && !c.bad) { if (ext) pickClipForScreen(c.id); else selectClip(c.id); return; }
    if (c && c.bad) return;
    if (++tries < 40) setTimeout(look, 200);
  };
  look();
}
$('btnFolderNew').onclick = () => {
  if (!mediaState.dir || !mediaState.exists) {
    showModal('Choose a media folder first', '<p>Pick the folder for your photos and videos in Settings. Then you can make folders inside it.</p>', [{ label: 'Choose in Settings', cls: 'primary', onClick: () => openSettings('media') }, { label: 'Cancel' }]);
    return;
  }
  showModal('New folder', '<p>' + (mediaPath ? 'Made inside "' + esc(folderPath(mediaPath)) + '".' : 'Made in the main media folder.') + '</p><input id="newFolderName" type="text" maxlength="80" placeholder="Folder name" autocomplete="off" style="width:100%">',
    [{ label: 'Create', cls: 'primary', onClick: createFolderNow }, { label: 'Cancel' }]);
  const inp = $('newFolderName');
  inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('mBtns').firstChild.click(); } };
  setTimeout(() => inp.focus(), 30);
};
async function createFolderNow() {
  const r = await window.api.mediaMkdir(mediaPath, $('newFolderName').value);
  if (!r.ok) { showModal('Could not make the folder', `<p>${esc(r.error || 'Something went wrong.')}</p>`, [{ label: 'OK', cls: 'primary' }]); return; }
  syncFolder(r.scan);
  log(`Media: new folder "${r.rel}"`);
}
function togglePlay(target) {
  if (isPlayingNow() && pb.clip === selClipId) curPlayer().el.pause();
  else playTarget(target, selClipId);
}
$('cStop').onclick = () => { playback.stop(); log('STOP video'); };
$('cPlay').onclick = () => togglePlay(pb.target);
$('pAdd').onclick = () => { if (selClipId != null) putPhotoUp(selClipId); };
$('pPhotoTv').onclick = () => { const s = activeScreen(); if (!s) { screenNotOpen(s); return; } s.armed = 'media'; sendScreen(s); };
function seekTo(v) { const p = curPlayer(); if (p.clip === selClipId && p.el.duration) p.el.currentTime = v / 1000 * p.el.duration; }
$('cSeek').oninput = () => seekTo($('cSeek').value);
$('dispSeek').oninput = () => seekTo($('dispSeek').value);
function updateMediaUI() {
  const c = clipById(selClipId), p = curPlayer();
  const mine = p.clip === selClipId && !!c;
  const label = isPlayingNow() && pb.clip === selClipId ? 'Pause' : 'Play';
  $('cPlay').textContent = label;
  $('btnDispPlay').textContent = label === 'Pause' ? 'Pause' : 'Play here';
  $('cNow').textContent = c ? c.name : 'Pick a video from the shelf';
  const dur = mine && p.el.duration ? p.el.duration : (c ? c.dur : 0);
  const pos = mine ? p.el.currentTime : 0;
  [['cSeek', 'cTime'], ['dispSeek', 'dispTime']].forEach(([s, t]) => {
    if (document.activeElement !== $(s)) $(s).value = dur ? Math.round(pos / dur * 1000) : 0;
    $(t).textContent = `${fmtMs(pos)} / ${fmtMs(dur)}`;
  });
  { const s = activeScreen(); $('vidCtl').hidden = !(c && c.kind === 'video' && s && s.armed === 'media'); }
  $('playVideo').hidden = !(c && c.kind === 'video');
  $('playPhoto').hidden = !(c && c.kind === 'image');
  $('playHead').textContent = c && c.kind === 'image' ? 'Photo' : 'Play';
  { // once this video is going (or paused), the Play button becomes Pause on the left and the + Queue button turns into Stop on the right
    const ps = playback.state(), mineActive = !!c && ps.active && ps.clipId === c.id;
    $('playVideo').classList.toggle('playing', mineActive); $('cStop').tabIndex = mineActive ? 0 : -1; $('cStop').setAttribute('aria-hidden', String(!mineActive)); $('cQueueAdd').tabIndex = mineActive ? -1 : 0; $('cQueueAdd').setAttribute('aria-hidden', String(mineActive));
  }
  playback.notify();
}
// The video bar in the middle column: stays in view whatever tab or photo is chosen, because it follows the video that is playing, not the one picked on the shelf.
{
  const bar = $('vidbar'), nm = $('vbName'), fill = $('vbFill'), el1 = $('vbElapsed'), el2 = $('vbRemain'), prog = $('vbProg');
  playback.on((st) => {
    bar.hidden = !st.active; $('vbStop').hidden = !st.active; // progress in the strip under the Output, the red STOP VIDEO button in the middle column
    if (!st.active) return;
    if (nm.textContent !== st.name) { nm.textContent = st.name; nm.title = st.name; bar.title = 'Playing: ' + st.name; }
    fill.style.width = (st.progress * 100).toFixed(1) + '%';
    if (el1.textContent !== st.elapsedText) el1.textContent = st.elapsedText;
    if (el2.textContent !== st.remainingText) el2.textContent = st.remainingText;
    prog.setAttribute('aria-valuenow', String(Math.round(st.progress * 100)));
    bar.classList.toggle('paused', st.status === 'paused');
    bar.dataset.status = st.status;
    $('vbStop').title = 'Stop ' + st.name;
  });
  $('vbStop').onclick = () => { playback.stop(); log('STOP video'); };
}
function fmtMs(s) { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

// ---------- Web page: shown on the stream and/or an external screen, and used with the mouse and keyboard from here ----------
const web = { on: false, url: '', title: '', loading: false, error: '', bmp: null, ptr: null, target: 'stream', place: (['full', 'tl', 'tr', 'bl', 'br', 'tle', 'tre', 'ble', 'bre'].includes(readStore('webPlace', 'full')) ? readStore('webPlace', 'full') : 'full') };
let webSeq = 0, webShown = 0, webGoneSeq = 0;
function drawWebFrame(ctx, x, y, w, h) {
  ctx.fillStyle = '#000'; ctx.fillRect(x, y, w, h);
  if (web.bmp) {
    const k = Math.min(w / web.bmp.width, h / web.bmp.height), dw = web.bmp.width * k, dh = web.bmp.height * k;
    ctx.drawImage(web.bmp, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  } else {
    ctx.fillStyle = '#666'; ctx.textAlign = 'center'; ctx.font = `${h * 0.05}px "Segoe UI", Arial`;
    ctx.fillText(web.error ? 'The page did not load' : web.loading ? 'Loading...' : 'Type a web address and press Load', x + w / 2, y + h / 2); ctx.textAlign = 'left';
  }
}
// Where the web page sits on the Output: full screen, or a corner with the camera behind it.
// Places: tl tr bl br = a corner with a small margin; tle tre ble bre = the same corner snapped right to the edges ("e" for edge).
function webCornerRect(place, W, H) {
  if (!place || place === 'full') return { x: 0, y: 0, w: W, h: H };
  const w = W * 0.38, h = H * 0.38, m = place.length === 3 ? 0 : W * 0.025; // snapped to the edge: no margin
  return { x: place[1] === 'l' ? m : W - m - w, y: place[0] === 't' ? m : H - m - h, w, h };
}
// A box with chosen corner radii [top-left, top-right, bottom-right, bottom-left]. A box snapped to the screen edge keeps square
// corners where it touches the edge and rounds only the one inner corner, so it looks like part of the picture, not a floating card.
function cornerPath(ctx, x, y, w, h, r) {
  const [a, b, c, d] = r.map((v) => Math.max(0, Math.min(v, w / 2, h / 2)));
  ctx.beginPath(); ctx.moveTo(x + a, y);
  ctx.lineTo(x + w - b, y); if (b) ctx.arcTo(x + w, y, x + w, y + b, b); else ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h - c); if (c) ctx.arcTo(x + w, y + h, x + w - c, y + h, c); else ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + d, y + h); if (d) ctx.arcTo(x, y + h, x, y + h - d, d); else ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + a); if (a) ctx.arcTo(x, y, x + a, y, a); else ctx.lineTo(x, y);
  ctx.closePath();
}
function webCornerRadii(place, rad) { // order: top-left, top-right, bottom-right, bottom-left
  if (place.length !== 3) return [rad, rad, rad, rad];
  const r = [0, 0, 0, 0];
  r[{ tl: 2, tr: 3, bl: 1, br: 0 }[place.slice(0, 2)]] = rad; // only the corner farthest from the screen corner is rounded
  return r;
}
// How the page looks for a placement: where it is and how big (as fractions of the picture), how round its corners are, and how strong its
// outline and shadow are. Full screen has no outline, no shadow and square corners. Moving from one placement to another blends all of these.
const WEB_GLIDE_MS = 420;
function webTarget(place) {
  if (!place || place === 'full') return { fx: 0, fy: 0, fw: 1, fh: 1, rad: [0, 0, 0, 0], border: 0, shadow: 0 };
  const r = webCornerRect(place, 1, 1), rad = place.length === 3 ? 0.012 : 0.008;
  return { fx: r.x, fy: r.y, fw: r.w, fh: r.h, rad: webCornerRadii(place, rad), border: 1, shadow: 1 };
}
const webEase = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2); // slow, quick, slow
function webStateNow(it) { // where the page is at this very moment (it is part-way if it is gliding)
  const to = webTarget(it.place), g = it.placeAnim;
  if (!g) return to;
  // The glide is timed by the frames that are really drawn, not by the clock on the wall: a frame that takes long (the first time the corner look is drawn,
  // or a busy moment) moves the page on by at most 50 ms, so it never jumps, it just takes a moment longer.
  const now = performance.now();
  if (g.last == null) { g.last = now; g.el = 0; } else { g.el += Math.min(Math.max(0, now - g.last), 50); g.last = now; }
  const t = Math.max(0, Math.min(1, g.el / g.ms));
  if (t >= 1) { delete it.placeAnim; return to; }
  const e = webEase(t), L = (p, q) => p + (q - p) * e;
  return { fx: L(g.from.fx, to.fx), fy: L(g.from.fy, to.fy), fw: L(g.from.fw, to.fw), fh: L(g.from.fh, to.fh), rad: to.rad.map((v, i) => L(g.from.rad[i], v)), border: L(g.from.border, to.border), shadow: L(g.from.shadow, to.shadow) };
}
// Getting ready for the first glide. The first time the page is drawn small (rounded corners, shadow, outline, the camera behind it) the computer has to prepare
// those drawing steps, which can make the first move stutter; every later one is smooth. So that preparation is done once, early and out of sight, on a
// hidden canvas, as soon as a page is loaded (and again just before the first one is shown).
let webWarm = 0; // 0 = not yet, 1 = done
function warmWebGlide() {
  if (webWarm) return; webWarm = 1;
  try {
    const W = liveCanvas.width || 1920, H = liveCanvas.height || 1080, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const c = cv.getContext("2d"), from = webTarget("full");
    ['br', 'tle'].forEach((pl) => {
      for (let k = 0; k < 3; k++) { // the start, the middle and the end of a glide
        const it = { type: 'web', x: 0, y: 0, w: W, h: H, place: pl, placeAnim: k === 2 ? null : { from, last: null, el: WEB_GLIDE_MS * (k ? 0.5 : 0.1), ms: WEB_GLIDE_MS } };
        if (it.placeAnim) { it.placeAnim.last = performance.now(); }
        c.clearRect(0, 0, W, H); drawItem(c, it, 1, 0, null);
      }
    });
    c.getImageData(0, 0, 1, 1); // makes the computer really carry the drawing out now
    cv.width = 1; // let the memory go
  } catch (e) { webWarm = 0; }
}
function setWebPlaceLive(place) { // the page is on the Output: slide and scale it from where it is now (even if it was already moving) to the new place
  const lb = liveBaseItem();
  if (!lb || lb.type !== 'web' || lb.place === place) return;
  const from = webStateNow(lb);
  warmWebGlide(); // (normally done long before: this only matters if the page was shown in a hurry)
  lb.placeAnim = { from, last: null, el: 0, ms: WEB_GLIDE_MS };
  lb.place = place;
}
drawWebItem = (ctx, it) => {
  const s = webStateNow(it);
  if (s.fw >= 0.999 && s.fh >= 0.999) { drawWebFrame(ctx, it.x, it.y, it.w, it.h); return; }
  const x = it.x + s.fx * it.w, y = it.y + s.fy * it.h, w = s.fw * it.w, h = s.fh * it.h, radii = s.rad.map((v) => v * it.w);
  ctx.save(); ctx.shadowColor = `rgba(0,0,0,${0.55 * s.shadow})`; ctx.shadowBlur = it.w * 0.012 * s.shadow; ctx.fillStyle = '#000'; cornerPath(ctx, x, y, w, h, radii); ctx.fill(); ctx.restore();
  ctx.save(); cornerPath(ctx, x, y, w, h, radii); ctx.clip(); drawWebFrame(ctx, x, y, w, h); ctx.restore();
  if (s.border > 0.01) { ctx.save(); ctx.lineWidth = it.w * 0.003; ctx.strokeStyle = `rgba(255,255,255,${0.85 * s.border})`; cornerPath(ctx, x, y, w, h, radii); ctx.stroke(); ctx.restore(); }
};
function setWebPlaceUI() { document.querySelectorAll('#webPlaceGrid button').forEach((x) => x.classList.toggle('on', x.dataset.p === web.place)); }
document.querySelectorAll('#webPlaceGrid button').forEach((b) => {
  b.onclick = () => {
    web.place = b.dataset.p; try { localStorage.setItem('webPlace', JSON.stringify(web.place)); } catch (e) { /* ignore */ }
    setWebPlaceUI();
    setWebPlaceLive(web.place); // already on the Output: it slides and scales there
  };
});
setWebPlaceUI();
function drawWebRing(ctx, cv) { // a small ring where the mouse is, drawn only on this operator preview, never on the stream or the external screen
  const p = web.ptr; if (!p || p.cv !== cv) return;
  const k = cv.width / 1920;
  ctx.save(); ctx.lineWidth = Math.max(2, 3 * k * 1.5); ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.fillStyle = 'rgba(239,75,82,.35)';
  ctx.beginPath(); ctx.arc(p.x * k, p.y * k, Math.max(6, 12 * k * 1.5), 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.restore();
}
window.api.on('web:frame', (f) => {
  const n = ++webSeq;
  if (f.cw && f.ch) { web.cw = f.cw; web.ch = f.ch; } // the page's real size
  createImageBitmap(new Blob([f.buf], { type: 'image/jpeg' })).then((b) => {
    if (n < webShown) { b.close(); return; }
    webShown = n; const old = web.bmp; web.bmp = b; if (old) old.close();
    if (!webWarm) setTimeout(() => { if (web.bmp) warmWebGlide(); }, 400); // a moment after the page appears, out of sight
  }).catch(() => { /* a bad frame is skipped */ });
});
window.api.on('web:state', (st) => {
  web.url = st.url || ''; web.title = st.title || ''; web.loading = !!st.loading; web.error = st.error || '';
  web.on = !!web.url;
  if (!web.on) {
    web.ptr = null;
    // Closing: the page is fading off the Output right now. Keep its last picture until that fade is over, so the page and its white outline fade away
    // together. (Dropping the picture at once made the page go black while its outline was still fading.)
    const gone = ++webGoneSeq, clear = () => { if (gone === webGoneSeq && !web.on && web.bmp) { web.bmp.close(); web.bmp = null; } };
    if (live.fade) setTimeout(clear, FADE_MS + 150); else clear();
  } else webGoneSeq++;
  [['webUrl'], ['tvWebUrl']].forEach(([id]) => { const el = $(id); if (el && document.activeElement !== el && web.url) el.value = web.url; });
  updateWebUI();
});
const isSlides = (u) => /docs\.google\.com\/presentation\//i.test(u || '');
// Show / Take it off: when the page goes on, Show shrinks and Take it off grows into the room it leaves (and back again when it comes off),
// so it looks like the action was pushed across from one button to the other. The look is in styles.css (#webPair).
function syncWebPair(isOn) {
  const row = $('webPair');
  if (!row || row.classList.contains('on') === !!isOn) return;
  row.classList.toggle('on', !!isOn);
  const to = $(isOn ? 'webStop' : 'webShow');
  to.classList.remove('pushed'); void to.offsetWidth; to.classList.add('pushed'); // restart the little shove
}
function updateWebUI() {
  const t = web.error ? 'Could not load: ' + web.error : web.loading ? 'Loading...' : web.on ? (web.title || web.url) : 'No page loaded';
  $('webState').textContent = t; $('tvWebState').textContent = t;
  const live = !!(liveBase() && liveBase().type === 'web');
  $('webStop').disabled = !(live || openScreens().some((s) => s.sent === 'web'));
  $('webShow').disabled = !web.on;
  syncWebPair(live || openScreens().some((s) => s.sent === 'web'));
  const slides = web.on && isSlides(web.url);
  $('webSlideBox').hidden = !slides; $('tvSlideBox').hidden = !slides;
  if (!slides && webAutoTimer) setWebAuto(0);
  try { renderNextSlide(); } catch (e) { /* start-up */ } // the small picture changes between the current and the next slide when the slideshow goes on or off the air
}
// A Google Slides link becomes a clean full-picture slideshow (no editor). Anything else is used as typed.
function slidesUrl(raw) {
  const m = /docs\.google\.com\/presentation\/d\/(e\/)?([\w-]+)/i.exec(raw);
  if (!m) return raw;
  return `https://docs.google.com/presentation/d/${m[1] || ''}${m[2]}/embed?start=false&loop=false&rm=minimal`;
}
// ----- Next-slide preview: the picture of the slide that comes after the one on the Output (read from the deck by the main process) -----
const nextSlide = { state: 'idle', done: 0, total: 0, index: -1, url: '', has: false, curUrl: '', hasCur: false };
// Setting (Settings > Photos & videos): while the slideshow is loaded but not on the Output or a screen, the small picture shows the CURRENT slide instead of the next one.
let slideCurHidden = readStore('slideCurHidden', true) !== false;
const webIsLive = () => !!(liveBase() && liveBase().type === 'web') || openScreens().some((s) => s.sent === 'web');
function setNextPicture(buf, cur) {
  if (nextSlide.url) { URL.revokeObjectURL(nextSlide.url); nextSlide.url = ''; }
  if (nextSlide.curUrl) { URL.revokeObjectURL(nextSlide.curUrl); nextSlide.curUrl = ''; }
  nextSlide.has = !!buf; nextSlide.hasCur = !!cur;
  if (buf) nextSlide.url = URL.createObjectURL(new Blob([new Uint8Array(buf)], { type: 'image/jpeg' })); // the bytes of a small JPEG
  if (cur) nextSlide.curUrl = URL.createObjectURL(new Blob([new Uint8Array(cur)], { type: 'image/jpeg' }));
}
function renderNextSlide() {
  // The picture is shown as soon as it is known, even while the rest of the deck is still being read in the background.
  const s = nextSlide, reading = s.state === 'scanning';
  const showCur = slideCurHidden && s.index >= 0 && s.hasCur && s.state !== 'failed' && !webIsLive(); // off the air: the slide you are on
  let msg = '', num = '';
  if (showCur) num = reading ? `slide ${s.index + 1}` : `${s.index + 1} of ${s.total}`;
  else if (s.state === 'failed') msg = 'No next-slide picture for this page';
  else if (s.index >= 0 && s.has) num = reading ? `slide ${s.index + 2}` : `${s.index + 2} of ${s.total}`;
  else if (s.index >= 0) msg = reading ? 'Reading the next slide...' : 'This is the last slide';
  else msg = reading ? (s.done > 1 ? `Reading the slides... ${s.done}` : 'Reading the slides...') : 'Finding where you are...';
  document.querySelectorAll('.nextslide').forEach((box) => {
    box.hidden = s.state === 'idle';
    const img = box.querySelector('img'), m = box.querySelector('.nsmsg');
    const showImg = showCur || (s.state !== 'failed' && s.index >= 0 && s.has), want = showCur ? s.curUrl : s.url;
    box.querySelector('.nshead span').textContent = showCur ? 'Current slide' : 'Next slide';
    if (showImg && img.src !== want) img.src = want;
    img.style.display = showImg ? '' : 'none';
    m.style.display = msg ? '' : 'none'; m.textContent = msg;
    box.querySelector('.nsnum').textContent = num;
  });
}
document.querySelectorAll('.nextslide .nsre').forEach((b) => { b.onclick = () => window.api.webRescan(); });
$('slideCurHidden').checked = slideCurHidden;
$('slideCurHidden').onchange = () => { slideCurHidden = $('slideCurHidden').checked; try { localStorage.setItem('slideCurHidden', JSON.stringify(slideCurHidden)); } catch (e) { /* ignore */ } renderNextSlide(); };
window.api.on('web:deck', (d) => {
  nextSlide.state = d.state; nextSlide.done = d.done || 0; nextSlide.total = d.total || 0;
  if (d.state === 'idle' || d.state === 'failed' || (d.state === 'scanning' && !d.done)) { nextSlide.index = -1; setNextPicture(null, null); } // a new read starts from nothing; progress keeps what is known
  renderNextSlide();
});
window.api.on('web:slide', (m) => {
  if (!m) { nextSlide.index = -1; setNextPicture(null, null); }
  else { nextSlide.index = m.index; setNextPicture(m.next, m.cur); } // the total comes from the deck's own events, so it is never out of date
  renderNextSlide();
});
let webAutoTimer = null;
function setWebAuto(sec) {
  if (webAutoTimer) { clearInterval(webAutoTimer); webAutoTimer = null; }
  $('webAuto').value = String(sec); $('tvWebAuto').value = String(sec);
  if (sec > 0) webAutoTimer = setInterval(() => { if (web.on) webKey('Right'); }, sec * 1000);
}
async function webLoad(raw) {
  raw = String(raw || '').trim();
  if (!raw) { showModal('Web address', '<p>Type a web address first, for example https://slides.google.com/...</p>', [{ label: 'OK', cls: 'primary' }]); return false; }
  const r = await window.api.webOpen(slidesUrl(raw));
  if (!r.ok) { showModal('Could not open that', `<p>${esc(r.error || 'Try another address.')}</p>`, [{ label: 'OK', cls: 'primary' }]); return false; }
  $('webUrl').value = raw; $('tvWebUrl').value = raw; if (typeof renderSavedSites === 'function') renderSavedSites();
  return true;
}
// ----- Saved sites: kept for good (localStorage is mirrored to the settings file, so they survive closing and reopening Redcast) -----
let savedSites = (() => { const v = readStore('savedSites', []); return Array.isArray(v) ? v.filter((x) => x && typeof x.url === 'string' && x.url) : []; })();
const siteKey = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
const siteName = (u, t) => { const x = String(t || '').trim(); if (x) return x.length > 40 ? x.slice(0, 40) + '...' : x; try { return new URL(/^https?:/i.test(u) ? u : 'https://' + u).hostname.replace(/^www\./, ''); } catch (e) { return u; } };
function persistSites() { try { localStorage.setItem('savedSites', JSON.stringify(savedSites)); } catch (e) { /* ignore */ } }
function renderSavedSites() {
  const sel = $('webSaved'), cur = sel.value;
  sel.innerHTML = '';
  sel.add(new Option(savedSites.length ? 'Saved sites (' + savedSites.length + ')...' : 'No saved sites yet', ''));
  savedSites.forEach((x, i) => sel.add(new Option(x.name + '  -  ' + x.url.replace(/^https?:\/\/(www\.)?/i, '').slice(0, 50), String(i))));
  sel.value = cur && sel.querySelector(`option[value="${cur}"]`) ? cur : '';
  $('webForget').disabled = sel.value === '';
  const typed = siteKey($('webUrl').value), have = !!typed && savedSites.some((x) => siteKey(x.url) === typed);
  $('webSave').disabled = !typed || have; $('webSave').textContent = have ? 'Saved' : 'Save site';
}
$('webSave').onclick = () => {
  const url = $('webUrl').value.trim();
  if (!url) return;
  if (!savedSites.some((x) => siteKey(x.url) === siteKey(url))) { savedSites.push({ name: siteName(url, web.on && siteKey(web.url) === siteKey(slidesUrl(url)) ? web.title : ''), url }); persistSites(); log('Saved site: ' + url); }
  renderSavedSites();
};
$('webForget').onclick = () => { const i = Number($('webSaved').value); if (!Number.isInteger(i) || !savedSites[i]) return; log('Forgot saved site: ' + savedSites[i].url); savedSites.splice(i, 1); persistSites(); $('webSaved').value = ''; renderSavedSites(); };
$('webSaved').onchange = () => { const x = savedSites[Number($('webSaved').value)]; $('webForget').disabled = !x; if (x) { $('webUrl').value = x.url; renderSavedSites(); $('webSaved').value = String(savedSites.indexOf(x)); $('webForget').disabled = false; webLoad(x.url); } };
$('webUrl').addEventListener('input', renderSavedSites);
renderSavedSites();
$('webLoad').onclick = () => webLoad($('webUrl').value);
$('tvWebLoad').onclick = () => webLoad($('tvWebUrl').value);
$('webUrl').onkeydown = (e) => { if (e.key === 'Enter') webLoad($('webUrl').value); };
$('tvWebUrl').onkeydown = (e) => { if (e.key === 'Enter') webLoad($('tvWebUrl').value); };
$('webBack').onclick = $('tvWebBack').onclick = () => window.api.webNav('back');
$('webReload').onclick = $('tvWebReload').onclick = () => window.api.webNav('reload');
function webKey(k) { window.api.webInput({ type: 'keyDown', keyCode: k }); setTimeout(() => window.api.webInput({ type: 'keyUp', keyCode: k }), 40); }
$('webPrev').onclick = $('tvWebPrev').onclick = () => webKey('Left');
$('webNext').onclick = $('tvWebNext').onclick = () => webKey('Right');
$('webAuto').onchange = () => setWebAuto(Number($('webAuto').value) || 0);
$('tvWebAuto').onchange = () => setWebAuto(Number($('tvWebAuto').value) || 0);
$('webClose').onclick = async () => { setWebAuto(0); stopWeb(); await window.api.webClose(); };
document.querySelectorAll('#webTargetSeg button').forEach((b) => { b.onclick = () => { web.target = b.dataset.t; document.querySelectorAll('#webTargetSeg button').forEach((x) => x.classList.toggle('on', x === b)); }; });
function stopWeb() { // take the page off the stream and every screen that shows it
  const b = liveBase();
  if (b && b.type === 'web') setLiveBase(plainBaseType(), null, true, true);
  openScreens().filter((s) => s.sent === 'web').forEach((s) => { s.armed = 'black'; applyScreen(s, false); });
  updateWebUI(); updateDispUI();
}
$('webStop').onclick = stopWeb;
$('webShow').onclick = () => {
  if (!web.on) { showModal('No web page yet', '<p>Type a web address and press Load first.</p>', [{ label: 'OK', cls: 'primary' }]); return; }
  const toTv = web.target === 'tv' || web.target === 'both', toStream = web.target === 'stream' || web.target === 'both';
  const sc = activeScreen();
  if (toTv && (!sc || !sc.open)) { screenNotOpen(sc); return; }
  if (toStream) {
    endTech(false);
    try { curPlayer().el.pause(); } catch (e) { /* no video playing */ }
    const b = liveBase();
    warmWebGlide();
    if (!(b && b.type === 'web')) setLiveBase('web', { place: web.place }, true, true);
  }
  if (toTv) { sc.armed = 'web'; sendScreen(sc); }
  updateWebUI();
};
// Mouse and keyboard on a preview go to the page (never to the stream: the stream only gets the page's own picture).
const WEB_KEYS = { ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', ' ': 'Space', Escape: 'Escape', Enter: 'Enter', Backspace: 'Backspace', Delete: 'Delete', Tab: 'Tab', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown' };
function attachWebInput(cv, active) {
  const mods = (e) => { const m = []; if (e.shiftKey) m.push('shift'); if (e.ctrlKey) m.push('control'); if (e.altKey) m.push('alt'); if (e.metaKey) m.push('meta'); return m; };
  const cornerFrac = () => { if (cv !== liveCanvas) return null; const b = liveBaseItem(); if (!b || b.type !== 'web') return null; const t = webStateNow(b); return t.fw >= 0.999 && t.fh >= 0.999 ? null : { x: t.fx, y: t.fy, w: t.fw, h: t.fh }; };
  const boxOf = () => { const r = cv.getBoundingClientRect(), c = cornerFrac(); return c ? { left: r.left + c.x * r.width, top: r.top + c.y * r.height, width: c.w * r.width, height: c.h * r.height } : r; };
  const over = (e) => { if (!cornerFrac()) return true; const r = boxOf(); return e.clientX >= r.left && e.clientX <= r.left + r.width && e.clientY >= r.top && e.clientY <= r.top + r.height; };
  const pt = (e) => { // where the pointer is on the page, allowing for the picture being fitted inside the box
    const r = boxOf(), bw = web.bmp ? web.bmp.width : 16, bh = web.bmp ? web.bmp.height : 9;
    const k = Math.min(r.width / bw, r.height / bh), dw = bw * k, dh = bh * k;
    const ox = r.left + (r.width - dw) / 2, oy = r.top + (r.height - dh) / 2, pw = web.cw || 1920, ph = web.ch || 1080;
    return { x: Math.round(Math.max(0, Math.min(pw - 1, (e.clientX - ox) / dw * pw))), y: Math.round(Math.max(0, Math.min(ph - 1, (e.clientY - oy) / dh * ph))) };
  };
  const btn = (e) => ['left', 'middle', 'right'][e.button] || 'left';
  let lastMove = 0;
  cv.addEventListener('mousedown', (e) => { if (!active() || !over(e)) return; if ((e.detail || 1) > 1) { e.preventDefault(); return; } /* a double-click never reaches the page: it only opens or closes the big view */ cv.focus(); const p = pt(e); web.ptr = { x: p.x, y: p.y, cv }; window.api.webInput(Object.assign({ type: 'mouseDown', button: btn(e), clickCount: e.detail || 1, modifiers: mods(e) }, p)); e.preventDefault(); });
  cv.addEventListener('mouseup', (e) => { if (!active() || !over(e)) return; if ((e.detail || 1) > 1) { e.preventDefault(); return; } window.api.webInput(Object.assign({ type: 'mouseUp', button: btn(e), clickCount: e.detail || 1, modifiers: mods(e) }, pt(e))); e.preventDefault(); });
  cv.addEventListener('mousemove', (e) => { if (!active() || !over(e)) { cv.style.cursor = ''; return; } const p = pt(e); web.ptr = { x: p.x, y: p.y, cv }; cv.style.cursor = 'crosshair'; const now = performance.now(); if (now - lastMove < 30) return; lastMove = now; window.api.webInput(Object.assign({ type: 'mouseMove', modifiers: mods(e) }, p)); });
  cv.addEventListener('mouseleave', () => { if (web.ptr && web.ptr.cv === cv) web.ptr = null; });
  cv.addEventListener('wheel', (e) => { if (!active() || !over(e)) return; window.api.webInput(Object.assign({ type: 'mouseWheel', deltaX: -e.deltaX, deltaY: -e.deltaY, modifiers: mods(e) }, pt(e))); e.preventDefault(); }, { passive: false });
  cv.addEventListener('contextmenu', (e) => { if (active()) e.preventDefault(); });
  const key = (e, type) => {
    if (!active() || e.ctrlKey || e.metaKey) return; // Ctrl shortcuts stay with the app
    if (e.key === 'Escape' && zoomed) return; // Esc still closes the big view
    const k = WEB_KEYS[e.key] || (e.key.length === 1 ? e.key : null);
    e.stopPropagation(); e.preventDefault(); // the app's own arrow-key and Delete shortcuts must not fire while typing into the page
    if (!k) return;
    window.api.webInput({ type, keyCode: k, modifiers: mods(e) });
    if (type === 'keyDown' && e.key.length === 1) window.api.webInput({ type: 'char', keyCode: e.key, modifiers: mods(e) });
  };
  cv.addEventListener('keydown', (e) => key(e, 'keyDown'));
  cv.addEventListener('keyup', (e) => key(e, 'keyUp'));
}
attachWebInput(liveCanvas, () => { const b = liveBase(); return web.on && !!b && b.type === 'web' && (zoomed === 'live' || layout === 'B'); }); // the page is used on the big Output (double-click the Output to open it); in the small box clicks never reach the page
attachWebInput($('dispCanvas'), () => { const s = activeScreen(); return web.on && view === 'TV' && !!s && s.armed === 'web'; });


// ---------- Keyboard shortcuts (listed in Settings > Keyboard shortcuts) ----------
window.addEventListener('keydown', (e) => {
  const ctrl = e.ctrlKey || e.metaKey;
  if (!$('modal').hidden || e.repeat) return;
  const tag = (e.target.tagName || '').toLowerCase(), typing = ['input', 'select', 'textarea'].includes(tag);
  const done = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  if (ctrl && e.key === 'Enter') { // push live
    if (view === 'Show') { $('btnGo').click(); done(); } else if (view === 'TV') { $('btnDispSend').click(); done(); }
    return;
  }
  if (typing) return;
  if (ctrl && e.shiftKey && e.key.toLowerCase() === 'l') { $('btnStream').click(); done(); return; } // start or stop the stream (it still asks first)
  if (ctrl && e.key === 'Backspace' && view === 'Show') { $('btnClear').click(); done(); return; }
  if (view === 'Show' && dockTab === 'Web' && web.on && isSlides(web.url) && !ctrl && !e.altKey && ['ArrowLeft', 'ArrowRight'].includes(e.key)) { webKey(e.key === 'ArrowLeft' ? 'Left' : 'Right'); done(); }
}, true);

// ---------- External displays: any number of monitors, each showing its own thing ----------
// Each monitor gets its own window, its own source, its own sound setting and its own picture link.
const dispCanvas = $('dispCanvas'), dctx = dispCanvas.getContext('2d', { alpha: false }); dctx.imageSmoothingQuality = 'high';
const SRC_NAMES = { live: 'Output', preview: 'Preview', media: 'Video/photo', web: 'Web page', pattern: 'Test pattern', black: 'Black', off: 'off' };
const isPicture = (s) => s === 'live' || s === 'preview' || s === 'media' || s === 'web';
const screens = new Map(); // display id -> screen
let activeId = null, dispLast = 0;
const activeScreen = () => screens.get(activeId) || null;
const openScreens = () => [...screens.values()].filter((s) => s.open);
const screenClip = (s) => (s && s.img) || pb.clip || selClipId; // a photo on that screen, or the loaded video
const extFps = () => Math.min(60, Math.max(24, Number($('fps').value) || 30)); // the external screens move as smoothly as the stream
function mkScreen(d) {
  const cv = document.createElement('canvas'); cv.width = 1920; cv.height = 1080; // full HD, matching the Output
  const ctx = cv.getContext('2d', { alpha: false }); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  return { id: d.id, label: d.label, isMain: d.isMain, open: false, armed: 'live', sent: 'off', img: null, mute: false, link: { pc: null, ready: false }, cv, ctx, last: 0 };
}
// Names and hidden screens are remembered between runs.
const screenPrefs = readStore('screenPrefs', {});
const saveScreenPrefs = () => { try { localStorage.setItem('screenPrefs', JSON.stringify(screenPrefs)); } catch (e) { /* ignore */ } };
const isHiddenScreen = (s) => !!(screenPrefs[s.id] && screenPrefs[s.id].hidden);
const visibleScreens = () => [...screens.values()].filter((s) => !isHiddenScreen(s));
function screenName(s) { const p = screenPrefs[s.id]; return (p && p.name) || screenShort(s); }
function pickActiveScreen() {
  const cur = screens.get(activeId);
  if (cur && !isHiddenScreen(cur)) return;
  const vis = visibleScreens();
  const first = vis.find((s) => !s.isMain) || vis[0];
  activeId = first ? first.id : null;
}
async function refreshScreens() {
  const list = await window.api.listDisplays();
  list.forEach((d) => { const s = screens.get(d.id); if (s) { s.label = d.label; s.isMain = d.isMain; } else screens.set(d.id, mkScreen(d)); });
  [...screens.keys()].forEach((id) => { if (!list.some((d) => d.id === id)) { stopLink(screens.get(id), false); screens.delete(id); } });
  pickActiveScreen();
  renderScreens(); renderScreenManager(); updateDispUI();
}
function renameScreen(s) {
  showModal('Rename this screen', `<p>${esc(screenShort(s))}</p><input type="text" id="renameIn" maxlength="40" placeholder="${esc(screenShort(s))}" value="${esc((screenPrefs[s.id] && screenPrefs[s.id].name) || '')}"><div class="small">Leave it empty to go back to the original name.</div>`, [
    { label: 'Cancel', cls: 'ghost' },
    { label: 'Save name', cls: 'primary', onClick: () => {
      const v = $('renameIn').value.trim().slice(0, 40);
      screenPrefs[s.id] = Object.assign({}, screenPrefs[s.id], { name: v });
      saveScreenPrefs(); renderScreens(); renderScreenManager(); updateDispUI();
    } },
  ]);
  const input = $('renameIn');
  input.onkeydown = (e) => { if (e.key === 'Enter') { const ok = $('mBtns').lastChild; if (ok) ok.click(); } }; // Enter saves
  input.focus(); input.select();
}
function setScreenHidden(s, hide) {
  if (hide && s.open) closeScreen(s); // a hidden screen is never left showing something
  screenPrefs[s.id] = Object.assign({}, screenPrefs[s.id], { hidden: hide });
  saveScreenPrefs(); pickActiveScreen();
  renderScreens(); renderScreenManager(); updateDispUI(); updateMediaUI();
}
function renderScreenManager() {
  const box = $('screenManage');
  if (!box) return;
  box.innerHTML = '';
  if (!screens.size) box.innerHTML = '<div class="small">No monitors found.</div>';
  screens.forEach((s) => {
    const hid = isHiddenScreen(s), c = mk('div', 'scard manage' + (hid ? ' dim' : ''));
    c.innerHTML = `<div class="sname">${esc(screenName(s))}${hid ? ' <em>hidden</em>' : ''}</div><div class="sstat">${esc(screenShort(s))}${s.isMain ? ' - this is the main screen' : ''}</div>`;
    const acts = mk('div', 'sacts');
    const rn = mk('button', 'small', 'Rename'); rn.onclick = () => renameScreen(s);
    const hd = mk('button', 'small', hid ? 'Show' : 'Hide'); hd.onclick = () => setScreenHidden(s, !hid);
    acts.appendChild(rn); acts.appendChild(hd); c.appendChild(acts);
    box.appendChild(c);
  });
}
$('btnScreensManage').onclick = () => openSettings('screens');
$('btnScreensRefresh').onclick = refreshScreens;
function drawBars(ctx, w, h) {
  const cols = ['#fff', '#ff0', '#0ff', '#0f0', '#f0f', '#f00', '#00f'];
  cols.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(i * w / 7, 0, w / 7 + 1, h * 0.7); });
  const g = ctx.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#000'); g.addColorStop(1, '#fff');
  ctx.fillStyle = g; ctx.fillRect(0, h * 0.7, w, h * 0.12);
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.font = `bold ${h * 0.07}px "Segoe UI", Arial`;
  ctx.fillText('TEST PATTERN', w / 2, h * 0.93); ctx.textAlign = 'left';
}
function drawSource(ctx, src, w, h, clipId) {
  if (src === 'live') { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h); ctx.drawImage(liveCanvas, 0, 0, w, h); }
  else if (src === 'preview') drawList(ctx, preview.items.map((i) => ({ i, a: 1 })), w, h);
  else {
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
    if (src === 'media') {
      if (clipId) drawClipFrame(ctx, clipId, 0, 0, w, h);
      else { ctx.fillStyle = '#666'; ctx.textAlign = 'center'; ctx.font = `${h * 0.05}px "Segoe UI", Arial`; ctx.fillText('Pick a video or photo in Videos & Photos', w / 2, h / 2); ctx.textAlign = 'left'; }
    } else if (src === 'web') drawWebFrame(ctx, 0, 0, w, h);
    else if (src === 'pattern') drawBars(ctx, w, h);
  }
}
function drawDisplayFrames(now) {
  if (view === 'TV' && now - dispLast >= 30) {
    dispLast = now;
    const s = activeScreen();
    if (s) drawSource(dctx, s.armed, dispCanvas.width, dispCanvas.height, s.armed === 'media' ? selClipId : null);
    else { dctx.fillStyle = '#000'; dctx.fillRect(0, 0, dispCanvas.width, dispCanvas.height); }
    if (s && s.armed === 'web') drawWebRing(dctx, dispCanvas);
  }
  if (view === 'Settings' && settingsPage === 'cam') drawCropEditor();
  if (view === 'Settings' && settingsPage === 'lower') drawLookSample('name', now);
  if (view === 'Settings' && settingsPage === 'cards') drawLookSample('card', now);
  screens.forEach((s) => {
    if (s.link.pc && isPicture(s.sent) && now - s.last >= 1000 / extFps() - 3) {
      s.last = now; drawSource(s.ctx, s.sent, s.cv.width, s.cv.height, screenClip(s));
      if (s.fade && s.fcv) { // the old picture melts away over the new one
        if (!s.fade.start) s.fade.start = now;
        const t = (now - s.fade.start) / s.fade.dur;
        if (t >= 1) s.fade = null; else { s.ctx.globalAlpha = 1 - t * t * (3 - 2 * t); s.ctx.drawImage(s.fcv, 0, 0); s.ctx.globalAlpha = 1; }
      }
    }
  });
}

// ----- the private link to each external window -----
// Chromium starts a local picture link at a very low bitrate and only slowly climbs, which looks soft and blocky. Ask for a high floor and start so it is sharp straight away.
function boostSdp(sdp) {
  const lines = sdp.split('\r\n'), vpt = new Set(), hasFmtp = new Set();
  lines.forEach((l) => { let m = /^a=rtpmap:(\d+) (VP8|VP9|H264|AV1)\//.exec(l); if (m) vpt.add(m[1]); m = /^a=fmtp:(\d+) /.exec(l); if (m) hasFmtp.add(m[1]); });
  const x = 'x-google-min-bitrate=8000;x-google-start-bitrate=12000;x-google-max-bitrate=20000', out = [];
  lines.forEach((l) => {
    const f = /^a=fmtp:(\d+) /.exec(l);
    if (f && vpt.has(f[1])) { out.push(l + ';' + x); return; }
    out.push(l);
    const r = /^a=rtpmap:(\d+) (VP8|VP9|H264|AV1)\//.exec(l);
    if (r && !hasFmtp.has(r[1])) out.push(`a=fmtp:${r[1]} ${x}`);
  });
  return out.join('\r\n');
}
function stopLink(s, tell = true) {
  if (!s) return;
  if (s.link.pc) { try { s.link.pc.close(); } catch (e) { /* ignore */ } }
  s.link.pc = null;
  if (tell && s.open) window.api.rtcSignal(s.id, { type: 'close' });
}
async function startLink(s) {
  if (!s.link.ready) return;
  stopLink(s, false);
  try {
    const m = ensureMixer();
    const fps = extFps();
    const stream = s.cv.captureStream(fps);
    stream.getVideoTracks().forEach((t) => { try { t.contentHint = 'detail'; } catch (e) { /* ignore */ } }); // keep it sharp (text, lower thirds) rather than trading detail for speed
    m.tvDest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    const pc = new RTCPeerConnection({ iceServers: [] });
    s.link.pc = pc;
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    pc.onicecandidate = (e) => { if (e.candidate) window.api.rtcSignal(s.id, { type: 'ice', candidate: e.candidate.toJSON() }); };
    const offer = await pc.createOffer();
    offer.sdp = boostSdp(offer.sdp);
    await pc.setLocalDescription(offer);
    window.api.rtcSignal(s.id, { type: 'offer', sdp: offer.sdp });
    pc.getSenders().filter((x) => x.track && x.track.kind === 'video').forEach(async (x) => {
      try { const p = x.getParameters(); if (!p.encodings || !p.encodings.length) p.encodings = [{}]; Object.assign(p.encodings[0], { maxBitrate: 20e6, maxFramerate: fps, scaleResolutionDownBy: 1, priority: 'high', networkPriority: 'high' }); p.degradationPreference = 'maintain-resolution'; await x.setParameters(p); } catch (e) { /* ignore */ }
    });
    log('External display picture link started: ' + s.label);
  } catch (e) { banner('Could not start the picture for that screen: ' + e.message); stopLink(s); }
}
let rtcQueue = Promise.resolve();
window.api.on('rtc:signal', (p) => {
  const s = screens.get(p.id), m = p.msg;
  if (!s) return;
  rtcQueue = rtcQueue.then(async () => {
    if (m.type === 'ready') { s.link.ready = true; if (s.open) applyScreen(s, false); } // the window is up: show what is selected
    else if (m.type === 'answer' && s.link.pc) await s.link.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
    else if (m.type === 'ice' && s.link.pc) await s.link.pc.addIceCandidate(m.candidate);
  }).catch((e) => log('External link: ' + e.message));
});

// ----- opening, closing, sending -----
function pushScreen(s) { window.api.setTv(s.id, { mode: isPicture(s.sent) ? 'stream' : s.sent, text: '', mute: s.mute }); }
function screenNotOpen(s) {
  showModal('That screen is not open', '<p>Open the screen first. Use Open on the screen in the list.</p>', [
    { label: 'Cancel', cls: 'ghost' }, ...(s ? [{ label: 'Open it now', cls: 'primary', onClick: () => openScreen(s) }] : []),
  ]);
}
async function openScreen(s, opts) {
  const go = async () => {
    const r = await window.api.openTv(s.id);
    if (r.ok) { s.open = true; s.link.ready = false; s.sent = 'off'; } // shows what is selected as soon as the window says it is ready
    else banner('Could not open that screen: ' + r.error);
    updatePills(); renderScreens(); updateDispUI();
    return !!r.ok;
  };
  if (s.isMain && !(opts && opts.auto)) { showModal('Main screen', '<p>That is your main screen, so it opens as a small test window instead of covering this app.</p>', [{ label: 'Cancel', cls: 'ghost' }, { label: 'Open test window', cls: 'primary', onClick: go }]); return false; }
  return go();
}
// SEND opens the screen by itself when it is off, and waits until its window is ready to show a picture. Nobody has to press Open first.
async function ensureScreenOpen(s) {
  if (s.open) return true;
  if (!(await openScreen(s, { auto: true }))) return false;
  for (let i = 0; i < 100 && s.open && !s.link.ready; i++) await new Promise((r) => setTimeout(r, 50));
  return s.open;
}
function closeScreen(s) { window.api.closeTv(s.id); }
window.api.on('tv:closed', (id) => {
  const s = screens.get(id);
  if (!s) return;
  s.open = false; s.link.ready = false; stopLink(s, false); s.sent = 'off';
  applyAudioMode(); updatePills(); renderScreens(); updateDispUI();
});
const mediaInUse = () => { const b = liveBase(); return (b && b.type === 'media') || openScreens().some((s) => s.sent === 'media'); };
// interactive = the person pressed SEND (so explain problems); otherwise it is the screen opening
let extFade = readStore('extFade', 'fade') === 'cut' ? 'cut' : 'fade'; // how an external screen changes: 'fade' (smooth) or 'cut' (at once)
const screenKey = (s) => s.sent + ':' + (s.sent === 'media' ? screenClip(s) : '');
function startScreenFade(s, fromPicture) { // keep a copy of what is on the screen now; the new picture is faded in over it
  if (!s.fcv) { s.fcv = document.createElement('canvas'); s.fcv.width = s.cv.width; s.fcv.height = s.cv.height; }
  const c = s.fcv.getContext('2d'); c.globalAlpha = 1; c.fillStyle = '#000'; c.fillRect(0, 0, s.fcv.width, s.fcv.height);
  if (fromPicture) c.drawImage(s.cv, 0, 0);
  s.fade = { start: 0, dur: 700 }; // the clock starts with the first new frame
}
function applyScreen(s, interactive) {
  const prevKey = screenKey(s), wasPicture = isPicture(s.sent) && !!s.link.pc;
  let src = s.armed;
  if (src === 'media') {
    const sc = clipById(selClipId);
    if (!sc && !pb.clip) { if (interactive) { showModal('Nothing chosen', '<p>Pick a video or photo in Videos &amp; Photos first.</p>', [{ label: 'OK', cls: 'primary' }]); return; } src = 'black'; }
    else if (sc && sc.kind === 'image') s.img = sc.id; // a photo never touches the video player
    else { s.img = null; if (selClipId && selClipId !== pb.clip) loadClip(selClipId); } // loaded paused: it only plays when Play is pressed
  }
  if (src === 'web' && !web.on) { if (interactive) { showModal('No web page yet', '<p>Type a web address and press Load first.</p>', [{ label: 'OK', cls: 'primary' }]); return; } src = 'black'; }
  const was = s.sent;
  if (was === 'media' && src !== 'media' && pb.target === 'tv' && !openScreens().some((o) => o !== s && o.sent === 'media')) { try { curPlayer().el.pause(); } catch (e) { /* ignore */ } }
  s.sent = src; s.picked = false;
  if (isPicture(src) && extFade === 'fade' && screenKey(s) !== prevKey) startScreenFade(s, wasPicture); else if (!isPicture(src) || extFade === 'cut') s.fade = null;
  pushScreen(s);
  if (isPicture(src)) { if (!s.link.pc) startLink(s); } else stopLink(s);
  applyAudioMode(); updatePills();
  log(`External display ${screenName(s)}: ${SRC_NAMES[src]}`);
  renderScreens(); updateDispUI(); updateMediaUI();
}
// The things SEND needs before it can put the chosen source up; says what is missing in words.
function screenSourceOk(s) {
  if (s.armed === 'media' && !clipById(selClipId) && !pb.clip) { showModal('Nothing chosen', '<p>Pick a video or photo in Videos &amp; Photos first.</p>', [{ label: 'OK', cls: 'primary' }]); return false; }
  if (s.armed === 'web' && !web.on) { showModal('No web page yet', '<p>Type a web address and press Load first.</p>', [{ label: 'OK', cls: 'primary' }]); return false; }
  return true;
}
async function sendScreen(s) {
  s = s || activeScreen();
  if (!s) { showModal('No screen', '<p>No external monitor was found. Plug one in and press Refresh in Settings > Status &amp; log.</p>', [{ label: 'OK', cls: 'primary' }]); return; }
  if (!s.open) { // first send: open the screen, then show what is chosen
    if (!screenSourceOk(s)) return;
    if (!(await ensureScreenOpen(s))) return;
  }
  applyScreen(s, true);
}
function screenShort(s) { return s.label.replace(/ - MAIN SCREEN/, '').replace(/ at \(.*\)/, '').replace(/\s*-?\s*\d{3,5}\s*[x\u00d7]\s*\d{3,5}/i, '').trim() || s.label; } // just the monitor's name: no size, no position
function renderScreens() {
  const box = $('screenList');
  box.innerHTML = '';
  if (!screens.size) box.innerHTML = '<div class="small">No monitors found.</div>';
  else if (!visibleScreens().length) box.innerHTML = '<div class="small">All screens are hidden. Show them again in Settings &gt; Screens.</div>';
  visibleScreens().forEach((s, idx) => {
    const c = mk('div', 'scard' + (s.id === activeId ? ' on' : '') + (s.open ? ' live' : ''));
    c.innerHTML = `<span class="sdot" aria-hidden="true"></span><div class="stext"><div class="sname"><span class="snum">${idx + 1}</span><span class="snm">${esc(screenName(s))}</span></div><div class="sstat">${s.open ? 'ON - ' + SRC_NAMES[s.sent] : 'OFF'}${s.isMain ? ' - this PC' : ''}</div></div>`;
    const b = mk('button', s.open ? '' : 'primary', s.open ? 'Close' : 'Open');
    b.onclick = (e) => { e.stopPropagation(); if (s.open) closeScreen(s); else openScreen(s); };
    c.appendChild(b);
    c.onclick = () => { activeId = s.id; renderScreens(); updateDispUI(); updateMediaUI(); };
    box.appendChild(c);
  });
}
// Is something different chosen from what is on this screen? (A different source, or a different video / photo.) A screen that is off has nothing on it, so anything picked counts.
function screenDiffers(s) {
  if (!s) return false;
  if (!s.open) return !!s.picked;
  if (s.armed !== s.sent) return true;
  if (s.armed === 'media') { const shown = s.img || pb.clip; return !!selClipId && selClipId !== shown; }
  return false;
}
function updateDispUI() {
  const s = activeScreen(), n = openScreens().length;
  document.querySelectorAll('#viewTV .srcs button').forEach((b) => b.classList.toggle('on', !!s && b.dataset.src === s.armed));
  $('btnDispSend').disabled = !s;
  $('screenAudio').checked = !!s && !s.mute; $('screenAudio').disabled = !s;
  const differs = screenDiffers(s), pickedName = s && s.armed === 'media' && clipById(selClipId) ? clipById(selClipId).name : '';
  const nm = s ? screenName(s) : 'No screen';
  $('btnDispSend').classList.toggle('ready', differs);
  $('dispSendMain').textContent = 'SEND';
  $('dispSendSub').textContent = !s ? 'No screen' : differs ? (pickedName || SRC_NAMES[s.armed]) : 'Already on screen';
  $('dispNow').textContent = n ? `${n} on` : 'Off';
  $('tvDot').className = 'dot' + (s && s.open ? ' green' : '');
  $('tvBadge').textContent = s ? `${nm.toUpperCase()} - ${s.open ? 'ON' : 'OFF'}` : 'NO SCREEN';
  $('screenAudioLbl').textContent = 'Sound on this screen';
  { const isWeb = !!s && s.armed === 'web'; $('tvNote').textContent = !s ? (screens.size ? 'All screens are hidden. Show one in Settings.' : 'No external monitor found.') : isWeb ? 'Click, scroll and type on the picture to use the page.' : ''; }
  $('btnDisplay').classList.toggle('live', n > 0);
  $('viewTV').classList.toggle('mediamode', !!s && s.armed === 'media'); try { fitTv(); } catch (e) { /* start-up */ }
  { const isWeb = !!s && s.armed === 'web'; $('viewTV').classList.toggle('webmode', isWeb); $('tvWebBox').hidden = !isWeb; updateWebUI(); }
  markOnScreen();
}
document.querySelectorAll('#viewTV .srcs button').forEach((b) => { b.onclick = () => { const s = activeScreen(); if (!s) return; s.armed = b.dataset.src; s.picked = true; updateDispUI(); updateMediaUI(); }; });
$('btnDisplay').onclick = () => setView('TV');
// External page, video / photo view: the picture sits above the list of media. The picture scales with the space, and the bar between them can be dragged to give the list or the picture more room.
let tvPrevW = Number(readStore('tvPrevW', 0)) || 0; // 0 = automatic
function tvLimits() {
  const pm = document.querySelector('#viewTV .pagemain'), H = pm.clientHeight, W = pm.clientWidth;
  const chrome = 28 + 8 * 2 + 12; // padding, two gaps, the drag bar
  return { lo: 240, hi: Math.max(240, Math.min(W - 40, (H - chrome - 130) * 16 / 9)), auto: Math.min(640, (H - chrome - 230) * 16 / 9) };
}
function fitTv() {
  const v = $('viewTV'); if (v.hidden || !v.classList.contains('mediamode')) return;
  const L = tvLimits(); v.style.setProperty('--tvw', Math.round(Math.max(L.lo, Math.min(tvPrevW || L.auto, L.hi))) + 'px');
}
window.addEventListener('resize', fitTv);
{
  const bar = $('tvSplit');
  const set = (w, save) => { const L = tvLimits(); tvPrevW = w ? Math.round(Math.max(L.lo, Math.min(w, L.hi))) : 0; if (save) { try { localStorage.setItem('tvPrevW', JSON.stringify(tvPrevW)); } catch (e) { /* ignore */ } } fitTv(); };
  bar.addEventListener('pointerdown', (e) => {
    e.preventDefault(); bar.setPointerCapture(e.pointerId); bar.classList.add('drag');
    const move = (ev) => { const top = document.querySelector('#viewTV .stagebox').getBoundingClientRect().top; set((ev.clientY - top - 14) * 16 / 9, false); };
    const up = () => { bar.classList.remove('drag'); bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up); set(tvPrevW, true); };
    bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
  });
  bar.addEventListener('dblclick', () => set(0, true));
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { const cur = tvPrevW || tvLimits().auto; set(cur + (e.key === 'ArrowDown' ? 40 : -40), true); e.preventDefault(); } // down = bigger picture
    else if (e.key === 'Home' || e.key === 'Escape') { set(0, true); e.preventDefault(); }
  });
}
$('btnDispSend').onclick = () => sendScreen();
function syncFadeSeg() {
  const seg = $('fadeSeg'); seg.dataset.mode = extFade;
  seg.querySelectorAll('button').forEach((b) => { b.classList.toggle('on', b.dataset.f === extFade); b.setAttribute('aria-pressed', String(b.dataset.f === extFade)); });
}
document.querySelectorAll('#fadeSeg button').forEach((b) => { b.onclick = () => { extFade = b.dataset.f === 'cut' ? 'cut' : 'fade'; try { localStorage.setItem('extFade', JSON.stringify(extFade)); } catch (e) { /* ignore */ } syncFadeSeg(true); }; });
syncFadeSeg();
$('screenAudio').onchange = () => { const s = activeScreen(); if (!s) return; s.mute = !$('screenAudio').checked; if (s.open) pushScreen(s); };
$('btnDispPlay').onclick = () => togglePlay('tv');
$('btnDispRestart').onclick = () => { const p = curPlayer(); if (p.clip === selClipId) p.el.currentTime = 0; };
$('btnTvRefresh').onclick = refreshScreens;

// ---------- encoders ----------
const ENC_LABELS = {
  h264_nvenc: 'NVIDIA graphics card (NVENC)',
  h264_amf: 'AMD graphics card (AMF)',
  h264_qsv: 'Intel graphics (QuickSync)',
  libx264: 'CPU only (x264) - heavier on the PC',
};
let encoderChecked = false;
$('btnFF').onclick = async () => {
  $('ffInfo').textContent = 'Checking this PC...';
  const r = await window.api.checkFfmpeg();
  if (!r.found) { const m = 'ffmpeg NOT FOUND. Close the app and run START.bat again so it can download it.'; $('ffInfo').textContent = m; log(m); return; }
  const sel = $('encoder');
  sel.innerHTML = '';
  r.working.forEach((e) => sel.add(new Option(ENC_LABELS[e], e)));
  sel.add(new Option(ENC_LABELS.libx264, 'libx264'));
  if (saved.encoder && [...sel.options].some((o) => o.value === saved.encoder)) sel.value = saved.encoder;
  else sel.value = r.working.length ? r.working[0] : 'libx264';
  encoderChecked = true;
  saveSettings();
  let msg;
  if (r.working.length) msg = `${r.version.split(' Copyright')[0]}. Working graphics encoder: ${r.working.map((e) => ENC_LABELS[e]).join(', ')}. Selected: ${ENC_LABELS[sel.value]}.`;
  else {
    msg = `${r.version.split(' Copyright')[0]}. NO graphics-card encoder works on this PC, so the CPU encoder is selected.`;
    banner('No graphics-card encoder works on this PC (the CPU encoder was selected). Update the graphics driver, then double-click RESET-FFMPEG.bat.');
    (r.failed || []).forEach((f) => log(`${f.name} failed: ${f.msg}`));
  }
  $('ffInfo').textContent = msg;
  log('Encoder check: ' + msg);
};
$('btnRecs').onclick = () => window.api.openRecordings();
async function showRecDir() { $('recDirText').textContent = await window.api.recDir(); }
$('btnRecChoose').onclick = async () => { const r = await window.api.chooseRecDir(); if (r.ok) { try { localStorage.setItem('recDir', r.dir); } catch (e) { /* ignore */ } } showRecDir(); };
$('btnRecDefault').onclick = async () => { try { localStorage.removeItem('recDir'); } catch (e) { /* ignore */ } await window.api.setRecDir(''); showRecDir(); };
$('outMode').addEventListener('change', () => { if (!streaming) $('btnStream').textContent = startText(); updatePills(); });

// ---------- streaming ----------
let recorder = null, outStream = null, chain = Promise.resolve();
let streaming = false, userStopped = false, streamStart = 0, samples = [], lastRecording = '';
// Getting the stream back by itself: after a dropped connection, or after the app restarts mid-stream.
let rc = null, lastStreamOpts = null, recSegments = []; // recSegments = the recording pieces of this stream, joined when it ends // rc = { tries, okAt, timer, waiting } while a live stream is being kept alive
const RECONNECT_TRIES = 36, RECONNECT_WAIT = 5000, RESUME_KEY = 'resumeStream', RESUME_MAX_AGE = 3 * 60 * 1000;
const rememberSession = () => { try { localStorage.setItem(RESUME_KEY, JSON.stringify({ ts: Date.now(), dest: currentDest, opts: lastStreamOpts, broadcast: currentBroadcast, segments: recSegments })); } catch (e) { /* ignore */ } };
const forgetSession = () => { try { localStorage.removeItem(RESUME_KEY); } catch (e) { /* ignore */ } };
setInterval(() => { if (streaming && lastStreamOpts) rememberSession(); }, 10000); // so a restart can tell the stream was running a moment ago
window.addEventListener('beforeunload', () => { forgetSession(); if (window.flushStore) window.flushStore(); }); // a normal close never resumes
let latestMetrics = { cpu: 0, ff: {} };

function pickMime() {
  return ['video/webm;codecs=h264,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
}
let ytState = { hasClient: false, signedIn: false, channel: '' };
let currentDest = 'none', currentBroadcast = null;
$('pStream').onclick = () => window.api.ytOpenLive(streaming && currentBroadcast ? currentBroadcast.broadcastId : null);
$('pStream').onkeydown = (e) => { if (e.key === 'Enter') window.api.ytOpenLive(streaming && currentBroadcast ? currentBroadcast.broadcastId : null); };
let viewerCount = null, diskWarned = 0; // people watching on YouTube; how serious the last low-disk warning was
async function pollViewers() {
  if (!streaming || !currentBroadcast || currentDest !== 'youtube') { if (viewerCount !== null) { viewerCount = null; updateLiveStats(); } return; }
  try { const r = await window.api.ytViewers(currentBroadcast.broadcastId); viewerCount = r && r.ok && r.viewers !== null && r.viewers !== undefined ? r.viewers : null; } catch (e) { viewerCount = null; }
  updateLiveStats();
}
setInterval(pollViewers, 30000);
// Low disk space, only while something is being saved: a banner once at each level, nothing else.
async function checkDisk() {
  if (!streaming || !(currentDest === 'record' || currentDest === 'file' || outMode() === 'both')) { diskWarned = 0; return; }
  let free = null; try { free = await window.api.diskFree(); } catch (e) { return; } // free bytes where recordings go, or null
  if (free === null || free === undefined) return;
  const gb = free / 1e9;
  if (gb < 5 && diskWarned < 2) { diskWarned = 2; banner(`Disk space is very low: about ${gb.toFixed(1)} GB left where recordings are saved. Free up space soon or the recording may stop.`); }
  else if (gb < 15 && diskWarned < 1) { diskWarned = 1; banner(`Low disk space: about ${gb.toFixed(1)} GB left where recordings are saved. A long service may not fit.`); }
}
setInterval(checkDisk, 60000);
// What pressing Start does: stream and keep a backup copy, stream only, or just record to this PC.
const outMode = () => $('outMode').value;
const recordOnly = () => outMode() === 'record';
const startText = () => (recordOnly() ? 'START RECORDING' : 'START STREAM');
const stopText = () => (recordOnly() ? 'STOP RECORDING' : 'STOP STREAM');
function effectiveDest() {
  if (recordOnly()) return 'record';
  if (ytState.signedIn) return 'youtube'; // once connected, YouTube is the destination and the manual choices are hidden
  const m = $('destMode').value;
  if (m === 'file') return 'file';
  if (m === 'rtmp') return $('url').value.trim() && $('key').value.trim() ? 'rtmp' : 'none';
  if (ytState.signedIn) return 'youtube';
  return $('url').value.trim() && $('key').value.trim() ? 'rtmp' : 'none';
}
function ytTemplate() {
  return { title: $('ytTitle').value, description: $('ytDesc').value, privacy: $('ytPrivacy').value, dvr: $('ytDvr').checked, latency: $('ytLatency').value };
}
function readStreamOpts() {
  const d = effectiveDest();
  return {
    dest: d === 'file' ? 'file' : d === 'record' ? 'record' : 'rtmp', url: $('url').value.trim(), key: $('key').value.trim(), encoder: $('encoder').value,
    bitrate: Number($('bitrate').value) || 6000, fps: Number($('fps').value) || 30, record: outMode() !== 'stream',
  };
}

// ---------- scheduled stream details ----------
// The YouTube card holds the default title, description and who can watch. A schedule replaces them on its days, between its two times.
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
let schedules = readStore('streamSchedules', []);
if (!Array.isArray(schedules)) schedules = [];
let schedEditing = null; // the id being edited, or null for a new one
const clock = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const schedWhen = (s) => `${s.days.map((d) => DAY_NAMES[d]).join(', ')}, ${clock(s.from)} to ${clock(s.to)}`;
function matchingSchedules(now = new Date()) {
  const t = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return schedules.filter((s) => s.days.includes(now.getDay()) && t >= s.from && t <= s.to);
}
function storeSchedules() { localStorage.setItem('streamSchedules', JSON.stringify(schedules)); }
function drawSchedules() {
  $('schedList').innerHTML = schedules.map((s) => `<div class="schedrow"><span><b>${esc(s.title)}</b><small>${esc(schedWhen(s))}</small></span><button data-edit="${s.id}">Edit</button><button data-del="${s.id}">Delete</button></div>`).join('');
}
function editSchedule(s) {
  schedEditing = s ? s.id : null;
  const v = s || { days: [], from: '', to: '', title: $('ytTitle').value, description: $('ytDesc').value, privacy: $('ytPrivacy').value };
  $('schedDays').innerHTML = DAY_NAMES.map((n, i) => `<label class="check"><input type="checkbox" value="${i}"${v.days.includes(i) ? ' checked' : ''}> ${n}</label>`).join('');
  $('schedFrom').value = v.from; $('schedTo').value = v.to; $('schedTitle').value = v.title; $('schedDesc').value = v.description;
  $('schedPrivacy').innerHTML = $('ytPrivacy').innerHTML; $('schedPrivacy').value = v.privacy;
  $('schedError').textContent = ''; $('schedForm').hidden = false; $('btnSchedAdd').hidden = true;
}
function closeScheduleForm() { $('schedForm').hidden = true; $('btnSchedAdd').hidden = false; }
$('btnSchedAdd').onclick = () => editSchedule(null);
$('btnSchedCancel').onclick = closeScheduleForm;
$('btnSchedSave').onclick = () => {
  const s = {
    id: schedEditing || Date.now(), days: [...$('schedDays').querySelectorAll('input:checked')].map((c) => Number(c.value)),
    from: $('schedFrom').value, to: $('schedTo').value, title: $('schedTitle').value.trim(), description: $('schedDesc').value, privacy: $('schedPrivacy').value,
  };
  const problem = !s.days.length ? 'Pick at least one day.' : !s.from || !s.to ? 'Set both times.' : s.to <= s.from ? '"To" must be later than "From".' : !s.title ? 'Type a title.' : '';
  if (problem) { $('schedError').textContent = problem; return; }
  const i = schedules.findIndex((x) => x.id === s.id);
  if (i < 0) schedules.push(s); else schedules[i] = s;
  storeSchedules(); drawSchedules(); closeScheduleForm();
};
$('schedList').onclick = (e) => {
  const { edit, del } = e.target.dataset;
  if (edit) editSchedule(schedules.find((s) => s.id === Number(edit)));
  if (!del) return;
  const s = schedules.find((x) => x.id === Number(del));
  showModal('Delete this schedule?', `<p>${esc(s.title)}: ${esc(schedWhen(s))}</p>`, [
    { label: 'Keep it', cls: 'ghost' },
    { label: 'Delete', cls: 'primary', onClick: () => { schedules = schedules.filter((x) => x !== s); storeSchedules(); drawSchedules(); closeScheduleForm(); } },
  ]);
};
drawSchedules();

async function requestStart() {
  const o = readStreamOpts();
  const dest = effectiveDest();
  const lines = [];
  const add = (state, title, sub) => lines.push({ state, title, sub: sub || '' });
  const rec = o.record && dest !== 'file';
  // Plain words only: each line says what will happen, or what to fix.
  add(videoReady ? 'ok' : 'no', videoReady ? 'Camera is ready' : 'The camera is not on', videoReady ? '' : 'Open Settings and press Start camera.');
  if (!audioTrack) add('wn', 'No sound source picked', 'People watching will not hear anything. Pick one in Settings.');
  else if (audioDb > -75) add('ok', 'Sound is coming in', '');
  else add('wn', 'The sound is very quiet', 'Check that the right microphone or mixer is picked, and that it is turned up.');
  const matches = dest === 'youtube' ? matchingSchedules() : [];
  // Streams already scheduled on YouTube. No list, no dropdown; a slow or failed answer must not hold up going live.
  let upcoming = [];
  if (dest === 'youtube' && !($('ytUpcomingOutside').checked && matches.length)) {
    try {
      const r = await Promise.race([window.api.ytUpcoming(), new Promise((res) => setTimeout(() => res(null), 6000))]);
      if (r && r.ok && Array.isArray(r.list)) upcoming = r.list;
      else log('Could not get the upcoming YouTube streams' + (r && r.error ? ': ' + r.error : '.'));
    } catch (e) { log('Could not get the upcoming YouTube streams: ' + e.message); }
  }
  if (dest === 'youtube') {
    const title = !upcoming.length && matches.length === 1 ? ` Title: ${await window.api.ytExpand(matches[0].title)}` : '';
    add('ok', 'Going live on YouTube', `Signed in as ${ytState.channel}.${title}`);
  } else if (dest === 'record') add('ok', 'Recording only', 'Nothing is sent to the internet.');
  else if (dest === 'rtmp') add('ok', 'Going live with your own stream address', '');
  else if (dest === 'file') add('wn', 'This is only a test', 'It saves a file on this computer. Nobody can watch it.');
  else add('no', 'Nowhere to send the stream yet', 'Open Settings > Stream and sign in with YouTube.');
  if (rec) {
    const free = await window.api.diskFree();
    const where = await window.api.recDir();
    const what = dest === 'record' ? 'The recording' : 'A backup copy';
    if (free !== null && free < 10e9) add('wn', `${what} will be saved, but this computer is nearly full`, `Only ${(free / 1e9).toFixed(1)} GB is free. Free up some space first if you can.`);
    else add('ok', `${what} will be saved on this computer`, `In: ${where}`);
  }
  if (userMuted) add('wn', 'The sound is muted', 'People watching will not hear anything. Unmute it in the audio panel.');
  const blocked = lines.some((l) => l.state === 'no'), warned = lines.some((l) => l.state === 'wn');
  const icon = { ok: '&#10003;', wn: '!', no: '&#10005;' };
  const head = blocked ? 'A few things need fixing first.' : warned ? 'Almost ready. Have a quick look at the yellow items.' : 'Everything looks good.';
  const html = `<div class="sd-head ${blocked ? 'no' : warned ? 'wn' : 'ok'}">${head}</div>` + lines.map((l) => `<div class="sd-row ${l.state}"><span class="sd-ic">${icon[l.state]}</span><span class="sd-tx"><b>${esc(l.title)}</b>${l.sub ? `<small>${esc(l.sub)}</small>` : ''}</span></div>`).join('');
  // Inside one scheduled time: nothing to fill in. More than one: pick. None: the default details, ready to change for this stream only.
  let extra = '';
  if (dest === 'youtube' && !blocked && matches.length > 1) {
    extra = `<label>Which service?</label><select id="goPick">${matches.map((s, i) => `<option value="${i}">${esc(s.title)} (${esc(clock(s.from))} to ${esc(clock(s.to))})</option>`).join('')}</select>`;
  } else if (dest === 'youtube' && !blocked && !matches.length) {
    extra = `<label>Stream title</label><input type="text" id="goTitle" value="${esc($('ytTitle').value)}"><label>Description</label><textarea id="goDesc" rows="3">${esc($('ytDesc').value)}</textarea><label>Who can watch</label><select id="goPrivacy">${$('ytPrivacy').innerHTML}</select>`;
  }
  if (upcoming.length && !blocked) {
    const when = (t) => new Date(t).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    extra = `<label>Stream to</label><select id="goUpcoming"><option value="">New broadcast</option>${upcoming.map((u) => `<option value="${esc(u.id)}">${esc(u.title)} (${esc(when(u.start))})</option>`).join('')}</select><div id="goNew">${extra}</div>`;
  }
  // The details that will be sent, read when Go live is pressed.
  const details = () => {
    if (upcoming.length && $('goUpcoming') && $('goUpcoming').value) return { scheduledId: $('goUpcoming').value };
    if ($('goTitle') && extra) return { title: $('goTitle').value.trim() || $('ytTitle').value, description: $('goDesc').value, privacy: $('goPrivacy').value };
    const s = matches.length > 1 ? matches[Number($('goPick').value)] : matches[0];
    return s ? { title: s.title, description: s.description, privacy: s.privacy } : {};
  };
  const buttons = [{ label: 'Not yet', cls: 'ghost' }];
  if (blocked) buttons.push({ label: 'Open Settings', cls: 'primary', onClick: () => openSettings(dest === 'none' ? 'stream' : 'cam') });
  else buttons.push({ label: dest === 'file' ? 'Start the test' : dest === 'record' ? 'Start recording' : 'Go live', cls: 'primary', onClick: () => beginStream(details()) });
  showModal(blocked ? 'Not ready yet' : dest === 'record' ? 'Ready to record?' : 'Ready to go live?', html + extra, buttons);
  if ($('goPrivacy')) $('goPrivacy').value = $('ytPrivacy').value;
  if ($('goUpcoming')) $('goUpcoming').onchange = () => { $('goNew').hidden = !!$('goUpcoming').value; };
}

async function beginStream(details) {
  const o = readStreamOpts();
  const dest = effectiveDest();
  currentDest = dest; currentBroadcast = null;
  if (dest === 'youtube') {
    const picked = details && details.scheduledId;
    $('streamStatus').textContent = picked ? 'Connecting to your scheduled stream...' : 'Creating your YouTube broadcast...';
    const p = await (picked ? window.api.ytUseScheduled(picked) : window.api.ytPrepare(Object.assign(ytTemplate(), details)));
    if (!p.ok) { banner(p.error); $('streamStatus').textContent = 'Not streaming'; return; }
    currentBroadcast = p;
    o.url = p.url; o.key = p.key;
    log(`YouTube broadcast ${picked ? 'picked' : 'created'}: ${p.title} ${p.watchUrl}`);
  }
  const r = await window.api.startStream(o);
  if (!r.ok) { banner('Could not start: ' + r.error); if (currentBroadcast && !currentBroadcast.scheduled) window.api.ytEnd(currentBroadcast.broadcastId); return; }
  lastRecording = r.recording || ''; recSegments = r.recording ? [r.recording] : []; lastStreamOpts = Object.assign({}, o, { folder: r.folder || '' }); rc = { tries: 0, okAt: Date.now(), timer: null, waiting: false };
  log(`ffmpeg started (${r.encoder}) -> ${r.display}${r.recording ? ' + recording ' + r.recording : ''}`);
  startRecorder(o);
  rememberSession();
}

function startRecorder(o, resume) {
  outStream = liveCanvas.captureStream(o.fps);
  streamAudio = ensureMixer().streamDest.stream.getAudioTracks()[0].clone();
  outStream.addTrack(streamAudio);
  const mimeType = pickMime();
  recorder = new MediaRecorder(outStream, { mimeType, videoBitsPerSecond: 12e6, audioBitsPerSecond: 128e3 });
  chain = Promise.resolve();
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size) chain = chain.then(() => e.data.arrayBuffer()).then((b) => window.api.sendChunk(b));
  };
  recorder.onstop = async () => {
    await chain;
    await window.api.stopStream();
    outStream.getTracks().forEach((t) => t.stop());
    streamAudio = null;
  };
  recorder.start(200);
  sendStartedAt = Date.now();
  streaming = true; userStopped = false;
  if (!resume) { streamStart = Date.now(); samples = []; longFramesTotal = 0; diskWarned = 0; viewerCount = null; ehvSeen.clear(); ehvWarned = 0; setTimeout(checkDisk, 2500); setTimeout(pollViewers, 20000); }
  liveCanvas.classList.add('onair');
  const b = $('btnStream'); b.textContent = stopText(); b.classList.add('stop'); updateLiveStats();
  if (!resume) $('summary').textContent = recordOnly() ? 'Recording...' : 'Stream running...';
}

$('btnStream').onclick = () => {
  if (!streaming) { requestStart(); return; }
  showModal(currentDest === 'record' ? 'Stop recording?' : 'Stop the stream?', currentDest === 'record' ? '<p>The recording will be saved.</p>' : '<p>Viewers will see the stream end.</p>', [
    { label: currentDest === 'record' ? 'Keep recording' : 'Keep streaming', cls: 'ghost' },
    { label: currentDest === 'record' ? 'STOP RECORDING' : 'STOP STREAM', cls: 'primary', onClick: () => { userStopped = true; if (rc && rc.waiting) { clearTimeout(rc.timer); finalizeEnd({ code: 0 }); } else if (recorder && recorder.state !== 'inactive') recorder.stop(); } },
  ]);
};

// The connection dropped: quietly try again every few seconds, with the same address and key, and only speak up if it cannot be done.
const canReconnect = () => streaming && !userStopped && lastStreamOpts && (currentDest === 'youtube' || currentDest === 'rtmp');
function quietReconnect(e) {
  if (!rc) rc = { tries: 0, okAt: 0, timer: null, waiting: false };
  if (rc.okAt && Date.now() - rc.okAt > 30000) rc.tries = 0; // it had been healthy for a while, so this is a fresh drop
  if (rc.tries >= RECONNECT_TRIES) { finalizeEnd(e); return; }
  rc.tries++; rc.waiting = true; rc.okAt = 0;
  if (rc.tries === 1) log(`Stream connection lost (code ${e.code}${e.error ? ', ' + e.error : ''}). Trying to reconnect.`);
  if (recorder && recorder.state !== 'inactive') { try { recorder.stop(); } catch (err) { /* ignore */ } }
  $('streamStatus').textContent = 'Connection lost. Reconnecting...';
  clearTimeout(rc.timer);
  rc.timer = setTimeout(tryReconnect, RECONNECT_WAIT);
}
async function tryReconnect() {
  if (!rc || !rc.waiting) return;
  const r = await window.api.startStream(lastStreamOpts);
  if (!streaming || userStopped) { if (r.ok) window.api.stopStream(); return; } // the operator stopped it meanwhile
  if (!r.ok) { quietReconnect({ code: null, error: r.error }); return; }
  lastRecording = r.recording || lastRecording; if (r.recording) recSegments.push(r.recording);
  rc.waiting = false; rc.okAt = Date.now();
  $('streamStatus').textContent = '';
  log('Stream reconnected.');
  startRecorder(lastStreamOpts, true);
}
// After the app restarted in the middle of a stream (within a few minutes), go live again with the same broadcast, no questions asked.
async function resumeAfterRestart() {
  let rec = null;
  try { rec = JSON.parse(localStorage.getItem(RESUME_KEY)); } catch (e) { /* ignore */ }
  forgetSession();
  if (!rec || !rec.opts || !(rec.dest === 'youtube' || rec.dest === 'rtmp') || Date.now() - rec.ts > RESUME_MAX_AGE || !videoReady) return false;
  currentDest = rec.dest; currentBroadcast = rec.broadcast || null; lastStreamOpts = rec.opts;
  const r = await window.api.startStream(lastStreamOpts);
  if (!r.ok) return false;
  lastRecording = r.recording || ''; recSegments = [...(Array.isArray(rec.segments) ? rec.segments : []), ...(r.recording ? [r.recording] : [])]; rc = { tries: 0, okAt: Date.now(), timer: null, waiting: false };
  log('Stream resumed after the app restarted.');
  startRecorder(lastStreamOpts);
  rememberSession();
  return true;
}

window.api.on('stream:ended', (e) => {
  if (canReconnect()) { quietReconnect(e); return; }
  finalizeEnd(e);
});
function finalizeEnd(e) {
  if (rc) { clearTimeout(rc.timer); rc = null; }
  forgetSession();
  const was = streaming;
  streaming = false;
  liveCanvas.classList.remove('onair');
  const b = $('btnStream'); b.textContent = startText(); b.classList.remove('stop'); updateLiveStats();
  if (recorder && recorder.state !== 'inactive') { try { recorder.stop(); } catch (err) { /* ignore */ } }
  if (!was) return;
  if (recSegments.length) { const parts = recSegments; recSegments = []; setTimeout(() => window.api.finishRecording(parts), 3000); } // join the pieces if there are several, and cut the sermon out
  if (currentBroadcast) { window.api.ytEnd(currentBroadcast.broadcastId); }
  if (userStopped) $('streamStatus').textContent = currentDest === 'record' ? 'Recording saved: ' + lastRecording : 'Stream ended.' + (lastRecording ? ' Backup recording saved.' : '');
  else {
    $('streamStatus').textContent = `STREAM STOPPED UNEXPECTEDLY (code ${e.code}${e.error ? ', ' + e.error : ''}).`;
    banner(currentDest === 'record' ? 'The recording stopped unexpectedly. What was recorded so far should be saved. Check the disk space, then press START RECORDING again.' : 'The stream stopped unexpectedly. Check the internet and the stream key, then press START STREAM again. A backup recording may have been saved.');
  }
  showSummary();
}
window.api.on('ffmpeg:log', (line) => log('ffmpeg: ' + line));

// ---------- metrics, stats, summary ----------
window.api.on('metrics', (m) => {
  latestMetrics = m;
  const ff = m.ff || {};
  const elapsed = streaming ? (Date.now() - streamStart) / 1000 : 0;
  if (streaming) {
    samples.push({ t: elapsed, cpu: m.cpu, fps: ff.fps, speed: ff.speed, drop: ff.drop, frame: ff.frame, queued: ff.queued });
    // No live status text under the stream button while streaming (it flashed "Starting / trouble" for the first minute).
    // Health is still shown in the top bar and the status pill.
    if ($('streamStatus').textContent && !(rc && rc.waiting)) $('streamStatus').textContent = '';
  }
  updatePills(); updateLiveStats();
  if (view !== 'Settings' || settingsPage !== 'status') return;
  const rows = [
    ['Stream running time', streaming ? fmtTime(elapsed) : '-'],
    ['Whole PC CPU use (includes ffmpeg)', m.cpu.toFixed(1) + ' %'],
    ['Camera frames per second', videoReady ? camFpsNow : '-'],
    ['Camera frame gaps (should stay near 0)', videoReady ? camGaps : '-'],
    ['Live picture redraw rate', renderFps + ' per sec'],
    ['Slow redraws (over 40 ms) this stream', longFramesTotal],
    ['Encoder frames per second', ff.running ? ff.fps : '-'],
    ['Encoder speed (1.00x is perfect)', ff.running ? ff.speed.toFixed(2) + 'x' : '-'],
    ['Frames dropped by encoder', ff.running ? ff.drop : '-'],
    ['Stream bitrate', ff.running ? Math.round(ff.bitrate) + ' kbps' : '-'],
    ['Data waiting for encoder (should stay near 0)', ff.running ? Math.round((ff.queued || 0) / 1024) + ' KB' : '-'],
  ];
  $('stats').innerHTML = rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('');
});

setInterval(() => {
  window.api.logRow({
    elapsed: streaming ? Math.round((Date.now() - streamStart) / 1000) : 0,
    renderFps, longFrames, camFps: camFpsNow, camDropped: camGaps, audioDb: Math.round(audioDb),
    camTrack: (() => { const t = camStream && camStream.getVideoTracks()[0]; return t ? t.readyState + (t.muted ? '+muted' : '') : 'none'; })() + (camStarting ? '+starting' : '') + (camLost ? '+lost' : ''),
  });
  longFrames = 0;
}, 10000);

function showSummary() {
  const s = samples.filter((x) => x.t > 10);
  const dur = (Date.now() - streamStart) / 1000;
  if (!s.length) { $('summary').textContent = `Stream ran ${fmtTime(dur)} - too short for a result (needs over 10 seconds).`; return; }
  const fps = Number($('fps').value) || 30;
  const minFps = Math.min(...s.map((x) => x.fps));
  const avgSpeed = s.reduce((a, x) => a + x.speed, 0) / s.length;
  const last = samples[samples.length - 1];
  const dropPct = last.frame ? (last.drop / last.frame) * 100 : 0;
  const avgCpu = s.reduce((a, x) => a + x.cpu, 0) / s.length;
  const maxCpu = Math.max(...s.map((x) => x.cpu));
  const maxQ = Math.max(...s.map((x) => x.queued || 0));
  const checks = [
    [dur >= 3600, `Ran ${fmtTime(dur)} (goal: 1 hour or more)`],
    [minFps >= fps - 1.5, `Lowest encoder fps ${minFps} (goal: ${fps - 1} or higher)`],
    [avgSpeed > 0.97 && avgSpeed < 1.03, `Average encoder speed ${avgSpeed.toFixed(2)}x (goal: 0.97 to 1.03)`],
    [dropPct <= 0.1, `Frames dropped by encoder ${last.drop} = ${dropPct.toFixed(2)}% (goal: 0.1% or less)`],
    [longFramesTotal <= 10, `Slow redraws ${longFramesTotal} (goal: 10 or fewer)`],
    [avgCpu < 70, `Whole PC CPU average ${avgCpu.toFixed(0)}%, peak ${maxCpu.toFixed(0)}% (goal: under 70%)`],
    [maxQ < 2 * 1024 * 1024, `Largest backlog waiting for encoder ${Math.round(maxQ / 1024)} KB (goal: under 2048 KB)`],
  ];
  $('summary').innerHTML = checks.map((c) => `<div class="check-line ${c[0] ? 'ok' : 'no'}"><b>${c[0] ? 'PASS' : 'CHECK'}</b><span>${esc(c[1])}</span></div>`).join('');
}

// ---------- YouTube sign-in and template ----------
async function refreshYt() {
  const r = await window.api.ytStatus();
  if (r.ok) ytState = { hasClient: r.hasClient, signedIn: r.signedIn, channel: r.channel };
  if (ytState.signedIn) setStatus('ytInfo', `Connected as ${ytState.channel || 'your channel'}. The connection is saved on this PC and stays after restarts. New streams are created automatically.`, 'good');
  else if (!ytState.hasClient) setStatus('ytInfo', 'One-time setup needed first: see YouTube connection below.', 'warn');
  else setStatus('ytInfo', 'Not signed in. Press the button to connect your channel.', 'warn');
  $('btnYtSign').textContent = ytState.signedIn ? 'Disconnect YouTube' : 'Sign in with YouTube';
  $('btnYtSign').className = ytState.signedIn ? '' : 'primary';
  $('ytClientInfo').textContent = ytState.hasClient ? 'Google client saved.' : 'No Google client saved yet.';
  $('ytSetupCard').hidden = ytState.signedIn; // the one-time setup and the manual stream choices are out of the way once connected
  $('destCard').hidden = ytState.signedIn;
}
async function updateTitlePreview() { $('ytTitlePreview').textContent = 'Title will be: ' + (await window.api.ytExpand($('ytTitle').value)); }
$('ytTitle').addEventListener('input', updateTitlePreview);
$('btnYtSign').onclick = async () => {
  if (ytState.signedIn) { await window.api.ytSignOut(); await refreshYt(); return; }
  if (!ytState.hasClient) { openSettings('stream'); $('ytSetupCard').scrollIntoView({ block: 'center' }); $('ytClientId').focus(); return; }
  setStatus('ytInfo', 'Opening your browser. Sign in there, then come back here...', 'warn');
  const r = await window.api.ytSignIn();
  if (!r.ok) banner(r.error);
  await refreshYt();
};
$('btnYtClient').onclick = async () => {
  const r = await window.api.ytSetClient($('ytClientId').value, $('ytClientSecret').value);
  $('ytClientSecret').value = '';
  if (!r.ok) banner(r.error);
  await refreshYt();
};

// ---------- Settings ----------
$('btnCamSave').onclick = saveCam;
$('btnLogs').onclick = () => window.api.openLogs();
let remoteQrText = '';
function refreshRemoteInfo() { // the address, and a QR code that opens the page already signed in (the PIN is in the part after the #, which never leaves the phone)
  window.api.remoteAddress().then((a) => {
    const el = $('remoteInfo'); if (el) el.textContent = a ? 'Remote page for a phone or tablet on the same network: ' + a : '';
    const cv = $('remoteQr'); if (!cv) return;
    let pin = ''; try { pin = localStorage.getItem('remotePin') || ''; } catch (e) { /* ignore */ }
    const text = a && /^\d{4}$/.test(pin) ? a + '/#p=' + pin : '';
    if (text === remoteQrText) return;
    remoteQrText = text; const ctx = cv.getContext('2d'); ctx.clearRect(0, 0, cv.width, cv.height); cv.hidden = !text;
    if (text) drawQr(ctx, text, 0, 0, cv.width);
  }).catch(() => {});
}
refreshRemoteInfo(); setInterval(refreshRemoteInfo, 4000);

// ---------- start up ----------
// Each step tells the launcher how far along it is, so its loading window can show a real progress bar.
const boot = (pct, text) => { try { window.api.bootProgress(pct, text); } catch (e) { /* not started by the launcher */ } };
function loadCamUI() { // puts the saved Camera & sound settings on the page
  syncAutoVol();
  $('gainRange').value = camDraft.gain; $('gainVal').textContent = (camDraft.gain > 0 ? '+' : '') + camDraft.gain + ' dB';
  $('vidAudio').value = camDraft.vidAudio; $('capFit').value = camDraft.capFit; $('cropLock').checked = !!camDraft.cropLock;
  camDraft.crop = cropNorm(camDraft.crop); screenCap.crop = camDraft.crop; screenCap.fit = camDraft.capFit;
  $('cam2Source').value = cam2Source(); $('cam2Fit').value = camDraft.cam2Fit || 'fit'; cam2.fit = camDraft.cam2Fit || 'fit';
  applyMonitor(); updateCapUI(); updateSaveBar();
}
// The screen opens as soon as it is built; the camera, sound, screens and YouTube finish loading behind it.
let bootBusy = true;
const T0 = performance.now();
const lap = (name) => { try { log(`Startup: ${name} at ${Math.round(performance.now() - T0)} ms`); } catch (e) { /* ignore */ } };
function startDone() { // everything is loaded (or gave up): hand the buttons back
  if (!bootBusy) return;
  bootBusy = false;
  const b = $('btnStream'); b.disabled = false; if (!streaming) b.textContent = startText();
  $('camReconnect').textContent = 'Reconnecting camera...'; if (!camRefreshing && !camLost) showRecon(false);
}
setTimeout(startDone, 40000); // a safety net, so a slow device can never leave the button locked
(async () => {
  boot(30, 'Loading your settings');
  commit();
  loadCamUI();
  await loadLtLibrary(); // imported pictures must be known before the saved looks are read
  loadLooks();
  buildCardsPage();
  applyTargetSeg(); renderClips(); renderQueue(); updateMediaUI();
  renderBooks(); renderChapters(); renderVerses(); renderSaved();
  applyMute();
  setDock('Bible'); // the Bible page is the default page
  try { const sl = await window.api.getLayout(); if (['A', 'B', 'C'].includes(sl)) layout = sl; } catch (e) { /* use the browser copy */ }
  setLayout(layout, true);
  lap('screen built');
  $('btnStream').disabled = true; $('btnStream').textContent = 'Starting up...';
  $('camReconnect').textContent = 'Starting camera and sound...'; showRecon(true);
  boot(100, 'Ready'); window.api.bootLoaded(); // the window is usable now
  boot(45, 'Finding the camera and audio');
  // These do not depend on each other, so they run side by side instead of one after the other.
  const camJob = (async () => {
    await refreshDevices();
    const camSaved = !!camDraft.cam && [...$('camSel').options].some((o) => o.value === camDraft.cam);
    if (camSaved) { boot(65, 'Starting the camera'); await startCamera(); }
    else if ($('camSel').options.length) { setStatus('camInfo', 'Choose your camera and press Start camera', 'warn'); }
    lap('camera and sound done');
    return camSaved;
  })();
  const otherJobs = Promise.all([initMedia(), refreshScreens(), refreshYt()]);
  const camSaved = await camJob;
  startDone(); // the camera is settled, so START STREAM is available
  boot(85, 'Checking screens and YouTube');
  await otherJobs;
  lap('screens and YouTube done');
  { const nm = await window.api.appName(); if (nm) { document.title = nm; $('brandName').textContent = nm; } } // the name lives in package.json
  { let sd = null; try { sd = localStorage.getItem('recDir'); } catch (e) { /* ignore */ } if (sd) await window.api.setRecDir(sd); showRecDir(); }
  $('btnStream').textContent = startText();
  updateTitlePreview();
  $('logDir').textContent = 'Logs are saved in: ' + (await window.api.logDir());
  const wasRecovered = await window.api.recovered();
  const resumed = await resumeAfterRestart();
  if (!resumed && wasRecovered) banner('The app restarted after a problem. If you were streaming, press START STREAM to go live again.');
  if (!camSaved) { openSettings('cam'); } // first run: guide the person to choose the camera
  refreshMainUI();
  updatePills();
  updateDispUI();
  setInterval(updatePills, 1000);
  log('Ready.');
  lap('ready');
  // Slower jobs wait until the window is up: the encoder check, the media thumbnails, and reconnecting the saved screen.
  applyCapEnabled(true); applyCam2Enabled(true);
  setTimeout(() => { $('btnFF').click(); releaseThumbs(); restoreCapture(); restoreCam2(); }, 600);
})().catch((e) => { try { log('Startup problem: ' + e.message); } catch (e2) { /* ignore */ } startDone(); });
