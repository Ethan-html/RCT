"""Renders the test deck (deck.html) in Chromium and records its pictures for the tests. Used by tools/check-slidedeck.py."""
import json, os, tempfile
from playwright.sync_api import sync_playwright
from PIL import Image
import io
HERE = os.path.dirname(os.path.abspath(__file__))
URL = 'file://' + os.path.join(HERE, 'deck.html')
OUT = os.path.join(tempfile.gettempdir(), 'redcast-slidedeck-frames.json')
def raw(png, size):
    im = Image.open(io.BytesIO(png)).convert('RGBA').resize(size, Image.LANCZOS)
    r, g, b, a = im.split(); bgra = Image.merge('RGBA', (b, g, r, a))   # Electron gives blue, green, red, alpha
    return bgra.tobytes()
out = {'walk': [], 'fresh': [], 'mid': []}
with sync_playwright() as p:
    br = p.chromium.launch(); pg = br.new_page(viewport={'width': 1920, 'height': 1080}); pg.goto(URL); pg.wait_for_timeout(500)
    # 1. as the hidden window would see it while stepping with the Right arrow (waits for the fade to finish)
    for i in range(10):
        if i: pg.keyboard.press('ArrowRight'); pg.wait_for_timeout(450)
        png = pg.screenshot(); out['walk'].append((raw(png, (64, 36)).hex(), raw(png, (480, 270)).hex()))
    # 2. as the Output would see it later, on a fresh page, jumping to each slide in any order (mixed order, like an operator going back and forth)
    pg2 = br.new_page(viewport={'width': 1920, 'height': 1080}); pg2.goto(URL); pg2.wait_for_timeout(300)
    for k in [0, 1, 2, 3, 2, 4, 5, 6, 7, 8, 9, 8, 7, 3, 2, 1, 0, 9]:
        pg2.evaluate(f'__go({k})'); pg2.wait_for_timeout(450); png = pg2.screenshot(); out['fresh'].append((k, raw(png, (64, 36)).hex()))
    # 3. caught in the middle of a fade between two slides
    for k in [1, 2, 7, 8]:
        pg2.evaluate(f'__go({k-1})'); pg2.wait_for_timeout(450); pg2.evaluate(f'__go({k})'); pg2.wait_for_timeout(110)
        png = pg2.screenshot(); out['mid'].append((k, raw(png, (64, 36)).hex()))
    br.close()
json.dump(out, open(OUT, 'w'))
print('recorded', len(out['walk']), 'walk frames,', len(out['fresh']), 'fresh frames,', len(out['mid']), 'mid-fade frames')
