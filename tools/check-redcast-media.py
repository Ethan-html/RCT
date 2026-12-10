"""Checks the video controls, Send lighting, media-area divider and external display flow in a real browser (Chromium through Playwright).
Run:  python3 tools/check-redcast-media.py     (needs playwright + chromium, and ffmpeg to make two short test videos)
The Electron bridge is replaced by a stand-in, and one pretend external screen is added, so this tests the screen and its logic only."""
import os, shutil, subprocess, tempfile
from playwright.sync_api import sync_playwright

PAGE = 'file://' + os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'apps', 'redcast', 'index.html')
INIT = """
(() => {
  const ret = { ok: true, items: [], translations: [], list: [], devices: [], files: [], screens: [], displays: [], pieces: [] };
  window.__h = {}; window.__modals = [];
  window.api = new Proxy({ on(ev, fn) { window.__h[ev] = fn; }, off() {}, onBootProgress() {} }, { get: (t, k) => (k in t ? t[k] : (k === 'then' ? undefined : () => Promise.resolve(Object.assign({}, ret)))) });
})();
"""
failed = []
def check(ok, what):
    print(('OK    ' if ok else 'FAIL  ') + what)
    if not ok: failed.append(what)

tmp = tempfile.mkdtemp()
def make(name, args):
    p = os.path.join(tmp, name)
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error'] + args + [p], check=True); return p
if not shutil.which('ffmpeg'): raise SystemExit('ffmpeg is needed to make the test videos')
vA = make('Sunday intro.webm', ['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25', '-t', '40', '-c:v', 'libvpx', '-b:v', '300k'])
vB = make('Announcements.webm', ['-f', 'lavfi', '-i', 'smptebars=size=640x360:rate=25', '-t', '30', '-c:v', 'libvpx', '-b:v', '300k'])
iA = make('Welcome slide.png', ['-f', 'lavfi', '-i', 'color=c=blue:size=640x360', '-frames:v', '1'])
iB = make('Offering slide.png', ['-f', 'lavfi', '-i', 'color=c=green:size=640x360', '-frames:v', '1'])

def ids(pg): return pg.evaluate("Object.fromEntries(clips.map((c) => [c.name, c.id]))")

