"""Checks the Videos & Photos shelf in a real browser (Chromium through Playwright): tiles that stay full size and show a coloured bar instead of
text tags, folders you can open, dragging a photo onto a folder (and onto Back), the New folder button, and the Keep a copy / Just for now question.
Run:  python3 tools/check-redcast-shelf.py     (needs playwright + chromium, and ffmpeg to make a few small test pictures)
The Electron side (the folder on disk) is replaced by a small stand-in kept in the page, so this tests the screen and its logic only;
the real folder code is tested by tools/check-media-folders.js."""
import json, os, re, shutil, subprocess, tempfile
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE = 'file://' + os.path.join(HERE, '..', 'apps', 'redcast', 'index.html')
INIT = re.search(r'INIT = """(.*?)"""', open(os.path.join(HERE, 'check-redcast-ui.py'), encoding='utf-8').read(), re.S).group(1)
if not shutil.which('ffmpeg'): raise SystemExit('ffmpeg is needed to make the test pictures')
failed = []
def check(ok, what):
    print(('OK    ' if ok else 'FAIL  ') + what)
    if not ok: failed.append(what)

tmp = tempfile.mkdtemp()
def make(name, args):
    p = os.path.join(tmp, name); subprocess.run(['ffmpeg', '-y', '-loglevel', 'error'] + args + [p], check=True); return p
png = make('pic.png', ['-f', 'lavfi', '-i', 'color=c=0x3366aa:size=640x360', '-frames:v', '1'])
vid = make('clip.webm', ['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25', '-t', '83', '-c:v', 'libvpx', '-b:v', '200k'])
usb_a = make('Flyer.png', ['-f', 'lavfi', '-i', 'color=c=0xaa6633:size=640x360', '-frames:v', '1'])
usb_b = make('Hymn board.png', ['-f', 'lavfi', '-i', 'color=c=0x33aa66:size=640x360', '-frames:v', '1'])
U = lambda p: 'file://' + p.replace(' ', '%20')

# The stand-in for the media folder on disk: a list of files and folders kept in the page, answering like main.js does
FS = """
(() => {
  const PIC = %s, VID = %s;
  const T = { files: [], folders: [], calls: [] };
  const mk = (rel, kind) => ({ rel, name: rel.split('/').pop().replace(/\\.[^.]+$/, ''), kind, url: kind === 'video' ? VID : PIC });
  ['Welcome.png', 'Goodbye.png', 'Lent.png', 'Potluck.png', 'Mothers Day.png', 'Take and eat.png', 'Church aerial.png', 'Three crosses.png', 'Easter Sunday.png', 'Logo.png', 'Sunday intro.webm']
    .forEach((n) => T.files.push(mk(n, n.endsWith('.webm') ? 'video' : 'image')));
  T.files.push(mk('Easter/Lilies.png', 'image')); T.folders.push({ rel: 'Easter', name: 'Easter', parent: '' }, { rel: 'Sunday school', name: 'Sunday school', parent: '' });
  const scan = () => ({ ok: true, dir: 'C:\\\\Users\\\\STREAM TOWER\\\\Documents\\\\RedCast Content', exists: !T.nodir, files: T.files.map((f) => Object.assign({}, f)), folders: T.folders.map((f) => Object.assign({}, f)) });
  window.__T = T;
  window.api.mediaGet = async () => scan();
  window.api.mediaScan = async () => scan();
  window.api.mediaMove = async (rel, to) => {
    T.calls.push(['move', rel, to]); const f = T.files.find((x) => x.rel === rel); if (!f) return { ok: false, error: 'That file is not there any more.' };
    f.rel = (to ? to + '/' : '') + rel.split('/').pop(); return { ok: true, rel: f.rel, scan: scan() };
  };
  window.api.mediaMkdir = async (parent, name) => {
    T.calls.push(['mkdir', parent, name]); const n = String(name).trim(); if (!n) return { ok: false, error: 'Type a name for the folder (letters and numbers work best).' };
    const rel = (parent ? parent + '/' : '') + n; if (T.folders.some((f) => f.rel.toLowerCase() === rel.toLowerCase())) return { ok: false, error: 'There is already something called "' + n + '" here.' };
    T.folders.push({ rel, name: n, parent }); return { ok: true, rel, name: n, scan: scan() };
  };
  window.api.mediaImport = async (list) => {
    T.calls.push(['import', list.map((x) => x.path)]); const copied = list.map((x) => { const nm = x.name; T.files.push(mk(nm, 'image')); return { name: nm, rel: nm }; });
    return { ok: true, copied, skipped: [], scan: scan() };
  };
  window.api.mediaDelete = async (rel) => {
    T.calls.push(['delete', rel]); const i = T.files.findIndex((x) => x.rel === rel); if (i < 0) return { ok: true, gone: true, scan: scan() };
    T.files.splice(i, 1); return { ok: true, scan: scan() };
  };
  window.api.pathForFile = (f) => 'D:\\\\USB\\\\' + f.name;
})();
""" % (json.dumps(U(png)), json.dumps(U(vid)))

