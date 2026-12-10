"""Two things that are easy to break without noticing, checked in a real browser (Chromium through Playwright):
1. Settings: a switch inside a card (the slideshow one, "Also play video sound on this computer's speakers") spans the whole card instead of being
   squeezed into a thin box next to the labels.
2. Closing a web page on the stream: the page and its white outline fade away together, whichever way the page was placed, and the page's last
   picture is only dropped once the fade is over (and not at all if a new page has come up in the meantime).
Run:  python3 tools/check-redcast-polish.py       (needs playwright + chromium; the Electron bridge is replaced by a stand-in)"""
import os, re
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE = 'file://' + os.path.join(HERE, '..', 'apps', 'redcast', 'index.html')
INIT = re.search(r'INIT = """(.*?)"""', open(os.path.join(HERE, 'check-redcast-ui.py'), encoding='utf-8').read(), re.S).group(1)
failed = []
def check(ok, what):
    print(('OK    ' if ok else 'FAIL  ') + what)
    if not ok: failed.append(what)

SWITCH = """(id) => { const el = document.getElementById(id), lab = el.closest('label.switch'), card = lab.closest('.card'), r = lab.getBoundingClientRect(), c = card.getBoundingClientRect(), t = lab.querySelector('.swtext');
  return { w: Math.round(r.width), h: Math.round(r.height), cardW: Math.round(c.width), textLines: Math.round(t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight || 18)) }; }"""

# Close a page the way the Close button does: the fade starts, and a moment later the web view says it is closed.
FADE = """async ([place, delay, redo]) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'); g.fillStyle = '#2060c0'; g.fillRect(0, 0, 1280, 720);
  web.bmp = await createImageBitmap(c); web.on = true; web.url = 'https://example.org'; web.loading = false;
  setLiveBase('web', { place }, false, true); await sleep(900);
  const s = webStateNow(liveBaseItem()), W = liveCanvas.width, H = liveCanvas.height, cx = liveCanvas.getContext('2d');
  const inPage = [(s.fx + s.fw / 2) * W, (s.fy + s.fh / 2) * H], edge = s.fw < 0.999 ? [(s.fx + s.fw / 2) * W, s.fy * H] : [(s.fw / 2) * W, (s.fh / 2) * H + 60];
  const px = (p) => { const d = cx.getImageData(Math.round(p[0]), Math.round(p[1]), 1, 1).data; return [d[0], d[1], d[2]]; };
  const start = { page: px(inPage), edge: px(edge) }, rows = [];
  const t0 = performance.now(); stopWeb();
  setTimeout(() => { window.__h['web:state']({ url: '', title: '', loading: false, error: '' }); }, delay);
  if (redo) setTimeout(() => { window.__h['web:state']({ url: 'https://example.org/next', title: 'next', loading: true, error: '' }); }, delay + 40); // a new page is loaded straight away
  while (performance.now() - t0 < 460) { rows.push([Math.round(performance.now() - t0), { page: px(inPage), edge: px(edge) }]); await sleep(20); }
  await sleep(500);
  return { start, rows, bmpAfter: !!web.bmp, on: web.on, edgeIsOutline: s.fw < 0.999 };
}"""

with sync_playwright() as p:
    b = p.chromium.launch()

    # ================= 1. Settings switches
    for (w, h) in [(1366, 768), (1920, 1040)]:
        ctx = b.new_context(viewport={'width': w, 'height': h}); ctx.add_init_script(INIT)
        pg = ctx.new_page(); pg.goto(PAGE); pg.wait_for_timeout(1500)
        pg.click('#viewTabs button[data-view="Settings"]'); pg.wait_for_timeout(300)
        for page, sid, name in (('media', 'slideCurHidden', 'the slideshow switch'), ('cam', 'vidSpeakers', "the 'play video sound on this computer's speakers' switch")):
            pg.click(f'.settingsnav button[data-page="{page}"]'); pg.wait_for_timeout(450)
            r = pg.evaluate(SWITCH, sid)
            check(r['w'] >= r['cardW'] * 0.85, f'{w}x{h}: {name} spans its card ({r["w"]} of {r["cardW"]} px wide)')
            check(r['h'] <= 90, f'{w}x{h}: and is a slim row, not a tall strip ({r["h"]} px tall)')
        ctx.close()

    # ================= 2. closing a web page
    ctx = b.new_context(viewport={'width': 1366, 'height': 768}); ctx.add_init_script(INIT)
    for place, label in (('br', 'in a corner'), ('tle', 'snapped to an edge'), ('full', 'full screen')):
        pg = ctx.new_page(); pg.goto(PAGE); pg.wait_for_timeout(1400)
        r = pg.evaluate(FADE, [place, 60, False]); pg.close()
        st, end = r['start'], r['rows'][-1][1]
        frac = lambda k, v, ch: 0 if st[k][ch] == end[k][ch] else (v[k][ch] - end[k][ch]) / (st[k][ch] - end[k][ch])
        worst, early = 0, 1
        for t, v in r['rows']:
            pgf, edf = frac('page', v, 2), frac('edge', v, 0 if r['edgeIsOutline'] else 2)
            if t < 330: worst = max(worst, abs(pgf - edf))
            if 100 <= t <= 140: early = min(early, pgf)
        check(worst < 0.1, f'page {label}: the page and its {"white outline" if r["edgeIsOutline"] else "other side"} fade at the same rate (the two never differ by more than {worst * 100:.0f}%)')
        check(early > 0.3, f'page {label}: the page is still there, fading, 100 ms into the fade (not already black): {early * 100:.0f}% left')
        check(r['rows'][-1][1]['page'][2] <= 20, f'page {label}: it is completely gone at the end')
        check(not r['bmpAfter'], f'page {label}: its picture is let go of once the fade is over')
    # the web view says "closed" long after the fade is over: still fine
    pg = ctx.new_page(); pg.goto(PAGE); pg.wait_for_timeout(1400)
    r = pg.evaluate(FADE, ['br', 600, False]); pg.close()
    check(not r['bmpAfter'] and r['rows'][-1][1]['page'][2] <= 20, 'a late "closed" message is handled too: gone, picture let go')
    # a new page comes up right after closing: its picture must not be thrown away by the old close
    pg = ctx.new_page(); pg.goto(PAGE); pg.wait_for_timeout(1400)
    r = pg.evaluate(FADE, ['br', 60, True]); pg.close()
    check(r['on'] and r['bmpAfter'], 'a new page loaded right after closing keeps its picture (the old close does not clear it)')
    ctx.close()
    b.close()

print('\nALL PASSED' if not failed else '\nFAILED: %d' % len(failed))
raise SystemExit(1 if failed else 0)
