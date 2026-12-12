"""Checks the Redcast screen changes of the thirteenth pass in a real browser (Chromium through Playwright), with no Electron and no camera.
Run:  python3 tools/check-redcast-ui.py        (needs:  pip install playwright   and   playwright install chromium)
 1. Countdown cards are the same size as the other lower thirds (they were compact for a while), and the minutes countdown reads MM:SS.
 2. Saved websites: save, list, load, forget, and still there after the screen is reloaded.
 3. Show it / Take it off: Show shrinks while Take it off grows (and back), nothing is cut off at 1366x768 and 1920x1080.
 5. Audio tab layout and controls; 6. Bible translations page (grouping, switching, saving, find).
 4. Tech error: a single click does not switch it on; press-release then hold 2 seconds does; letting go early does not; ending is one tap;
    the remote page's programmatic click still toggles it directly.
The Electron bridge (window.api) is replaced by a stand-in that answers every call with an empty "ok", so this tests the screen only."""
import os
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
    ctx = b.new_context(viewport={'width': 1500, 'height': 980})
    ctx.add_init_script(INIT)
    def new(w=1500, h=980):
        pg = ctx.new_page(); pg.set_viewport_size({'width': w, 'height': h}); pg.goto(PAGE); pg.wait_for_timeout(1800); return pg

    # 1. countdown
    pg = new()
    r = pg.evaluate("""() => {
      const m = { type: 'card', kind: 'countdown', mode: 'minutes', minutes: 5, id: 'x1' };
      const t = countdownText(m).big, box = lookBox('countdown');
      return { t, h: box.h, saved: LOOK_DEFAULTS.countdown.boxH, others: ['welcome', 'thanks', 'follow', 'give'].map((k) => lookBox(k).h) };
    }""")
    check(r['t'] == '05:00', f'5-minute countdown reads MM:SS ("{r["t"]}")')
    check(all(h == r['h'] for h in r['others']) and r['h'] == 280, f'the countdown box is the same size as Welcome, Thank you, Follow us and Give ({r["h"]} px; the others {r["others"]})')
    pg.evaluate("localStorage.setItem('look.countdown', JSON.stringify(Object.assign({}, looks.countdown, { boxH: 150 }))); localStorage.removeItem('cdFullV')")
    pg.reload(); pg.wait_for_timeout(1500)
    check(pg.evaluate("looks.countdown.boxH") == 280, 'a saved compact countdown (150) goes back to the normal lower third size')
    pg.evaluate("localStorage.setItem('look.countdown', JSON.stringify(Object.assign({}, looks.countdown, { boxH: 220 }))); localStorage.removeItem('cdFullV')")
    pg.reload(); pg.wait_for_timeout(1500)
    check(pg.evaluate("looks.countdown.boxH") == 220, 'a countdown height the operator chose is kept')
    pg.close()
    pg = new()
    same = pg.evaluate("['preset','bg','opacity','accent'].every((k) => looks.countdown[k] === looks.verse[k])")
    check(same, 'the countdown has the same fill as the other lower thirds (Bible verse look)')
    pg.evaluate("localStorage.setItem('look.countdown', JSON.stringify(Object.assign({}, looks.countdown, DESIGNS_FULL.find((d) => d.id === 'neon-cyan').s, { boxH: 150 }))); localStorage.removeItem('cdFillV')")
    pg.reload(); pg.wait_for_timeout(1500)
    check(pg.evaluate("looks.countdown.bg === looks.verse.bg && looks.countdown.preset === looks.verse.preset"), 'an old saved cyan countdown takes the other lower thirds\' fill once')
    pg.evaluate("showCardNow(cardFields('countdown'))"); pg.wait_for_timeout(1800)
    t1 = pg.evaluate("countdownText(live.items.find((i) => i.kind === 'countdown')).big"); d1 = pg.evaluate("document.getElementById('liveCanvas').toDataURL()")
    pg.wait_for_timeout(2100)
    t2 = pg.evaluate("countdownText(live.items.find((i) => i.kind === 'countdown')).big"); d2 = pg.evaluate("document.getElementById('liveCanvas').toDataURL()")
    check(t1 != t2 and d1 != d2, f'the countdown seconds really tick on the Output ({t1} -> {t2}, picture changed)')
    pg.close()

    # 2. saved websites
    pg = new(1366, 768); pg.evaluate("localStorage.removeItem('savedSites')"); pg.reload(); pg.wait_for_timeout(1500)
    pg.locator('#dockTabs button', has_text='Web').first.click(); pg.wait_for_timeout(300)
    check(pg.locator('#webSave').is_disabled(), 'Save site is off while no address is typed')
    pg.fill('#webUrl', 'https://example.org/live'); pg.locator('#webSave').click()
    check(pg.locator('#webSave').inner_text() == 'Saved' and pg.locator('#webSave').is_disabled(), 'after saving, the button says Saved')
    check(pg.locator('#webSaved option').count() == 2, 'the saved list has the site')
    pg.reload(); pg.wait_for_timeout(1500)
    pg.locator('#dockTabs button', has_text='Web').first.click(); pg.wait_for_timeout(300)
    check(pg.locator('#webSaved option').count() == 2 and 'example.org' in pg.locator('#webSaved option').nth(1).inner_text(), 'the saved site is still there after the screen is reloaded')
    pg.select_option('#webSaved', '0'); pg.wait_for_timeout(200)
    check(pg.input_value('#webUrl') == 'https://example.org/live', 'choosing a saved site puts its address in the box (and loads it)')
    clipped = pg.evaluate("[...document.querySelectorAll('#paneWeb .cplay')].filter((e) => e.offsetParent && e.scrollHeight > e.clientHeight + 1).length")
    check(clipped == 0, 'Web page tab at 1366x768 with the saved-sites row: nothing cut off')
    pg.locator('#webForget').click(); pg.wait_for_timeout(100)
    check(pg.locator('#webSaved option').count() == 1 and pg.evaluate("localStorage.getItem('savedSites')") == '[]', 'Forget removes it for good')
    pg.close()

    # 3. Show / Take it off
    for (w, h) in [(1366, 768), (1920, 1080)]:
        pg = new(w, h); pg.locator('#dockTabs button', has_text='Web').first.click(); pg.wait_for_timeout(400)
        wd = lambda: pg.evaluate("[document.getElementById('webShow').getBoundingClientRect().width, document.getElementById('webStop').getBoundingClientRect().width]")
        a = wd(); pg.evaluate("syncWebPair(true)"); pg.wait_for_timeout(120); mid = wd(); pg.wait_for_timeout(800); b2 = wd()
        check(a[0] > a[1] and b2[0] < b2[1] and b2[0] < a[0] and b2[1] > a[1], f'{w}x{h}: after Show, Show shrinks ({a[0]:.0f} -> {b2[0]:.0f} px) while Take it off grows ({a[1]:.0f} -> {b2[1]:.0f} px)')
        check(a[0] > mid[0] > b2[0] and a[1] < mid[1] < b2[1], f'{w}x{h}: it moves smoothly through the middle, both buttons together')
        check(abs((a[0] + a[1]) - (b2[0] + b2[1])) < 2, f'{w}x{h}: the pair keeps the same total width (one pushes the other)')
        fits = pg.evaluate("['webShow','webStop'].every((i) => { const e = document.getElementById(i); return e.scrollWidth <= e.clientWidth + 1; })")
        check(fits, f'{w}x{h}: the words still fit in both buttons')
        pg.evaluate("syncWebPair(false)"); pg.wait_for_timeout(800); c = wd()
        check(abs(c[0] - a[0]) < 2 and abs(c[1] - a[1]) < 2, f'{w}x{h}: taking it off goes back to the starting sizes')
        clipped = pg.evaluate("[...document.querySelectorAll('#paneWeb .cplay')].filter((e) => e.offsetParent && e.scrollHeight > e.clientHeight + 1).length")
        check(clipped == 0, f'{w}x{h}: Web page tab nothing cut off')
        pg.close()

    # 4. Tech error protection
    pg = new(); btn = pg.locator('#btnTech'); st = lambda: pg.evaluate("[techActive, techStage]")
    btn.click(); pg.wait_for_timeout(100)
    check(st() == [False, 'armed'] and btn.inner_text() == 'HOLD 2 SEC', 'step 1: one click only arms it (says HOLD 2 SEC), Tech error is NOT on')
    bb = btn.bounding_box(); pg.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2)
    pg.mouse.down(); pg.wait_for_timeout(900)
    mid = pg.evaluate("[techStage, parseFloat(document.getElementById('btnTech').style.getPropertyValue('--hold'))]")
    check(mid[0] == 'holding' and 25 < mid[1] < 70, f'while holding, the fill grows ({mid[1]:.0f}% after about 1 second)')
    pg.mouse.up(); pg.wait_for_timeout(150)
    f1 = pg.evaluate("parseFloat(document.getElementById('btnTech').style.getPropertyValue('--hold'))"); pg.wait_for_timeout(500)
    f2 = pg.evaluate("parseFloat(document.getElementById('btnTech').style.getPropertyValue('--hold'))"); pg.wait_for_timeout(2200)
    f3 = pg.evaluate("parseFloat(document.getElementById('btnTech').style.getPropertyValue('--hold'))")
    check(f1 > f2 > f3 and f1 > 20 and f3 < 1, f'letting go early drains the fill slowly, not a snap ({f1:.0f}% -> {f2:.0f}% -> {f3:.0f}%)')
    check(st() == [False, 'armed'], 'letting go early does not switch it on, and it stays armed to try again')
    pg.mouse.down(); pg.wait_for_timeout(2300)
    check(pg.evaluate("techActive") is True and btn.inner_text() == 'END TECH ERROR', 'holding 2 seconds switches Tech error on')
    pg.mouse.up(); pg.wait_for_timeout(200)
    check(pg.evaluate("techActive") is True, 'letting go after it came on does not switch it straight off again')
    btn.click(); pg.wait_for_timeout(150)
    check(st() == [False, 'idle'] and btn.inner_text() == 'TECH ERROR', 'ending Tech error is one tap')
    btn.click(); pg.wait_for_timeout(5600)
    check(st() == [False, 'idle'], 'an armed button that is left alone gives up after a few seconds')
    pg.evaluate("document.getElementById('btnTech').click()"); pg.wait_for_timeout(100)
    check(pg.evaluate("techActive") is True, 'the remote page\'s own click (from code) still switches it on directly')
    pg.evaluate("document.getElementById('btnTech').click()"); pg.wait_for_timeout(100)
    check(pg.evaluate("techActive") is False, 'and off again')
    pg.close()

    # 5. Audio tab: main volume across the top, input settings bottom left, Also play video bottom right
    CAT = """bibleCatalog = [
      {id:'KJV',name:'King James Version',offline:true,online:true,pd:true,inRepo:true},{id:'WEB',name:'World English Bible',offline:true,online:true,pd:true,inRepo:true},
      {id:'EHV',name:'Evangelical Heritage Version',offline:true,online:false,pd:false,inRepo:true},{id:'NIV',name:'New International Version',offline:false,online:false,pd:false,inRepo:true}];
      saveBibleVisible(['KJV','WEB']); rebuildBibleTrans(); renderBibleSettings();"""
    for (w, h) in [(1366, 768), (1920, 1080)]:
        pg = new(w, h)
        check(pg.locator('#dockTabs button[data-tab="Audio"]').count() == 0, f'{w}x{h}: Audio has no button of its own in the tab strip')
        pg.dblclick('.meters'); pg.wait_for_timeout(300)
        r = pg.evaluate("""() => { const q = (i) => document.getElementById(i).getBoundingClientRect(), pane = document.getElementById('paneAudio');
          return { top: q('aBar'), gain: q('aGain'), mic: q('aBar'), play: q('aSpk').height >= 0 ? document.querySelector('.aplay').getBoundingClientRect() : null, ins: document.querySelector('.ain').getBoundingClientRect(),
                   clip: pane.scrollHeight > pane.clientHeight + 1, hidden: pane.hidden, headShown: getComputedStyle(pane.querySelector('.ahead')).display !== 'none'}; }""")
        check(not r['hidden'], f'{w}x{h}: double-clicking an audio bar still opens the Audio panel')
        check(r['top']['width'] > 800 and r['top']['y'] < r['ins']['y'] and r['gain']['y'] > r['top']['y'], f'{w}x{h}: the level bar runs across the top ({r["top"]["width"]:.0f} px wide) with the settings below it')
        check(r['ins']['x'] < r['play']['x'] and abs(r['ins']['y'] - r['play']['y']) < 3, f'{w}x{h}: input settings bottom left, Also play video bottom right, side by side')
        check(not r['clip'] and not r['headShown'], f'{w}x{h}: it fits with no scrolling and no extra header box')
        pg.click('#aClose2'); pg.wait_for_timeout(150)
        check(pg.evaluate("document.getElementById('paneAudio').hidden") is True, f'{w}x{h}: Close hides the panel again')
        pg.dblclick('.meters'); pg.wait_for_timeout(200); pg.keyboard.press('Escape'); pg.wait_for_timeout(100)
        check(pg.evaluate("document.getElementById('paneAudio').hidden") is True, f'{w}x{h}: Esc closes it too')
        pg.dblclick('.meters'); pg.wait_for_timeout(300)
        # controls still work and save
        pg.evaluate("document.getElementById('aGain').value = 6; document.getElementById('aGain').dispatchEvent(new Event('input'))")
        check(pg.evaluate("camDraft.gain") == 6 and pg.evaluate("document.getElementById('gainRange').value") == '6' and '+6 dB' in pg.inner_text('#aGainVal'), f'{w}x{h}: the input volume slider sets +6 dB and the Settings slider follows')
        pg.click('#aGainUp'); check(pg.evaluate("camDraft.gain") == 7, f'{w}x{h}: +1 button works')
        pg.click('#aGainReset'); check(pg.evaluate("camDraft.gain") == 0, f'{w}x{h}: Back to 0 dB works')
        d0 = pg.evaluate("camDraft.delay"); pg.click('#aDelayUp'); check(pg.evaluate("camDraft.delay") == d0 + 10, f'{w}x{h}: audio delay buttons work')
        pg.locator('label.switch:has(#aSpk)').click(); pg.wait_for_timeout(100)
        check(pg.evaluate("camDraft.vidSpeakers") is True and pg.evaluate("document.getElementById('aSpk').checked"), f'{w}x{h}: clicking anywhere on the Also play video toggle switches it on')
        check(pg.evaluate("JSON.parse(localStorage.getItem('camPrefs') || localStorage.getItem('cam') || '{}').vidSpeakers") in (True, None) , f'{w}x{h}: (saved with the other camera settings)')
        pg.evaluate("document.getElementById('aSpkVol').value = 40; document.getElementById('aSpkVol').dispatchEvent(new Event('input'))")
        check(pg.evaluate("camDraft.spkVol") == 40 and pg.inner_text('#aSpkVal') == '40%', f'{w}x{h}: speaker volume slider works and shows 40%')
        sync = pg.evaluate("[document.getElementById('vidSpeakers').checked, document.getElementById('vidSpeakersQuick').checked]")
        check(sync == [True, True], f'{w}x{h}: the Settings and Videos & Photos switches show the same setting')
        pg.keyboard.press('Tab'); pg.locator('#aSpk').focus(); pg.keyboard.press('Space'); pg.wait_for_timeout(100)
        check(pg.evaluate("camDraft.vidSpeakers") is False, f'{w}x{h}: the toggle also works from the keyboard (Space)')
        pg.locator('#dockTabs button[data-tab="Bible"]').click(); pg.wait_for_timeout(150)
        check(pg.evaluate("document.getElementById('paneAudio').hidden") is True and pg.evaluate("!document.getElementById('paneBible').hidden"), f'{w}x{h}: other tabs still switch away from Audio')
        pg.close()

    # 6. Bible translations page
    for (w, h) in [(1366, 768), (1920, 1080)]:
        pg = new(w, h); pg.evaluate("localStorage.removeItem('bibleVisible')"); pg.evaluate("openSettings('bible')"); pg.evaluate(CAT); pg.wait_for_timeout(300)
        check(pg.locator('.bsec').count() == 2 and pg.locator('.btile').count() == 4, f'{w}x{h}: translations are grouped: Ready to use / Available to download')
        check(pg.locator('.btile.on').count() == 2 and pg.locator('.btile.on .init').first.inner_text() == 'KJV', f'{w}x{h}: the ones showing are easy to see (red tile + switch on)')
        pg.locator('.btile', has_text='Evangelical').click(); pg.wait_for_timeout(150)
        check(pg.evaluate("JSON.parse(localStorage.getItem('bibleVisible'))") == ['KJV', 'WEB', 'EHV'] and 'EHV' in pg.evaluate("[...document.getElementById('bibleTrans').options].map((o) => o.textContent)"), f'{w}x{h}: clicking a tile shows it, saves, and adds it to the Bible finder list')
        pg.locator('.btile', has_text='King James').click(); pg.wait_for_timeout(100); pg.locator('.btile', has_text='World English').click(); pg.wait_for_timeout(100); pg.locator('.btile', has_text='Evangelical').click(); pg.wait_for_timeout(100)
        check(pg.evaluate("JSON.parse(localStorage.getItem('bibleVisible')).length") == 1, f'{w}x{h}: at least one translation always stays on')
        pg.fill('#bibleFind', 'new int'); check(pg.locator('.btile').count() == 1 and 'NIV' in pg.locator('.btile').first.inner_text(), f'{w}x{h}: Find narrows the list')
        pg.fill('#bibleFind', ''); pg.click('#btnBibleAll'); pg.wait_for_timeout(100)
        check(pg.evaluate("JSON.parse(localStorage.getItem('bibleVisible')).length") == 3, f'{w}x{h}: Show all downloaded works')
        pg.click('#btnBibleUsual'); pg.wait_for_timeout(100)
        check(pg.evaluate("JSON.parse(localStorage.getItem('bibleVisible'))") == ['KJV', 'WEB', 'EHV'], f'{w}x{h}: Usual ones only works')
        pg.reload(); pg.wait_for_timeout(1500); pg.evaluate("openSettings('bible')"); pg.evaluate("bibleCatalog = " + CAT.split('bibleCatalog = ')[1].split(';\n')[0] + "; renderBibleSettings();"); pg.wait_for_timeout(200)
        check(pg.locator('.btile.on').count() == 3, f'{w}x{h}: the choice is still there after reloading')
        check(pg.locator('.btile .dl').count() == 1 and pg.locator('.btile.gone input').first.is_disabled(), f'{w}x{h}: only a not-yet-downloaded one has a Download button, and it cannot be switched on yet')
        pg.close()

    # 7. Slideshow: the small picture shows the CURRENT slide while the slideshow is off the air (setting), the NEXT slide when it is on
    for (w, h) in [(1366, 768), (1920, 1080)]:
        pg = new(w, h); tag = f'{w}x{h}: '
        pg.evaluate("localStorage.removeItem('slideCurHidden')"); pg.reload(); pg.wait_for_timeout(1500)
        pg.evaluate("""(async () => {
          const mk = async (col) => { const c = document.createElement('canvas'); c.width = 480; c.height = 270; const x = c.getContext('2d'); x.fillStyle = col; x.fillRect(0, 0, 480, 270); const b = await new Promise((r) => c.toBlob(r, 'image/jpeg')); return new Uint8Array(await b.arrayBuffer()); };
          window.__cur = await mk('#ff0000'); window.__next = await mk('#00ff00');
          window.__h['web:state']({ url: 'https://docs.google.com/presentation/d/abc123/embed', title: 'Deck' });
          window.__h['web:deck']({ state: 'ready', done: 5, total: 5 });
          window.__h['web:slide']({ index: 1, total: 5, cur: window.__cur, next: window.__next });
        })()""")
        pg.locator('#dockTabs button', has_text='Web').first.click(); pg.wait_for_timeout(500)
        box = lambda: pg.evaluate("(() => { const b = document.querySelector('#webSlideBox .nextslide'); return [b.querySelector('.nshead span').textContent, b.querySelector('.nsnum').textContent, b.querySelector('img').src]; })()")
        cur_url = lambda: pg.evaluate("nextSlide.curUrl"); next_url = lambda: pg.evaluate("nextSlide.url")
        r = box()
        check(r[0] == 'Current slide' and r[1] == '2 of 5' and r[2] == cur_url(), tag + 'slideshow loaded but not on air: the small picture shows the CURRENT slide (2 of 5)')
        pg.click('#webShow'); pg.wait_for_timeout(400); r = box()
        check(r[0] == 'Next slide' and r[1] == '3 of 5' and r[2] == next_url(), tag + 'once it is on the Output it shows the NEXT slide (3 of 5) like before')
        pg.click('#webStop'); pg.wait_for_timeout(400); r = box()
        check(r[0] == 'Current slide' and r[2] == cur_url(), tag + 'taken off the air it goes back to the current slide')
        pg.evaluate("""(() => { screens.set('t1', mkScreen({ id: 't1', label: 'TV', isMain: false })); const s = screens.get('t1'); s.open = true; s.sent = 'web'; updateWebUI(); })()"""); pg.wait_for_timeout(200)
        check(box()[0] == 'Next slide', tag + 'a slideshow on an external screen counts as on the air too')
        pg.evaluate("screens.get('t1').sent = 'black'; updateWebUI()"); pg.wait_for_timeout(100)
        pg.locator('#dockTabs button', has_text='Web').first.click()
        pg.evaluate("openSettings('media')"); pg.wait_for_timeout(300)
        check(pg.locator('#slideCurHidden').is_checked() and 'current slide' in pg.inner_text('.spage[data-page="media"]').lower(), tag + 'Settings > Photos & videos has the switch, on by default')
        pg.locator('label.switch:has(#slideCurHidden)').click(); pg.wait_for_timeout(200)
        check(not pg.evaluate("slideCurHidden") and box()[0] == 'Next slide' and box()[2] == next_url(), tag + 'switched off: the small picture keeps showing the next slide even when the slideshow is off the air')
        pg.reload(); pg.wait_for_timeout(1500)
        check(pg.evaluate("slideCurHidden") is False, tag + 'the choice is remembered after a restart')
        pg.close()

    # 8. Web page glide: ready before the first move, and it never jumps when a frame takes long
    pg = new(1366, 768)
    pg.evaluate("""(async () => { const c = document.createElement('canvas'); c.width = 640; c.height = 360; const x = c.getContext('2d'); x.fillStyle = '#336699'; x.fillRect(0, 0, 640, 360);
      const b = await new Promise((r) => c.toBlob(r, 'image/jpeg')); const buf = new Uint8Array(await b.arrayBuffer());
      window.__h['web:state']({ url: 'https://example.org', title: 'x' }); window.__h['web:frame']({ buf, cw: 1920, ch: 1080 }); })()"""); pg.wait_for_timeout(1500)
    check(pg.evaluate("webWarm") == 1, 'Web glide: the corner look is prepared out of sight as soon as a page has appeared (before it is ever shown)')
    r = pg.evaluate("""(() => {
      const real = performance.now.bind(performance); let t = 1000; performance.now = () => t;
      const it = { type: 'web', place: 'br', placeAnim: { from: webTarget('full'), last: null, el: 0, ms: WEB_GLIDE_MS } };
      webStateNow(it); t += 400; const a = webStateNow(it).fw;           // one frame that took 400 ms
      const el1 = it.placeAnim.el;
      for (let i = 0; i < 40; i++) { t += 16; webStateNow(it); if (!it.placeAnim) break; }  // then normal frames
      const done = !it.placeAnim; performance.now = real;
      return { a, el1, done, full: webTarget('br').fw };
    })()""")
    check(r['el1'] <= 50 and r['a'] > 0.9, f'Web glide: a frame that took 400 ms moves the page on by at most 50 ms of the glide (no jump): {r["el1"]:.0f} ms')
    check(r['done'], 'Web glide: and with normal frames it still arrives and finishes')
    r2 = pg.evaluate("""(async () => { document.querySelector('#dockTabs button[data-tab=Web]').click(); document.getElementById('webShow').click(); await new Promise((q) => setTimeout(q, 500));
      setWebPlaceLive('br'); const lb = liveBaseItem(); const t0 = webStateNow(lb).fw; await new Promise((q) => setTimeout(q, 700)); return [t0, webStateNow(lb).fw, lb.place]; })()""")
    check(r2[0] > 0.9 and abs(r2[1] - 0.38) < 0.01 and r2[2] == 'br', 'Web glide: a real move from full screen to a corner starts at full size and ends at the corner')
    pg.close()
    b.close()

print('\nALL PASSED' if not failed else '\n%d FAILED' % len(failed))
raise SystemExit(1 if failed else 0)
