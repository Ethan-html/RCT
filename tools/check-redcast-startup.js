// Quick safety check for Redcast's screen code, with no Electron and no camera needed. Run:  node tools/check-redcast-startup.js
// 1. It loads every script of the screen together, in the same order as index.html (this catches a name declared twice).
// 2. It checks the main process for the same IPC name registered twice (that caused "second handler for ..." at startup).
// 3. It runs the real startup against stand-in browser objects, then calls a list of functions. A ReferenceError (a name that
//    does not exist) is reported. It cannot see problems that need a real camera, real audio or a real screen.
const vm = require('vm'), fs = require('fs'), path = require('path');
const dir = path.join(__dirname, '..', 'apps', 'redcast');
let failed = false;
const bad = (m) => { failed = true; console.log('PROBLEM: ' + m); };

// 2. duplicate IPC handlers / preload keys
const main = fs.readFileSync(path.join(dir, 'main.js'), 'utf8');
const seen = new Set();
for (const m of main.matchAll(/ipcMain\.handle\('([^']+)'/g)) { if (seen.has(m[1])) bad(`ipcMain.handle('${m[1]}') is registered twice`); seen.add(m[1]); }
const pre = fs.readFileSync(path.join(dir, 'preload.js'), 'utf8'), keys = new Set();
for (const m of pre.matchAll(/^  ([a-zA-Z]+):/gm)) { if (keys.has(m[1])) bad(`preload.js has "${m[1]}" twice`); keys.add(m[1]); }

// 1. all screen scripts together
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const files = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
let code = files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
try { new vm.Script(code); } catch (e) { bad('the screen scripts do not load together: ' + e.message); }

// 3. stand-ins for the browser
const mk = (thenable) => new Proxy(function () {}, {
  get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? (thenable ? (res) => { if (res) res(mk(false)); return mk(true); } : undefined) : k === 'length' ? 0 : k === Symbol.iterator ? function* () {} : mk(true)),
  apply: () => mk(true), construct: () => mk(true), set: () => true, has: () => true,
});
const mem = {};
const sb = {
  document: mk(true), navigator: mk(true), console, performance: { now: () => Date.now() }, setTimeout: () => 0, setInterval: () => 0, clearTimeout() {}, clearInterval() {},
  localStorage: { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } },
  requestAnimationFrame: () => 0, cancelAnimationFrame() {}, getComputedStyle: () => mk(true), alert() {}, fetch: () => Promise.resolve(mk(true)), matchMedia: () => mk(true),
  createImageBitmap: () => Promise.resolve(mk(true)), URL: { createObjectURL: () => '', revokeObjectURL() {} }, devicePixelRatio: 1, innerWidth: 1600, innerHeight: 900,
  addEventListener() {}, removeEventListener() {}, structuredClone: (x) => JSON.parse(JSON.stringify(x)), queueMicrotask: (f) => Promise.resolve().then(f),
  crypto: { randomUUID: () => 'x', getRandomValues: (a) => a }, CSS: mk(true), speechSynthesis: mk(true), screen: mk(true), history: mk(true), location: mk(true),
};
for (const n of ['Image', 'Blob', 'Audio', 'Option', 'AudioContext', 'MediaStream', 'FileReader', 'HTMLElement', 'ResizeObserver', 'MutationObserver', 'OffscreenCanvas', 'WebSocket', 'Worker', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'DOMParser', 'XMLSerializer', 'Path2D', 'DOMMatrix', 'AbortController', 'MediaRecorder', 'TextDecoder', 'TextEncoder', 'URLSearchParams', 'IntersectionObserver']) sb[n] = function () { return mk(true); };
sb.Storage = function () {}; ['setItem', 'removeItem', 'clear'].forEach((k) => { sb.Storage.prototype[k] = function () {}; });
sb.window = new Proxy(sb, { get: (t, k) => (k in t ? t[k] : mk(true)), set: (t, k, v) => { t[k] = v; return true; } });
sb.globalThis = sb.window;
const ctx = vm.createContext(sb);
const errors = [];
process.on('unhandledRejection', (e) => errors.push('async: ' + (e && e.name) + ': ' + (e && e.message)));
// the startup sequence reports its own problems into the log; show them here instead
code = code.replace("try { log('Startup problem: ' + e.message); } catch (e2) { /* ignore */ }", "console.log('STARTUP PROBLEM:', e.name, e.message);");
try { vm.runInContext(code, ctx, { filename: 'redcast-screen.js' }); } catch (e) { errors.push('while loading: ' + e.name + ': ' + e.message); }
const calls = ['ensureMixer()', 'applyDelay()', 'openAudioPanel()', 'syncAudioPanel()', 'paintAudioPanel()', 'meterTick()', 'closeAudioPanel()', 'holdFrame()', "refreshCamera('test')", 'camLostNow()', 'checkDisk()', 'pollViewers()', "goToSaved({ ref: 'John 3:16-18', trans: 'KJV' })", 'refreshRemoteInfo()', "webCornerRect('br', 1920, 1080)", 'renderNextSlide()', 'refreshBibles()', 'rebuildBibleTrans()', 'renderBibleSettings()', 'visibleBibleIds()', "noteVerseUse('John 3:16', 'EHV')"];
for (const c of calls) {
  try { const r = vm.runInContext(`typeof ${c.split('(')[0]} === 'function' ? (${c}) : undefined`, ctx); if (r && typeof r.then === 'function') r.catch((e) => errors.push('async in ' + c + ': ' + e.name + ': ' + e.message)); }
  catch (e) { errors.push(c + ' -> ' + e.name + ': ' + e.message); }
}
setTimeout(() => {
  errors.forEach((e) => bad(e));
  console.log(failed ? '\nFix the problems above before giving the app to the owner.' : 'OK: no duplicate handlers, the scripts load together, and startup runs without a missing name.');
  process.exit(failed ? 1 : 0);
}, 500);
