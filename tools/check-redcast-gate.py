"""Checks the noise gate in the Audio panel in a real browser (Chromium through Playwright).
1. The gate's audio processing on made-up sound (room noise, then a voice-like tone, then room noise again): it turns the room down, lets the voice
   through at full level without cutting its start, holds for a moment after the voice, and closes gently.
2. The live panel: the switch, the threshold line and slider, "Set from the room", what is remembered, and the sound reaching the stream.
3. If the gate's script cannot load, the sound is left exactly as it was and the switch is off and greyed out.
Run:  python3 tools/check-redcast-gate.py      (needs playwright + chromium; the Electron bridge is replaced by a stand-in)"""
import os, re
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE = 'file://' + os.path.join(HERE, '..', 'apps', 'redcast', 'index.html')
INIT = re.search(r'INIT = """(.*?)"""', open(os.path.join(HERE, 'check-redcast-ui.py'), encoding='utf-8').read(), re.S).group(1)
failed = []
def check(ok, what):
    print(('OK    ' if ok else 'FAIL  ') + what)
    if not ok: failed.append(what)

# ---- 1. the processing, rendered offline (faster than real time) with the very same script the app loads
OFFLINE = """async (thr) => {
  const SR = 48000, N = SR * 4, ctx = new OfflineAudioContext(2, N, SR);
  await ctx.audioWorklet.addModule('data:application/javascript;base64,' + btoa(GATE_WORKLET));
  const buf = ctx.createBuffer(2, N, SR), L = buf.getChannelData(0), R = buf.getChannelData(1);
  let seed = 7; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 * 2 - 1; };
  for (let i = 0; i < N; i++) {
    const t = i / SR, noise = rnd() * 0.0018;                      // room: about -55 dB at its loudest
    const voice = t >= 1 && t < 2 ? 0.178 * Math.sin(2 * Math.PI * 220 * t) : 0;   // "speaking": -15 dB, from 1.0 s to 2.0 s
    L[i] = noise + voice; R[i] = noise * 0.8 + voice;
  }
  const src = ctx.createBufferSource(); src.buffer = buf;
  const g = new AudioWorkletNode(ctx, 'redcast-gate'); g.parameters.get('threshold').value = thr;
  src.connect(g); g.connect(ctx.destination); src.start();
  const out = await ctx.startRendering(), oL = out.getChannelData(0), oR = out.getChannelData(1);
  const rms = (a, s, e) => { let m = 0; for (let i = Math.floor(s * SR); i < Math.floor(e * SR); i++) m += a[i] * a[i]; return 20 * Math.log10(Math.sqrt(m / ((e - s) * SR)) + 1e-12); };
  const pk = (a, s, e) => { let m = 0; for (let i = Math.floor(s * SR); i < Math.floor(e * SR); i++) m = Math.max(m, Math.abs(a[i])); return m; };
  return {
    roomBefore: rms(L, 0.3, 0.9), roomBeforeOut: rms(oL, 0.3, 0.9),
    voicePeakIn: pk(L, 1.1, 1.9), voicePeakOut: pk(oL, 1.1, 1.9), voicePeakOutR: pk(oR, 1.1, 1.9),
    onset: pk(oL, 1.006, 1.012),                                   // the first 6 ms of the voice (it is 6 ms late because of the look-ahead)
    holdIn: rms(L, 2.02, 2.18), holdOut: rms(oL, 2.02, 2.18),      // just after the voice: the gate is still open
    roomAfter: rms(L, 3.0, 3.9), roomAfterOut: rms(oL, 3.0, 3.9),
    rightRoomOut: rms(oR, 0.3, 0.9), rightRoomIn: rms(R, 0.3, 0.9), channels: out.numberOfChannels
  };
}"""

# ---- 2. a stand-in for the microphone: looping noise (and optionally a louder tone) into the mixer's input
SOURCE = """(db) => {
  const m = ensureMixer(), ctx = m.ctx, SR = ctx.sampleRate, buf = ctx.createBuffer(1, SR, SR), d = buf.getChannelData(0);
  let seed = 3; for (let i = 0; i < SR; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; d[i] = (seed / 4294967296 * 2 - 1) * Math.pow(10, db / 20); }
  const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.connect(m.inGain); s.start(); window.__room = s; return true;
}"""
TONE = """([db, on]) => { const m = mx; if (on) { const o = m.ctx.createOscillator(), g = m.ctx.createGain(); o.frequency.value = 220; g.gain.value = Math.pow(10, db / 20); o.connect(g); g.connect(m.inGain); o.start(); window.__tone = o; } else { window.__tone.stop(); } }"""
OUT_PEAK = "() => { const p = tapPeaks(mx.outTap); return Math.max(p[0], p[1]); }"

