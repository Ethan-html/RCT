"""Checks Camera 2 (optional second camera: another camera on this PC, or a phone paired with a QR code) in a real browser (Chromium through Playwright).
Run:  python3 tools/check-redcast-cam2.py        (needs:  pip install playwright   and   playwright install chromium;  node for the phone part)
 1. Off by default: no Camera 2 button, no card body, nothing opened. The Camera / Screen buttons still behave as before.
 2. Switched on: the Camera 2 button appears; with no camera 2 chosen, pressing it explains instead of putting a dead picture on Preview.
 3. A second camera on this PC (Chromium's fake camera): it is drawn on Preview and on the Output, and switching it off puts everything back on Camera 1.
 4. A phone: the REAL phonecam.js runs over https, the REAL phone page opens in a second browser tab with a fake camera, calls in with its offer,
    the screen's answer goes back, video flows (WebRTC on this machine), and Camera 2 shows it on the Output. A wrong code is refused.
 5. Lost picture: when the phone stops, Camera 2 is marked lost; if it was on the Output, the Output goes back to Camera 1 by itself after 5 seconds.
The Electron bridge (window.api) is a stand-in (see INIT); the phone part talks to tools/phonecam-harness.js."""
import os, json, time, subprocess, urllib.request
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE = 'file://' + os.path.join(HERE, '..', 'apps', 'redcast', 'index.html')
INIT = """
(() => {
  const ret = { ok: true, items: [], translations: [], list: [], devices: [], files: [], screens: [], displays: [], pieces: [] };
  window.__h = {}; window.__replies = {}; window.__calls = [];
  const own = {
    on(ev, fn) { window.__h[ev] = fn; }, off() {}, onBootProgress() {},
    remoteReply(id, data) { window.__replies[id] = data === undefined ? null : data; },
    phonecamStart() { window.__calls.push('start'); return Promise.resolve(window.__phone || { ok: true, url: 'https://192.168.1.50:8768/#t=' + 'a'.repeat(32), ips: ['192.168.1.50'] }); },
    phonecamStop() { window.__calls.push('stop'); return Promise.resolve(true); },
    phonecamOnAir(v) { (window.__air = window.__air || []).push(!!v); },
    phonecamReset() { window.__calls.push('reset'); return Promise.resolve({}); },
    camRelease() { return Promise.resolve({ released: false }); },
    listDisplays() { return Promise.resolve([]); },
  };
  window.api = new Proxy(own, { get: (t, k) => (k in t ? t[k] : (k === 'then' ? undefined : () => Promise.resolve(Object.assign({}, ret)))) });
})();
"""
failed = []
def check(ok, what):
    print(('OK    ' if ok else 'FAIL  ') + what)
    if not ok: failed.append(what)
def get(path):
    return json.loads(urllib.request.urlopen('http://127.0.0.1:9777' + path, timeout=10).read())
def post(path, obj):
    rq = urllib.request.Request('http://127.0.0.1:9777' + path, data=json.dumps(obj).encode(), method='POST')
    return json.loads(urllib.request.urlopen(rq, timeout=10).read())
def pixel(pg, canvas='liveCanvas'):  # share of bright pixels in a canvas (the fake camera is a black picture with a clock, a moving ball and white corner squares)
    return pg.evaluate("""(id) => { const c = document.getElementById(id), x = c.getContext('2d'); const d = x.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 300) n++; return [n / (d.length / 4)]; }""", canvas)
def lit(c): return c[0] > 0.002

