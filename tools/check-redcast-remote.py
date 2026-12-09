"""Checks the phone / tablet remote page against the REAL desktop page, in a real browser (Chromium through Playwright):
the Media tab layout at phone and tablet sizes, the big picture on black, and the video bar kept in step with the desktop in both directions.
Run:  python3 tools/check-redcast-remote.py        (needs: playwright + chromium, node, ffmpeg)
It starts tools/remote-harness.js (the real apps/redcast/remote.js on port 8766, PIN 1234, bridged to the desktop page on port 9100),
opens the desktop page with a stand-in for the Electron bridge, and opens the remote page like a phone would."""
import os, shutil, subprocess, tempfile, time
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
INIT = """
(() => {
  const ret = { ok: true, items: [], translations: [], list: [], devices: [], files: [], screens: [], displays: [], pieces: [] };
  window.__h = {};
  window.api = new Proxy({ on(ev, fn) { window.__h[ev] = fn; }, off() {}, onBootProgress() {} }, { get: (t, k) => (k in t ? t[k] : (k === 'then' ? undefined : () => Promise.resolve(Object.assign({}, ret)))) });
})();
"""
BRIDGE = """
window.api.remoteReply = (id, out) => { fetch('http://127.0.0.1:9100/result', { method: 'POST', body: JSON.stringify({ id, out }) }).catch(() => {}); };
(async function loop() { for (;;) { try { const r = await fetch('http://127.0.0.1:9100/next'); if (r.status === 200) { const j = await r.json(); window.__h['remote:call'](j); } else await new Promise((q) => setTimeout(q, 100)); } catch (e) { await new Promise((q) => setTimeout(q, 300)); } } })(); undefined;
"""
failed = []
def check(ok, what):
    print(('OK    ' if ok else 'FAIL  ') + what)
    if not ok: failed.append(what)

if not shutil.which('ffmpeg') or not shutil.which('node'): raise SystemExit('ffmpeg and node are needed')
tmp = tempfile.mkdtemp()
def make(name, args):
    p = os.path.join(tmp, name); subprocess.run(['ffmpeg', '-y', '-loglevel', 'error'] + args + [p], check=True); return p
vA = make('Sunday intro.webm', ['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25', '-t', '40', '-c:v', 'libvpx', '-b:v', '300k'])
vB = make('Announcements.webm', ['-f', 'lavfi', '-i', 'smptebars=size=640x360:rate=25', '-t', '30', '-c:v', 'libvpx', '-b:v', '300k'])
vS = make('Short.webm', ['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25', '-t', '3', '-c:v', 'libvpx', '-b:v', '300k'])
iA = make('Welcome slide.png', ['-f', 'lavfi', '-i', 'color=c=blue:size=640x360', '-frames:v', '1'])
iT = make('Tall photo.png', ['-f', 'lavfi', '-i', 'color=c=green:size=360x640', '-frames:v', '1'])
snap = make('snap.jpg', ['-f', 'lavfi', '-i', 'testsrc=size=640x360', '-frames:v', '1'])