with sync_playwright() as p:
    b = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
    ctx = b.new_context(viewport={'width': 1366, 'height': 768}); ctx.add_init_script(INIT)
    pg = ctx.new_page(); pg.goto(PAGE); pg.wait_for_timeout(1500)

    check("script-src 'self' data:" in open(os.path.join(HERE, '..', 'apps', 'redcast', 'index.html'), encoding='utf-8').read(), "the page's security policy allows the gate's small inline audio script")

    # ================= 1. processing
    r = pg.evaluate(OFFLINE, -45)
    red = r['roomBefore'] - r['roomBeforeOut']
    check(red >= 27 and red <= 33, f'room noise below the threshold is turned down about 30 dB ({red:.1f} dB)')
    check(abs(20 * __import__('math').log10(r['voicePeakOut'] / r['voicePeakIn'])) < 0.6, f'the voice comes through at full level (peak {r["voicePeakOut"]:.3f} of {r["voicePeakIn"]:.3f})')
    check(abs(20 * __import__('math').log10(r['voicePeakOutR'] / r['voicePeakIn'])) < 0.6, 'on both channels')
    check(r['onset'] >= 0.178 * 0.7, f'the start of the voice is not cut off: the first 6 ms reach {r["onset"] / 0.178 * 100:.0f}% (it opens before the word arrives)')
    check(r['holdIn'] - r['holdOut'] < 4, f'it stays open for a moment after the voice, so word endings and breaths are kept ({r["holdIn"] - r["holdOut"]:.1f} dB down at 0.02 to 0.18 s later)')
    check(r['roomAfter'] - r['roomAfterOut'] >= 27, f'then it closes again ({r["roomAfter"] - r["roomAfterOut"]:.1f} dB down after a second)')
    check(r['roomAfterOut'] > r['roomAfter'] - 40, 'closed means 30 dB quieter, never fully silent')
    check(r['channels'] == 2 and r['rightRoomIn'] - r['rightRoomOut'] >= 27, 'stereo stays stereo and both channels are turned down')
    low = pg.evaluate(OFFLINE, -70)
    check(low['roomBefore'] - low['roomBeforeOut'] < 3, f'with the threshold below the room sound it lets everything through ({low["roomBefore"] - low["roomBeforeOut"]:.1f} dB)')

    # ================= 2. the live panel
    pg.evaluate(SOURCE, -52)  # room noise at about -52 dB peaks into the input
    pg.wait_for_timeout(1200)
    check(pg.evaluate("!!mx.gate && !mx.gateFailed"), 'the gate script loads on the real page with the real security policy')
    pg.dblclick('.meters'); pg.wait_for_timeout(500)
    check(pg.is_visible('#aGate') and pg.is_visible('#aGateDb') and pg.is_visible('#aGateLearn'), 'the Audio panel has the Noise gate section')
    check(not pg.evaluate("document.getElementById('paneAudio').classList.contains('gateon')") and not pg.is_visible('#aGateMark'), 'it starts off, with no line on the level bar')
    off_peak = pg.evaluate(OUT_PEAK)
    check(-60 < off_peak < -45, f'gate off: the room sound reaches the stream as before ({off_peak:.1f} dB)')
    pg.click('label.switch:has(#aGate)'); pg.wait_for_timeout(900)
    check(pg.evaluate("camDraft.gate === true") and pg.is_visible('#aGateMark'), 'switching it on shows the threshold line on the level bar')
    pos = pg.evaluate("document.getElementById('aGateMark').style.left")
    check(pos == '25%', f'-45 dB sits a quarter of the way along the bar ({pos})')
    pg.evaluate(OUT_PEAK); pg.wait_for_timeout(400)
    on_peak = pg.evaluate(OUT_PEAK)
    check(on_peak < off_peak - 24, f'gate on, nobody speaking: the stream gets about 30 dB less room sound ({off_peak:.1f} to {on_peak:.1f} dB)')
    check(pg.evaluate("mx.bypass.gain.value") < 0.05 and pg.evaluate("mx.gateOut.gain.value") > 0.95, 'the sound is routed through the gate (a short crossfade, no click)')
    pg.evaluate(TONE, [-15, True]); pg.wait_for_timeout(600)
    talk = pg.evaluate(OUT_PEAK)
    check(talk > -17, f'someone speaks: it opens and the voice reaches the stream at full level ({talk:.1f} dB)')
    check(pg.evaluate("document.getElementById('aGateDot').classList.contains('on')"), 'the OPEN light is on while it is open')
    pg.evaluate(TONE, [0, False]); pg.wait_for_timeout(1500)
    check(not pg.evaluate("document.getElementById('aGateDot').classList.contains('on')"), 'and goes out when the voice stops')
    # the slider
    pg.fill('#aGateDb', '-38'); pg.dispatch_event('#aGateDb', 'input'); pg.wait_for_timeout(200)
    left = float(pg.evaluate("document.getElementById('aGateMark').style.left").rstrip('%'))
    check(pg.evaluate("camDraft.gateDb") == -38 and '-38' in pg.inner_text('#aGateVal') and abs(left - (-38 + 60) / 60 * 100) < 0.01, f'the slider changes the threshold, its number and the line ({left:.1f}% along)')
    # remembered
    saved = pg.evaluate("JSON.parse(localStorage.getItem('camPrefs'))")
    check(saved.get('gate') is True and saved.get('gateDb') == -38, 'it is remembered at once, like the other Audio panel controls (no Save button needed)')
    # Set from the room: the room is about -52 dB, so it should land about 6 dB above
    pg.evaluate("setGateDb(-30)"); pg.click('#aGateLearn'); pg.wait_for_timeout(700)
    check('Listening' in pg.inner_text('#aGateLearn'), 'Set from the room counts down while it listens')
    pg.wait_for_timeout(4200)
    g = pg.evaluate("camDraft.gateDb")
    check(-52 <= g <= -41, f'it sets the threshold just above the room sound ({g} dB; the room peaks near -52)')
    check('just above the room sound' in pg.inner_text('#aGateNote') and pg.inner_text('#aGateLearn') == 'Set from the room', 'it says what it did and the button is back')
    # silence: nothing to learn from
    pg.evaluate("window.__room.stop()"); pg.wait_for_timeout(500); pg.evaluate("setGateDb(-33)"); pg.click('#aGateLearn'); pg.wait_for_timeout(4800)
    check(pg.evaluate("camDraft.gateDb") == -33 and 'No sound came in' in pg.inner_text('#aGateNote'), 'with no sound coming in it changes nothing and says so')
    # remembered after a restart
    pg.evaluate("setGateDb(-41)"); pg.reload(); pg.wait_for_timeout(1500)
    check(pg.evaluate("camDraft.gate === true && camDraft.gateDb === -41"), 'after the app is closed and opened again the gate is still on at -41 dB')
    ctx.close()

    # ================= 3. the script cannot load: the sound is left alone
    ctx = b.new_context(viewport={'width': 1366, 'height': 768}); ctx.add_init_script(INIT)
    ctx.add_init_script("localStorage.setItem('camPrefs', JSON.stringify({ gate: true, gateDb: -45 })); AudioWorklet.prototype.addModule = () => Promise.reject(new Error('blocked for the test'));")
    pg = ctx.new_page(); pg.goto(PAGE); pg.wait_for_timeout(1500)
    pg.evaluate(SOURCE, -30); pg.wait_for_timeout(1000)
    check(pg.evaluate("mx.gateFailed === true"), 'if the gate script cannot load the app knows')
    pk = pg.evaluate(OUT_PEAK)
    check(pk > -34, f'and the sound goes through untouched even though the gate was saved as on ({pk:.1f} dB in, about -30 expected)')
    pg.dblclick('.meters'); pg.wait_for_timeout(500)
    check(pg.evaluate("document.getElementById('paneAudio').classList.contains('gatefail')") and pg.evaluate("document.getElementById('aGate').disabled") and 'cannot start' in pg.inner_text('#aGateNote'), 'the switch is greyed out and says why')
    check(not pg.is_visible('#aGateMark'), 'and no threshold line is drawn')
    ctx.close()
    b.close()

print('\nALL PASSED' if not failed else '\nFAILED: %d' % len(failed))
raise SystemExit(1 if failed else 0)
