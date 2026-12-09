'use strict';
// The media folder on disk: listing it, making folders in it, moving a file into one of its folders, and copying new files into it.
// Everything is kept INSIDE the media folder: a path that leads anywhere else is refused. Main process only (main.js uses it).
const fs = require('fs');
const path = require('path');

const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mov', '.webm', '.ogv', '.mkv']);
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.avif']);
const MAX_FILES = 2000;
const MAX_DEPTH = 3; // folders inside folders: how many levels are looked into

const kindOf = (name) => { const e = path.extname(String(name)).toLowerCase(); return VIDEO_EXT.has(e) ? 'video' : IMAGE_EXT.has(e) ? 'image' : null; };
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const relOf = (root, full) => path.relative(root, full).split(path.sep).join('/');

// A name somebody typed for a folder, made safe for Windows. '' if nothing usable is left.
function cleanName(s) {
  let n = String(s == null ? '' : s).replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  if (!n || n === '.' || n === '..' || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(n)) return '';
  return n.slice(0, 80);
}

// A path (given as "Sunday school/Easter") that really is inside the media folder, or null.
function inside(root, rel) {
  const base = path.resolve(root);
  const full = path.resolve(base, ...String(rel || '').split('/').filter(Boolean));
  return full === base || full.startsWith(base + path.sep) ? full : null;
}

// A file name that is not taken yet in that folder: "Welcome.png", then "Welcome (2).png", ...
function uniqueName(dir, name) {
  if (!fs.existsSync(path.join(dir, name))) return name;
  const ext = path.extname(name), base = path.basename(name, ext);
  for (let i = 2; i < 1000; i++) { const n = `${base} (${i})${ext}`; if (!fs.existsSync(path.join(dir, n))) return n; }
  return `${base} (${Date.now()})${ext}`;
}

// Everything on the shelf: the photos and videos (all levels) and the folders. No url here, main.js adds it.
function scan(root) {
  const files = [], folders = [];
  const walk = (dir, rel, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    entries.sort((a, b) => natural(a.name, b.name));
    for (const en of entries) {
      if (files.length >= MAX_FILES) return;
      if (en.name.startsWith('.')) continue;
      const r = rel ? rel + '/' + en.name : en.name;
      if (en.isDirectory()) {
        if (depth < MAX_DEPTH) { folders.push({ rel: r, name: en.name, parent: rel }); walk(path.join(dir, en.name), r, depth + 1); }
        continue;
      }
      const kind = kindOf(en.name);
      if (kind) files.push({ rel: r, name: path.basename(en.name, path.extname(en.name)), kind });
    }
  };
  walk(root, '', 0);
  return { files, folders };
}

// A new folder inside parentRel ('' = the media folder itself).
function makeFolder(root, parentRel, name) {
  const parent = inside(root, parentRel);
  if (!parent || !fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) return { ok: false, error: 'That folder is not there any more.' };
  const clean = cleanName(name);
  if (!clean) return { ok: false, error: 'Type a name for the folder (letters and numbers work best).' };
  const rel = relOf(path.resolve(root), path.join(parent, clean));
  if (rel.split('/').length > MAX_DEPTH) return { ok: false, error: 'Folders can go three levels deep, no more.' };
  const full = path.join(parent, clean);
  let names = [];
  try { names = fs.readdirSync(parent); } catch (e) { /* the next step reports it */ }
  if (fs.existsSync(full) || names.some((n) => n.toLowerCase() === clean.toLowerCase())) return { ok: false, error: 'There is already something called "' + clean + '" here.' }; // upper and lower case count as the same name, as on Windows
  try { fs.mkdirSync(full); } catch (e) { return { ok: false, error: 'Could not make the folder: ' + e.message }; }
  return { ok: true, rel, name: clean };
}

// A photo or video moves into another folder of the media folder (toRel '' = the media folder itself).
function moveFile(root, rel, toRel) {
  const src = inside(root, rel), dir = inside(root, toRel);
  if (!src || !dir || src === path.resolve(root)) return { ok: false, error: 'Not allowed.' };
  if (!kindOf(src) || !fs.existsSync(src) || !fs.statSync(src).isFile()) return { ok: false, error: 'That file is not there any more.' };
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { ok: false, error: 'That folder is not there any more.' };
  if (path.dirname(src) === dir) return { ok: true, rel: relOf(path.resolve(root), src), same: true };
  const name = uniqueName(dir, path.basename(src));
  const target = path.join(dir, name);
  try { fs.renameSync(src, target); } catch (e) {
    if (e.code !== 'EXDEV') return { ok: false, error: 'Could not move it: ' + e.message };
    try { fs.copyFileSync(src, target); fs.unlinkSync(src); } catch (e2) { return { ok: false, error: 'Could not move it: ' + e2.message }; }
  }
  return { ok: true, rel: relOf(path.resolve(root), target) };
}

// Copies of photos and videos from anywhere (a USB stick, Downloads) into the media folder. The originals are left alone.
async function importCopy(root, list, toRel) {
  const dir = inside(root, toRel || '');
  const out = { ok: true, copied: [], skipped: [] };
  if (!dir || !fs.existsSync(dir)) return { ok: false, error: 'The media folder is not there. Is the drive connected?', copied: [], skipped: [] };
  for (const f of Array.isArray(list) ? list : []) {
    const src = f && typeof f.path === 'string' ? f.path : '';
    const label = src ? path.basename(src) : '?';
    try {
      if (!src || !path.isAbsolute(src) || !kindOf(src) || !fs.existsSync(src) || !fs.statSync(src).isFile()) { out.skipped.push({ name: label, reason: 'not a photo or video' }); continue; }
      const name = uniqueName(dir, path.basename(src));
      await fs.promises.copyFile(src, path.join(dir, name), fs.constants.COPYFILE_EXCL);
      out.copied.push({ name, rel: relOf(path.resolve(root), path.join(dir, name)) });
    } catch (e) { out.skipped.push({ name: label, reason: e.message }); }
  }
  return out;
}

module.exports = { VIDEO_EXT, IMAGE_EXT, kindOf, cleanName, inside, uniqueName, scan, makeFolder, moveFile, importCopy };