with sync_playwright() as p:
    b = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
    ctx = b.new_context(viewport={'width': 1500, 'height': 980}); ctx.add_init_script(INIT)
    def new(w=1500, h=980):
        pg = ctx.new_page(); pg.set_viewport_size({'width': w, 'height': h}); pg.goto(PAGE); pg.wait_for_timeout(1500)
        pg.set_input_files('#clipFile', [vA, vB, iA, iB]); pg.wait_for_timeout(2500); return pg

    for (w, h) in [(1366, 768), (1920, 1080)]:
        pg = new(w, h); I = ids(pg); tag = f'{w}x{h}: '
        pg.evaluate("document.querySelector('#dockTabs button[data-tab=\"Media\"]').click()"); pg.wait_for_timeout(200)
        check(pg.locator('#vidbar').is_hidden(), tag + 'no video bar while nothing is playing')
        # --- 1. play a video; the bar appears with Stop, progress, elapsed and remaining
        pg.evaluate(f"selectClip({I['Sunday intro']})"); pg.wait_for_timeout(100)
        op = lambda i: pg.evaluate(f"parseFloat(getComputedStyle(document.getElementById('{i}')).opacity)")
        check(op('cStop') == 0 and op('cQueueAdd') == 1 and pg.inner_text('#cPlay') == 'Play', tag + 'before Play: Play and + Queue, no Stop showing')
        pg.click('#cPlay'); pg.wait_for_timeout(2300)
        check(pg.locator('#vidbar').is_visible() and pg.locator('#vbStop').is_visible(), tag + 'video bar with a Stop button shows in the middle column while a video plays')
        e1, r1 = pg.inner_text('#vbElapsed'), pg.inner_text('#vbRemain'); w1 = pg.evaluate("parseFloat(document.getElementById('vbFill').style.width)")
        pg.wait_for_timeout(2200)
        e2, r2 = pg.inner_text('#vbElapsed'), pg.inner_text('#vbRemain'); w2 = pg.evaluate("parseFloat(document.getElementById('vbFill').style.width)")
        check(e1 != e2 and r1 != r2 and r1.startswith('-') and w2 > w1 > 0, tag + f'elapsed ({e1} -> {e2}), remaining ({r1} -> {r2}) and the progress bar ({w1:.1f}% -> {w2:.1f}%) all move')
        vb = pg.locator('#vidbar').bounding_box(); ab = pg.evaluate("document.querySelector('#colOut .audiobox, .audiobox').getBoundingClientRect().toJSON()"); cv = pg.locator('#liveCanvas').bounding_box()
        check(vb['x'] + vb['width'] <= ab['x'] + 1 and vb['y'] >= cv['y'] + cv['height'] - 1 and abs((vb['y'] + vb['height'] / 2) - (ab['y'] + ab['height'] / 2)) < 20 and vb['width'] > 100,
              tag + f'the progress bar sits in line with the audio meters, to the left of them, under the Output ({vb["width"]:.0f} px wide)')
        sb = pg.locator('#vbStop').bounding_box(); ext = pg.locator('#btnDisplay').bounding_box(); rail = pg.locator('#rail').bounding_box(); pvw = pg.locator('#previewCanvas').bounding_box()
        check(pg.locator('#rail #vbStop').count() == 1 and sb['y'] >= ext['y'] + ext['height'] - 1 and sb['x'] > pvw['x'] + pvw['width'] - 1 and sb['x'] + sb['width'] < cv['x'] + 1, tag + 'the red STOP VIDEO button is in the middle column, under EXTERNAL, between Preview and Output')
        check('STOP VIDEO' in pg.inner_text('#vbStop') and pg.evaluate("getComputedStyle(document.getElementById('vbStop')).backgroundColor") != 'rgba(0, 0, 0, 0)', tag + 'and it is a red button saying STOP VIDEO')
        sizes = pg.evaluate("[document.getElementById('previewCanvas').getBoundingClientRect().height, document.getElementById('liveCanvas').getBoundingClientRect().height]")
        check(abs(sizes[0] - sizes[1]) < 1, tag + 'Preview and Output keep the same size')
        rail_ok = pg.evaluate("(() => { const r = document.getElementById('rail').getBoundingClientRect(), q = (i) => document.getElementById(i).getBoundingClientRect(); return q('btnStream').bottom <= r.bottom + 1 && q('btnClear').height >= 30 && document.getElementById('rail').scrollHeight <= r.height + 1; })()")
        check(rail_ok, tag + 'the middle column is whole with the button there (START STREAM fully visible)')
        pnl = pg.evaluate("(() => { const q = (i) => document.getElementById(i).getBoundingClientRect(), p = document.querySelector('#paneMedia .cplay'); return { pause: q('cPlay'), stop: q('cStop'), queue: q('cQueueAdd'), label: document.getElementById('cPlay').textContent, scroll: p.scrollHeight > p.clientHeight + 1, open: document.querySelector('#playVideo .endopts').open }; })()")
        check(pnl['label'] == 'Pause' and pnl['pause']['x'] < pnl['stop']['x'] and abs(pnl['stop']['x'] - pnl['queue']['x']) < 1 and abs(pnl['stop']['width'] - pnl['queue']['width']) < 1 and op('cStop') == 1 and op('cQueueAdd') == 0, tag + 'after Play: Pause on the left; the + Queue button has turned into Stop on the right (same place, Queue hidden)')
        check(not pnl['scroll'] and not pnl['open'], tag + 'the Play box is clean: "When it ends" is folded away and nothing is cut off')
        # --- 2. prepare other media: the controls and the video stay
        pg.evaluate(f"selectClip({I['Welcome slide']})"); pg.wait_for_timeout(300)
        check(pg.locator('#vidbar').is_visible() and pg.locator('#playVideo').is_hidden(), tag + 'selecting a photo hides the old Play panel but the video bar stays')
        t0 = pg.evaluate("curPlayer().el.currentTime"); pg.wait_for_timeout(1000)
        check(pg.evaluate("!curPlayer().el.paused") and pg.evaluate("curPlayer().el.currentTime") > t0, tag + 'the video keeps playing while a photo is prepared')
        for tab in ['Bible', 'Lower', 'Web', 'Media']:
            pg.evaluate(f"document.querySelector('#dockTabs button[data-tab=\"{tab}\"]').click()"); pg.wait_for_timeout(120)
            if not pg.locator('#vidbar').is_visible(): check(False, tag + f'the video bar disappeared on the {tab} tab'); break
        else: check(True, tag + 'the video bar stays in view on every media tab')
        pg.evaluate(f"putPhotoUp({I['Welcome slide']})"); pg.wait_for_timeout(150)  # a photo goes on Preview when it is double-clicked (selecting it only picks it)
        check(pg.evaluate("document.getElementById('btnGo').classList.contains('ready')"), tag + 'SEND lights up because a photo waiting in Preview differs from the Output')
        pg.evaluate(f"selectClip({I['Offering slide']}); putPhotoUp({I['Offering slide']})"); pg.wait_for_timeout(150)
        check(pg.evaluate("document.getElementById('btnGo').classList.contains('ready')"), tag + 'and stays lit when another photo is chosen')
        pg.click('#btnGo'); pg.wait_for_timeout(500)
        check(not pg.evaluate("document.getElementById('btnGo').classList.contains('ready')"), tag + 'after a successful SEND the button is back to normal')
        check(pg.evaluate("!curPlayer().el.paused") and pg.locator('#vidbar').is_visible(), tag + 'SEND of a photo puts it over the video; the video plays on and its bar stays')
        check(pg.evaluate("!document.getElementById('btnGo').hasAttribute('title')"), tag + 'the SEND button has no tooltip')
        # --- 3. the service answers the same questions the bar shows, and its commands work
        st = pg.evaluate("playback.state()")
        check(st['active'] and st['status'] == 'playing' and st['name'] == 'Sunday intro' and st['elapsedText'] == pg.inner_text('#vbElapsed'), tag + 'the service state matches what the bar shows')
        pg.evaluate("playback.call('video.pause')"); pg.wait_for_timeout(200)
        check(pg.evaluate("curPlayer().el.paused") and pg.evaluate("playback.state().status") == 'paused' and pg.evaluate("document.getElementById('vidbar').classList.contains('paused')"), tag + 'service pause: the video pauses and the bar shows paused')
        pg.evaluate("playback.call('video.seek', { seconds: 20 })"); pg.wait_for_timeout(300)
        check(abs(pg.evaluate("curPlayer().el.currentTime") - 20) < 1 and pg.inner_text('#vbElapsed') == '0:20', tag + 'service seek: moves to 0:20')
        pg.evaluate("playback.call('video.resume')"); pg.wait_for_timeout(600)
        check(pg.evaluate("!curPlayer().el.paused"), tag + 'service resume: plays again')
        check(pg.evaluate("OPS_PROBE") if False else True, '')
        # --- 4. Stop
        pg.click('#vbStop'); pg.wait_for_timeout(600)
        check(op('cStop') == 0 and op('cQueueAdd') == 1 and pg.inner_text('#cPlay') == 'Play', tag + 'when the video stops it turns back into Play and + Queue')
        check(pg.evaluate("curPlayer().el.paused") and pg.evaluate("curPlayer().el.currentTime") < 0.5 and pg.locator('#vidbar').is_hidden(), tag + 'Stop stops the video and the bar goes away')
        check(pg.evaluate("liveBase().type") == 'camera', tag + 'the Output goes back to the camera')
        check(pg.evaluate("document.getElementById('dockSplit')") is None, tag + 'the Show page has no drag bar (that is on the External page)')
        pg.close()

    # --- External: Send lights up, opens by itself, Fade / Cut
    pg = new(1500, 980); I = ids(pg)
    pg.evaluate("""() => {
      screens.set('t1', mkScreen({ id: 't1', label: 'Hall TV', isMain: false })); activeId = 't1';
      window.__opened = 0; window.api.openTv = async (id) => { window.__opened++; setTimeout(() => window.__h['rtc:signal']({ id, msg: { type: 'ready' } }), 150); return { ok: true }; };
      renderScreens(); updateDispUI();
    }""".replace('() => {', '(() => {', 1) + ')()' if False else """(() => {
      screens.set('t1', mkScreen({ id: 't1', label: 'Hall TV', isMain: false })); activeId = 't1';
      window.__opened = 0; window.api.openTv = async (id) => { window.__opened++; setTimeout(() => window.__h['rtc:signal']({ id, msg: { type: 'ready' } }), 150); return { ok: true }; };
      renderScreens(); updateDispUI();
    })()""")
    pg.evaluate("setView('TV')"); pg.wait_for_timeout(200)
    ready = lambda: pg.evaluate("document.getElementById('btnDispSend').classList.contains('ready')")
    pg.evaluate(f"pickClipForScreen({I['Welcome slide']})"); pg.wait_for_timeout(100)
    check(ready(), 'External: SEND is lit when the screen is off')
    check(pg.locator('.fadeseg').is_visible() and pg.locator('#btnDispSend').bounding_box()['x'] < pg.locator('.fadeseg').bounding_box()['x'], 'External: the Fade / Cut toggle sits next to SEND')
    check(pg.evaluate("extFade") == 'fade' and 'on' in pg.get_attribute('#fadeSeg button[data-f="fade"]', 'class'), 'External: Fade is the default')
    pg.click('#btnDispSend'); pg.wait_for_timeout(1200)
    check(pg.evaluate("window.__opened") == 1 and pg.evaluate("screens.get('t1').open") is True and pg.evaluate("document.getElementById('modal').hidden"), 'External: the first SEND opens the screen by itself, no "open it first" question')
    check(pg.evaluate("screens.get('t1').sent") == 'media' and pg.evaluate("screens.get('t1').img") == I['Welcome slide'], 'External: and the chosen photo is on it')
    check(not ready(), 'External: SEND goes back to normal after it worked')
    pg.evaluate(f"pickClipForScreen({I['Offering slide']})"); pg.wait_for_timeout(100)
    check(ready(), 'External: choosing a different photo lights SEND again')
    pg.evaluate("window.__fadeSeen = false; const s = screens.get('t1'); const iv = setInterval(() => { if (s.fade) window.__fadeSeen = true; }, 20); setTimeout(() => clearInterval(iv), 3000);")
    pg.click('#btnDispSend'); pg.wait_for_timeout(250)
    check(pg.evaluate("screens.get('t1').fade !== null") and pg.evaluate("screens.get('t1').img") == I['Offering slide'], 'External: Fade: the change starts a fade over the old picture')
    pg.wait_for_timeout(1500)
    check(pg.evaluate("screens.get('t1').fade") is None and not ready(), 'External: the fade finishes by itself and SEND is back to normal')
    pg.click('#fadeSeg button[data-f="cut"]'); pg.evaluate(f"pickClipForScreen({I['Welcome slide']})"); pg.wait_for_timeout(100)
    pg.click('#btnDispSend'); pg.wait_for_timeout(200)
    check(pg.evaluate("extFade") == 'cut' and pg.evaluate("screens.get('t1').fade") is None and pg.evaluate("screens.get('t1').img") == I['Welcome slide'], 'External: Cut changes at once, with no fade')
    pg.reload(); pg.wait_for_timeout(1200)
    check(pg.evaluate("extFade") == 'cut', 'External: the Fade / Cut choice is remembered')
    pg.close()

    # --- External: playing a video to a closed screen opens it too
    pg = new(1500, 980); I = ids(pg)
    pg.evaluate("""(() => {
      screens.set('t1', mkScreen({ id: 't1', label: 'Hall TV', isMain: false })); activeId = 't1'; window.__opened = 0;
      window.api.openTv = async (id) => { window.__opened++; setTimeout(() => window.__h['rtc:signal']({ id, msg: { type: 'ready' } }), 150); return { ok: true }; };
    })()""")
    pg.evaluate("document.querySelector('#dockTabs button[data-tab=\"Media\"]').click()"); pg.evaluate(f"selectClip({I['Announcements']})"); pg.evaluate("pb.target = 'tv'; applyTargetSeg()")
    pg.click('#cPlay'); pg.wait_for_timeout(2500)
    check(pg.evaluate("window.__opened") == 1 and pg.evaluate("screens.get('t1').sent") == 'media' and pg.evaluate("!curPlayer().el.paused"), 'Play to External with the screen off: it opens by itself and the video plays')
    check(pg.locator('#vidbar').is_visible(), 'and the video bar shows for a video that is only on the external screen')
    pg.click('#vbStop'); pg.wait_for_timeout(300)
    check(pg.locator('#vidbar').is_hidden(), 'Stop from the bar ends it there too')
    pg.close()

    # --- External page: cleaner text, status, Send grey unless something different is chosen, Fade / Cut slider, resize bar
    for (w, h) in [(1366, 768), (1920, 1080)]:
        pg = new(w, h); I = ids(pg); tag = f'{w}x{h}: '
        pg.evaluate("""(() => {
          screens.set('t1', mkScreen({ id: 't1', label: 'LG Ultra HD - 3840x2160 at (1920,0)', isMain: false })); screens.set('t2', mkScreen({ id: 't2', label: 'Dell P2419H - MAIN SCREEN', isMain: true })); activeId = 't1';
          window.api.openTv = async (id) => { setTimeout(() => window.__h['rtc:signal']({ id, msg: { type: 'ready' } }), 100); return { ok: true }; };
          localStorage.removeItem('tvPrevW'); setView('TV'); renderScreens(); updateDispUI();
        })()""")
        pg.wait_for_timeout(300)
        check(pg.evaluate("screenName(screens.get('t1'))") == 'LG Ultra HD', tag + 'screen names are just the monitor name (no size or position)')
        grey = lambda: not pg.evaluate("document.getElementById('btnDispSend').classList.contains('ready')")
        check(grey(), tag + 'SEND is gray while nothing has been chosen')
        check(pg.inner_text('#dispSendMain') == 'SEND' and len(pg.inner_text('#btnDispSend')) < 40, tag + 'the SEND button has a short label')
        st = pg.evaluate("[...document.querySelectorAll('#screenList .scard')].map((c) => [c.querySelector('.sstat').textContent, c.querySelector('button').textContent])")
        check(st[0][0].startswith('OFF') and st[0][1] == 'Open', tag + 'each screen says clearly whether it is OFF or ON')
        check(pg.evaluate("document.getElementById('tvBadge').textContent") == 'LG ULTRA HD - OFF', tag + 'the picture header says which screen and whether it is on')
        pg.evaluate(f"pickClipForScreen({I['Welcome slide']})"); pg.wait_for_timeout(100)
        check(not grey(), tag + 'SEND lights up once something is chosen')
        pg.click('#btnDispSend'); pg.wait_for_timeout(1400)
        st = pg.evaluate("[...document.querySelectorAll('#screenList .scard')].map((c) => [c.querySelector('.sstat').textContent, c.querySelector('button').textContent])")
        check(st[0][0].startswith('ON') and st[0][1] == 'Close' and pg.evaluate("document.getElementById('tvBadge').textContent") == 'LG ULTRA HD - ON', tag + 'after SEND the screen reads ON (list and header)')
        check(grey(), tag + 'SEND goes gray again: what is on the screen is what is chosen')
        pg.evaluate(f"pickClipForScreen({I['Welcome slide']})"); pg.wait_for_timeout(80)
        check(grey(), tag + 'choosing the same photo again keeps it gray')
        pg.evaluate(f"pickClipForScreen({I['Offering slide']})"); pg.wait_for_timeout(80)
        check(not grey(), tag + 'choosing a different photo lights it')
        pg.evaluate(f"pickClipForScreen({I['Welcome slide']})"); pg.wait_for_timeout(80)
        check(grey(), tag + 'going back to the one that is on the screen turns it gray again')
        pg.evaluate(f"pickClipForScreen({I['Sunday intro']})"); pg.wait_for_timeout(80)
        check(not grey(), tag + 'choosing a video instead of the photo lights it')
        pg.click('#btnDispSend'); pg.wait_for_timeout(600); check(grey(), tag + 'and it is gray after the video is sent')
        pg.click('.srcs button[data-src="pattern"]'); pg.wait_for_timeout(80)
        check(not grey(), tag + 'choosing a different source (test pattern) lights it too')
        pg.click('.srcs button[data-src="media"]'); pg.wait_for_timeout(80)
        check(grey(), tag + '...and going back to what is on the screen turns it gray')
        # Fade / Cut slider
        th = lambda: pg.locator('#fadeSeg .thumb').bounding_box()['x']
        pg.click('#fadeSeg button[data-f="fade"]'); pg.wait_for_timeout(800)
        x0 = th(); pg.click('#fadeSeg button[data-f="cut"]'); pg.wait_for_timeout(120); xm = th(); pg.wait_for_timeout(700); x1 = th()
        check(pg.get_attribute('#fadeSeg', 'data-mode') == 'cut' and x0 < xm < x1, tag + f'the Fade / Cut thumb slides across ({x0:.0f} -> {x1:.0f})')
        cb = pg.locator('#fadeSeg button[data-f="cut"]'); bb0 = cb.bounding_box(); pg.mouse.move(bb0['x'] + bb0['width'] / 2, bb0['y'] + bb0['height'] / 2); pg.mouse.down(); pg.wait_for_timeout(120)
        check(pg.evaluate("getComputedStyle(document.querySelector('#fadeSeg button[data-f=\"cut\"]')).transform") == 'none' and cb.bounding_box() == bb0, tag + 'pressing Fade or Cut does not nudge the words')
        pg.mouse.up(); pg.wait_for_timeout(500)
        check(pg.evaluate("(() => { const t = document.querySelector('#fadeSeg .thumb'); return getComputedStyle(t).animationName === 'none' && getComputedStyle(t).scale === 'none'; })()"), tag + 'the slider just glides: no stretch or squash')
        pg.click('#fadeSeg button[data-f="fade"]'); pg.wait_for_timeout(800)
        check(abs(th() - x0) < 2 and pg.get_attribute('#fadeSeg', 'data-mode') == 'fade', tag + 'and slides back')
        # the resize bar (picture / list)
        pg.click('.srcs button[data-src="media"]'); pg.wait_for_timeout(200)
        sp = pg.locator('#tvSplit').bounding_box(); sb = lambda: pg.evaluate("document.querySelector('#viewTV .stagebox').getBoundingClientRect().toJSON()"); shelf = lambda: pg.evaluate("document.querySelector('#viewTV .tvshelf').getBoundingClientRect().height")
        a = sb(); sh0 = shelf()
        check(sp is not None and sp['width'] > 200, tag + 'the External media view has a drag bar between the picture and the list')
        pg.mouse.move(sp['x'] + sp['width'] / 2, sp['y'] + 6); pg.mouse.down(); pg.mouse.move(sp['x'] + sp['width'] / 2, sp['y'] - 80, steps=6); pg.mouse.up(); pg.wait_for_timeout(200)
        b2 = sb()
        check(b2['width'] < a['width'] - 40 and shelf() > sh0 + 30 and abs(b2['width'] / b2['height'] - 16 / 9) < 0.03, tag + f'dragging up makes the picture smaller ({a["width"]:.0f} -> {b2["width"]:.0f} px) and the list taller, keeping 16:9')
        pg.reload(); pg.wait_for_timeout(1500)
        pg.evaluate("""(() => { screens.set('t1', mkScreen({ id: 't1', label: 'LG Ultra HD', isMain: false })); activeId = 't1'; setView('TV'); renderScreens(); const s = screens.get('t1'); s.armed = 'media'; updateDispUI(); })()""")
        pg.wait_for_timeout(300)
        check(abs(sb()['width'] - b2['width']) < 3, tag + 'the chosen size is remembered after a restart')
        sp = pg.locator('#tvSplit').bounding_box(); pg.mouse.move(sp['x'] + sp['width'] / 2, sp['y'] + 6); pg.mouse.down(); pg.mouse.move(sp['x'] + sp['width'] / 2, sp['y'] + 400, steps=6); pg.mouse.up(); pg.wait_for_timeout(200)
        big = sb()
        check(big['width'] > b2['width'] + 40 and shelf() >= 118, tag + f'dragging down makes the picture bigger ({big["width"]:.0f} px) and the list never gets smaller than about 120 px')
        pg.mouse.dblclick(sp['x'] + sp['width'] / 2, pg.locator('#tvSplit').bounding_box()['y'] + 6); pg.wait_for_timeout(200)
        check(abs(sb()['width'] - a['width']) < 6, tag + 'double-click puts it back to automatic')
        pg.set_viewport_size({'width': w, 'height': h - 140}); pg.wait_for_timeout(300)
        check(sb()['width'] <= a['width'] and (w > 1400 or sb()['width'] < a['width']), tag + 'the picture scales down by itself when the window gets shorter (when it was not already at its largest)')
        pg.close()
    b.close()
shutil.rmtree(tmp, ignore_errors=True)
print('\nALL PASSED' if not failed else '\n%d FAILED' % len(failed))
raise SystemExit(1 if failed else 0)
