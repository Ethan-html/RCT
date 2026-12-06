// Drives launcher/lib/launcher.js with a fake Electron and fake GitHub/installer, and checks that the update state the window gets
// is right right after an update, without anybody pressing "Check for updates".  Run:  node tools/check-launcher-updates.js
const Module = require('module');
const path = require('path');
const LIB = path.join(__dirname, '..', 'launcher', 'lib');

const noop = () => {};
const anyFn = new Proxy(function () {}, { get: (t, k) => (k === 'then' ? undefined : anyFn), apply: () => anyFn, construct: () => anyFn });
const handlers = {}, sent = [];
const electron = {
  app: new Proxy({ getPath: () => path.join(__dirname, '..', '.tmp-launcher-test'), requestSingleInstanceLock: () => true, whenReady: () => new Promise(noop), on: noop, quit: noop, setPath: noop, getVersion: () => '1.1.0', isPackaged: false, getLoginItemSettings: () => ({}), setLoginItemSettings: noop }, { get: (t, k) => (k in t ? t[k] : noop) }),
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; }, on: (ch, fn) => { handlers[ch] = fn; } },
  BrowserWindow: anyFn, Tray: anyFn, Menu: anyFn, shell: anyFn, screen: anyFn, nativeImage: anyFn,
};

// ---- fake world: what is installed, what GitHub lists ----
const world = { installed: { redcast: '1.0.0' }, releases: [], listDelay: 0, listCalls: 0, installThrowsAfterWrite: false, installMs: 5 };
const store = {
  DEV: false, LAUNCHER_VERSION: '1.1.0', settings: { repo: 'owner/repo' },
  installedVersion: (id) => world.installed[id] || null, isInstalled: (id) => !!world.installed[id],
  readState: () => ({ previous: null }),
};
const cmp = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); } return 0; };
const gh = {
  cmp, listReleases: async () => { world.listCalls++; await new Promise((r) => setTimeout(r, world.listDelay)); return world.releases.slice(); },
  latestFor: (rels, id) => rels.filter((r) => r.app === id).sort((a, b) => cmp(b.version, a.version))[0] || null,
  parseRepo: () => ({}), repoOk: () => true,
};
const inst = { install: async (id, rel) => { await new Promise((r) => setTimeout(r, world.installMs)); world.installed[id] = rel.version; if (world.installThrowsAfterWrite) throw new Error('EBUSY: could not remove the old version folder'); return {}; }, isInstalled: noop };
const rt = new Proxy({ displays: () => [], isBusy: () => false, isRunning: () => false, waitStopped: async () => {}, close: noop, init: noop, quitAll: noop }, { get: (t, k) => (k in t ? t[k] : noop) });
const fakes = { './store': store, './github': gh, './installer': inst, './runtime': rt };

const origLoad = Module._load;
Module._load = function (req, parent, ...rest) {
  if (req === 'electron') return electron;
  if (parent && parent.filename && parent.filename.startsWith(LIB) && fakes[req]) return fakes[req];
  if (req.endsWith('apps.registry.json')) return [{ id: 'redcast', name: 'Redcast' }];
  return origLoad.call(this, req, parent, ...rest);
};
const origSet = global.setInterval; global.setInterval = (...a) => { const t = origSet(...a); t.unref && t.unref(); return t; };
require(path.join(LIB, 'launcher.js'));
Module._load = origLoad;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let S = null;
const settle = async (ms) => { await sleep(ms); S = await handlers['state:get'](); };   // wait, then read what the window would be told
let failures = 0;
const check = (name, cond, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  ' + (extra || ''))); if (!cond) failures++; };

(async () => {
  const rel = (v) => ({ app: 'redcast', version: v });
  const redcast = () => (S.apps || []).find((a) => a.id === 'redcast');

  world.releases = [rel('1.0.0'), rel('2.0.0')];
  await handlers['updates:check'](null, true); await settle(150);
  check('a newer release is detected', redcast() && redcast().update === '2.0.0', JSON.stringify(redcast()));

  // 1. Normal update: the window must not show an update afterwards, and must say 2.0.0.
  await handlers['app:update'](null, 'redcast'); await settle(200);
  check('after a normal update the card shows no update', !redcast().update, JSON.stringify(redcast()));
  check('after a normal update the installed version is 2.0.0', redcast().version === '2.0.0', redcast().version);

  // 2. A newer release appears while the update runs: it should be picked up without a manual check.
  world.installed.redcast = '2.0.0'; world.releases = [rel('2.0.0'), rel('2.1.0')];
  await handlers['updates:check'](null, true); await settle(150);
  world.releases = [rel('2.0.0'), rel('2.1.0'), rel('2.2.0')];
  await handlers['app:update'](null, 'redcast'); await settle(400);
  check('a release published during the update is found automatically', redcast().update === '2.2.0', JSON.stringify(redcast().update));

  // 3. The new version is written but something after it throws (old folder in use): the update DID land.
  world.installed.redcast = '2.2.0'; world.releases = [rel('2.2.0'), rel('3.0.0')];
  await handlers['updates:check'](null, true); await settle(150);
  world.installThrowsAfterWrite = true;
  await handlers['app:update'](null, 'redcast'); await settle(400);
  check('an update that landed is shown as done even if cleanup failed', !redcast().update && redcast().version === '3.0.0', JSON.stringify(redcast()));
  world.installThrowsAfterWrite = false;

  // 4. A check that is already running when the update ends must not leave a stale answer.
  world.installed.redcast = '3.0.0'; world.releases = [rel('3.0.0'), rel('3.1.0')];
  await handlers['updates:check'](null, true); await settle(150);
  world.listDelay = 120; world.installMs = 30;
  const slowCheck = handlers['updates:check'](null);          // reads GitHub (slowly)...
  await handlers['app:update'](null, 'redcast');                       // ...while the update runs and finishes
  await slowCheck; await settle(500); world.listDelay = 0;
  check('an overlapping check does not bring the finished update back', !redcast().update && redcast().version === '3.1.0', JSON.stringify(redcast()));

  console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll launcher update checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(2); });