with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-fake-device-for-media-stream=device-count=2', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
    ctx = b.new_context(viewport={'width': 1500, 'height': 980}, ignore_https_errors=True)
    ctx.grant_permissions(['camera'])
    ctx.add_init_script(INIT)
    def new(clear=True):  # settings are remembered between pages (that is a feature), so every part starts from a clean slate
        pg = ctx.new_page(); pg.goto(PAGE)
        if clear: pg.evaluate("localStorage.clear()"); pg.reload()
        pg.wait_for_timeout(2500); return pg
    def enable(pg, on=True):
        pg.evaluate("(on) => { const e = document.getElementById('cam2Enable'); if (e.checked !== on) e.click(); }", on)

    # 1. off by default
    pg = new()
    check(pg.evaluate("document.getElementById('cam2Enable').checked") is False, 'Camera 2 is off by default')
    check(pg.evaluate("document.getElementById('picCam2').hidden") is True, 'no Camera 2 button on the Show page')
    check(pg.evaluate("document.getElementById('cam2Body').hidden") is True, 'the Camera 2 settings are folded away')
    check(pg.evaluate("cam2Video.srcObject") is None and pg.evaluate("window.__calls.length") == 0, 'nothing was opened and no phone server was started')
    check(pg.evaluate("document.getElementById('picSrcBox').hidden") is False and pg.evaluate("!document.querySelector('#picSeg [data-p=screen]').hidden"), 'Camera / Screen buttons are as before (screen capture is still on by default)')
    pg.evaluate("document.getElementById('capEnable').click()"); pg.wait_for_timeout(200)
    check(pg.evaluate("document.getElementById('picSrcBox').hidden") is True, 'with screen capture off and Camera 2 off the whole picture box is hidden, as before')
    pg.evaluate("document.getElementById('capEnable').click()"); pg.wait_for_timeout(200)

    # 2. switched on, nothing chosen / not connected
    pg.evaluate("openSettings('cam')"); pg.wait_for_timeout(300)
    enable(pg); pg.wait_for_timeout(1500)
    check(pg.evaluate("!document.getElementById('picCam2').hidden"), 'switching it on shows the Camera 2 button')
    check(pg.evaluate("!document.getElementById('cam2Body').hidden"), '...and the Camera 2 settings')
    pg.evaluate("openSettings('cam')"); pg.wait_for_timeout(200)
    pg.screenshot(path='/tmp/cam2-settings.png')
    pg.evaluate("document.getElementById('cam2Source').value = 'phone'; document.getElementById('cam2Source').dispatchEvent(new Event('change'))"); pg.wait_for_timeout(500)
    pg.evaluate("setView('Show')"); pg.wait_for_timeout(200)
    pg.evaluate("document.getElementById('picCam2').click()"); pg.wait_for_timeout(300)
    check('not connected' in pg.inner_text('#mTitle') and pg.evaluate("preview.items.find((i) => isBase(i.type)).type") == 'camera', 'pressing Camera 2 with no phone connected explains, and Preview keeps Camera 1')
    pg.evaluate("closeModal()")
    check(pg.evaluate("window.__calls.includes('start')"), 'choosing "a phone" starts the secure phone link (and only then)')
    pg.close()

    # 3. a second camera on this PC
    pg = new()
    pg.evaluate("openSettings('cam')"); pg.wait_for_timeout(200)
    enable(pg); pg.wait_for_timeout(2500)
    n = pg.evaluate("document.getElementById('cam2Sel').options.length")
    check(n >= 1, f'the "Which camera" list has the other camera ({n}; the main one is left out)')
    check(pg.evaluate("cam2.ready"), 'the second camera is live: ' + pg.evaluate("document.getElementById('cam2Info').textContent"))
    pg.save = None
    pg.reload(); pg.wait_for_timeout(3500)
    check(pg.evaluate("document.getElementById('cam2Enable').checked") and pg.evaluate("cam2.ready"), 'after a restart of the screen Camera 2 is still on and comes back by itself')
    pg.evaluate("setView('Show')"); pg.wait_for_timeout(200)
    pg.evaluate("document.getElementById('picCam2').click()"); pg.wait_for_timeout(600)
    check(pg.evaluate("preview.items.find((i) => isBase(i.type)).type") == 'camera2' and pg.evaluate("document.querySelector('#picSeg [data-p=camera2]').classList.contains('on')"), 'Camera 2 goes to Preview and its button lights up')
    check(lit(pixel(pg, 'previewCanvas')), 'Preview really shows Camera 2 picture %s' % ['%.3f' % x for x in pixel(pg, 'previewCanvas')])
    pg.evaluate("goLive()"); pg.wait_for_timeout(900)
    check(pg.evaluate("liveBaseItem().type") == 'camera2' and lit(pixel(pg, 'liveCanvas')), 'SEND puts Camera 2 on the Output')
    pg.evaluate("clearAll()"); pg.wait_for_timeout(700)
    check(pg.evaluate("liveBaseItem().type") == 'camera2', 'CLEAR ALL keeps the same picture (Camera 2) and only removes what is on top of it')
    pg.evaluate("openSettings('cam')"); enable(pg, False); pg.wait_for_timeout(800)
    check(pg.evaluate("liveBaseItem().type") == 'camera' and pg.evaluate("preview.items.find((i) => isBase(i.type)).type") == 'camera', 'switching Camera 2 off puts Preview and the Output back on Camera 1')
    check(pg.evaluate("cam2Video.srcObject") is None and pg.evaluate("document.getElementById('picCam2').hidden"), '...closes the second camera and hides the button')
    pg.close()

    # 3b. Camera 1 lost while it is on the Output and Camera 2 is live: fade to Camera 2
    pg = new(); pg.evaluate("openSettings('cam')"); enable(pg); pg.wait_for_timeout(2500)
    pg.evaluate("videoReady = true"); pg.wait_for_timeout(700)
    pg.evaluate("videoReady = false; camLost = true"); pg.wait_for_timeout(5600)
    check(pg.evaluate("liveBaseItem().type") == 'camera2' and 'Camera 1 was lost' in pg.inner_text('#bannerText'), 'Camera 1 lost for 4 seconds: the Output fades to Camera 2 by itself')
    pg.close()
    pg = new(); pg.evaluate("openSettings('cam')"); enable(pg); pg.wait_for_timeout(2500); pg.wait_for_timeout(5000)
    check(pg.evaluate("liveBaseItem().type") == 'camera', 'a camera that has not started yet (start-up) never makes the Output jump to Camera 2')
    pg.close()
    # 3c. the address in the QR code: the real network card first, virtual ones last
    r = subprocess.run(['node', '-e', """
      const os = require('os'); os.networkInterfaces = () => ({
        'VMware Network Adapter VMnet8': [{ family: 'IPv4', address: '192.168.238.1', internal: false }],
        'vEthernet (WSL)': [{ family: 'IPv4', address: '172.20.0.1', internal: false }],
        'Wi-Fi': [{ family: 'IPv4', address: '192.168.1.60', internal: false }],
        'Loopback': [{ family: 'IPv4', address: '127.0.0.1', internal: true }] });
      console.log(JSON.stringify(require('%s/../apps/redcast/phonecam').lanAddresses()));""" % HERE], capture_output=True, text=True)
    ips = json.loads(r.stdout.strip() or '[]')
    check(ips[:1] == ['192.168.1.60'] and ips[-1] in ('192.168.238.1', '172.20.0.1'), 'the Wi-Fi address (192.168.1.60) is chosen before VMware / WSL adapters: ' + str(ips))
    pg = new(); pg.evaluate("openSettings('cam')"); enable(pg); pg.wait_for_timeout(500)
    pg.evaluate("window.__phone = { ok: true, url: 'https://192.168.238.1:8768/#t=' + 'a'.repeat(32), host: '192.168.238.1', ips: ['192.168.238.1', '192.168.1.60'] }")
    pg.evaluate("window.api.phonecamNextHost = () => Promise.resolve({ ok: true, url: 'https://192.168.1.60:8768/#t=' + 'a'.repeat(32), host: '192.168.1.60', ips: ['192.168.238.1', '192.168.1.60'] })")
    pg.evaluate("document.getElementById('cam2Source').value = 'phone'; document.getElementById('cam2Source').dispatchEvent(new Event('change'))"); pg.wait_for_timeout(300)
    pg.evaluate("document.getElementById('btnCam2Pair').click()"); pg.wait_for_timeout(600)
    check('192.168.238.1' in pg.inner_text('#cam2Addr') and not pg.evaluate("document.getElementById('cam2NextAddr').hidden"), 'the pairing box shows the address and a "Wrong address? Try another" button')
    pg.evaluate("document.getElementById('cam2NextAddr').click()"); pg.wait_for_timeout(500)
    check('192.168.1.60' in pg.inner_text('#cam2Addr'), 'pressing it steps to the next address (192.168.1.60) and redraws the QR code')
    pg.close()

    # 4. a phone, end to end
    node = subprocess.Popen(['node', os.path.join(HERE, 'phonecam-harness.js')], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        for _ in range(50):
            try: get('/byes'); break
            except Exception: time.sleep(0.2)
        st = get('/start'); check(st.get('ok') and st['url'].startswith('https://'), 'the phone link starts over https: ' + str(st.get('url', st.get('error')))[:60] + '...')
        port_url = 'https://127.0.0.1:8768/#t=' + st['token']
        pg = new()
        pg.evaluate("openSettings('cam')"); enable(pg); pg.wait_for_timeout(800)
        pg.evaluate("window.__phone = { ok: true, url: %s }" % json.dumps(st['url']))
        pg.evaluate("document.getElementById('cam2Source').value = 'phone'; document.getElementById('cam2Source').dispatchEvent(new Event('change'))"); pg.wait_for_timeout(500)
        pg.evaluate("document.getElementById('btnCam2Pair').click()"); pg.wait_for_timeout(600)
        check(pg.evaluate("document.getElementById('cam2Qr') && !document.getElementById('modal').hidden"), 'Connect a phone... shows a QR code and the steps')
        qr = pg.evaluate("(() => { const c = document.getElementById('cam2Qr'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let dark = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 100) dark++; return dark / (d.length / 4); })()")
        check(0.2 < qr < 0.7, 'the QR code is drawn (%.0f%% dark)' % (qr * 100))
        pg.screenshot(path='/tmp/cam2-pair.png')
        # a wrong code is refused
        bad = ctx.new_page(); bad.goto('https://127.0.0.1:8768/#t=' + 'f' * 32); bad.wait_for_timeout(500)
        bad.evaluate("document.getElementById('go').click()"); bad.wait_for_timeout(1500)
        # the phone
        ph = ctx.new_page(); ph.goto(port_url); ph.wait_for_timeout(500)
        check(ph.evaluate("window.isSecureContext"), 'the phone page opens as a secure page')
        ph.evaluate("document.getElementById('go').click()")
        answered = False
        for _ in range(60):
            pend = get('/pending')
            if pend.get('sdp'):
                pg.evaluate("window.__h['phonecam:offer']({ id: %d, sdp: %s })" % (pend['id'], json.dumps(pend['sdp'])))
                for _ in range(40):
                    rep = pg.evaluate("window.__replies[%d]" % pend['id'])
                    if rep is not None: break
                    pg.wait_for_timeout(150)
                post('/answer', {'id': pend['id'], 'sdp': (rep or {}).get('sdp')}); answered = bool(rep); break
            pg.wait_for_timeout(200)
        check(answered, 'the phone page called in and the screen answered the offer')
        for _ in range(60):
            if pg.evaluate("cam2.ready"): break
            pg.wait_for_timeout(250)
        check(pg.evaluate("cam2.ready"), 'video flows from the phone page to Camera 2: ' + ph.inner_text('#msg'))
        check('connected' in pg.inner_text('#cam2PairInfo').lower() or 'Connected' in pg.inner_text('#cam2PairInfo'), 'the pairing box says Connected')
        pg.evaluate("closeModal(); setView('Show')"); pg.wait_for_timeout(300)
        pg.evaluate("document.getElementById('picCam2').click()"); pg.wait_for_timeout(500)
        pg.evaluate("goLive()"); pg.wait_for_timeout(900)
        check(pg.evaluate("liveBaseItem().type") == 'camera2' and lit(pixel(pg, 'liveCanvas')), 'the phone picture is on the Output ' + str(['%.3f' % x for x in pixel(pg, 'liveCanvas')]))
        pg.screenshot(path='/tmp/cam2-live.png')
        # 5. the phone stops: lost, then back to Camera 1 after 5 seconds
        check(ph.evaluate("document.getElementById('air').classList.contains('hide')"), 'phone: CONNECTED but not on the air, so there is no LIVE light')
        check(ph.evaluate("document.getElementById('msg').textContent") == 'CONNECTED', 'phone: the connection status says CONNECTED')
        pg.evaluate("closeModal(); setView('Show'); document.getElementById('picCam2').click()"); pg.wait_for_timeout(300); pg.evaluate("goLive()"); pg.wait_for_timeout(1000)
        check(pg.evaluate("window.__air.slice(-1)[0]") is True, 'the screen tells the phone side that Camera 2 is on the Output')
        get('/onair?v=1'); ph.wait_for_timeout(2000)
        check(not ph.evaluate("document.getElementById('air').classList.contains('hide')") and ph.evaluate("document.body.classList.contains('onair')"), 'phone: the LIVE light comes on (and a red frame) while Camera 2 is on the Output')
        ph.screenshot(path='/tmp/cam2-phone-air.png')
        get('/onair?v=0'); ph.wait_for_timeout(2000)
        check(ph.evaluate("document.getElementById('air').classList.contains('hide')"), 'phone: the LIVE light goes out when Camera 2 is taken off the Output')
        pg.evaluate("setLiveBase('camera', null, false, true)"); pg.wait_for_timeout(700)
        check(pg.evaluate("window.__air.slice(-1)[0]") is False, 'the screen tells the phone side when it leaves the Output')
        pg.evaluate("setLiveBase('camera2', null, false, true)"); pg.wait_for_timeout(300)  # back on the air for the stop / fall-back checks below
        mf = ph.evaluate("fetch('/manifest.json').then(r => r.json())")
        check(mf.get('display') == 'fullscreen', 'phone: a home-screen icon opens full screen (no browser bar)')
        # the phone page: no top bar, small controls, Flip works, Stop needs a press and then a long press
        check(ph.evaluate("!document.getElementById('top')") and ph.evaluate("document.getElementById('bar').getBoundingClientRect().height") < 60, 'phone page: no top bar, and the buttons take little room')
        ph.screenshot(path='/tmp/cam2-phone-landscape.png')
        ph.evaluate("document.getElementById('flip').click()"); ph.wait_for_timeout(1500)
        check(ph.evaluate("document.getElementById('v').srcObject && document.getElementById('v').srcObject.getVideoTracks()[0].readyState") == 'live' and ph.evaluate("document.getElementById('v').videoWidth") > 0, 'Flip camera: the phone still has a live camera afterwards')
        ph.evaluate("(() => { const g = document.getElementById('go'); const ev = (t) => g.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 1 })); window.__ev = ev; })()")
        ph.evaluate("__ev('pointerdown'); __ev('pointerup')"); ph.wait_for_timeout(300)
        check('Hold to stop' in ph.inner_text('#go') and get('/byes')['n'] == 0, 'Stop: the first press only arms it (HOLD TO STOP), nothing stopped')
        ph.evaluate("__ev('pointerdown')"); ph.wait_for_timeout(500); ph.evaluate("__ev('pointerup')"); ph.wait_for_timeout(300)
        check(get('/byes')['n'] == 0 and 'Stop' not in ph.inner_text('#go').replace('Hold to stop', ''), 'Stop: letting go early does not stop it')
        ph.evaluate("__ev('pointerdown')"); ph.wait_for_timeout(1900); ph.evaluate("__ev('pointerup')"); pg.wait_for_timeout(900)
        check(get('/byes')['n'] >= 1, 'pressing Stop on the phone (press, then hold) tells the PC')
        t0 = time.time()
        for _ in range(16):  # no bye is passed to the page here on purpose: the pictures simply stop moving, and that alone must be noticed
            if pg.evaluate("!cam2.ready"): break
            pg.wait_for_timeout(500)
        check(pg.evaluate("!cam2.ready"), 'Camera 2 is marked lost when the pictures stop (within about 2 seconds)')
        t1 = time.time() - t0
        pg.wait_for_timeout(1500)
        check(t1 < 3.5, 'it noticed within %.1f seconds' % t1)
        check(pg.evaluate("liveBaseItem().type") == 'camera' and 'Camera 2 was lost' in pg.inner_text('#bannerText'), 'after 5 seconds the Output went back to Camera 1 by itself, with a short note')
        # reconnect: the phone presses Start again
        ph.evaluate("document.getElementById('go').click()")
        for _ in range(60):
            pend = get('/pending')
            if pend.get('sdp'):
                pg.evaluate("window.__h['phonecam:offer']({ id: %d, sdp: %s })" % (pend['id'], json.dumps(pend['sdp'])))
                for _ in range(40):
                    rep = pg.evaluate("window.__replies[%d]" % pend['id'])
                    if rep is not None: break
                    pg.wait_for_timeout(150)
                post('/answer', {'id': pend['id'], 'sdp': (rep or {}).get('sdp')}); break
            pg.wait_for_timeout(200)
        for _ in range(60):
            if pg.evaluate("cam2.ready"): break
            pg.wait_for_timeout(250)
        check(pg.evaluate("cam2.ready"), 'the phone can connect again after a stop')
        post('/answer', {'id': 0, 'sdp': None})
        # wrong code: no offer was ever passed on for it
        check(get('/pending') == {}, 'the wrong code never reached the screen (no offer passed on)')
        # the page text of the wrong-code tab
        check('not valid' in bad.inner_text('#msg').lower() or 'waiting' not in bad.inner_text('#msg').lower(), 'the wrong code gets a plain message: ' + bad.inner_text('#msg')[:70])
        get('/stop')
    finally:
        node.terminate()
    b.close()

print()
print('ALL PASSED' if not failed else 'FAILED: ' + '; '.join(failed))
raise SystemExit(1 if failed else 0)
