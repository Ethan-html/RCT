"""Checks the Easy button in a real browser (Chromium through Playwright).
It is off until Settings > Window layout turns it on. Then, on the Show page, one press goes to Livestream only and the next press goes back to
the layout it was pressed from (remembered, also after a restart). It cannot be turned on while already on Livestream only.
Run:  python3 tools/check-redcast-easy.py      (needs playwright + chromium; the Electron bridge is replaced by a stand-in)"""
import os, re
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE = 'file://' + os.path.join(HERE, '..', 'apps', 'redcast', 'index.html')
INIT = re.search(r'INIT = """(.*?)"""', open(os.path.join(HERE, 'check-redcast-ui.py'), encoding='utf-8').read(), re.S).group(1)
failed = []
def check(ok, what):
    print(('OK    ' if ok else 'FAIL  ') + what)
    if not ok: failed.append(what)

LAYOUT = "layout"
btn = lambda pg: pg.evaluate("(() => { const b = document.getElementById('btnEasy'); return { shown: !b.hidden && getComputedStyle(b).display !== 'none', text: b.innerText.trim(), cls: b.className }; })()")
def go_settings_layout(pg):
    pg.click('#viewTabs button[data-view="Settings"]'); pg.wait_for_timeout(300)
    pg.click('.settingsnav button[data-page="layout"]'); pg.wait_for_timeout(450)
def go_show(pg):
    pg.click('#viewTabs button[data-view="Show"]'); pg.wait_for_timeout(450)
def pick_layout(pg, lay):
    go_settings_layout(pg); pg.click(f'.layopt[data-lay="{lay}"]'); pg.wait_for_timeout(200); go_show(pg)
