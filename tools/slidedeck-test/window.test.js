// Runs main.js's slide-reading code against a stand-in hidden window that replays the real recorded pictures (Electron itself is not needed).
const fs = require('fs');
const slidedeck = require('../../apps/redcast/slidedeck.js');
const F = JSON.parse(fs.readFileSync(require('path').join(require('os').tmpdir(), 'redcast-slidedeck-frames.json'), 'utf8'));
const src = fs.readFileSync(require('path').join(__dirname, '../../apps/redcast/main.js'), 'utf8');
const a = src.indexOf('const isSlidesUrl'), b = src.indexOf("ipcMain.handle('web:open'");
const code = src.slice(a, b).replace("ipcMain.on('web:rescan', () => {", "const __rescan = () => {").replace(/\}\); \/\/ after the slides were edited\s*$/, '}; // after the slides were edited');
let bad = 0; const ok = (c, m) => { console.log((c ? 'OK    ' : 'FAIL  ') + m); if (!c) bad++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- a stand-in hidden window that behaves like the slideshow page: Right/Left/Home move, and it "paints" the recorded real picture
const img = (idx, frames = F.walk) => ({ idx, resize: ({ width, height }) => ({ getSize: () => ({ width, height }), toBitmap: () => Buffer.from(frames[idx][0], 'hex'), toJPEG: () => Buffer.from('jpeg-of-slide-' + idx) }) });
let created = [], mode = 'good';
class FakeWin {
  constructor() { this.destroyed = false; this.idx = 0; this.cbs = {}; created.push(this); const self = this;
    this.webContents = {
      setFrameRate() {}, setAudioMuted() {}, session: { setPermissionRequestHandler() {} }, focus() {}, getURL: () => 'https://docs.google.com/presentation/d/ABC/embed?start=false#slide=1',
      on(ev, fn) { self.cbs[ev] = fn; }, once(ev, fn) { self.cbs['once-' + ev] = fn; },
      loadURL(u) { setTimeout(() => { if (mode === 'fail') self.cbs['once-did-fail-load'] && self.cbs['once-did-fail-load']({}, -105, 'name not resolved', u, true); else { self.cbs.paint && self.cbs.paint({}, {}, img(0)); self.cbs['once-did-stop-loading'] && self.cbs['once-did-stop-loading'](); } }, 40); return Promise.resolve(); },
      sendInputEvent(ev) { if (ev.type !== 'keyDown') return; const n = self.idx; if (ev.keyCode === 'Right') self.idx = Math.min(9, self.idx + 1); if (ev.keyCode === 'Left') self.idx = Math.max(0, self.idx - 1); if (ev.keyCode === 'Home') self.idx = 0;
        if (self.idx !== n) setTimeout(() => self.cbs.paint && !self.destroyed && self.cbs.paint({}, {}, img(self.idx)), 110); } };
  }
  setContentSize() {} isDestroyed() { return this.destroyed; } destroy() { this.destroyed = true; }
}
const sent = [];
const send = (ch, p) => sent.push([ch, p]);
const body = `let webWin = null; let webLastImage = null; ${code.replace('let peekWin = null, webLastImage = null, locateTimer = null;', 'let peekWin = null, locateTimer = null;')}
return { deck, deckMaybe, deckScan, deckReset, deckLocate, __rescan, setWin: (w) => { webWin = w; }, setImage: (i) => { webLastImage = i; }, peek: () => peekWin };`;
const api = new Function('slidedeck', 'BrowserWindow', 'WEB_W', 'WEB_H', 'send', body)(slidedeck, FakeWin, 1920, 1080, send);
const mainWin = { isDestroyed: () => false, webContents: { getURL: () => 'https://docs.google.com/presentation/d/ABC/embed?start=false' } };
const events = (ch) => sent.filter((e) => e[0] === ch).map((e) => e[1]);
(async () => {
  // 1. a slideshow page finishes loading on the Output
  api.setWin(mainWin); api.setImage(img(0, F.walk));
  api.deckMaybe();
  ok(api.deck.state === 'scanning', 'a slides page that finished loading starts reading the deck in the background');
  await sleep(150); ok(created.length === 1 && !created[0].destroyed, 'a second hidden window was opened for that (and is open while reading)');
  const t0 = Date.now(); while (api.deck.state === 'scanning' && Date.now() - t0 < 25000) await sleep(100);
  console.log(`      reading took ${((Date.now() - t0) / 1000).toFixed(1)} s for the 10-slide test deck`);
  ok(api.deck.state === 'ready' && api.deck.entries.length === 9, `deck read: ${api.deck.entries.length} different slide pictures (expected 9)`);
  ok(created[0].destroyed && api.peek() === null, 'the second window was closed again as soon as it was done');
  const prog = events('web:deck').filter((d) => d.state === 'scanning').map((d) => d.done);
  ok(prog.length >= 5 && prog.every((v, i) => i === 0 || v >= prog[i - 1]), `progress was reported while reading (${prog.join(', ')})`);
  const s1 = events('web:slide').filter(Boolean);
  const s1last = s1[s1.length - 1];
  ok(s1.length >= 1 && s1.every((m) => m.index === 0) && s1last.total === 9 && s1last.next.toString() === 'jpeg-of-slide-1', 'it knew the Output was on slide 1 and showed the picture of slide 2 (it was shown as soon as slide 2 was read, then kept)');
  // 2. the operator moves on; the Output settles on other slides (pictures recorded from a fresh page)
  const fresh = (k) => ({ idx: 0, resize: ({ width, height }) => ({ getSize: () => ({ width, height }), toBitmap: () => Buffer.from(F.fresh.find((f) => f[0] === k)[1], 'hex'), toJPEG: () => Buffer.alloc(1) }) });
  const walk = [[2, 2], [3, 3], [5, 5], [7, 6], [8, 7], [9, 8]];       // [slide on the Output, expected index]
  for (const [slide, want] of walk) { api.setImage(fresh(slide)); api.deckLocate(); const last = events('web:slide').filter(Boolean).slice(-1)[0]; ok(last && last.index === want, `Output on slide ${slide + 1} -> found index ${last && last.index} (wanted ${want}), next picture ${last && last.next ? last.next.toString() : 'none (last slide)'}`); }
  const lastMsg = events('web:slide').filter(Boolean).slice(-1)[0]; ok(lastMsg.next === null, 'on the last slide there is no next picture');
  // 3. a frame that is not any slide (a half-faded one) changes nothing
  const before = events('web:slide').length; api.setImage({ resize: ({ width, height }) => ({ getSize: () => ({ width, height }), toBitmap: () => Buffer.from(F.mid[0][1], 'hex') }) }); api.deckLocate();
  ok(events('web:slide').length === before, 'an in-between picture sends nothing (keeps showing what it had)');
  // 4. the same page loads again: not read twice
  const n = created.length; api.deckMaybe(); ok(created.length === n, 'the same slideshow is not read again');
  // 4b. Google changes the address as the slides change (a slide number in the query or after the #, even a different kind of link to the same deck)
  const same = ['https://docs.google.com/presentation/d/ABC/embed?start=false&loop=false&slide=id.p3', 'https://docs.google.com/presentation/d/ABC/embed?start=false#slide=id.g8e2', 'https://docs.google.com/presentation/d/ABC/preview?slide=id.p9', 'https://docs.google.com/presentation/d/ABC/edit#slide=id.p1'];
  let reread = 0; const tellsBefore = events('web:deck').length;
  for (const u of same) { mainWin.webContents.getURL = () => u; api.deckMaybe(); if (created.length !== n || api.deck.state !== 'ready') reread++; }
  ok(reread === 0 && events('web:deck').length === tellsBefore, 'moving through the slides (the address changing each time) never reads the deck again, and never blanks the preview');
  mainWin.webContents.getURL = () => 'https://docs.google.com/presentation/d/ABC/embed?start=false';
  // 5. the operator loads something that is not slides
  mainWin.webContents.getURL = () => 'https://example.com/page'; api.deckMaybe();
  ok(api.deck.state === 'idle' && events('web:slide').slice(-1)[0] === null, 'a normal web page clears the preview');
  // 5b. the next picture must show while the rest of the deck is still being read (here the Output is already on slide 5 of 10)
  api.deckReset(); const startAt = sent.length; created.length = 0;
  mainWin.webContents.getURL = () => 'https://docs.google.com/presentation/d/PART/embed?start=false'; api.setImage(fresh(4)); api.deckMaybe();
  const t5 = Date.now(); while (api.deck.state !== 'ready' && Date.now() - t5 < 25000) await sleep(100);
  const log5 = sent.slice(startAt); const firstNext = log5.findIndex((e) => e[0] === 'web:slide' && e[1] && e[1].next), readyAt = log5.findIndex((e) => e[0] === 'web:deck' && e[1].state === 'ready');
  const stillReading = log5.slice(0, firstNext).filter((e) => e[0] === 'web:deck').slice(-1)[0];
  ok(firstNext >= 0 && readyAt > firstNext && stillReading && stillReading[1].state === 'scanning', 'the next picture was sent while the deck was still being read, long before it was finished');
  const slides5 = log5.filter((e) => e[0] === 'web:slide' && e[1]).map((e) => e[1]);
  const withNext5 = slides5.filter((m) => m.next);
  ok(slides5.length >= 1 && slides5.every((m) => m.index === 4) && withNext5.length >= 1 && withNext5[0].next.toString() === 'jpeg-of-slide-5', `it only ever said the Output was on slide 5 (never a look-alike lyric slide read earlier: ${[...new Set(slides5.map((m) => m.index + 1))].join(',')}), and showed slide 6 next`);
  const nullBeforeNext = log5.slice(0, firstNext).filter((e) => e[0] === 'web:slide' && e[1] && e[1].next === null).length;
  console.log(`      (the Output was on a slide the reader had only just reached: it first said "no next yet" ${nullBeforeNext} time(s), then sent the picture)`);
  mainWin.webContents.getURL = () => 'https://docs.google.com/presentation/d/ABC/embed?start=false'; api.deckReset();
  // 6. a deck that will not load
  mode = 'fail'; mainWin.webContents.getURL = () => 'https://docs.google.com/presentation/d/BAD/embed?start=false'; api.deckMaybe();
  const t1 = Date.now(); while (api.deck.state === 'scanning' && Date.now() - t1 < 5000) await sleep(50);
  ok(api.deck.state === 'failed' && created[created.length - 1].destroyed, 'a deck that will not load ends as "failed" and closes its second window, without crashing');
  ok(events('ffmpeg:log').some((m) => /not available/.test(m)), 'and says why in the log');
  api.deckMaybe(); ok(api.deck.state === 'failed' && created.length === n + 1, 'a failed deck is not retried over and over on its own');
  // 7. rescan by hand after it failed / after editing
  mode = 'good'; mainWin.webContents.getURL = () => 'https://docs.google.com/presentation/d/ABC/embed?start=false'; api.setImage(img(0, F.walk));
  api.__rescan(); const t2 = Date.now(); while (api.deck.state !== 'ready' && Date.now() - t2 < 25000) await sleep(100);
  ok(api.deck.state === 'ready' && api.deck.entries.length === 9, 'Refresh (rescan) reads the deck again');
  // 8. a new deck loaded while still reading the old one: the old read stops and only the new one counts
  api.deckReset(); mainWin.webContents.getURL = () => 'https://docs.google.com/presentation/d/ONE/embed'; api.deckMaybe(); await sleep(300);
  const firstWin = created[created.length - 1]; mainWin.webContents.getURL = () => 'https://docs.google.com/presentation/d/TWO/embed'; api.deckMaybe();
  const t3 = Date.now(); while (api.deck.state !== 'ready' && Date.now() - t3 < 25000) await sleep(100);
  ok(firstWin.destroyed && api.deck.state === 'ready' && api.deck.key === 'TWO', 'loading another deck half way through stops the first read; only the new deck is kept');
  process.exit(bad ? 1 : 0);
})();
