// Next-slide preview.
// A web slideshow (Google Slides) cannot be asked what the next slide looks like, so the deck is read once: a second hidden window steps
// through it with the Right arrow and a small picture of every slide is kept. After that, what is on the Output is matched against those
// pictures to find where we are, and the next picture is the preview. Because the position comes from the picture itself, it stays right
// however the slides are moved (buttons, the timer, clicking in the page) and never drifts.
// This file does not touch Electron: it works on plain pictures, so it can be tested on its own.

const FP_W = 64, FP_H = 36;      // a fingerprint is the picture shrunk to 64 x 36 grey squares
const SAME = 0.002;              // two pictures this close (0.2% different) are the same slide
const ACCEPT = 0.005;            // the Output has to be within 0.5% of a slide picture to count as being on it (the same slide is 0.0% different; the closest look-alike slides are about 0.6% apart)
const STRICT = 0.002;            // while the deck is still being read the slide on the Output may not have been read yet, so only an almost exact match is believed
const FAR_OK = 0.003;            // a jump to a slide that is not next to the last one is only believed if the match is nearly exact (a half-faded picture is 1.5% or more away)
const TIE = 0.003;               // slides this close to the best match are treated as equally good (then we stay near where we were)

// bgra: pixels as Blue, Green, Red, Alpha bytes (what Electron gives). If the picture is not already 64 x 36 it is shrunk here.
function fingerprintFromBitmap(bgra, w, h) {
  const out = new Uint8Array(FP_W * FP_H);
  if (w === FP_W && h === FP_H) {
    for (let i = 0; i < out.length; i++) { const p = i * 4; out[i] = (bgra[p] * 29 + bgra[p + 1] * 150 + bgra[p + 2] * 77) >> 8; }
    return out;
  }
  for (let y = 0; y < FP_H; y++) {
    const y0 = Math.floor((y * h) / FP_H), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / FP_H));
    for (let x = 0; x < FP_W; x++) {
      const x0 = Math.floor((x * w) / FP_W), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / FP_W));
      let sum = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const p = (yy * w + xx) * 4; sum += (bgra[p] * 29 + bgra[p + 1] * 150 + bgra[p + 2] * 77) >> 8; n++; }
      out[y * FP_W + x] = n ? Math.round(sum / n) : 0;
    }
  }
  return out;
}
function distance(a, b) { // 0 = identical, 1 = completely different
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d / (a.length * 255);
}

// Reads the whole deck. The driver does the picture and key work:
//   press(key)   presses an arrow key in the hidden window
//   settle()     waits until the page has finished drawing after that
//   capture()    returns { fp, thumb } for what is showing now
// Stops when the Right arrow stops changing anything (the last slide). Slides that look exactly alike count once.
async function walk(driver, opts = {}) {
  const maxSteps = opts.maxSteps || 300, enoughSame = opts.enoughSame || 3;
  const entries = opts.entries || []; // the caller can hand in the list, so what is known so far can be used while the walk goes on
  await driver.settle();
  let cur = await driver.capture();
  entries.push(cur);
  if (opts.onProgress) opts.onProgress(entries.length);
  let same = 0;
  for (let i = 0; i < maxSteps; i++) {
    if (opts.cancelled && opts.cancelled()) return entries;
    await driver.press('Right');
    await driver.settle();
    const next = await driver.capture();
    if (distance(next.fp, cur.fp) < SAME) { if (++same >= enoughSame) break; continue; }
    same = 0; entries.push(next); cur = next;
    if (opts.onProgress) opts.onProgress(entries.length);
  }
  return entries;
}

// Finds which slide a picture is. Returns the index, or -1 when it does not look like any slide (a transition, a different page).
// When several slides look alike it chooses the one nearest to where we were last.
function locate(entries, fp, last, accept = ACCEPT) {
  if (!entries.length) return -1;
  const d = entries.map((e) => distance(e.fp, fp));
  const best = Math.min(...d);
  if (best > accept) return -1;
  let pick = -1, gap = Infinity;
  d.forEach((v, i) => {
    if (v > best + TIE) return;
    const g = last >= 0 ? Math.abs(i - last) : i;
    if (g < gap) { gap = g; pick = i; }
  });
  if (last >= 0 && Math.abs(pick - last) > 1 && best > FAR_OK) return -1; // a surprising jump on a so-so match: probably a fade, so do not trust it
  return pick;
}

module.exports = { fingerprintFromBitmap, distance, walk, locate, FP_W, FP_H, SAME, ACCEPT, STRICT, FAR_OK, TIE };
