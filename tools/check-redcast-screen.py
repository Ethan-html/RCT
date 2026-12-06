"""Checks Redcast's real screen in a real browser (Chromium through Playwright), with no Electron and no camera.
Run:  python3 tools/check-redcast-screen.py        (needs:  pip install playwright   and   playwright install chromium)
 1. Changing several look / animation settings in a row must keep every change and save it (this once lost most of them).
 2. The right-click "Refresh camera" menu must be tall enough for its text.
 3. The Web page tab must not cut anything off, at laptop and large sizes, with and without the slideshow box.
 5. Changing the corner while the page is on the Output slides and scales it there (a glide), and carries on smoothly if you change your mind.
 6. The Next slide picture shows in the slideshow box (reading / next picture / last slide / no picture) without cutting anything off.
 7. The countdown card reads MM:SS and is a compact box.  8. Saved websites are listed and come back after a restart.
 9. Tech error needs press + release, then a 2 second hold (a program click, as from the remote page, still goes straight through).
 10. Show it / Take it off swap sizes together.
 4. The corner picker: 8 corner pictures (snapped to the edge / with a margin) plus Full screen, each one selects and is remembered, and
    the snapped ones really touch the screen edge while the others keep a margin.
The Electron bridge (window.api) is replaced by a stand-in that answers every call with an empty "ok", so this tests the screen only."""
import os, sys
from playwright.sync_api import sync_playwright

PAGE = 'file://' + os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'apps', 'redcast', 'index.html')
INIT = """
(() => {
  const ret = { ok: true, items: [], translations: [], list: [], devices: [], files: [], screens: [], displays: [], pieces: [] };
  window.__h = {}; window.api = new Proxy({ on(ev, fn) { window.__h[ev] = fn; }, off() {}, onBootProgress() {} }, { get: (t, k) => (k in t ? t[k] : (k === 'then' ? undefined : () => Promise.resolve(Object.assign({}, ret)))) });
})();
"""
failed = []
def check(ok, what):
    print(('OK    ' if ok else 'FAIL  ') + what)
    if not ok: failed.append(what)