def new_page(b, w=1920, h=1040, init=''):
    ctx = b.new_context(viewport={'width': w, 'height': h}); ctx.add_init_script(INIT)
    if init: ctx.add_init_script(init)
    pg = ctx.new_page(); pg.goto(PAGE); pg.wait_for_timeout(1500); return ctx, pg

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx, pg = new_page(b)

    # ---- off by default
    check(not btn(pg)['shown'], 'the Easy button is not there until it is switched on')
    tabs_off = pg.evaluate("(() => { const r = document.getElementById('viewTabs').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; })()")
    go_settings_layout(pg)
    check(pg.is_visible('#easyOn') and not pg.is_checked('#easyOn') and pg.is_enabled('#easyOn'), 'Settings > Window layout has the Easy button switch, off, and you can use it')
    check('go back to the layout you were using' in pg.inner_text('.spage[data-page="layout"]'), 'and it explains what the button does')
    sw = pg.evaluate("(() => { const l = document.getElementById('easyOn').closest('label'), c = l.closest('.card'); return [l.getBoundingClientRect().width, c.getBoundingClientRect().width, l.getBoundingClientRect().height]; })()")
    check(sw[0] >= sw[1] * 0.85 and sw[2] <= 90, f'the switch is a normal full-width row, not squeezed ({sw[0]:.0f} of {sw[1]:.0f} px, {sw[2]:.0f} px tall)')

    # ---- on: where it shows
    pg.click('label.switch:has(#easyOn)'); pg.wait_for_timeout(200)
    check(pg.is_checked('#easyOn') and not btn(pg)['shown'], 'switching it on does not show it here: it belongs on the Show page')
    go_show(pg)
    st = btn(pg)
    check(st['shown'] and st['text'] == 'Easy view', f'on the Show page the button is there and says "Easy view" ("{st["text"]}")')
    tabs_on = pg.evaluate("(() => { const r = document.getElementById('viewTabs').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; })()")
    check(tabs_on == tabs_off, 'the Show / External / Settings tabs did not move when the button appeared')
    pg.click('#viewTabs button[data-view="TV"]'); pg.wait_for_timeout(300)
    check(not btn(pg)['shown'], 'it is not on the External page')
    pg.click('#viewTabs button[data-view="Settings"]'); pg.wait_for_timeout(300)
    check(not btn(pg)['shown'], 'and not on the Settings page')
    go_show(pg)

    # ---- press: Standard -> Livestream only -> back
    check(pg.evaluate(LAYOUT) == 'A', 'we start on the Standard layout')
    pg.click('#btnEasy'); pg.wait_for_timeout(500)
    check(pg.evaluate(LAYOUT) == 'B' and btn(pg)['text'] == 'Full view', 'one press goes to Livestream only, and the button now says "Full view"')
    pic = pg.evaluate("(() => { const r = document.getElementById('liveCanvas').getBoundingClientRect(), v = document.getElementById('viewShow').getBoundingClientRect(); return r.width * r.height / (v.width * v.height); })()")
    check(pic > 0.6, f'the picture fills the page in the simple view ({pic * 100:.0f}% of it)')
    check(btn(pg)['shown'] and 'on' in btn(pg)['cls'].split(), 'the button stays in the same place and is marked (red outline) while in the simple view')
    pg.click('#btnEasy'); pg.wait_for_timeout(500)
    check(pg.evaluate(LAYOUT) == 'A' and btn(pg)['text'] == 'Easy view', 'pressing it again goes back to Standard')

    # ---- it remembers which layout it came from (Stacked this time)
    pick_layout(pg, 'C')
    pg.click('#btnEasy'); pg.wait_for_timeout(400)
    check(pg.evaluate(LAYOUT) == 'B', 'from Stacked it also goes to Livestream only')
    pg.click('#btnEasy'); pg.wait_for_timeout(400)
    check(pg.evaluate(LAYOUT) == 'C', 'and the next press goes back to Stacked, not to Standard: it remembers where it came from')

    # ---- remembered after the app is closed and opened again
    pg.click('#btnEasy'); pg.wait_for_timeout(300)
    pg.reload(); pg.wait_for_timeout(1700)
    check(pg.evaluate(LAYOUT) == 'B' and btn(pg)['shown'] and btn(pg)['text'] == 'Full view', 'after closing and opening RedCast it is still in the simple view with the Full view button')
    pg.click('#btnEasy'); pg.wait_for_timeout(400)
    check(pg.evaluate(LAYOUT) == 'C', 'and Full view still goes back to Stacked')

    # ---- cannot be switched on while on Livestream only
    pg.click('#btnEasy'); pg.wait_for_timeout(300)      # now in simple view with the option on
    go_settings_layout(pg); pg.click('label.switch:has(#easyOn)'); pg.wait_for_timeout(200)   # turn it OFF while in the simple view
    check(not pg.is_checked('#easyOn'), 'it can be switched off from the simple view')
    check(pg.evaluate("document.getElementById('easyOn').disabled") and 'Switch to Standard or Stacked first' in pg.inner_text('#easyNote'), 'but with the option off, it cannot be switched ON while on Livestream only: it is greyed out and says why')
    pg.evaluate("(() => { const s = document.getElementById('easyOn'); s.disabled = false; s.checked = true; s.dispatchEvent(new Event('change')); })()")
    check(not pg.is_checked('#easyOn') and not pg.evaluate("easyOn"), 'even forced, it does not turn on')
    go_show(pg)
    check(not btn(pg)['shown'], 'so there is no button on the Show page')
    pick_layout(pg, 'A'); go_settings_layout(pg)
    check(pg.is_enabled('#easyOn') and pg.evaluate("document.getElementById('easyNote').textContent") == '', 'once you are on Standard or Stacked it can be switched on again')
    pg.click('label.switch:has(#easyOn)'); pg.wait_for_timeout(200); go_show(pg)

    # ---- changing the layout some other way forgets the remembered one
    pg.click('#btnEasy'); pg.wait_for_timeout(300)       # A -> B, remembers A
    pick_layout(pg, 'C'); pick_layout(pg, 'B')           # picked by hand in Settings: now Livestream only again, nothing remembered
    check(pg.evaluate("easyFrom") == '', 'a layout picked by hand in Settings replaces what the Easy button remembered')
    pg.click('#btnEasy'); pg.wait_for_timeout(300)
    check(pg.evaluate(LAYOUT) == 'A', 'so from Livestream only with nothing remembered it goes to Standard')

    # ---- switching the option off
    go_settings_layout(pg); pg.click('label.switch:has(#easyOn)'); pg.wait_for_timeout(200); go_show(pg)
    check(not btn(pg)['shown'], 'switched off, the button is gone again')
    ctx.close()

    # ---- it never runs into the status lights, even in a small window with the longest live wording
    LIVE = """() => { const set = (id, t) => { const s = document.querySelector('#' + id + ' span'); if (s) s.textContent = t; };
      set('pCam', 'Camera OK'); set('pAud', 'Audio OK'); set('pTv', 'External off'); set('pStream', 'LIVE 12:34:56'); }"""
    for (w, h) in [(1920, 1040), (1536, 864), (1366, 768), (1280, 720)]:
        ctx, pg = new_page(b, w, h, "localStorage.setItem('easyBtn', 'true')")
        pg.evaluate(LIVE); pg.wait_for_timeout(300)
        r = pg.evaluate("(() => { const q = (s) => document.querySelector(s).getBoundingClientRect(), e = q('#btnEasy'), l = q('#topbar .topright'), t = q('#viewTabs'); return { gap: Math.round(l.left - e.right), tabsGap: Math.round(e.left - t.right), w: Math.round(e.width), text: document.getElementById('btnEasy').innerText.trim() }; })()")
        check(r['gap'] >= 4 and r['tabsGap'] > 0, f'{w}x{h}: the button clears the status lights by {r["gap"]} px (it shows "{r["text"] or "the icon only"}")')
        pg.click('#btnEasy'); pg.wait_for_timeout(400)
        r2 = pg.evaluate("(() => { const q = (s) => document.querySelector(s).getBoundingClientRect(); return Math.round(q('#topbar .topright').left - q('#btnEasy').right); })()")
        check(r2 >= 4, f'{w}x{h}: and still does in the simple view, where it says "Full view" ({r2} px)')
        ctx.close()
    b.close()

print('\nALL PASSED' if not failed else '\nFAILED: %d' % len(failed))
raise SystemExit(1 if failed else 0)
