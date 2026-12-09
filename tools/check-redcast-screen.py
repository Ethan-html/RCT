"""Checks Redcast's real screen in a real browser (Chromium through Playwright), with no Electron and no camera.
Run:  python3 tools/check-redcast-screen.py        (needs:  pip install playwright   and   playwright install chromium)
 1. Changing several look / animation settings in a row must keep every change and save it (this once lost most of them).
 2. The right-click "Refresh camera" menu must be tall enough for its text.
 3. The Web page tab must not cut anything off, at laptop and large sizes, with and without the slideshow box.
 5. Changing the corner while the page is on the Output slides and scales it there (a glide), and carries on smoothly if you change your mind.
 6. The Next slide picture shows in the slideshow box (reading / next picture / last slide / no picture) without cutting anything off.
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
    def new(w=1500, h=980):
        pg = b.new_page(viewport={'width': w, 'height': h}); pg.add_init_script(INIT); pg.goto(PAGE); pg.wait_for_timeout(2000); return pg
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
      window.__r = () => { const s = webStateNow(liveBaseItem()); return [s.fx, s.fy, s.fw, s.fh]; };
      window.__adv = (ms) => { for (let t = 0; t < ms; t += 10) { window.__c += Math.min(10, ms - t); webStateNow(liveBaseItem()); } }; /* time passes in small steps, like frames (the glide ignores a single long jump) */ }""")
    pg.evaluate("setWebPlaceLive('bre')")
    start = pg.evaluate("__r()"); pg.evaluate("__adv(210)"); mid = pg.evaluate("__r()"); pg.evaluate("__adv(210)"); end = pg.evaluate("__r()")
    check(abs(start[0] - 0.025) < 1e-6 and abs(end[0] - 0.62) < 1e-6 and start[0] < mid[0] < end[0] and abs(mid[0] - 0.3225) < 0.01, 'moving to another corner glides: starts where it was, passes the middle, ends in the new corner')
    pg.evaluate("__c = 20000; setWebPlaceLive('full'); delete liveBaseItem().placeAnim; setWebPlaceLive('br'); __r(); __adv(210)")
    sz = pg.evaluate("__r()")
    check(0.38 < sz[2] < 1 and 0.38 < sz[3] < 1, 'from full screen it scales down into the corner')
    pg.evaluate("__c = 30000; setWebPlaceLive('tl'); __r(); __adv(150)"); b4 = pg.evaluate("__r()"); pg.evaluate("setWebPlaceLive('tre')"); af = pg.evaluate("__r()")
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
        # while the rest of the deck is still being read, the picture that is already known must show
        pg.evaluate("window.__h['web:deck']({state: 'scanning', done: 0, total: 0})"); pg.evaluate("window.__h['web:deck']({state: 'scanning', done: 3, total: 3})")
        pg.evaluate("([e, a]) => window.__h[e](a)", ['web:slide', {'index': 1, 'total': 3, 'next': jpg}]); pg.wait_for_timeout(150)
        while_reading = pg.evaluate("(() => { const b = document.querySelector('#webSlideBox .nextslide'); const img = b.querySelector('img'); return { num: b.querySelector('.nsnum').textContent, pic: img.style.display !== 'none' && img.complete && img.naturalWidth > 0, msg: b.querySelector('.nsmsg').style.display === 'none' }; })()")
        check(while_reading['pic'] and while_reading['msg'] and while_reading['num'] == 'slide 3', f'Next slide picture at {w}x{h} shows while the deck is still being read ("slide 3")')
        pg.evaluate("window.__h['web:slide']({index: 2, total: 3, next: null})"); pg.wait_for_timeout(100)
        check(pg.evaluate("document.querySelector('#webSlideBox .nsmsg').textContent") == 'Reading the next slide...', f'and when the next one is not read yet it says so at {w}x{h}')
        pg.evaluate("window.__h['web:deck']({state: 'ready', done: 24, total: 24})"); pg.evaluate("window.__h['web:slide']({index: 0, total: 24, next: null})")
        d = {n: v for n, v in seen}
        pg.evaluate("window.__h['web:deck']({state: 'ready', done: 24, total: 24})"); pg.evaluate("([e, a]) => window.__h[e](a)", ['web:slide', {'index': 2, 'total': 24, 'next': jpg}]); pg.wait_for_timeout(150)
        sz = pg.evaluate("(() => { const p = document.querySelector('#webSlideBox .nspic').getBoundingClientRect(), b = document.getElementById('webNext').getBoundingClientRect(); return { picW: Math.round(p.width), btnH: Math.round(b.height) }; })()")
        check(sz['picW'] >= 210 and sz['btnH'] >= 40, f'preview picture is big enough ({sz["picW"]} px wide) and the slide buttons are large ({sz["btnH"]} px tall) at {w}x{h}')
        check(d['next']['pic'] and d['next']['num'] == '4 of 24' and d['last']['msg'] == 'This is the last slide' and d['reading']['msg'].startswith('Reading') and 'No next-slide' in d['failed']['msg'] and all(v['clipped'] == 0 and v['shown'] for v in d.values()),
              f'Next slide picture at {w}x{h}: reading, next picture ("4 of 24"), last slide and no-picture messages, nothing cut off')
        pg.close()
    b.close()
sys.exit(1 if failed else 0)