with sync_playwright() as p:
    b = p.chromium.launch()
    def new(w=1500, h=980, extra=''):
        pg = b.new_page(viewport={'width': w, 'height': h}); pg.add_init_script(INIT + extra); pg.goto(PAGE); pg.wait_for_timeout(2000); return pg
    # 1. settings keep every change
    pg = new()
    pg.evaluate("buildLookControls('verse')")
    r = pg.evaluate("""() => {
      const root = rootFor('verse'), fire = (e, t) => e.dispatchEvent(new Event(t, { bubbles: true }));
      const sel = [...root.querySelectorAll('select')].find((x) => [...x.options].some((o) => o.value === 'wipe'));
      const spd = [...root.querySelectorAll('input[type=range]')].find((x) => x.max === '1500');
      sel.value = 'wipe'; fire(sel, 'change'); spd.value = 1100; fire(spd, 'input'); sel.value = 'zoom'; fire(sel, 'change'); spd.value = 300; fire(spd, 'input');
      return { anim: looks.verse.anim, ms: looks.verse.animMs, saved: JSON.parse(localStorage.getItem('look.verse') || '{}') };
    }""")
    check(r['anim'] == 'zoom' and r['ms'] == 300 and r['saved'].get('anim') == 'zoom' and r['saved'].get('animMs') == 300, 'four settings changes in a row all stick and are saved')
    # 2. right-click menu
    box = pg.locator('#liveCanvas').bounding_box()
    pg.mouse.click(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2, button='right'); pg.wait_for_timeout(200)
    m = pg.locator('.ctxmenu'); ok = m.count() > 0
    if ok:
        mb, bb = m.bounding_box(), m.locator('button').bounding_box()
        ok = bb['y'] + bb['height'] <= mb['y'] + mb['height'] + 0.5 and m.locator('button').evaluate('e => e.scrollHeight <= e.clientHeight + 1')
    check(ok, 'right-click Refresh camera menu shows all its text inside the box')
    pg.close()
    # 3. Web page tab
    for (w, h) in [(1366, 768), (1920, 1080)]:
        pg = new(w, h); pg.locator('#dockTabs button', has_text='Web').first.click(); pg.wait_for_timeout(300)
        for slide in (False, True):
            if slide: pg.evaluate("document.getElementById('webSlideBox').hidden = false"); pg.wait_for_timeout(150)
            clipped = pg.evaluate("[...document.querySelectorAll('#paneWeb .cplay')].filter((e) => e.offsetParent && e.scrollHeight > e.clientHeight + 1).length")
            check(clipped == 0, f'Web page tab at {w}x{h}{" with the slideshow box" if slide else ""}: nothing cut off')
        pg.close()
    # 4. corner picker
    pg = new(); pg.locator('#dockTabs button', has_text='Web').first.click(); pg.wait_for_timeout(300)
    check(pg.locator('#webPlaceGrid button[data-p]').count() == 9, 'corner picker has 8 corner pictures and Full screen')
    bad = []
    for pl in ['tl', 'tr', 'bl', 'br', 'tle', 'tre', 'ble', 'bre', 'full']:
        pg.locator(f'#webPlaceGrid button[data-p="{pl}"]').click(); pg.wait_for_timeout(60)
        st = pg.evaluate("({ place: web.place, on: [...document.querySelectorAll('#webPlaceGrid .on')].map((b) => b.dataset.p), saved: localStorage.getItem('webPlace') })")
        if st['place'] != pl or st['on'] != [pl] or st['saved'] != '"' + pl + '"': bad.append(pl)
    check(not bad, 'each corner choice selects, highlights only itself, and is remembered' + (f' (failed: {bad})' if bad else ''))
    geo = pg.evaluate("Object.fromEntries(['tl','tr','bl','br','tle','tre','ble','bre'].map((p) => [p, webCornerRect(p, 1920, 1080)]))")
    edge_ok = all(geo[p]['x'] == (0 if p[1] == 'l' else 1920 - geo[p]['w']) and geo[p]['y'] == (0 if p[0] == 't' else 1080 - geo[p]['h']) for p in ['tle', 'tre', 'ble', 'bre'])
    margin_ok = all(geo[p]['x'] > 0 and geo[p]['y'] > 0 and geo[p]['x'] + geo[p]['w'] < 1920 and geo[p]['y'] + geo[p]['h'] < 1080 for p in ['tl', 'tr', 'bl', 'br'])
    check(edge_ok and margin_ok, 'snapped corners touch the screen edges; the others keep a margin')
    pg.close()
    # 5. the glide between placements (the clock is replaced so the steps can be checked exactly)
    pg = new()
    pg.evaluate("""() => { window.__c = 10000; performance.now = () => window.__c; web.place = 'tl'; setLiveBase('web', { place: 'tl' }, false, true);
      window.__r = () => { const s = webStateNow(liveBaseItem()); return [s.fx, s.fy, s.fw, s.fh]; }; }""")
    pg.evaluate("setWebPlaceLive('bre')")
    start = pg.evaluate("__r()"); pg.evaluate("__c = 10000 + 210"); mid = pg.evaluate("__r()"); pg.evaluate("__c = 10000 + 420"); end = pg.evaluate("__r()")
    check(abs(start[0] - 0.025) < 1e-6 and abs(end[0] - 0.62) < 1e-6 and start[0] < mid[0] < end[0] and abs(mid[0] - 0.3225) < 0.01, 'moving to another corner glides: starts where it was, passes the middle, ends in the new corner')
    pg.evaluate("__c = 20000; setWebPlaceLive('full'); delete liveBaseItem().placeAnim; setWebPlaceLive('br'); __c = 20000 + 210")
    sz = pg.evaluate("__r()")
    check(0.38 < sz[2] < 1 and 0.38 < sz[3] < 1, 'from full screen it scales down into the corner')
    pg.evaluate("__c = 30000; setWebPlaceLive('tl'); __c = 30000 + 150"); b4 = pg.evaluate("__r()"); pg.evaluate("setWebPlaceLive('tre')"); af = pg.evaluate("__r()")
    check(all(abs(x - y) < 1e-9 for x, y in zip(b4, af)), 'changing your mind half way carries on from where it is, with no jump')
    pg.close()
    # 6. next slide preview
    for (w, h) in [(1366, 768), (1920, 1080)]:
        pg = new(w, h); pg.locator('#dockTabs button', has_text='Web').first.click(); pg.wait_for_timeout(200)
        pg.evaluate("document.getElementById('webSlideBox').hidden = false")
        jpg = pg.evaluate("async () => { const c = document.createElement('canvas'); c.width = 480; c.height = 270; const x = c.getContext('2d'); x.fillStyle = '#c00'; x.fillRect(0, 0, 480, 270); const b = await new Promise((r) => c.toBlob(r, 'image/jpeg')); return Array.from(new Uint8Array(await b.arrayBuffer())); }")
        seen = []
        for name, ev, arg in [('reading', 'web:deck', {'state': 'scanning', 'done': 7, 'total': 0}), ('ready', 'web:deck', {'state': 'ready', 'done': 24, 'total': 24}),
                              ('next', 'web:slide', {'index': 2, 'total': 24, 'next': jpg}), ('last', 'web:slide', {'index': 23, 'total': 24, 'next': None}), ('failed', 'web:deck', {'state': 'failed', 'done': 0, 'total': 0})]:
            pg.evaluate("([e, a]) => window.__h[e](a)", [ev, arg]); pg.wait_for_timeout(150)
            seen.append((name, pg.evaluate("(() => { const b = document.querySelector('#webSlideBox .nextslide'); const img = b.querySelector('img'); return { shown: !b.hidden, num: b.querySelector('.nsnum').textContent, msg: b.querySelector('.nsmsg').style.display === 'none' ? '' : b.querySelector('.nsmsg').textContent, pic: img.style.display !== 'none' && img.complete && img.naturalWidth > 0, clipped: [...document.querySelectorAll('#paneWeb .cplay')].filter((e) => e.offsetParent && e.scrollHeight > e.clientHeight + 1).length }; })()")))
        d = {n: v for n, v in seen}
        check(d['next']['pic'] and d['next']['num'] == '4 of 24' and d['last']['msg'] == 'This is the last slide' and d['reading']['msg'].startswith('Reading') and 'No next-slide' in d['failed']['msg'] and all(v['clipped'] == 0 and v['shown'] for v in d.values()),
              f'Next slide picture at {w}x{h}: reading, next picture ("4 of 24"), last slide and no-picture messages, nothing cut off')
        pg.close()
    # 7. countdown: MM:SS and a compact box
    pg = new(1366, 768)
    pg.evaluate("document.querySelector('[data-card=countdown]').click()"); pg.wait_for_timeout(300)
    t = pg.evaluate("[countdownText({ mode: 'minutes', minutes: 5, id: 'x' }).big, countdownText({ mode: 'minutes', minutes: 65, id: 'x' }).big, lookBox('countdown')]")
    check(t[0] == '05:00', 'the countdown reads MM:SS (' + t[0] + ')')
    check(t[1] == '1:05:00', 'an hour or more reads H:MM:SS (' + t[1] + ')')
    check(t[2]['w'] <= 800 and t[2]['h'] <= 200, 'the countdown box is compact (%dx%d of 1920x1080)' % (t[2]['w'], t[2]['h']))
    pg.close()
    # 8. saved websites: saved, listed, and still there after a restart (the settings file is what a restart reads)
    pg = new(1366, 768); pg.locator('#dockTabs button', has_text='Web').first.click()
    pg.fill('#webUrl', 'example.com/songs'); pg.click('#webSave'); pg.wait_for_timeout(200)
    saved = pg.evaluate("[$('webSaved').options.length, localStorage.getItem('webSaved')]")
    check(saved[0] == 2 and 'https://example.com/songs' in saved[1], 'Save site adds the website to the list')
    pg.close()
    pg = new(1366, 768, "localStorage.setItem('webSaved', JSON.stringify([{url:'https://example.com/songs', name:'Songs'}]));")
    pg.locator('#dockTabs button', has_text='Web').first.click()
    check(pg.evaluate("[...$('webSaved').options].map(o => o.textContent).includes('Songs')"), 'a saved website is in the list after the app starts again')
    pg.close()
    # 9. Tech error needs press, release, then a 2 second hold (real mouse), and a program click still goes straight through
    pg = new(1366, 768)
    box = pg.locator('#btnTech').bounding_box(); cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    st = lambda: pg.evaluate("[techActive, techStage]")
    pg.mouse.move(cx, cy); pg.mouse.down(); pg.mouse.up(); a = st()
    pg.mouse.down(); pg.wait_for_timeout(700); pg.mouse.up(); e = st()
    pg.mouse.down(); pg.wait_for_timeout(2200); h = st(); pg.mouse.up()
    check(a == [False, 1] and e == [False, 1] and h == [True, 0], 'Tech error: one press only arms it, a short hold does nothing, a 2 second hold fires it')
    pg.mouse.down(); pg.mouse.up(); check(st() == [False, 0], 'ending a Tech error is still one tap')
    pg.evaluate("document.getElementById('btnTech').click()"); on = st()[0]; pg.evaluate("document.getElementById('btnTech').click()")
    check(on is True and st()[0] is False, 'a click made by the remote control page still toggles it straight away')
    pg.close()
    # 10. Show / Take it off pair swaps sizes together
    pg = new(1366, 768); pg.locator('#dockTabs button', has_text='Web').first.click()
    pg.evaluate("web.on = true; web.url = 'https://example.com/'; updateWebUI()")
    wd = "(() => [$('webShow').offsetWidth, $('webStop').offsetWidth])()"
    i0 = pg.evaluate(wd); pg.click('#webShow'); pg.wait_for_timeout(200); m = pg.evaluate(wd); pg.wait_for_timeout(700); i1 = pg.evaluate(wd)
    check(i0[0] > 2 * i0[1] and i1[1] > 2 * i1[0] and i1[0] < m[0] < i0[0] and abs(sum(m) - sum(i0)) < 2, 'Show shrinks while Take it off grows together, and it glides')
    pg.click('#btnClear'); pg.wait_for_timeout(800); i2 = pg.evaluate(wd)
    check(abs(i2[0] - i0[0]) < 2, 'CLEAR ALL puts the pair back')
    pg.close()
    b.close()
sys.exit(1 if failed else 0)