JS_TILES = """() => [...document.querySelectorAll('#clipList > .clip')].map((t) => { const r = t.getBoundingClientRect(), n = t.querySelector('.cname'), cs = getComputedStyle(t);
  return { name: n ? n.textContent : '', folder: t.classList.contains('folder'), kind: t.dataset.kind || '', h: Math.round(r.height), w: Math.round(r.width), nameShown: !!n && n.getBoundingClientRect().height > 8 && n.getBoundingClientRect().bottom <= r.bottom + 1,
           bar: cs.borderTopColor, barW: parseFloat(cs.borderTopWidth), badge: !!t.querySelector('.ctype'), meta: !!t.querySelector('.cmeta'), draggable: t.draggable }; })"""
names = lambda pg: pg.evaluate("[...document.querySelectorAll('#clipList > .clip .cname')].map((n) => n.textContent)")
def open_shelf(b, w, h):
    ctx = b.new_context(viewport={'width': w, 'height': h}); ctx.add_init_script(INIT); ctx.add_init_script(FS)
    pg = ctx.new_page(); pg.goto(PAGE); pg.wait_for_timeout(1800)
    pg.evaluate('releaseThumbs()')  # the real app does this when start-up has finished
    pg.click('#dockTabs button[data-tab="Media"]'); pg.wait_for_timeout(2200)
    return ctx, pg

