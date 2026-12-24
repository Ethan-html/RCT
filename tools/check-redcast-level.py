"""Checks the stream level and automatic volume with a test tone.  Run:  python3 tools/check-redcast-level.py"""
import os
exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'check-redcast-ui.py')).read().split('with sync_playwright() as p:')[0])
TONE = """async ([db, ms]) => { const m = ensureMixer(); await m.ctx.resume();
  if (window.__o) window.__o.stop(); else { window.__a = m.ctx.createAnalyser(); window.__a.fftSize = 4096; m.ctx.createMediaStreamSource(m.streamDest.stream).connect(window.__a); }
  const g = m.ctx.createGain(); g.gain.value = dbToGain(db); window.__o = m.ctx.createOscillator(); window.__o.connect(g); g.connect(m.inGain); window.__o.start();
  await new Promise((r) => setTimeout(r, ms));
  const b = new Float32Array(4096); window.__a.getFloatTimeDomainData(b); return 20 * Math.log10(Math.max(...b.map(Math.abs))); }"""
with sync_playwright() as p:
    b = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required']); pg = b.new_page(); pg.add_init_script(INIT); pg.goto(PAGE); pg.wait_for_timeout(1500)
    out = lambda db, ms=6000: pg.evaluate(TONE, [db, ms])
    v = out(-20); check(abs(v + 12) < 1.5, f'speech at the green/yellow edge is streamed at about -12 dB (got {v:.1f})')
    v = out(0); check(v <= 0, f'a very loud sound does not clip (got {v:.1f})')
    pg.evaluate("camDraft.autoVol = true")
    v = out(-30, 12000); check(abs(v + 12) < 2, f'automatic: a quiet voice is brought up (got {v:.1f})')
    v = out(-10); check(abs(v + 12) < 2, f'automatic: a loud voice is brought down (got {v:.1f})')
    b.close()
print('\nALL PASSED' if not failed else f'\n{len(failed)} FAILED')
