// Main process. The app's name lives in package.json ("productName"): change it there and it changes everywhere.
const { app, BrowserWindow, ipcMain, screen, session, shell, safeStorage, dialog, protocol, net, nativeImage, desktopCapturer, powerMonitor } = require('electron');
const { pathToFileURL } = require('url');
const ytModule = require('./yt');
const sermonModule = require('./sermon');
const remoteModule = require('./remote');
const camshareModule = require('./camshare');
const phonecamModule = require('./phonecam');
const biblesModule = require('./bibles');
const slidedeck = require('./slidedeck');
const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
const os = require('os');

const APP_NAME = (require('./package.json').productName || 'Redcast');
app.setName(APP_NAME);
// Keep saved settings, pictures and the YouTube sign-in where they always were, so renaming the app never loses them.
app.setPath('userData', path.join(app.getPath('appData'), 'church-switcher-poc'));

// Photos and videos from the chosen media folder are served through this private address, so the pictures can be drawn
// onto the Output without the browser marking it as unsafe (which would blank the stream).
protocol.registerSchemesAsPrivileged([
  { scheme: 'redcast-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  { scheme: 'redcast-lt', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }, // imported lower-third pictures
]);

// Keep rendering at full speed even when windows are covered by another window (e.g. the TV window).
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,WebRtcHideLocalIpsWithMdns'); // second one lets the two windows find each other for the TV picture
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let mainWin = null;
const tvWins = new Map(); // one external window per monitor: display id -> window
let ff = null; // running ffmpeg process
let ffLogStream = null;
let sessionLogPath = null;
let eventLogPath = null; // events.log: every line of Redcast's own log (camera lost, froze, reconnected...) with the time, so a problem can be read afterwards
let logDir = null;
let recDir = null;
let recoveredFromCrash = false;
let yt = null;
let mediaDir = ''; // the media folder chosen in Settings (saved in config.json, so it survives restarts)
let mediaWatcher = null;
let mediaTimer = null;
let lastCpu = 0;
const ffStats = { frame: 0, fps: 0, bitrate: 0, drop: 0, dup: 0, speed: 0, running: false };

// Startup progress for the launcher's loading window (only when the launcher started us; one line on stdout).
const tell = (m) => { if (!process.env.RED_RUN_APP) return; try { process.stdout.write('@@RED@@' + JSON.stringify(m) + '\n'); } catch (e) { /* launcher gone */ } };
ipcMain.on('boot:progress', (e, pct, text) => tell({ cmd: 'progress', pct: Number(pct) || 0, text: String(text || '') }));
ipcMain.on('boot:loaded', () => tell({ cmd: 'loaded' }));

function pad(n) { return String(n).padStart(2, '0'); }
function stamp() {
  const d = new Date();
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
function send(channel, data) {
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(channel, data);
}
function ffmpegPath() {
  const local = path.join(__dirname, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  return fs.existsSync(local) ? local : 'ffmpeg'; // falls back to ffmpeg on the system PATH
}

function createMainWindow() {
  tell({ cmd: 'progress', pct: 5, text: 'Opening the window' });
  mainWin = new BrowserWindow({
    width: 1500,
    height: 980,
    title: APP_NAME,
    icon: path.join(__dirname, 'assets', 'icons', 'redcast.ico'),
    backgroundColor: '#0e1013',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  mainWin.setMenuBarVisibility(false);
  mainWin.loadFile('index.html');
  mainWin.webContents.on('dom-ready', () => tell({ cmd: 'progress', pct: 15, text: 'Loading the screen' }));
  mainWin.webContents.on('did-finish-load', () => tell({ cmd: 'progress', pct: 25, text: 'Starting Redcast' }));
  // Crash recovery: if the screen process dies, stop ffmpeg, reload the screen, and tell the person.
  mainWin.webContents.on('render-process-gone', () => {
    killFfmpeg();
    recoveredFromCrash = true;
    if (mainWin && !mainWin.isDestroyed()) mainWin.reload();
  });
  mainWin.on('closed', () => {
    mainWin = null;
    webDestroy();
    killFfmpeg();
    tvWins.forEach((w) => { if (!w.isDestroyed()) w.close(); });
    app.quit();
  });
}

function killFfmpeg() {
  if (ff) {
    try { ff.stdin.end(); } catch (e) { /* ignore */ }
    try { ff.kill(); } catch (e) { /* ignore */ }
  }
}

// ---------- Screen capture: the windows and monitors that can be shown as the picture ----------
let pendingCapture = ''; // the source picked in the app, handed to getDisplayMedia if the direct way is refused
ipcMain.handle('capture:select', (e, id) => { pendingCapture = String(id || ''); return true; });
ipcMain.handle('capture:sources', async (e, light) => {
  const own = new Set();
  if (mainWin && !mainWin.isDestroyed()) own.add(mainWin.getMediaSourceId());
  tvWins.forEach((w) => { if (!w.isDestroyed()) own.add(w.getMediaSourceId()); });
  const list = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: light ? { width: 0, height: 0 } : { width: 320, height: 180 }, fetchWindowIcons: false });
  const displays = screen.getAllDisplays();
  return list.filter((s) => !own.has(s.id)).map((s, i) => {
    const isScreen = s.id.startsWith('screen:');
    const d = isScreen ? displays.find((x) => String(x.id) === String(s.display_id)) : null;
    const n = d ? displays.indexOf(d) + 1 : 0;
    return {
      id: s.id, kind: isScreen ? 'screen' : 'window', displayId: s.display_id || '',
      name: isScreen ? `Monitor ${n || i + 1}${d ? ` (${d.bounds.width}x${d.bounds.height})` : ''}${d && d.id === screen.getPrimaryDisplay().id ? ' - main' : ''}` : s.name,
      thumb: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : '',
    };
  });
});

// ---------- Displays and TV window ----------
ipcMain.handle('displays:list', () => {
  const primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({
    id: d.id,
    isMain: d.id === primary,
    label: `Display ${i + 1}: ${d.bounds.width}x${d.bounds.height} at (${d.bounds.x},${d.bounds.y})${d.id === primary ? ' - MAIN SCREEN' : ''}`,
  }));
});

ipcMain.handle('tv:open', (e, displayId) => {
  const d = screen.getAllDisplays().find((x) => x.id === displayId);
  if (!d) return { ok: false, error: 'Display not found' };
  const old = tvWins.get(displayId);
  if (old && !old.isDestroyed()) old.close();
  const isMain = d.id === screen.getPrimaryDisplay().id;
  // On the main screen it opens as a normal window (so the operator window is never covered); on other monitors it is full screen.
  const win = new BrowserWindow(isMain
    ? { x: d.bounds.x + 80, y: d.bounds.y + 80, width: 960, height: 540, show: false, title: 'External display (test window)', backgroundColor: '#000000', webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }
    : {
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      frame: false, show: false, skipTaskbar: true,
      focusable: false, // never steals keyboard focus from the operator window
      backgroundColor: '#000000',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
  tvWins.set(displayId, win);
  win.once('ready-to-show', () => { if (!isMain) win.setFullScreen(true); win.show(); });
  win.on('closed', () => { if (tvWins.get(displayId) === win) tvWins.delete(displayId); send('tv:closed', displayId); });
  win.loadFile('tv.html');
  return { ok: true };
});

ipcMain.handle('tv:close', (e, displayId) => {
  if (displayId === undefined) tvWins.forEach((w) => { if (!w.isDestroyed()) w.close(); });
  else { const w = tvWins.get(displayId); if (w && !w.isDestroyed()) w.close(); }
  return { ok: true };
});

ipcMain.on('tv:set', (e, displayId, state) => {
  const w = tvWins.get(displayId);
  if (w && !w.isDestroyed()) w.webContents.send('tv:state', state);
});

// ---------- Web page: a hidden browser window; its picture is used like the camera or a video ----------
// It is drawn off screen, so no mouse pointer is ever in the picture. The operator clicks, scrolls and types on a
// preview in the app and those are passed on to the page here.
const WEB_W = 1920, WEB_H = 1080;
let webWin = null, webPending = null, webTimer = null, webLast = 0;
let webState = { url: '', title: '', loading: false, error: '' };
const webTell = () => send('web:state', webState);
function webFlush() {
  webTimer = null;
  if (!webPending || !webWin || webWin.isDestroyed()) return;
  const img = webPending; webPending = null; webLast = Date.now();
  try { const sz = img.getSize(), cs = webWin.getContentSize(); send('web:frame', { buf: img.toJPEG(85), w: sz.width, h: sz.height, cw: cs[0], ch: cs[1] }); } catch (e) { /* skip this frame */ }
}
function webDestroy() {
  deckReset();
  if (webTimer) { clearTimeout(webTimer); webTimer = null; }
  webPending = null;
  if (webWin && !webWin.isDestroyed()) webWin.destroy();
  webWin = null;
}
function webMake() {
  webWin = new BrowserWindow({
    show: false, width: WEB_W, height: WEB_H, useContentSize: true, frame: false, backgroundColor: '#000000',
    webPreferences: { offscreen: true, partition: 'persist:redcast-web', sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const wc = webWin.webContents;
  webWin.setContentSize(WEB_W, WEB_H);
  wc.setFrameRate(24);
  wc.setAudioMuted(true); // the page's own sound is not sent anywhere
  wc.session.setPermissionRequestHandler((w, p, cb) => cb(false));
  wc.session.on('will-download', (ev) => ev.preventDefault());
  wc.on('paint', (ev, dirty, image) => {
    webPending = image; if (!webTimer) webTimer = setTimeout(webFlush, Math.max(0, 40 - (Date.now() - webLast)));
    webLastImage = image; if (deck.state === 'ready') { clearTimeout(locateTimer); locateTimer = setTimeout(deckLocate, 450); } // once the picture has stopped changing, work out which slide it is
  });
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) wc.loadURL(url); return { action: 'deny' }; }); // new windows open in the same page
  wc.on('dom-ready', () => { wc.insertCSS('html { scrollbar-width: none !important; } ::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }').catch(() => {}); }); // no scroll bar in the picture; scrolling still works
  wc.on('did-start-loading', () => { webState = Object.assign({}, webState, { loading: true, error: '' }); webTell(); });
  wc.on('did-stop-loading', () => { webState = Object.assign({}, webState, { loading: false, url: wc.getURL(), title: wc.getTitle() }); webTell(); deckMaybe(); });
  wc.on('did-navigate', (e, url) => { webState = Object.assign({}, webState, { url }); webTell(); });
  wc.on('did-navigate-in-page', (e, url) => { webState = Object.assign({}, webState, { url }); webTell(); });
  wc.on('page-title-updated', (e, title) => { webState = Object.assign({}, webState, { title }); webTell(); });
  wc.on('did-fail-load', (e, code, desc, url, isMain) => { if (isMain && code !== -3) { webState = Object.assign({}, webState, { loading: false, error: desc || 'The page did not load' }); webTell(); } });
  webWin.on('closed', () => { webWin = null; webState = { url: '', title: '', loading: false, error: '' }; webTell(); });
}
// ---------- Next-slide preview (see slidedeck.js) ----------
// When the page is a Google Slides deck, a second hidden window steps through it once and keeps a small picture of every slide. Afterwards the
// picture on the Output is matched to those to find the current slide, and the next picture is sent to the screen. The second window is closed
// as soon as the deck has been read, so it costs nothing while the service runs.
const isSlidesUrl = (u) => /docs\.google\.com\/presentation\//i.test(u || '');
// A deck is recognised by its id alone. Google changes the address (a slide number, a query) as you move through the slides, and that must never
// look like a new deck.
const deckKey = (u) => { const m = /docs\.google\.com\/presentation\/d\/(?:e\/)?([A-Za-z0-9_-]+)/i.exec(String(u || '')); return m ? m[1] : ''; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deck = { key: '', entries: [], state: 'idle', done: 0, last: -1, token: 0 };
let peekWin = null, webLastImage = null, locateTimer = null;
const deckTell = () => send('web:deck', { state: deck.state, done: deck.done, total: deck.entries.length });
const sendSlide = (i) => { if (i < 0) { send('web:slide', null); return; } const n = deck.entries.length; send('web:slide', { index: i, total: n, cur: deck.entries[i] ? deck.entries[i].thumb : null, next: i + 1 < n ? deck.entries[i + 1].thumb : null }); };
function printOf(img) { const r = img.resize({ width: slidedeck.FP_W, height: slidedeck.FP_H, quality: 'good' }), sz = r.getSize(); return slidedeck.fingerprintFromBitmap(r.toBitmap(), sz.width, sz.height); }
const thumbOf = (img) => img.resize({ width: 480, height: 270, quality: 'good' }).toJPEG(72);
function peekClose() { if (peekWin && !peekWin.isDestroyed()) peekWin.destroy(); peekWin = null; }
function deckReset() {
  deck.token++; peekClose(); clearTimeout(locateTimer);
  if (deck.state === 'idle' && !deck.key) return;
  Object.assign(deck, { key: '', entries: [], state: 'idle', done: 0, last: -1 });
  deckTell(); sendSlide(-1);
}
function deckLocate() { // which slide is on the Output right now? Works on whatever has been read so far, so the next picture shows as early as possible
  if (!deck.entries.length || (deck.state !== 'ready' && deck.state !== 'scanning') || !webLastImage) return;
  let i = -1;
  try { i = slidedeck.locate(deck.entries, printOf(webLastImage), deck.last, deck.state === 'scanning' ? slidedeck.STRICT : slidedeck.ACCEPT); } catch (e) { return; } // still reading: only an almost exact match, so a look-alike slide that was read earlier is not mistaken for this one
  if (i < 0) return; // not sure: leave what is shown
  const grown = i + 1 < deck.entries.length && i === deck.last && deck.sentNext === false; // the slide after this one has just been read
  if (i === deck.last && !grown) return;
  deck.last = i; deck.sentNext = i + 1 < deck.entries.length; sendSlide(i);
}
function deckMaybe() { // a page finished loading: read it if it is a slideshow we have not read yet
  const u = webWin && !webWin.isDestroyed() ? webWin.webContents.getURL() : '';
  if (!isSlidesUrl(u)) { if (deck.state !== 'idle') deckReset(); return; }
  if (deckKey(u) === deck.key) return; // the same deck (even if its address changed because the slide changed): nothing to do
  deckScan(u);
}
async function deckScan(url) {
  const token = ++deck.token;
  peekClose();
  const entries = [];
  Object.assign(deck, { key: deckKey(url), entries, state: 'scanning', done: 0, last: -1, sentNext: false }); deckTell(); sendSlide(-1);
  let win = null;
  try {
    win = new BrowserWindow({ show: false, width: WEB_W, height: WEB_H, useContentSize: true, frame: false, backgroundColor: '#000000',
      webPreferences: { offscreen: true, partition: 'persist:redcast-web', sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    peekWin = win;
    const wc = win.webContents;
    win.setContentSize(WEB_W, WEB_H); wc.setFrameRate(15); wc.setAudioMuted(true);
    wc.session.setPermissionRequestHandler((w, p, cb) => cb(false));
    let img = null, paintAt = 0, pressedAt = 0;
    wc.on('paint', (ev, dirty, image) => { img = image; paintAt = Date.now(); });
    await Promise.race([
      new Promise((res, rej) => { wc.once('did-stop-loading', res); wc.once('did-fail-load', (e, c, d, u, isMain) => { if (isMain && c !== -3) rej(new Error(d || 'the page did not load')); }); wc.loadURL(url).catch(() => {}); }),
      sleep(25000).then(() => { throw new Error('the page took too long to load'); }),
    ]);
    await sleep(1200);
    const press = async (k) => { if (win.isDestroyed()) return; wc.focus(); wc.sendInputEvent({ type: 'keyDown', keyCode: k }); await sleep(40); wc.sendInputEvent({ type: 'keyUp', keyCode: k }); pressedAt = Date.now(); };
    const driver = {
      press,
      settle: async () => {
        const t0 = Date.now(); while (!img && Date.now() - t0 < 5000) await sleep(80);
        const tw = Date.now(); while (paintAt < pressedAt && Date.now() - tw < 900) await sleep(40);   // a key that changes nothing never repaints: give up waiting
        const tq = Date.now(); while (Date.now() - paintAt < 350 && Date.now() - tq < 3000) await sleep(40); // then wait until it has stopped drawing
      },
      capture: async () => ({ fp: printOf(img), thumb: thumbOf(img) }),
    };
    await press('Home'); await driver.settle(); // start from the first slide
    // the list fills up as the deck is read; the next-slide picture is shown as soon as the slide after the current one is known
    await slidedeck.walk(driver, { entries, cancelled: () => token !== deck.token, onProgress: (n) => { if (token === deck.token) { deck.done = n; deckTell(); deckLocate(); } } });
    if (token !== deck.token) return;
    if (!entries.length) throw new Error('no slides were found');
    deck.state = 'ready'; deck.done = entries.length;
    deckTell(); send('ffmpeg:log', `Slideshow read: ${entries.length} different slide pictures`);
    if (deck.last >= 0) { deck.sentNext = deck.last + 1 < entries.length; sendSlide(deck.last); } else deckLocate(); // tell the screen the final count, and whether this is the last slide
  } catch (e) {
    if (token === deck.token) { deck.state = deck.entries.length > 1 ? 'ready' : 'failed'; if (deck.state === 'failed') deck.entries = []; deckTell(); send('ffmpeg:log', (deck.state === 'ready' ? 'Slideshow only partly read (' + deck.entries.length + ' slides): ' : 'Next-slide preview not available: ') + e.message); }
  } finally { if (token === deck.token || peekWin === win) peekClose(); }
}
ipcMain.on('web:rescan', () => { const u = webWin && !webWin.isDestroyed() ? webWin.webContents.getURL() : ''; if (isSlidesUrl(u)) deckScan(u); }); // after the slides were edited
ipcMain.handle('web:open', (e, raw) => {
  let u;
  try { raw = String(raw || '').trim(); u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : 'https://' + raw); } catch (err) { return { ok: false, error: 'That does not look like a web address.' }; }
  if (!/^https?:$/.test(u.protocol)) return { ok: false, error: 'Only web addresses starting with http or https work.' };
  if (!webWin || webWin.isDestroyed()) webMake();
  webState = { url: u.href, title: '', loading: true, error: '' }; webTell();
  webWin.webContents.loadURL(u.href).catch(() => { /* did-fail-load reports it */ });
  return { ok: true };
});
ipcMain.handle('web:close', () => { webDestroy(); webState = { url: '', title: '', loading: false, error: '' }; webTell(); return { ok: true }; });
ipcMain.on('web:nav', (e, action) => {
  if (!webWin || webWin.isDestroyed()) return;
  const wc = webWin.webContents;
  if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  else if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  else if (action === 'reload') wc.reload();
});
const WEB_EVENTS = ['mouseDown', 'mouseUp', 'mouseMove', 'mouseWheel', 'keyDown', 'keyUp', 'char'];
const WEB_MODS = ['shift', 'control', 'alt', 'meta', 'leftButtonDown', 'middleButtonDown', 'rightButtonDown'];
ipcMain.on('web:input', (e, ev) => {
  if (!webWin || webWin.isDestroyed() || !ev || !WEB_EVENTS.includes(ev.type)) return;
  const wc = webWin.webContents, n = (v) => Math.round(Number(v) || 0);
  const out = { type: ev.type, modifiers: (Array.isArray(ev.modifiers) ? ev.modifiers : []).filter((m) => WEB_MODS.includes(m)) };
  if (ev.type.startsWith('mouse')) {
    const cs = webWin.getContentSize(); // the page's real size, which can be smaller than asked if the screen is small
    out.x = Math.max(0, Math.min(cs[0] - 1, n(ev.x))); out.y = Math.max(0, Math.min(cs[1] - 1, n(ev.y)));
    if (ev.type === 'mouseWheel') { out.deltaX = n(ev.deltaX); out.deltaY = n(ev.deltaY); }
    else { out.button = ['left', 'middle', 'right'].includes(ev.button) ? ev.button : 'left'; out.clickCount = Math.max(1, Math.min(3, n(ev.clickCount) || 1)); }
    if (ev.type === 'mouseDown') wc.focus();
  } else { if (ev.type === 'keyDown') wc.focus(); out.keyCode = String(ev.keyCode || '').slice(0, 16); }
  try { wc.sendInputEvent(out); } catch (err) { /* ignore a bad event */ }
});

// Passes the picture handshake between the operator window and each external window.
ipcMain.on('rtc:signal', (e, p) => {
  if (mainWin && e.sender === mainWin.webContents) {
    const w = tvWins.get(p.id);
    if (w && !w.isDestroyed()) w.webContents.send('rtc:signal', p.msg);
  } else {
    let id = null;
    tvWins.forEach((w, k) => { if (!w.isDestroyed() && w.webContents === e.sender) id = k; });
    if (id !== null && mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('rtc:signal', { id, msg: p.msg });
  }
});

// ---------- App settings kept by the main process (config.json in the app's data folder) ----------
function configPath() { return path.join(app.getPath('userData'), 'config.json'); }
function readConfig() { try { return JSON.parse(fs.readFileSync(configPath(), 'utf8')) || {}; } catch (e) { return {}; } }
function writeConfig(patch) {
  const next = Object.assign(readConfig(), patch);
  try {
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    const tmp = configPath() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fs.renameSync(tmp, configPath()); // written whole or not at all
  } catch (e) { /* the setting still works until the app closes */ }
  return next;
}

ipcMain.handle('layout:get', () => { const l = readConfig().layout; return ['A', 'B', 'C'].includes(l) ? l : ''; });
ipcMain.handle('layout:set', (e, l) => { if (['A', 'B', 'C'].includes(l)) writeConfig({ layout: l }); return { ok: true }; });

// ---------- Media folder: every photo and video in it shows up on the Videos & Photos shelf ----------
const mediafolders = require('./mediafolders.js'); // listing the folder, new folders, moving and copying files in (all kept inside the media folder)
const { VIDEO_EXT, IMAGE_EXT } = mediafolders;
const mediaUrl = (rel) => 'redcast-media://files/' + rel.split('/').map(encodeURIComponent).join('/');

function scanMedia() {
  if (!mediaDir) return { ok: true, dir: '', files: [], folders: [], exists: false };
  if (!fs.existsSync(mediaDir)) return { ok: true, dir: mediaDir, files: [], folders: [], exists: false };
  const r = mediafolders.scan(mediaDir);
  return { ok: true, dir: mediaDir, files: r.files.map((f) => Object.assign(f, { url: mediaUrl(f.rel) })), folders: r.folders, exists: true };
}
function watchMedia() {
  if (mediaWatcher) { try { mediaWatcher.close(); } catch (e) { /* ignore */ } mediaWatcher = null; }
  if (!mediaDir || !fs.existsSync(mediaDir)) return;
  const ping = () => { clearTimeout(mediaTimer); mediaTimer = setTimeout(() => send('media:changed', scanMedia()), 800); }; // wait for copying to finish
  try { mediaWatcher = fs.watch(mediaDir, { recursive: true }, ping); }
  catch (e) { try { mediaWatcher = fs.watch(mediaDir, ping); } catch (e2) { mediaWatcher = null; } }
  if (mediaWatcher) mediaWatcher.on('error', () => { /* folder went away: the next scan reports it */ });
}
function setMediaDir(dir) {
  mediaDir = dir ? path.resolve(String(dir)) : '';
  writeConfig({ mediaFolder: mediaDir });
  watchMedia();
}
ipcMain.handle('media:get', () => scanMedia());
ipcMain.handle('media:scan', () => scanMedia());
ipcMain.handle('media:choose', async () => {
  const r = await dialog.showOpenDialog(mainWin, { title: 'Choose the folder with your photos and videos', defaultPath: mediaDir || app.getPath('videos'), properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return Object.assign(scanMedia(), { canceled: true });
  setMediaDir(r.filePaths[0]);
  return scanMedia();
});
ipcMain.handle('media:clear', () => { setMediaDir(''); return scanMedia(); });
ipcMain.handle('media:open', () => (mediaDir ? shell.openPath(mediaDir) : ''));
// Folders, moving and keeping a copy (mediafolders.js refuses anything that leads outside the media folder). Each answer carries the new list, so the shelf updates at once.
const noMediaFolder = { ok: false, error: 'There is no media folder to put it in (or its drive is not connected). Choose one in Settings.' };
const withScan = (r) => (r && r.ok ? Object.assign(r, { scan: scanMedia() }) : r);
ipcMain.handle('media:mkdir', (e, parentRel, name) => (mediaDir && fs.existsSync(mediaDir) ? withScan(mediafolders.makeFolder(mediaDir, String(parentRel || ''), name)) : noMediaFolder));
ipcMain.handle('media:move', (e, rel, toRel) => (mediaDir && fs.existsSync(mediaDir) ? withScan(mediafolders.moveFile(mediaDir, String(rel || ''), String(toRel || ''))) : noMediaFolder));
// Remove a file from the media folder. It goes to the Recycle Bin (not erased for good), so a slip can be undone.
ipcMain.handle('media:delete', async (e, rel) => {
  if (!mediaDir || !fs.existsSync(mediaDir)) return noMediaFolder;
  const full = mediafolders.inside(mediaDir, String(rel || ''));
  if (!full || full === path.resolve(mediaDir) || !mediafolders.kindOf(full)) return { ok: false, error: 'Not allowed.' };
  if (!fs.existsSync(full)) return withScan({ ok: true, gone: true });          // already gone: just refresh the shelf
  try { await shell.trashItem(full); }
  catch (err) {
    try { await new Promise((r) => setTimeout(r, 400)); await shell.trashItem(full); }   // a file that was just playing can take a moment to let go
    catch (err2) { return { ok: false, error: 'Could not remove it: ' + (err2.message || err2) }; }
  }
  return withScan({ ok: true });
});
ipcMain.handle('media:import', async (e, list) => {
  if (!mediaDir || !fs.existsSync(mediaDir)) return noMediaFolder;
  const r = await mediafolders.importCopy(mediaDir, (Array.isArray(list) ? list : []).slice(0, 200), '');
  return withScan(r);
});

// ---------- Lower-third pictures: imported pictures are permanent app assets ----------
// They live in their own folder inside the app's data folder (never in the media folder), so they stay available
// in every project and every session until the person removes them.
const LT_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const ltDir = () => path.join(app.getPath('userData'), 'lowerthirds');
const ltIndexPath = () => path.join(ltDir(), 'index.json');
const ltUrl = (file) => 'redcast-lt://files/' + encodeURIComponent(file);
function ltReadIndex() {
  try { const a = JSON.parse(fs.readFileSync(ltIndexPath(), 'utf8')); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
function ltWriteIndex(list) {
  fs.mkdirSync(ltDir(), { recursive: true });
  const tmp = ltIndexPath() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
  fs.renameSync(tmp, ltIndexPath()); // written whole or not at all
}
function ltList() {
  const list = ltReadIndex().filter((e) => e && e.id && e.file && fs.existsSync(path.join(ltDir(), path.basename(e.file))));
  return list.map((e) => ({ id: e.id, name: e.name, w: e.w, h: e.h, url: ltUrl(path.basename(e.file)) }));
}
ipcMain.handle('lt:list', () => ({ ok: true, items: ltList() }));
ipcMain.handle('lt:import', async () => {
  const r = await dialog.showOpenDialog(mainWin, {
    title: 'Choose lower-third pictures to import',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
  });
  if (r.canceled || !r.filePaths.length) return { ok: true, canceled: true, items: ltList(), added: [], failed: [] };
  const index = ltReadIndex(), added = [], failed = [];
  fs.mkdirSync(ltDir(), { recursive: true });
  for (const src of r.filePaths) {
    const ext = path.extname(src).toLowerCase(), base = path.basename(src, path.extname(src));
    try {
      if (!LT_EXT.has(ext)) throw new Error('not a supported picture');
      const size = nativeImage.createFromPath(src).getSize();
      if (!size.width || !size.height) throw new Error('could not be read');
      const id = 'u-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const file = id + ext;
      fs.copyFileSync(src, path.join(ltDir(), file)); // a copy: the original can be moved or deleted afterwards
      index.push({ id, name: base, file, w: size.width, h: size.height, added: Date.now() });
      added.push(id);
    } catch (e) { failed.push(path.basename(src)); }
  }
  if (added.length) ltWriteIndex(index);
  return { ok: true, canceled: false, items: ltList(), added, failed };
});
ipcMain.handle('lt:remove', (e, id) => {
  const index = ltReadIndex(), hit = index.find((x) => x.id === id);
  if (hit) {
    try { fs.unlinkSync(path.join(ltDir(), path.basename(hit.file))); } catch (err) { /* already gone */ }
    ltWriteIndex(index.filter((x) => x.id !== id));
  }
  return { ok: true, items: ltList() };
});
ipcMain.handle('lt:open', () => { fs.mkdirSync(ltDir(), { recursive: true }); return shell.openPath(ltDir()); });

// ---------- ffmpeg check ----------
const HW_ENCODERS = ['h264_nvenc', 'h264_amf', 'h264_qsv'];

function encoderArgs(enc, br, fps) {
  const rate = ['-b:v', `${br}k`, '-maxrate', `${br}k`, '-bufsize', `${br * 2}k`, '-g', String(fps * 2)];
  switch (enc) {
    case 'h264_nvenc':
      return { pix: 'yuv420p', args: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'll', '-rc', 'cbr', ...rate, '-profile:v', 'high', '-bf', '0'] };
    case 'h264_amf':
      return { pix: 'nv12', args: ['-c:v', 'h264_amf', '-usage', 'lowlatency', '-rc', 'cbr', ...rate] };
    case 'h264_qsv':
      return { pix: 'nv12', args: ['-c:v', 'h264_qsv', '-preset', 'veryfast', ...rate] };
    default:
      return { pix: 'yuv420p', args: ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', ...rate] };
  }
}

ipcMain.handle('ffmpeg:check', async () => {
  const exe = ffmpegPath();
  const run = (args) => new Promise((resolve) => {
    execFile(exe, args, { timeout: 30000, maxBuffer: 20 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ err, out: (stdout || '') + (stderr || '') });
    });
  });
  const v = await run(['-version']);
  if (v.err && v.err.code === 'ENOENT') return { found: false, exe };
  const version = (v.out.split(/\r?\n/)[0] || '').trim();
  const enc = await run(['-hide_banner', '-encoders']);
  const working = [];
  const failed = [];
  for (const name of HW_ENCODERS) {
    if (!new RegExp('\\b' + name + '\\b').test(enc.out)) continue; // this ffmpeg build does not include it
    const e = encoderArgs(name, 4000, 30);
    const t = await run(['-hide_banner', '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=30:d=1',
      ...e.args, '-pix_fmt', e.pix, '-f', 'null', '-']);
    if (!t.err) working.push(name);
    else failed.push({ name, msg: t.out.split(/\r?\n/).filter(Boolean).slice(-3).join(' | ') });
  }
  return { found: true, exe, version, working, failed };
});

// ---------- Streaming ----------
function buildArgs(o) {
  const fps = o.fps || 30;
  const br = o.bitrate || 6000;
  // Do NOT add '-fflags nobuffer' here. It makes ffmpeg throw away everything it reads while inspecting the incoming
  // pipe, including the first keyframe, so the picture stays frozen / broken until the browser's NEXT keyframe
  // (seconds later) while the sound is fine. Tested: frozen start was 3.3 s with a keyframe every 100 frames, 10 s with 300; 0 s without the flag.
  const a = ['-hide_banner', '-probesize', '2M', '-analyzeduration', '1M', '-i', 'pipe:0'];
  const e = encoderArgs(o.encoder, br, fps);
  a.push(...e.args, '-pix_fmt', e.pix, '-r', String(fps), '-fps_mode', 'cfr');
  a.push('-af', 'aresample=async=1', '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2');
  if (o.dest === 'file') {
    const file = path.join(logDir, `test-output-${stamp()}.mkv`);
    a.push('-y', '-f', 'matroska', file);
    return { args: a, display: file };
  }
  // Recordings are fragmented MP4: they play anywhere, and survive the app or the PC stopping suddenly.
  const MOV = 'frag_keyframe+empty_moov+default_base_moof';
  const rec = path.join(o.folder || recDir, `${APP_NAME}-${stamp()}.mp4`);
  if (o.dest === 'record') { // recording only: nothing is sent to the internet
    a.push('-y', '-f', 'mp4', '-movflags', MOV, rec);
    return { args: a, display: rec, recording: rec };
  }
  const url = `${o.url.replace(/\/+$/, '')}/${o.key}`;
  const shown = `${o.url.replace(/\/+$/, '')}/********`;
  if (o.record) {
    // Encode once, send to the stream AND save a backup copy. If the internet drops, the recording continues.
    a.push('-flags', '+global_header', '-map', '0:v:0', '-map', '0:a:0?', '-f', 'tee',
      `[f=flv:onfail=ignore]${url}|[f=mp4:movflags=${MOV}]${rec.replace(/\\/g, '/')}`);
    return { args: a, display: shown, recording: rec };
  }
  a.push('-f', 'flv', url);
  return { args: a, display: shown };
}

let ffTeeLive = false; // true while ffmpeg sends to the internet AND saves a backup (the backup keeps going if the internet drops)
function parseFfLine(line) {
  if (/frame=\s*\d+/.test(line)) {
    const g = (re) => { const m = line.match(re); return m ? Number(m[1]) : null; };
    const frame = g(/frame=\s*(\d+)/); if (frame !== null) ffStats.frame = frame;
    const fps = g(/fps=\s*([\d.]+)/); if (fps !== null) ffStats.fps = fps;
    const br = g(/bitrate=\s*([\d.]+)kbits\/s/); if (br !== null) ffStats.bitrate = br;
    const drop = g(/drop=\s*(\d+)/); if (drop !== null) ffStats.drop = drop;
    const dup = g(/dup=\s*(\d+)/); if (dup !== null) ffStats.dup = dup;
    const sp = g(/speed=\s*([\d.]+)x/); if (sp !== null) ffStats.speed = sp;
  } else if (line.trim()) {
    send('ffmpeg:log', line.trim());
    // With a backup copy, ffmpeg does not stop when the internet drops. End it here so Redcast reconnects (the pieces are joined afterwards).
    if (ffTeeLive && ff && /Slave muxer #0 failed/i.test(line)) { ffTeeLive = false; const p = ff; try { p.stdin.end(); } catch (err) { /* ignore */ } setTimeout(() => { if (ff === p) p.kill(); }, 3000); }
  }
}

const sermon = sermonModule.create({ ffmpegPath: () => ffmpegPath(), log: (t) => {
  send('ffmpeg:log', t);
  try { fs.appendFileSync(path.join(logDir, 'sermon.log'), new Date().toISOString() + '  ' + t + '\n'); } catch (e) { /* the log is only a help for finding problems */ } // what the sermon clip did, kept in the logs folder
} });
ipcMain.handle('stream:start', (e, o) => {
  if (ff) return { ok: false, error: 'A stream is already running' };
  const exe = ffmpegPath();
  // One folder per stream: the full recording, and later the sermon video and sermon audio, all go in it. A reconnect or a restart reuses the same folder.
  let folder = '';
  if (o.dest !== 'file') {
    try {
      folder = o.folder && fs.existsSync(o.folder) ? o.folder : path.join(recDir, `${APP_NAME} ${stamp()}`);
      fs.mkdirSync(folder, { recursive: true });
    } catch (err) { folder = ''; }
  }
  o = Object.assign({}, o, { folder });
  const { args, display, recording } = buildArgs(o);
  ffTeeLive = !!(o.dest === 'rtmp' && o.record);
  try {
    ffLogStream = fs.createWriteStream(path.join(logDir, `ffmpeg-${stamp()}.log`));
    ff = spawn(exe, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  } catch (err) {
    return { ok: false, error: err.message };
  }
  Object.assign(ffStats, { frame: 0, fps: 0, bitrate: 0, drop: 0, dup: 0, speed: 0, running: true });
  const proc = ff;
  proc.stdin.on('error', () => { /* ffmpeg closed its input; exit handler reports it */ });
  let buf = '';
  proc.stderr.on('data', (d) => {
    const s = d.toString();
    if (ffLogStream) ffLogStream.write(s);
    buf += s;
    const parts = buf.split(/[\r\n]+/);
    buf = parts.pop();
    parts.forEach(parseFfLine);
  });
  proc.on('error', (err) => {
    ffStats.running = false;
    if (ff === proc) ff = null;
    send('stream:ended', { code: null, error: err.message });
  });
  proc.on('exit', (code, signal) => {
    sermon.segmentEnd();
    if (recording) activeRecs.delete(recording);
    ffStats.running = false;
    if (ff === proc) ff = null;
    if (ffLogStream) { ffLogStream.end(); ffLogStream = null; }
    send('stream:ended', { code, signal });
  });
  if (recording) { pendingAdd(recording); activeRecs.add(recording); }
  if (folder && recording) { sermon.begin(folder); sermon.segmentStart(recording); }
  return { ok: true, exe, display, encoder: o.encoder, recording: recording || '', folder };
});

ipcMain.on('stream:chunk', (e, data) => {
  if (ff && ff.stdin.writable) { sermon.firstChunk(); ff.stdin.write(Buffer.from(data)); }
});

ipcMain.handle('stream:stop', () => {
  const p = ff;
  if (!p) return { ok: true };
  try { p.stdin.end(); } catch (err) { /* ignore */ }
  setTimeout(() => { if (ff === p) p.kill(); }, 6000);
  return { ok: true };
});

// ---------- Metrics and logging ----------
let prevCpuTimes = os.cpus();
setInterval(() => {
  const cur = os.cpus();
  let idle = 0, total = 0;
  cur.forEach((c, i) => {
    const p = prevCpuTimes[i];
    const sum = (t) => t.user + t.nice + t.sys + t.idle + t.irq;
    total += sum(c.times) - sum(p.times);
    idle += c.times.idle - p.times.idle;
  });
  prevCpuTimes = cur;
  lastCpu = total > 0 ? Math.round((1 - idle / total) * 1000) / 10 : 0; // whole PC, includes ffmpeg
  send('metrics', {
    cpu: lastCpu,
    ff: { ...ffStats, queued: ff ? ff.stdin.writableLength : 0 },
  });
}, 1000);

function eventLog(t) { if (eventLogPath) fs.appendFile(eventLogPath, new Date().toISOString() + '  ' + t + '\n', () => {}); }
ipcMain.on('log:line', (e, t) => eventLog(String(t)));
ipcMain.on('log:row', (e, r) => {
  if (!sessionLogPath) return;
  const row = [
    new Date().toISOString(), r.elapsed, lastCpu,
    ffStats.fps, ffStats.speed, ffStats.drop, ffStats.bitrate, ffStats.frame,
    r.renderFps, r.longFrames, r.camFps, r.camDropped, r.audioDb, r.camTrack,
  ].join(',');
  fs.appendFile(sessionLogPath, row + '\n', () => {});
});

const wrap = (fn) => async (e, ...args) => {
  try { return Object.assign({ ok: true }, await fn(...args)); } catch (err) { return { ok: false, error: err.message }; }
};
ipcMain.handle('yt:status', wrap(async () => yt.status()));
ipcMain.handle('yt:setClient', wrap(async (id, secret) => yt.setClient(id, secret)));
ipcMain.handle('yt:signIn', wrap(async () => yt.signIn()));
ipcMain.handle('yt:signOut', wrap(async () => yt.signOut()));
ipcMain.handle('yt:prepare', wrap(async (tpl) => yt.prepare(tpl)));
ipcMain.handle('yt:end', wrap(async (id) => ({ ended: await yt.end(id) })));
ipcMain.handle('yt:viewers', async (e, id) => { try { return { ok: true, viewers: await yt.viewers(id) }; } catch (err) { return { ok: false }; } });
// Redcast gets the capture card first. If Redcam (same computer) is holding it, ask Redcam to let go.
ipcMain.handle('cam:release', () => new Promise((resolve) => {
  try {
    const req = http.request({ host: '127.0.0.1', port: 8080, path: '/api/video/release', method: 'POST', timeout: 1500 }, (res) => {
      let b = ''; res.on('data', (d) => { b += d; });
      res.on('end', () => { try { resolve({ released: !!JSON.parse(b).released }); } catch (err) { resolve({ released: false }); } });
    });
    req.on('error', () => resolve({ released: false })); req.on('timeout', () => req.destroy()); req.end();
  } catch (err) { resolve({ released: false }); }
}));
ipcMain.handle('yt:expand', (e, text) => ytModule.expandTemplate(text, new Date()));

// Bible translations that were imported live on this computer (not in the program), so verses work without internet.
const bibles = biblesModule.create(() => path.join(app.getPath('userData'), 'bibles'));
ipcMain.handle('bibles:list', wrap(async () => ({ translations: bibles.list() })));
ipcMain.handle('bibles:download', wrap(async (id) => { // one translation, straight from the public GitHub repository
  const r = await bibles.download(id, (p) => send('bibles:progress', p));
  send('ffmpeg:log', `Bible translation downloaded: ${r.id}`);
  return r;
}));
ipcMain.handle('bibles:import', wrap(async () => {
  const r = await dialog.showOpenDialog(mainWin, { title: 'Choose the folder with the Bible files (the bible-database folder)', defaultPath: app.getPath('downloads'), properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return { canceled: true };
  const out = await bibles.importFrom(r.filePaths[0], (p) => send('bibles:progress', p));
  send('ffmpeg:log', `Bible translations: ${out.added.length} added${out.skipped.length ? ', ' + out.skipped.length + ' skipped' : ''}`);
  return { canceled: false, ...out };
}));
ipcMain.handle('bible:fetch', wrap(async (ref, trans) => {
  const q = String(ref || '').trim();
  if (!q) throw new Error('Type a verse first, like John 3:16.');
  const t = /^[a-z0-9-]+$/i.test(trans || '') ? trans.toLowerCase() : 'kjv';
  if (bibles.has(t)) return bibles.fetchPassage(q, t); // an imported translation: instant, and works offline
  const url = 'https://bible-api.com/' + encodeURIComponent(q).replace(/%20/g, '+').replace(/%3A/gi, ':').replace(/%2C/gi, ',') + '?translation=' + t;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  let res;
  try { res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'ChurchSwitcher' } }); }
  catch (e) { throw new Error('Could not reach the Bible service. Check the internet connection.'); }
  finally { clearTimeout(timer); }
  if (res.status === 404) throw new Error(`Could not find "${q}". Try something like John 3:16 or Romans 8:28-30.`);
  if (!res.ok) throw new Error(`The Bible service had a problem (${res.status}). Try again.`);
  const j = await res.json();
  if (!j.verses || !j.verses.length) throw new Error(`Could not find "${q}".`);
  const first = j.verses[0], last = j.verses[j.verses.length - 1];
  return {
    reference: j.reference || q,
    text: j.verses.map((v) => String(v.text).trim().replace(/\s+/g, ' ')).join(' '),
    translation: String(j.translation_id || t).toUpperCase(),
    book: first.book_name, chapter: first.chapter, firstVerse: first.verse, lastVerse: last.verse,
    verses: j.verses.map((v) => ({ verse: v.verse, text: String(v.text).trim().replace(/\s+/g, ' ') })),
  };
}));

// Operator settings kept in a file (redcast-settings.json) so a crash or a cleared browser cache cannot lose them. Written whole or not at all.
const settingsFile = () => path.join(app.getPath('userData'), 'redcast-settings.json');
ipcMain.on('settings:load', (e) => { try { e.returnValue = fs.readFileSync(settingsFile(), 'utf8'); } catch (err) { e.returnValue = ''; } });
ipcMain.on('settings:save', (e, json) => {
  try {
    if (typeof json !== 'string' || json.length > 5e6) { e.returnValue = false; return; }
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    const tmp = settingsFile() + '.tmp';
    fs.writeFileSync(tmp, json);
    fs.renameSync(tmp, settingsFile());
    e.returnValue = true;
  } catch (err) { e.returnValue = false; } // the settings still work until the app closes
});
// Several pieces from one stream (the connection dropped and came back) are joined into one file. The pieces are deleted only after the joined file is made.
const joinRecordings = (files) => new Promise((resolve) => {
  try {
    const parts = (Array.isArray(files) ? files : []).filter((f) => typeof f === 'string' && /\.mp4$/i.test(f) && fs.existsSync(f) && fs.statSync(f).size > 0);
    if (parts.length < 2) { resolve({ ok: false, file: parts[0] || '' }); return; }
    const out = parts[0].replace(/\.mp4$/i, '-joined.mp4');
    const list = path.join(logDir, `join-${stamp()}.txt`);
    fs.writeFileSync(list, parts.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
    const p = spawn(ffmpegPath(), ['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', out], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
    p.on('error', () => resolve({ ok: false, file: parts[0] }));
    p.on('exit', (code) => {
      let good = false;
      try { good = code === 0 && fs.statSync(out).size > 0; } catch (err) { /* ignore */ }
      if (good) parts.forEach((f) => { try { fs.unlinkSync(f); } catch (err) { /* ignore */ } });
      try { fs.unlinkSync(list); } catch (err) { /* ignore */ }
      send('ffmpeg:log', good ? `Joined ${parts.length} recording pieces into ${out}` : 'Could not join the recording pieces; they are kept as separate files.');
      resolve({ ok: good, file: good ? out : parts[0] });
    });
  } catch (err) { resolve({ ok: false, file: '' }); }
});
// What an MP4 file looks like inside. A crash-safe recording is made of small "moof" pieces and has no index in front;
// a finished one has its index ("moov") before the picture data ("mdat"). Only the first few boxes are read, so this is instant.
function mp4Layout(file) {
  const out = { moov: -1, mdat: -1, moof: false, ok: false };
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size, b = Buffer.alloc(16);
    let pos = 0, n = 0;
    while (pos + 8 <= size && n++ < 5000) {
      fs.readSync(fd, b, 0, 16, pos);
      let len = b.readUInt32BE(0);
      const type = b.toString('latin1', 4, 8);
      if (len === 1) len = Number(b.readBigUInt64BE(8)); else if (len === 0) len = size - pos;
      if (type === 'moov' && out.moov < 0) out.moov = pos;
      if (type === 'mdat' && out.mdat < 0) out.mdat = pos;
      if (type === 'moof') { out.moof = true; break; }
      if (len < 8) break;
      pos += len;
    }
    out.ok = true;
  } catch (err) { /* unreadable */ } finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch (err) { /* ignore */ } } }
  return out;
}
const isFragmentedMp4 = (f) => { const l = mp4Layout(f); return l.ok && l.moof; };
const isIndexedMp4 = (f) => { const l = mp4Layout(f); return l.ok && !l.moof && l.moov >= 0 && l.mdat >= 0 && l.moov < l.mdat; };

// Recordings that are still being written are listed in a small file. If Redcast is closed or crashes in the middle of a stream,
// the next start finds the list, repairs those recordings (so they can be skipped through) and says so. A normal finish clears the list.
const pendingFile = () => path.join(app.getPath('userData'), 'recordings-pending.json');
const readPending = () => { try { const j = JSON.parse(fs.readFileSync(pendingFile(), 'utf8')); return Array.isArray(j) ? j.filter((x) => typeof x === 'string') : []; } catch (err) { return []; } };
const writePending = (list) => { try { fs.writeFileSync(pendingFile(), JSON.stringify([...new Set(list)])); } catch (err) { /* best effort */ } };
const pendingAdd = (f) => writePending(readPending().concat(f));
const pendingRemove = (list) => { const rm = new Set((list || []).filter(Boolean)); writePending(readPending().filter((x) => !rm.has(x))); };
const activeRecs = new Set();

// While recording, the file is written in small pieces so it survives a crash (a "fragmented" MP4). Many players cannot skip through
// such a file or show its length. So when the stream is over the file is copied once into a normal indexed MP4 (no re-encoding, so the
// picture and sound are untouched). The original is only replaced after the new file was made and checked; otherwise it is kept as it is.
const reindexRecording = (file) => new Promise((resolve) => {
  try {
    if (!file || !/\.mp4$/i.test(file) || !fs.existsSync(file) || fs.statSync(file).size < 4096) { resolve(false); return; }
    const tmp = file.replace(/\.mp4$/i, '.indexing.mp4');
    const p = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-map', '0', '-c', 'copy', '-movflags', '+faststart', tmp], { stdio: 'ignore', windowsHide: true });
    p.on('error', () => resolve(false));
    p.on('exit', (code) => {
      let good = false;
      try { good = isIndexedMp4(tmp) && fs.statSync(tmp).size > fs.statSync(file).size * 0.8; } catch (err) { /* ignore */ } // only a file with its index in front counts
      if (good) { try { fs.renameSync(tmp, file); } catch (err) { good = false; } }
      if (!good) { try { fs.unlinkSync(tmp); } catch (err) { /* ignore */ } }
      send('ffmpeg:log', good ? 'Recording finished and indexed (you can skip through it): ' + file : 'Could not index the recording. The original file is kept as it was.');
      resolve(good);
    });
  } catch (err) { resolve(false); }
});
// When a stream is over: join the pieces (if the connection dropped), cut the sermon out of the full recording, then make the recording skippable.
ipcMain.handle('recordings:finish', async (e, files) => {
  const r = await joinRecordings(files);
  await sermon.finish(r.file);
  if (!r.ok) await reindexRecording(r.file); // a joined file was already written with an index
  pendingRemove((Array.isArray(files) ? files : []).concat(r.file));
  return r;
});
async function repairLeftovers() { // after a crash: index the recordings that were being written
  const fixed = [];
  for (const f of readPending()) {
    if (activeRecs.has(f)) continue;
    if (!fs.existsSync(f)) { pendingRemove([f]); continue; }
    if (isFragmentedMp4(f)) { if (!(await reindexRecording(f))) continue; fixed.push(f); }
    pendingRemove([f]);
  }
  if (fixed.length) send('recording:repaired', { files: fixed.map((f) => path.basename(f)) });
}
// Remote control page (local network only, 4-digit PIN). The page asks the screen to do things and to take a small picture of the Output.
const remoteWaiting = new Map();
let remoteSeq = 0;
const askScreen = (channel, payload, ms) => new Promise((resolve) => {
  if (!mainWin || mainWin.isDestroyed()) { resolve(null); return; }
  const id = ++remoteSeq;
  const timer = setTimeout(() => { remoteWaiting.delete(id); resolve(null); }, ms);
  remoteWaiting.set(id, (d) => { clearTimeout(timer); resolve(d); });
  send(channel, Object.assign({ id }, payload));
});
ipcMain.on('remote:reply', (e, id, data) => { const w = remoteWaiting.get(id); if (w) { remoteWaiting.delete(id); w(data); } });
const remote = remoteModule.create({
  log: (t) => send('ffmpeg:log', t),
  snapshot: () => askScreen('remote:snap', {}, 1500),
  call: async (op, args) => (await askScreen('remote:call', { op, args }, 20000)) || { ok: false, error: 'The church PC did not answer. Is Redcast open?' },
});
// Camera share for Redcam (this computer only): Redcast keeps the capture card and hands Redcam a small live copy.
const camshare = camshareModule.create({
  setWanted: (w) => send('camshare:want', !!w),
  status: async () => (await askScreen('camshare:status', {}, 800)) || { camera: false },
});
ipcMain.on('camshare:frame', (e, dataUrl) => { const m = /^data:image\/jpeg;base64,(.+)$/.exec(String(dataUrl || '')); if (m) camshare.push(Buffer.from(m[1], 'base64')); });
// Camera 2 as a phone (optional, off unless switched on in Settings > Camera & sound): a small HTTPS server and the hand-shake relay for the phone's picture.
// Nothing here runs until the screen asks (phonecam:start), and it stops again when Camera 2 is switched off.
const phonecam = phonecamModule.create({
  log: (t) => send('ffmpeg:log', t),
  dataDir: app.getPath('userData'),
  offer: (sdp) => askScreen('phonecam:offer', { sdp }, 15000),
  bye: () => send('phonecam:bye', {}),
});
ipcMain.handle('phonecam:start', () => phonecam.start());
ipcMain.handle('phonecam:stop', () => { phonecam.stop(); return true; });
ipcMain.handle('phonecam:info', () => phonecam.info());
ipcMain.on('phonecam:onair', (e, v) => phonecam.setOnAir(v));
ipcMain.handle('phonecam:nextHost', () => phonecam.nextHost());
ipcMain.handle('phonecam:reset', () => { phonecam.resetToken(); return phonecam.info(); });
ipcMain.on('remote:setPin', (e, pin) => remote.setPin(pin));
ipcMain.handle('remote:address', () => remote.address());
ipcMain.handle('app:name', () => APP_NAME);
ipcMain.handle('recordings:open', () => { fs.mkdirSync(recDir, { recursive: true }); return shell.openPath(recDir); });
ipcMain.handle('recordings:dir', () => recDir);
// The default is the Videos folder, in a folder named after the app. It can be changed in Settings.
ipcMain.handle('recordings:setDir', (e, dir) => {
  try { const d = dir && String(dir).trim() ? String(dir).trim() : path.join(app.getPath('videos'), APP_NAME); fs.mkdirSync(d, { recursive: true }); recDir = d; return { ok: true, dir: d }; }
  catch (err) { return { ok: false, error: err.message, dir: recDir }; }
});
ipcMain.handle('recordings:choose', async () => {
  const r = await dialog.showOpenDialog(mainWin, { title: 'Where should recordings be saved?', defaultPath: recDir, properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return { ok: false, dir: recDir };
  try { fs.mkdirSync(r.filePaths[0], { recursive: true }); recDir = r.filePaths[0]; return { ok: true, dir: recDir }; } catch (err) { return { ok: false, error: err.message, dir: recDir }; }
});
ipcMain.handle('disk:free', () => {
  try { const st = fs.statfsSync(recDir); return st.bavail * st.bsize; } catch (e) { return null; }
});
ipcMain.handle('app:recovered', () => { const v = recoveredFromCrash; recoveredFromCrash = false; return v; });
ipcMain.handle('logs:open', () => shell.openPath(logDir));
ipcMain.handle('logs:dir', () => logDir);

app.whenReady().then(() => {
  sermon.listen();
  remote.listen();
  camshare.listen();
  setTimeout(() => { repairLeftovers().catch(() => {}); }, 12000); // a crashed recording from last time gets indexed, quietly, once the app is up
  { // serve files from the media folder, and only from it
    protocol.handle('redcast-media', (request) => {
      try {
        const rel = decodeURIComponent(new URL(request.url).pathname.replace(/^\/+/, ''));
        const full = path.resolve(mediaDir || '', rel);
        if (!mediaDir || (full !== mediaDir && !full.startsWith(mediaDir + path.sep))) return new Response('Not allowed', { status: 403 });
        const ext = path.extname(full).toLowerCase();
        if (!VIDEO_EXT.has(ext) && !IMAGE_EXT.has(ext)) return new Response('Not allowed', { status: 403 });
        return net.fetch(pathToFileURL(full).toString(), { headers: request.headers, bypassCustomProtocolHandlers: true }).then((res) => {
          const h = new Headers(res.headers); h.set('Access-Control-Allow-Origin', '*');
          return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
        });
      } catch (e) { return new Response('Not found', { status: 404 }); }
    });
  }
  { // serve imported lower-third pictures, and only from their own folder
    protocol.handle('redcast-lt', (request) => {
      try {
        const file = path.basename(decodeURIComponent(new URL(request.url).pathname.replace(/^\/+/, '')));
        const full = path.join(ltDir(), file);
        if (!LT_EXT.has(path.extname(full).toLowerCase()) || !fs.existsSync(full)) return new Response('Not found', { status: 404 });
        return net.fetch(pathToFileURL(full).toString(), { bypassCustomProtocolHandlers: true }).then((res) => {
          const h = new Headers(res.headers); h.set('Access-Control-Allow-Origin', '*');
          return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
        });
      } catch (e) { return new Response('Not found', { status: 404 }); }
    });
  }
  { const saved = readConfig().mediaFolder; if (saved) { mediaDir = path.resolve(saved); watchMedia(); } }
  logDir = path.join(app.getPath('documents'), APP_NAME, 'Logs');
  fs.mkdirSync(logDir, { recursive: true });
  recDir = path.join(app.getPath('videos'), APP_NAME);
  fs.mkdirSync(recDir, { recursive: true });
  sessionLogPath = path.join(logDir, `session-${stamp()}.csv`);
  eventLogPath = path.join(logDir, sessionLogPath.replace(/^.*session-/, 'events-').replace(/\.csv$/, '.log'));
  eventLog('Redcast started');
  // Things that can take the camera away without Redcast doing anything: a Chromium helper crashing, the PC sleeping, locking or turning the screen off.
  try {
    app.on('child-process-gone', (e, d) => eventLog(`PROCESS GONE: ${d.type} ${d.name || ''} reason=${d.reason} exit=${d.exitCode}`));
    app.on('render-process-gone', (e, wc, d) => eventLog(`RENDERER GONE: reason=${d.reason} exit=${d.exitCode}`));
    ['suspend', 'resume', 'lock-screen', 'unlock-screen', 'on-ac', 'on-battery'].forEach((n) => powerMonitor.on(n, () => eventLog('POWER: ' + n)));
  } catch (e) { /* only a help for finding problems */ }
  fs.writeFileSync(sessionLogPath,
    'time,streamSeconds,wholePcCpuPct,ffmpegFps,ffmpegSpeed,ffmpegDropped,ffmpegKbps,ffmpegFrames,renderFps,longFrames,cameraFps,cameraFrameGaps,audioDb,cameraTrack\n');
  yt = ytModule.create({ shell, safeStorage, userDataDir: app.getPath('userData') });
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(true));
  session.defaultSession.setDisplayMediaRequestHandler(async (request, cb) => {
    try { const list = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } }); const hit = list.find((x) => x.id === pendingCapture); cb(hit ? { video: hit } : {}); }
    catch (err) { cb({}); }
  });
  session.defaultSession.setPermissionCheckHandler(() => true);
  createMainWindow();
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { try { phonecam.stop(); } catch (e) { /* ignore */ } killFfmpeg(); });