with sync_playwright() as p:
    b = p.chromium.launch(args=['--allow-file-access-from-files'])

    # ---------------- tiles at two window sizes
    for (w, h) in [(1366, 768), (1920, 1040)]:
        ctx, pg = open_shelf(b, w, h)
        tiles = pg.evaluate(JS_TILES)
        files = [t for t in tiles if not t['folder']]
        check(len(files) == 11, f'{w}x{h}: all 11 files of the main folder are on the shelf, not the one inside "Easter" ({len(files)})')
        check(min(t['h'] for t in files) >= 100, f'{w}x{h}: tiles keep their full size instead of being squeezed (smallest is {min(t["h"] for t in files)} px tall)')
        check(all(t['nameShown'] for t in tiles), f'{w}x{h}: every tile shows its name')
        check(not any(t['badge'] or t['meta'] for t in tiles), f'{w}x{h}: no text tags (VIDEO / PHOTO / Ready) on the tiles')
        v = next(t for t in files if t['kind'] == 'video'); i = next(t for t in files if t['kind'] == 'image')
        check(v['bar'] == 'rgb(200, 40, 45)' and i['bar'] == 'rgb(42, 111, 214)' and v['barW'] >= 4, f'{w}x{h}: video tiles have a red bar and photo tiles a blue one ({v["bar"]} / {i["bar"]}, {v["barW"]} px)')
        scroll = pg.evaluate("(() => { const l = document.getElementById('clipList'); return [l.scrollHeight, l.clientHeight]; })()")
        check(scroll[0] >= scroll[1], f'{w}x{h}: a long shelf scrolls ({scroll[0]} px of tiles in {scroll[1]} px)')
        if (w, h) == (1366, 768) and os.environ.get('SHELF_SHOT'): pg.screenshot(path=os.environ['SHELF_SHOT'])  # optional: SHELF_SHOT=file.png to keep a picture
        ctx.close()

    ctx, pg = open_shelf(b, 1366, 768)
    # ---------------- folders
    t = pg.evaluate(JS_TILES)
    check([x['name'] for x in t[:2]] == ['Easter', 'Sunday school'] and all(x['folder'] for x in t[:2]), 'the folders come first on the shelf: ' + ', '.join(x['name'] for x in t[:2]))
    check(not any(x['draggable'] for x in t if x['folder']) and all(x['draggable'] for x in t if not x['folder']), 'files can be dragged, folders cannot')
    check('11 photos and videos' in pg.inner_text('#mediaFolderNow') or '11 photos and videos here' in pg.inner_text('#mediaFolderNow'), 'the line under the shelf counts what is here: "' + pg.inner_text('#mediaFolderNow') + '"')
    pg.click('#clipList .clip.folder[data-folder="Easter"]'); pg.wait_for_timeout(300)
    n = names(pg)
    check(n == ['Back', 'Lilies'], 'opening "Easter" shows Back and the one file in it: ' + str(n))
    check('Easter' in pg.inner_text('#mediaFolderNow'), 'the line under the shelf says which folder this is: "' + pg.inner_text('#mediaFolderNow') + '"')
    pg.click('#clipList .clip.folder.up'); pg.wait_for_timeout(300)
    check(len(names(pg)) == 13, 'Back returns to the main folder (13 tiles: 2 folders + 11 files)')
    pg.click('#clipList .clip.folder[data-folder="Sunday school"]'); pg.wait_for_timeout(300)
    check('empty' in pg.inner_text('#clipList').lower(), 'an empty folder says so')
    pg.click('#clipList .clip.folder.up'); pg.wait_for_timeout(300)

    # ---------------- drag a photo onto a folder, and back out with Back
    pg.drag_and_drop('#clipList .clip:has(.cname:text-is("Welcome"))', '#clipList .clip.folder[data-folder="Sunday school"]'); pg.wait_for_timeout(500)
    check(['move', 'Welcome.png', 'Sunday school'] in pg.evaluate('__T.calls'), 'dragging "Welcome" onto "Sunday school" asks to move it there')
    check('Welcome' not in names(pg), 'it is gone from the main folder')
    pg.click('#clipList .clip.folder[data-folder="Sunday school"]'); pg.wait_for_timeout(300)
    check(names(pg) == ['Back', 'Welcome'], 'and it is inside the folder: ' + str(names(pg)))
    pg.drag_and_drop('#clipList .clip:has(.cname:text-is("Welcome"))', '#clipList .clip.folder.up'); pg.wait_for_timeout(500)
    check(['move', 'Sunday school/Welcome.png', ''] in pg.evaluate('__T.calls') and 'Welcome' not in names(pg), 'dragging it onto Back moves it out to the main folder again')
    pg.click('#clipList .clip.folder.up'); pg.wait_for_timeout(300)
    check('Welcome' in names(pg), 'it is back in the main folder')
    # a file that is playing or on the Output is not moved
    pg.evaluate("(() => { const c = clips.find((k) => k.name === 'Lent'); pb.clip = c.id; })()")
    pg.drag_and_drop('#clipList .clip:has(.cname:text-is("Lent"))', '#clipList .clip.folder[data-folder="Easter"]'); pg.wait_for_timeout(400)
    check(not any(c[1] == 'Lent.png' for c in pg.evaluate('__T.calls')) and 'in use' in pg.inner_text('#modal').lower(), 'a photo that is in use is not moved, and it says why')
    pg.click('#mBtns button'); pg.evaluate("pb.clip = null")

    # ---------------- New folder
    pg.click('#btnFolderNew'); pg.wait_for_timeout(250)
    check(pg.is_visible('#newFolderName'), 'New folder asks for a name')
    pg.fill('#newFolderName', 'Christmas'); pg.keyboard.press('Enter'); pg.wait_for_timeout(500)
    check('Christmas' in names(pg) and ['mkdir', '', 'Christmas'] in pg.evaluate('__T.calls'), 'pressing Enter makes the folder and it appears on the shelf')
    pg.click('#btnFolderNew'); pg.fill('#newFolderName', 'easter'); pg.click('#mBtns button.primary'); pg.wait_for_timeout(400)
    check('already' in pg.inner_text('#modal').lower(), 'a name that is taken says so: "' + pg.inner_text('#mBody').strip()[:70] + '"')
    pg.click('#mBtns button')
    pg.click('#clipList .clip.folder[data-folder="Easter"]'); pg.click('#btnFolderNew'); pg.wait_for_timeout(200)
    check('Easter' in pg.inner_text('#mBody'), 'inside a folder, New folder says it is made in that folder')
    pg.click('#mBtns button:text-is("Cancel")'); pg.click('#clipList .clip.folder.up'); pg.wait_for_timeout(200)

    # ---------------- Add files: keep a copy or just for now
    def add(files):
        pg.set_input_files('#clipFile', files); pg.wait_for_timeout(350)
    before = len(names(pg))
    add([usb_a])
    check('keep' in pg.inner_text('#mTitle').lower() and 'Keep a copy' in pg.inner_text('#mBtns') and 'Just for now' in pg.inner_text('#mBtns'), 'adding a file asks: Keep a copy / Just for now: "' + pg.inner_text('#mTitle') + '"')
    pg.click('#mBtns button:text-is("Cancel")'); pg.wait_for_timeout(300)
    check(len(names(pg)) == before and not any(c[0] == 'import' for c in pg.evaluate('__T.calls')), 'Cancel adds nothing')
    add([usb_a, usb_b]); pg.click('#mBtns button:text-is("Just for now")'); pg.wait_for_timeout(900)
    check(not any(c[0] == 'import' for c in pg.evaluate('__T.calls')), 'Just for now copies nothing to the folder')
    check(pg.evaluate("preview.items.filter((i) => i.type === 'photo').length") == 0, 'a photo added with Add files is only selected: it does not jump onto Preview by itself')
    tt = pg.evaluate(JS_TILES)
    temp = [x for x in tt if x['name'] in ('Flyer', 'Hymn board')]
    check(len(temp) == 2, 'but the files are on the shelf for this session: ' + str([x['name'] for x in temp]))
    check(pg.evaluate("clips.filter((c) => !c.fromFolder).length") == 2 and pg.evaluate("[...document.querySelectorAll('#clipList .clip:not(.folder)')].every((t) => t.querySelector('i'))"), 'every file tile has an x (just-for-now files and saved copies alike)')
    # a saved copy: the x asks twice, then the file is deleted from the media folder; a just-for-now file is only taken off the shelf
    x = pg.locator('#clipList .clip:has(.cname:text-is("Logo")) i'); x.click(); pg.wait_for_timeout(200)
    check('Logo' in names(pg) and not any(c[0] == 'delete' for c in pg.evaluate('__T.calls')) and 'Delete?' in x.inner_text(), 'the x on a saved file first asks (Delete?) and deletes nothing yet')
    x.click(); pg.wait_for_timeout(500)
    check(['delete', 'Logo.png'] in pg.evaluate('__T.calls') and 'Logo' not in names(pg), 'pressing it again deletes that file from the media folder and from the shelf')
    pg.locator('#clipList .clip:has(.cname:text-is("Flyer")) i').click(); pg.wait_for_timeout(300)
    check('Flyer' not in names(pg) and not any(c[0] == 'delete' and 'Flyer' in c[1] for c in pg.evaluate('__T.calls')), 'a just-for-now file goes off the shelf at once and no file is touched')
    # dragging files in from Windows asks the same question as the Add files button
    pg.evaluate("""() => { const dt = new DataTransfer(); dt.items.add(new File(['x'], 'Dropped.png', { type: 'image/png' }));
      const z = document.getElementById('clipList').closest('.bcol');
      z.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
      z.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      z.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); }"""); pg.wait_for_timeout(400)
    check('Keep a copy' in pg.inner_text('#mBtns') and 'Just for now' in pg.inner_text('#mBtns'), 'dropping a file on the Videos and photos box asks Keep a copy / Just for now, like the Add files button')
    pg.click('#mBtns button:text-is("Cancel")'); pg.wait_for_timeout(200)
    # remove those two, then keep
    pg.evaluate("clips.filter((c) => !c.fromFolder).map((c) => c.id).forEach((id) => { dropClip(id); }); renderClips();")
    add([usb_a]); pg.click('#mBtns button:text-is("Keep a copy")'); pg.wait_for_timeout(1500)
    imp = [c for c in pg.evaluate('__T.calls') if c[0] == 'import']
    check(len(imp) == 1 and imp[0][1] == ['D:\\USB\\Flyer.png'], 'Keep a copy sends the file\'s real location to be copied: ' + str(imp))
    check('Flyer' in names(pg) and pg.evaluate("clips.some((c) => c.name === 'Flyer' && c.fromFolder)"), 'and it is on the shelf as a normal media file (no x, kept)')
    check(pg.evaluate("selClipId === (clips.find((c) => c.name === 'Flyer') || {}).id"), 'and it is picked, like a file added the old way')
    # kept from inside a folder: lands in the main folder and the shelf goes there
    pg.click('#clipList .clip.folder[data-folder="Easter"]'); pg.wait_for_timeout(200)
    add([usb_b]); pg.click('#mBtns button:text-is("Keep a copy")'); pg.wait_for_timeout(1500)
    check('Hymn board' in names(pg) and 'Back' not in names(pg), 'adding while inside a folder keeps it in the main folder and shows the main folder')

    # ---------------- no media folder chosen: no question, just for now (as before)
    check(pg.is_visible('#btnFolderNew'), 'New folder shows while a media folder is chosen')
    pg.evaluate("__T.nodir = true"); pg.evaluate("(async () => syncFolder(await window.api.mediaScan()))()"); pg.wait_for_timeout(300)
    check(not pg.is_visible('#btnFolderNew') and pg.is_visible('#btnClipAdd'), 'New folder is hidden until a media folder is chosen (Add files stays)')
    add([usb_a]); pg.wait_for_timeout(400)
    check(pg.evaluate("document.getElementById('modal').hidden"), 'with no media folder there is no question: the file is simply added for now')
    ctx.close()

    # ---------------- photos: one click selects, a double-click puts it on Preview, and more than one can be up
    ctx, pg = open_shelf(b, 1366, 768)
    photos = lambda: pg.evaluate("preview.items.filter((i) => i.type === 'photo').map((i) => ({ id: i.id, clip: (clips.find((c) => c.id === i.clipId) || {}).name, x: i.x, y: i.y, w: i.w, i: preview.items.indexOf(i) }))")
    tile = lambda n: pg.locator('#clipList .clip:has(.cname:text-is("%s"))' % n)
    tile('Goodbye').click(); pg.wait_for_timeout(300)
    check(photos() == [] and not pg.evaluate("document.getElementById('playPhoto').hidden") and 'Add to Preview' in pg.inner_text('#playPhoto'), 'one click on a photo only selects it: nothing goes on Preview, the Photo panel with Add to Preview shows')
    for k in ('ArrowRight', 'ArrowRight', 'ArrowLeft'): pg.keyboard.press(k); pg.wait_for_timeout(120)
    check(photos() == [], 'stepping through the shelf with the arrow keys does not put photos on Preview either')
    check('double-click' in pg.inner_text('#playPhoto').lower() and 'more than one' in pg.inner_text('#playPhoto').lower(), 'the panel says to double-click, and that there can be more than one')
    tile('Goodbye').dblclick(); pg.wait_for_timeout(400)
    p1 = photos()
    check(len(p1) == 1 and p1[0]['clip'] == 'Goodbye', 'a double-click puts the photo on Preview')
    tile('Lent').dblclick(); pg.wait_for_timeout(400)
    p2 = photos()
    check(len(p2) == 2 and [x['clip'] for x in p2] == ['Goodbye', 'Lent'], 'a second double-click adds another: both are up (%s)' % [x['clip'] for x in p2])
    check(p2[1]['i'] > p2[0]['i'] and p2[1]['i'] > 0 and (p2[1]['x'] != p2[0]['x'] or p2[1]['y'] != p2[0]['y']), 'the new one sits on top and a little to the side, so the first can still be seen and grabbed')
    check(pg.evaluate("preview.items[0].type") == 'camera', 'the camera is still the base picture under them')
    tile('Goodbye').dblclick(); pg.wait_for_timeout(300)
    check(len(photos()) == 2 and pg.evaluate("preview.sel") == p2[0]['id'], 'double-clicking one that is already up does not add it twice: it selects it so it can be moved')
    tile('Potluck').click(); pg.click('#pAdd'); pg.wait_for_timeout(300)
    check(len(photos()) == 3, 'the Add to Preview button adds the selected photo as well')
    pg.evaluate("goLive()"); pg.wait_for_timeout(300)
    live_photos = pg.evaluate("live.items.filter((i) => i.type === 'photo').length")
    check(live_photos == 3 and photos() == [], 'SEND puts all of them on the Output together, and Preview is clear again (%d on the Output)' % live_photos)
    # the phone's "play this photo": it sends just that one, even if others are waiting on Preview
    tile('Church aerial').dblclick(); pg.wait_for_timeout(300)
    cid = pg.evaluate("clips.find((c) => c.name === 'Logo').id")
    pg.evaluate("(id) => window.__h['remote:call']({ id: 1, op: 'play', args: { id } })", cid); pg.wait_for_timeout(700)
    lp = pg.evaluate("live.items.filter((i) => i.type === 'photo').map((i) => (clips.find((c) => c.id === i.clipId) || {}).name)")
    check(lp == ['Logo'] and photos() == [], 'the phone remote\'s "play" on a photo puts just that photo on the Output (%s), not the ones waiting on Preview' % lp)
    ctx.close()

    # ---------------- the External page list uses the same tiles
    ctx, pg = open_shelf(b, 1366, 768)
    pg.click('#viewTabs button[data-view="TV"]'); pg.wait_for_timeout(500)
    pg.evaluate("document.querySelector('.tvshelf').style.display = 'flex'")  # it only shows once an external screen exists
    ext = pg.evaluate("[...document.querySelectorAll('#tvClipList > .clip')].map((t) => ({ f: t.classList.contains('folder'), n: t.querySelector('.cname').textContent, h: Math.round(t.getBoundingClientRect().height), drag: t.draggable }))")
    check(len(ext) == 13 and ext[0]['f'] and min(e['h'] for e in ext) >= 80 and not any(e['drag'] for e in ext), 'the External page list shows the same folders and files at full size, with no dragging (%d tiles)' % len(ext))
    pg.click('#tvClipList .clip.folder[data-folder="Easter"]'); pg.wait_for_timeout(300)
    check(pg.evaluate("[...document.querySelectorAll('#tvClipList .cname')].map((n) => n.textContent)") == ['Back', 'Lilies'], 'and a folder opens there too')
    ctx.close()
    b.close()

shutil.rmtree(tmp, ignore_errors=True)
print('\nALL PASSED' if not failed else '\nFAILED: %d' % len(failed))
raise SystemExit(1 if failed else 0)
