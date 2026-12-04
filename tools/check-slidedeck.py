"""Checks the next-slide preview without Electron. Run:  python3 tools/check-slidedeck.py   (needs Playwright + Pillow, see check-redcast-screen.py)
1. match.test.js   - reading a deck and finding the current slide, on real rendered pictures
2. window.test.js  - main.js's hidden-window code (reading, finding, failing, switching decks, rescanning) against a stand-in window
What it cannot check: a real Google Slides page in the real Electron window."""
import os, subprocess, sys
here = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'slidedeck-test')
steps = [[sys.executable, 'record.py'], ['node', 'match.test.js'], ['node', 'window.test.js']]
for cmd in steps:
    r = subprocess.run(cmd, cwd=here)
    if r.returncode: sys.exit(r.returncode)
