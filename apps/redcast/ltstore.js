// Imported lower-third pictures: copying them in, remembering them, and their text zones. Used by main.js.
const fs = require('fs');
const path = require('path');

const EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg']);
const MAX_MB = 40;
const ALIGN = ['left', 'center', 'right'], ROLES = ['a', 'b', 'x'];

// What the file really is, from its first bytes (a wrongly named file still works).
function sniff(buf) {
  const s = (a, b) => buf.slice(a, b).toString('latin1');
  if (s(0, 8) === '\x89PNG\r\n\x1a\n') return '.png';
  if (s(0, 3) === '\xff\xd8\xff') return '.jpg';
  if (s(0, 4) === 'GIF8') return '.gif';
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return '.webp';
  if (s(0, 2) === 'BM') return '.bmp';
  if (/<svg[\s>]/i.test(buf.toString('utf8'))) return '.svg';
  return null;
}

// An SVG with only a viewBox has no size of its own, so give it one (1920 wide) or it cannot be placed reliably.
function sizeSvg(text) {
  const tag = /<svg\b[^>]*>/i.exec(text);
  if (!tag) throw new Error('it is not a readable SVG');
  const attr = (n) => { const m = new RegExp('\\s' + n + '\\s*=\\s*["\']([^"\']*)["\']', 'i').exec(tag[0]); return m ? m[1] : ''; };
  const fixed = (v) => /^\s*[\d.]+\s*(px)?\s*$/i.test(v) && parseFloat(v) > 0;
  if (fixed(attr('width')) && fixed(attr('height'))) return text;
  const vb = attr('viewBox').trim().split(/[\s,]+/).map(Number);
  if (vb.length !== 4 || !(vb[2] > 0) || !(vb[3] > 0)) throw new Error('the SVG has no size (it needs a width and height, or a viewBox)');
  const clean = tag[0].replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/gi, '');
  const sized = clean.replace(/^<svg/i, '<svg width="1920" height="' + Math.max(1, Math.round(1920 * vb[3] / vb[2])) + '"');
  return text.slice(0, tag.index) + sized + text.slice(tag.index + tag[0].length);
}

function reason(e) {
  return ({ ENOENT: 'the file is no longer there', EACCES: 'Windows would not allow the file to be opened', EPERM: 'Windows would not allow the file to be opened',
    EBUSY: 'another program is using the file', ENOSPC: 'the disk is full', EISDIR: 'that is a folder' })[e.code] || e.message || String(e);
}

const num = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));
function cleanZones(zones) {
  if (!Array.isArray(zones)) throw new Error('bad text zones');
  return zones.slice(0, 12).map((z) => {
    const w = num(z.w, 0.01, 1), h = num(z.h, 0.01, 1);
    return { x: num(z.x, 0, 1 - w), y: num(z.y, 0, 1 - h), w, h, role: ROLES.includes(z.role) ? z.role : 'a', align: ALIGN.includes(z.align) ? z.align : 'center',
      color: /^#[0-9a-f]{6}$/i.test(z.color || '') ? z.color : '', text: String(z.text || '').slice(0, 300) };
  });
}

function createStore(dir) {
  const indexPath = path.join(dir, 'index.json');
  let warning = '';
  function read() {
    let raw;
    try { raw = fs.readFileSync(indexPath, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw new Error('The list of pictures could not be read: ' + reason(e)); }
    try { const a = JSON.parse(raw.replace(/^\uFEFF/, '')); if (Array.isArray(a)) return a; } catch (e) { /* handled below */ }
    const kept = 'index.broken-' + Date.now() + '.json';
    fs.renameSync(indexPath, path.join(dir, kept)); // never write over a damaged list
    warning = 'The list of imported pictures was damaged. It was kept as ' + kept + ' in the pictures folder. Import the pictures again.';
    return [];
  }
  function write(list) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = indexPath + '.tmp', data = JSON.stringify(list, null, 2);
    fs.writeFileSync(tmp, data);
    try { fs.renameSync(tmp, indexPath); } catch (e) { fs.writeFileSync(indexPath, data); fs.rmSync(tmp, { force: true }); } // a virus scanner can hold the old file for a moment
  }
  const fileOf = (e) => path.join(dir, path.basename(String(e.file)));
  function list() {
    return read().filter((e) => e && e.id && e.file && fs.existsSync(fileOf(e)))
      .map((e) => ({ id: e.id, name: e.name, w: e.w || 0, h: e.h || 0, file: path.basename(e.file), zones: Array.isArray(e.zones) ? e.zones : [] }));
  }
  function importFiles(paths) {
    const index = read(), added = [], failed = [];
    fs.mkdirSync(dir, { recursive: true });
    for (const src of paths) {
      const name = path.basename(src);
      try {
        if (!EXT.has(path.extname(src).toLowerCase())) throw new Error('this kind of file is not supported (use PNG, JPG, WebP, GIF, BMP or SVG)');
        const st = fs.statSync(src);
        if (!st.size) throw new Error('the file is empty');
        if (st.size > MAX_MB * 1024 * 1024) throw new Error('it is larger than ' + MAX_MB + ' MB');
        let buf = fs.readFileSync(src);
        const kind = sniff(buf);
        if (!kind) throw new Error('it is damaged or is not really a picture');
        if (kind === '.svg') buf = Buffer.from(sizeSvg(buf.toString('utf8')), 'utf8');
        const id = 'u-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        fs.writeFileSync(path.join(dir, id + kind), buf); // a copy: the original can be moved or deleted afterwards
        index.push({ id, name: path.basename(src, path.extname(src)), file: id + kind, w: 0, h: 0, zones: [], added: Date.now() });
        added.push(id);
      } catch (e) { failed.push({ name, reason: reason(e) }); }
    }
    if (added.length) {
      try { write(index); } catch (e) {
        index.filter((x) => added.includes(x.id)).forEach((x) => fs.rmSync(fileOf(x), { force: true }));
        throw new Error('The pictures could not be saved: ' + reason(e));
      }
    }
    return { added, failed };
  }
  function change(id, fn) {
    const index = read(), hit = index.find((x) => x.id === id);
    if (!hit) throw new Error('That picture is no longer in the library.');
    fn(hit); write(index);
  }
  return {
    list, importFiles, fileOf,
    takeWarning: () => { const w = warning; warning = ''; return w; },
    setSize: (id, w, h) => change(id, (e) => { e.w = Math.round(num(w, 1, 100000)); e.h = Math.round(num(h, 1, 100000)); }),
    setZones: (id, zones) => { const z = cleanZones(zones); change(id, (e) => { e.zones = z; }); },
    remove: (id) => {
      const index = read(), hit = index.find((x) => x.id === id);
      if (!hit) return;
      write(index.filter((x) => x.id !== id));
      fs.rmSync(fileOf(hit), { force: true });
    },
  };
}

module.exports = { createStore, EXT, sniff, sizeSvg, cleanZones };
