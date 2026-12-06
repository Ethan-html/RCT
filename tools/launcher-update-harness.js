// Runs the REAL launcher/lib/launcher.js with a fake Electron, fake GitHub and a fake installer, to look at the state the window would be sent.
const Module = require('module'), path = require('path'), fs = require('fs'), os = require('os');
const ROOT = path.join(__dirname, '..', 'launcher');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-')); process.env.RCT_DATA = DATA;
const handlers = {}; let fetches = 0, releases = [], fetchDelay = 0;
const rel = (id, v, extra) => ({ tag_name: `${id}-v${v}`, draft: false, prerelease: false, body: extra || '', assets: [{ name: id === 'launcher' ? `Red-Launcher-Setup-${v}.exe` : `${id}-${v}.zip`, browser_download_url: 'http://x/' + id + v, size: 1 }] });
const writeInstalled = (id, v) => { const d = path.join(DATA, 'apps', id, v); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'app.json'), JSON.stringify({ name: id })); fs.writeFileSync(path.join(DATA, 'apps', id, 'state.json'), JSON.stringify({ current: v, previous: null })); };
const win = { sent: [], isDestroyed: () => false, webContents: { send: (ch, d) => win.sent.push([ch, d]) }, show() {}, focus() {}, hide() {}, on() {}, loadFile() {}, isVisible: () => true };
const electron = {
  app: { setPath() {}, getPath: () => DATA, requestSingleInstanceLock: () => true, isPackaged: false, whenReady: () => ({ then() {} }), on() {}, getVersion: () => '1.0.0', quit() {}, setAppUserModelId() {} },
  BrowserWindow: function () { return win; }, ipcMain: { handle: (ch, fn) => { handlers[ch] = (arg) => fn(null, arg); } }, Tray: function () { return { on() {}, setToolTip() {}, setContextMenu() {} }; },
  Menu: { buildFromTemplate: () => ({}) }, shell: {}, screen: { on() {}, getAllDisplays: () => [], getPrimaryDisplay: () => ({}) },
  nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
  net: { fetch: async () => { fetches++; if (fetchDelay) await new Promise((r) => setTimeout(r, fetchDelay)); const snap = JSON.parse(JSON.stringify(releases)); return { status: 200, ok: true, json: async () => snap }; } },
};
const fakeInst = { install: async (id, r, report) => { try { report({ pct: 50, text: 'x' }); await new Promise((q) => setTimeout(q, 30)); writeInstalled(id, r.version); return { warning: '' }; } catch (e) { console.log('INSTALL ERR', e.stack); throw e; } }, requirementsOk: () => true, runSetup: async () => {}, rollback() {}, installLauncher: async () => {} };
const fakeRt = { init() {}, displays: () => [], isRunning: () => false, isStarting: () => false, loadingOf: () => null, screenOf: () => 0, isBusy: () => false, hasBackendApps: () => false, quitAll() {}, close() {}, waitStopped: async () => {}, launch: async () => {} };
const orig = Module._load;
Module._load = function (req, parent, ...r) {
  if (req === 'electron') return electron;
  if (parent && parent.filename && parent.filename.endsWith('launcher.js')) { if (req === './installer') return fakeInst; if (req === './runtime') return fakeRt; }
  return orig.call(this, req, parent, ...r);
};
writeInstalled('redcast', '1.0.0');
require(ROOT + '/lib/launcher.js');
const state = async () => handlers['state:get']();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
module.exports = { handlers, state, sleep, rel, setReleases: (x) => { releases = x; }, fetchCount: () => fetches, setFetchDelay: (x) => { fetchDelay = x; }, last: () => win.sent[win.sent.length - 1] };
