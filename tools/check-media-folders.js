// Checks apps/redcast/mediafolders.js on its own, in a throw-away folder: listing, new folders, moving a file into a folder,
// copying new files in, and that nothing can reach outside the media folder.   Run:  node tools/check-media-folders.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const m = require('../apps/redcast/mediafolders.js');

let failed = 0;
const check = (ok, what) => { console.log((ok ? 'OK    ' : 'FAIL  ') + what); if (!ok) failed++; };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-media-'));
  const root = path.join(tmp, 'RedCast Content'), outside = path.join(tmp, 'outside'), usb = path.join(tmp, 'usb');
  [root, outside, usb].forEach((d) => fs.mkdirSync(d));
  const w = (p, t = 'x') => fs.writeFileSync(p, t);
  w(path.join(root, 'Welcome.png')); w(path.join(root, 'Intro.mp4')); w(path.join(root, 'notes.txt')); w(path.join(root, '.hidden.png'));
  fs.mkdirSync(path.join(root, 'Easter')); w(path.join(root, 'Easter', 'Lilies.jpg'));
  w(path.join(outside, 'secret.png')); w(path.join(usb, 'Flyer.png')); w(path.join(usb, 'Flyer.txt')); w(path.join(usb, 'Welcome.png'), 'from the stick');

  // ---- listing
  let s = m.scan(root);
  check(eq(s.files.map((f) => f.rel).sort(), ['Easter/Lilies.jpg', 'Intro.mp4', 'Welcome.png']), 'scan lists photos and videos at every level, not other files or hidden ones: ' + s.files.map((f) => f.rel).join(', '));
  check(eq(s.folders, [{ rel: 'Easter', name: 'Easter', parent: '' }]), 'scan lists the folders');
  check(s.files.find((f) => f.rel === 'Intro.mp4').kind === 'video' && s.files.find((f) => f.rel === 'Welcome.png').kind === 'image', 'photo or video is told apart');

  // ---- new folders
  check(eq(m.makeFolder(root, '', 'Sunday school'), { ok: true, rel: 'Sunday school', name: 'Sunday school' }) && fs.statSync(path.join(root, 'Sunday school')).isDirectory(), 'a new folder is made');
  check(m.makeFolder(root, '', 'sunday school').ok === false, 'the same name again is refused (Windows does not tell the cases apart)');
  check(m.makeFolder(root, '', 'Easter').error.includes('already'), 'a name that is taken says so');
  check(m.makeFolder(root, '', '   ').ok === false && m.makeFolder(root, '', '..').ok === false && m.makeFolder(root, '', 'CON').ok === false, 'empty, "..", and Windows reserved names are refused');
  const bad = m.makeFolder(root, '', 'A/B:C*?');
  check(bad.ok && bad.name === 'A B C' && fs.existsSync(path.join(root, 'A B C')), 'slashes and other characters Windows cannot have are cleaned out: "' + bad.name + '"');
  check(m.makeFolder(root, '../outside', 'x').ok === false && !fs.existsSync(path.join(outside, 'x')), 'a folder cannot be made outside the media folder');
  check(m.makeFolder(root, 'Easter', 'Kids').ok && m.makeFolder(root, 'Easter/Kids', 'Deep').ok && !m.makeFolder(root, 'Easter/Kids/Deep', 'Too deep').ok, 'folders can go three levels deep, not four');
  check(m.makeFolder(root, 'Nope', 'x').ok === false, 'a folder in a folder that is not there is refused');

  // ---- moving
  let r = m.moveFile(root, 'Welcome.png', 'Sunday school');
  check(r.ok && r.rel === 'Sunday school/Welcome.png' && fs.existsSync(path.join(root, 'Sunday school', 'Welcome.png')) && !fs.existsSync(path.join(root, 'Welcome.png')), 'a file moves into a folder');
  r = m.moveFile(root, 'Sunday school/Welcome.png', '');
  check(r.ok && r.rel === 'Welcome.png' && fs.existsSync(path.join(root, 'Welcome.png')), 'and back out to the main folder');
  w(path.join(root, 'Sunday school', 'Welcome.png'), 'another');
  r = m.moveFile(root, 'Welcome.png', 'Sunday school');
  check(r.ok && r.rel === 'Sunday school/Welcome (2).png' && fs.readFileSync(path.join(root, 'Sunday school', 'Welcome.png'), 'utf8') === 'another', 'a name that is taken never overwrites: it becomes "Welcome (2).png"');
  check(m.moveFile(root, 'Intro.mp4', '').same === true, 'moving a file to the folder it is already in does nothing');
  check(m.moveFile(root, '../outside/secret.png', '').ok === false && fs.existsSync(path.join(outside, 'secret.png')), 'a file outside the media folder cannot be moved in');
  check(m.moveFile(root, 'Intro.mp4', '../outside').ok === false && fs.existsSync(path.join(root, 'Intro.mp4')), 'a file cannot be moved out of the media folder');
  check(m.moveFile(root, 'notes.txt', 'Easter').ok === false && fs.existsSync(path.join(root, 'notes.txt')), 'only photos and videos can be moved');
  check(m.moveFile(root, 'Easter', 'Sunday school').ok === false && fs.existsSync(path.join(root, 'Easter')), 'a folder cannot be moved this way');
  check(m.moveFile(root, 'Gone.png', '').ok === false && m.moveFile(root, 'Intro.mp4', 'Gone').ok === false, 'a missing file or folder is refused');

  // ---- importing (copy in)
  let c = await m.importCopy(root, [{ path: path.join(usb, 'Flyer.png') }, { path: path.join(usb, 'Flyer.txt') }, { path: path.join(usb, 'Welcome.png') }, { path: 'relative/thing.png' }, { path: path.join(usb, 'missing.png') }, {}], '');
  check(eq(c.copied.map((f) => f.rel).sort(), ['Flyer.png', 'Welcome.png']) || eq(c.copied.map((f) => f.rel).sort(), ['Flyer.png', 'Welcome (2).png']), 'new photos are copied in: ' + c.copied.map((f) => f.rel).join(', '));
  check(c.skipped.length === 4, 'a text file, a relative path, a missing file and an empty entry are skipped (' + c.skipped.length + ')');
  check(fs.existsSync(path.join(usb, 'Flyer.png')) && fs.existsSync(path.join(usb, 'Welcome.png')), 'the originals are left where they were');
  check(fs.readFileSync(path.join(root, c.copied.find((f) => f.name.startsWith('Welcome')).rel), 'utf8') === 'from the stick', 'and the copy has the same content, under a free name');
  c = await m.importCopy(root, [{ path: path.join(usb, 'Flyer.png') }], '../outside');
  check(c.ok === false && !fs.existsSync(path.join(outside, 'Flyer.png')), 'files cannot be copied to a place outside the media folder');
  c = await m.importCopy(path.join(tmp, 'nodrive'), [{ path: path.join(usb, 'Flyer.png') }], '');
  check(c.ok === false && /drive/.test(c.error), 'a media folder that is not there (drive unplugged) says so');

  // ---- helpers
  check(m.cleanName('  Easter 2026.  ') === 'Easter 2026' && m.cleanName('a'.repeat(200)).length === 80, 'cleanName trims dots and spaces and keeps names short');
  check(m.inside(root, 'Easter/Kids') !== null && m.inside(root, '../x') === null && m.inside(root, 'a/../../x') === null && m.inside(root, '') === path.resolve(root), 'inside() allows the folder and what is in it, nothing else');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `\nFAILED: ${failed}` : '\nALL PASSED');
  process.exit(failed ? 1 : 0);
})();
