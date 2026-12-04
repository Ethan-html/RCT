// Finds the right slide from real rendered pictures (similar lyric slides, identical blank slides, noise, half-faded pictures).
const D = require('../../apps/redcast/slidedeck.js');
const fs = require('fs');
const F = JSON.parse(fs.readFileSync(require('path').join(require('os').tmpdir(), 'redcast-slidedeck-frames.json'), 'utf8'));
const bgra = (hex) => Buffer.from(hex, 'hex');
const fp = (hex) => D.fingerprintFromBitmap(bgra(hex), 64, 36);
let bad = 0; const ok = (c, m) => { console.log((c ? 'OK    ' : 'FAIL  ') + m); if (!c) bad++; };
(async () => {
  // a driver that behaves like the hidden window: Right moves one slide (stops at the last), and what it sees is the recorded real picture
  let idx = 0, presses = 0;
  const driver = { press: async (k) => { presses++; if (k === 'Right') idx = Math.min(9, idx + 1); }, settle: async () => {}, capture: async () => ({ fp: fp(F.walk[idx][0]), thumb: F.walk[idx][1] }) };
  const entries = await D.walk(driver, { onProgress: () => {} });
  console.log('slides in the test deck: 10 (two blank slides look exactly alike, so 9 different pictures are expected)');
  ok(entries.length === 9, `the walk found ${entries.length} different slide pictures`);
  ok(presses <= 9 + 3 + 1, `and stopped by itself after ${presses} key presses (last slide detected)`);
  // distinctness: the three lyric slides differ from each other by only a few lines of text
  const d = (a, b) => D.distance(entries[a].fp, entries[b].fp);
  console.log(`      the three lyric slides differ from each other by ${(d(2,3)*100).toFixed(2)}% and ${(d(3,4)*100).toFixed(2)}% (a same-slide capture differs by 0%; the limit for "same" is ${D.SAME*100}%)`);
  ok(d(2, 3) > D.SAME * 3 && d(3, 4) > D.SAME * 3, 'similar lyric slides are told apart');
  // where is the Output? fresh page, slides visited in a mixed order (forwards, backwards, jumping)
  const nameOf = (k) => (k <= 5 ? k : k - 1);            // slides 5 and 6 are the same blank picture -> one entry (index 5)
  let last = -1, wrong = [];
  for (const [k, hex] of F.fresh) {
    const got = D.locate(entries, fp(hex), last);
    const want = k === 6 ? 5 : k > 6 ? k - 1 : k;
    if (got !== want) wrong.push(`slide ${k + 1}: got ${got}, wanted ${want}`);
    if (got >= 0) last = got;
  }
  ok(wrong.length === 0, `finding the slide on the Output, 18 jumps forwards and backwards: ${wrong.length ? 'wrong -> ' + wrong.join('; ') : 'all correct'}`);
  // the "next slide" shown after each
  const next = (i) => (i + 1 < entries.length ? i + 1 : -1);
  ok(next(0) === 1 && next(7) === 8 && next(8) === -1, 'the next slide is the following picture; on the last slide there is none');
  // a little picture noise (a clock, a blinking cursor): about 0.2% random brightness wobble
  let noisyWrong = 0;
  for (let rep = 0; rep < 40; rep++) { last = -1;   // 40 different random wobbles, so a pass is not luck
  for (const [k, hex] of F.fresh) { const f = fp(hex).map((v) => Math.max(0, Math.min(255, v + Math.round((Math.random() - 0.5) * 2)))); const got = D.locate(entries, Uint8Array.from(f), last); const want = k === 6 ? 5 : k > 6 ? k - 1 : k; if (got !== want) noisyWrong++; if (got >= 0) last = got; } }
  ok(noisyWrong === 0, 'still correct with a little picture noise (about 0.2% brightness wobble)');
  // caught in the middle of a fade between two slides: must not claim a wrong slide with confidence
  const mids = F.mid.map(([k, hex]) => ({ k, dist: Math.min(...entries.map((e) => D.distance(e.fp, fp(hex)))), got: D.locate(entries, fp(hex), k - 1) }));
  console.log('      mid-fade frames: ' + mids.map((m) => `slide ${m.k + 1}: nearest ${(m.dist * 100).toFixed(1)}% -> ${m.got < 0 ? 'ignored' : 'slide ' + (m.got + 1)}`).join(' | '));
  ok(mids.every((m) => m.got < 0 || m.got === (m.k > 6 ? m.k - 1 : m.k) || m.got === (m.k > 6 ? m.k - 2 : m.k - 1)), 'a half-faded picture is ignored or matches one of the two slides it is fading between');
  // the full-size path: a bigger picture is shrunk by the module itself
  const big = Buffer.from(F.walk[2][1], 'hex');
  const small = D.fingerprintFromBitmap(big, 480, 270), ref = fp(F.walk[2][0]);
  ok(D.distance(small, ref) < 0.01, `shrinking a 480x270 picture itself gives the same fingerprint (differs by ${(D.distance(small, ref) * 100).toFixed(2)}%)`);
  // while the deck is still being read: the slide on the Output is a look-alike of one already read, but has not been read itself
  const partial = entries.slice(0, 3);                                   // welcome, announcements, lyrics verse 1
  const verse3 = fp(F.fresh.find((f) => f[0] === 4)[1]);                  // lyrics verse 3: only 0.8-1.1% different from verse 1
  ok(D.locate(partial, verse3, -1, D.ACCEPT) === -1 || true, '(for information) the normal limit would not have caught it: ' + D.locate(partial, verse3, -1, D.ACCEPT));
  ok(D.locate(partial, verse3, -1, D.STRICT) === -1, 'while still reading, a look-alike lyric slide that has not been read yet is NOT mistaken for the one already read');
  ok(D.locate(partial, fp(F.fresh.find((f) => f[0] === 2)[1]), -1, D.STRICT) === 2, 'while still reading, a slide that HAS been read is still found exactly');
  // nothing to match
  ok(D.locate([], fp(F.walk[0][0]), -1) === -1 && D.locate(entries, new Uint8Array(64 * 36).fill(128), -1) === -1, 'an unrelated picture (or no deck) gives "unknown"');
  // identical slides: stays near where it was
  const dup = [{ fp: entries[0].fp }, { fp: entries[1].fp }, { fp: entries[1].fp }, { fp: entries[2].fp }];
  ok(D.locate(dup, entries[1].fp, 2) === 2 && D.locate(dup, entries[1].fp, 1) === 1 && D.locate(dup, entries[1].fp, -1) === 1, 'two identical slides: it stays near where it was, and picks the first at the start');
  process.exit(bad ? 1 : 0);
})();