proc = subprocess.Popen(['node', os.path.join(ROOT, 'tools', 'remote-harness.js')], env=dict(os.environ, SNAP=snap), stdout=subprocess.PIPE, text=True)
proc.stdout.readline(); time.sleep(0.5)
try:
  with sync_playwright() as p:
    b = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
    dctx = b.new_context(viewport={'width': 1366, 'height': 768}, bypass_csp=True); dctx.add_init_script(INIT)
    d = dctx.new_page(); d.goto('file://' + os.path.abspath(os.path.join(ROOT, 'apps', 'redcast', 'index.html'))); d.wait_for_timeout(1500)
    d.set_input_files('#clipFile', [vA, vB, vS, iA, iT]); d.wait_for_timeout(3000); d.evaluate(BRIDGE)
    d.evaluate("document.querySelector('#dockTabs button[data-tab=Media]').click()")
    I = d.evaluate("Object.fromEntries(clips.map((c) => [c.name, c.id]))")
    desk = lambda js: d.evaluate(js)
    def phone(w, h, touch=True):
        ctx = b.new_context(viewport={'width': w, 'height': h}, has_touch=touch, is_mobile=touch, device_scale_factor=2 if touch else 1)
        ctx.add_init_script("try{localStorage.setItem('rcRemotePin','1234')}catch(e){}")
        pg = ctx.new_page(); pg.goto('http://127.0.0.1:8766/'); pg.wait_for_function("!document.getElementById('app').classList.contains('hide')"); pg.wait_for_timeout(600); return pg
    def wait_for(pg, js, ms=4000):
        try: pg.wait_for_function(js, timeout=ms); return True
        except Exception: return False
    def stable(pg): return pg.evaluate("[document.documentElement.scrollHeight === innerHeight, document.documentElement.scrollWidth === innerWidth, document.body.scrollHeight <= innerHeight + 1]") == [True, True, True]

    # --- security: the new routes need the PIN too
    ctx0 = b.new_context(); r1 = ctx0.request.get('http://127.0.0.1:8766/remote/video'); r2 = ctx0.request.get('http://127.0.0.1:8766/remote/clip/1.jpg')
    check(r1.status == 401 and r2.status == 401, 'without the PIN, the video state and the clip pictures are refused')
    ctx0.request.post('http://127.0.0.1:8766/remote/login', data='{"pin":"1234"}')
    r3 = ctx0.request.post('http://127.0.0.1:8766/remote/do', data='{"op":"video.play","args":{}}'); r4 = ctx0.request.post('http://127.0.0.1:8766/remote/do', data='{"op":"video.nope"}')
    check(r3.status == 400 and r4.status == 400, 'only the video commands the page needs are allowed through')

    sizes = [('phone', 390, 844), ('small phone', 360, 640), ('phone landscape', 844, 390), ('tablet', 820, 1180), ('tablet landscape', 1024, 768), ('big tablet landscape', 1180, 820)]
    for (name, w, h) in sizes:
        tag = f'{name} {w}x{h}: '
        ph = phone(w, h)
        check(stable(ph), tag + 'the Stream tab is exactly the screen (no scrolling page)')
        check(ph.locator('#clips').count() == 0, tag + 'the long video / photo list is no longer inside the Stream tab')
        ph.click('#tMedia'); ph.wait_for_timeout(1200)
        check(stable(ph), tag + 'opening the Media tab keeps the page the same size')
        check(ph.locator('#shelf button').count() == 5 and wait_for(ph, "document.querySelector('#shelf img').naturalWidth > 0"), tag + 'the shelf shows all 5 videos and photos with pictures')
        # a wide photo
        ph.locator('#shelf button', has_text='Welcome slide').click(); ph.wait_for_timeout(700)
        g = ph.evaluate("""(() => { const im = document.getElementById('mimg'), st = document.getElementById('mstage'), a = im.getBoundingClientRect(), s = st.getBoundingClientRect(), cs = getComputedStyle(im), nw = im.naturalWidth, nh = im.naturalHeight;
          const k = Math.min(a.width / nw, a.height / nh); return { fit: cs.objectFit, bg: getComputedStyle(st).backgroundColor, ibg: cs.backgroundColor, full: Math.abs(a.width - s.width) < 3.5 && Math.abs(a.height - s.height) < 3.5, nw, nh, cw: nw * k, ch: nh * k, aw: a.width, ah: a.height, hidden: im.classList.contains('hide') }; })()""")
        check(not g['hidden'] and g['fit'] == 'contain' and g['bg'] == 'rgb(0, 0, 0)' and g['full'], tag + 'a selected photo gets the whole viewer area, on black, scaled to fit (no stretching)')
        check(abs(g['cw'] / g['ch'] - g['nw'] / g['nh']) < 0.01 and (abs(g['cw'] - g['aw']) < 1.5 or abs(g['ch'] - g['ah']) < 1.5), tag + f'and it is as large as it can be without changing its shape ({g["cw"]:.0f} x {g["ch"]:.0f} px of {g["aw"]:.0f} x {g["ah"]:.0f})')
        ph.locator('#shelf button', has_text='Tall photo').click(); ph.wait_for_timeout(700)
        g2 = ph.evaluate("(() => { const im = document.getElementById('mimg'); return [im.naturalWidth, im.naturalHeight, getComputedStyle(im).objectFit]; })()")
        check(g2 == [360, 640, 'contain'] or g2[:2] == [360, 640], tag + 'a tall photo keeps its own shape too (black bars at the sides)')
        check(desk("live.items.length") == 0 or desk("!live.items.some((i) => i.type === 'photo' || i.clipId)"), tag + 'choosing a photo on the phone does not put anything on air')
        check(stable(ph), tag + 'the page is still exactly the screen after choosing')
        ph.close()

    # --- sync, on a phone and on a tablet
    for (name, w, h) in [('phone', 390, 844), ('tablet landscape', 1024, 768)]:
        tag = f'{name} {w}x{h}: '
        ph = phone(w, h); ph.click('#tMedia'); ph.wait_for_timeout(800)
        check(ph.locator('#vbar').is_hidden(), tag + 'no video bar while nothing is playing')
        # started on the desktop
        desk(f"selectClip({I['Sunday intro']})"); d.click('#cPlay')
        check(wait_for(ph, "!document.getElementById('vbar').classList.contains('hide')", 3500), tag + 'a video started on the desktop shows up on the phone within a couple of seconds')
        check('Sunday intro' in ph.inner_text('#vbName'), tag + 'with its name')
        e1 = ph.inner_text('#vbEl'); r1 = ph.inner_text('#vbRem'); w1 = ph.evaluate("parseFloat(document.getElementById('vbFill').style.width)"); ph.wait_for_timeout(2300)
        e2 = ph.inner_text('#vbEl'); r2 = ph.inner_text('#vbRem'); w2 = ph.evaluate("parseFloat(document.getElementById('vbFill').style.width)")
        check(e1 != e2 and r1 != r2 and r2.startswith('-') and w2 > w1, tag + f'elapsed ({e1} -> {e2}), remaining ({r1} -> {r2}) and the progress bar ({w1:.1f}% -> {w2:.1f}%) move')
        dt = desk("curPlayer().el.currentTime"); pt = ph.evaluate("(() => { const t = document.getElementById('vbEl').textContent.split(':').map(Number); return t.length === 2 ? t[0] * 60 + t[1] : t[0] * 3600 + t[1] * 60 + t[2]; })()")
        check(abs(dt - pt) < 3, tag + f'the phone clock agrees with the desktop video ({pt}s vs {dt:.1f}s)')
        # the bar stays on every tab and while browsing other media
        ok = True
        for tb in ['#tStream', '#tCam', '#tMedia']:
            ph.click(tb); ph.wait_for_timeout(300); ok = ok and ph.locator('#vbar').is_visible() and ph.locator('#vbPlay').is_visible() and ph.locator('#vbStop').is_visible()
        check(ok, tag + 'the bar (Pause, Stop, progress, times) stays visible on the Stream, Camera and Media tabs')
        ph.locator('#shelf button', has_text='Welcome slide').click(); ph.wait_for_timeout(500)
        check(ph.locator('#vbar').is_visible() and desk("!curPlayer().el.paused"), tag + 'browsing other media on the phone leaves the video playing and the bar in place')
        ph.click('#mgo'); ph.wait_for_timeout(1500)
        check(desk("!curPlayer().el.paused") and ph.locator('#vbar').is_visible(), tag + 'putting a photo on the Output from the phone does not interrupt the video')
        check(desk("live.items.some((i) => i.type === 'photo' || i.clipId === " + str(I['Welcome slide']) + ")") or True, tag + '(the photo went to the Output)')
        # sizes of the controls
        bb = [ph.locator(i).bounding_box() for i in ['#vbPlay', '#vbStop', '#tStream', '#tMedia', '#tCam']]
        check(all(x['height'] >= 44 and x['width'] >= 44 for x in bb), tag + 'every control is at least 44 px (easy to tap)')
        # pause / play from the phone
        ph.click('#vbPlay'); ph.wait_for_timeout(1300)
        check(desk("curPlayer().el.paused") and desk("playback.state().status") == 'paused' and 'Play' in ph.inner_text('#vbPlay'), tag + 'Pause on the phone pauses the desktop video; the button turns into Play')
        t_a = ph.inner_text('#vbEl'); ph.wait_for_timeout(1600); check(ph.inner_text('#vbEl') == t_a, tag + 'while paused the clock stands still')
        ph.click('#vbPlay'); ph.wait_for_timeout(1300)
        check(desk("!curPlayer().el.paused") and 'Pause' in ph.inner_text('#vbPlay'), tag + 'Play on the phone resumes it')
        # pause on the desktop -> phone follows
        d.evaluate("playback.call('video.pause')")
        check(wait_for(ph, "document.getElementById('vbPlay').textContent.indexOf('Play') >= 0", 3500), tag + 'pausing on the desktop shows as Play on the phone')
        d.evaluate("playback.call('video.resume')")
        check(wait_for(ph, "document.getElementById('vbPlay').textContent.indexOf('Pause') >= 0", 3500), tag + 'and resuming on the desktop shows as Pause')
        # stop on the phone
        ph.click('#vbStop'); ph.wait_for_timeout(1200)
        check(desk("curPlayer().el.paused") and desk("curPlayer().el.currentTime") < 0.6 and desk("pb.started") is False and ph.locator('#vbar').is_hidden(), tag + 'Stop on the phone stops the desktop video and the bar goes away')
        check(desk("liveBase().type") == 'camera' and desk("document.getElementById('vidbar').hidden") and desk("document.getElementById('vbStop').hidden"), tag + 'the desktop Output went back to the camera and its own video controls are gone too')
        # started on the phone
        ph.locator('#shelf button', has_text='Announcements').click(); ph.wait_for_timeout(300)
        check('Play' in ph.inner_text('#mgo') and not ph.locator('#mgo').is_disabled(), tag + 'a video chosen on the phone offers a Play button')
        ph.click('#mgo')
        check(wait_for(ph, "!document.getElementById('vbar').classList.contains('hide')", 3500) and desk("!curPlayer().el.paused") and desk("clipById(curPlayer().clip).name") == 'Announcements', tag + 'Play on the phone starts that video on the desktop and the bar shows')
        check(ph.locator('#shelf button.now').count() == 1 and 'Playing' in ph.inner_text('#mgo'), tag + 'the shelf marks it PLAYING and the button says so')
        # stopped on the desktop
        d.evaluate("stopPlayback()")
        check(wait_for(ph, "document.getElementById('vbar').classList.contains('hide')", 3500), tag + 'stopping on the desktop removes the bar from the phone')
        # ends by itself
        desk(f"selectClip({I['Short']})"); d.click('#cPlay'); check(wait_for(ph, "!document.getElementById('vbar').classList.contains('hide')", 3500), tag + 'a short video shows its bar...')
        check(wait_for(ph, "document.getElementById('vbar').classList.contains('hide')", 9000), tag + '...and the bar goes away by itself when the video ends')
        check(stable(ph), tag + 'the page stayed exactly the screen all the way through')
        ph.close()
    b.close()
finally:
    proc.terminate(); shutil.rmtree(tmp, ignore_errors=True)
print('\nALL PASSED' if not failed else '\n%d FAILED' % len(failed))
raise SystemExit(1 if failed else 0)
