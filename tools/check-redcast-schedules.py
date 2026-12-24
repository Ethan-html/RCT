"""Checks scheduled stream details in a real browser (Chromium through Playwright), with a stand-in for Electron and YouTube.
Run:  python3 tools/check-redcast-schedules.py"""
import os
exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'check-redcast-ui.py')).read().split('with sync_playwright() as p:')[0])

SETUP = """() => { ytState = { hasClient: true, signedIn: true, channel: 'Test' }; videoReady = true;
  window.__sent = []; window.api.ytPrepare = (t) => { window.__sent.push(t); return Promise.resolve({ ok: false, error: 'test stop' }); };
  window.api.ytUpcoming = () => Promise.resolve({ ok: true, list: [] }); window.api.diskFree = () => Promise.resolve(null); window.api.ytExpand = (t) => Promise.resolve(t); }"""
def go(pg):
    pg.evaluate("requestStart()"); pg.wait_for_timeout(300)
def press(pg):
    pg.click('#mBtns button.primary'); pg.wait_for_timeout(300); return pg.evaluate("window.__sent.at(-1)")

with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={'width': 1366, 'height': 768}); pg.add_init_script(INIT)
    pg.goto(PAGE); pg.wait_for_timeout(1500); pg.evaluate(SETUP)
    default = pg.evaluate("$('ytTitle').value")

    go(pg)
    check(pg.input_value('#goTitle') == default and pg.input_value('#goPrivacy') == 'unlisted', 'no schedule: the boxes show the default details')
    pg.fill('#goTitle', 'Special night'); pg.select_option('#goPrivacy', 'public'); s = press(pg)
    check(s['title'] == 'Special night' and s['privacy'] == 'public', 'the changed details are what gets sent')
    check(pg.evaluate("$('ytTitle').value") == default, 'the default is not overwritten')

    pg.evaluate("openSettings('stream'); $('btnSchedAdd').click()")
    pg.evaluate("""() => { document.querySelectorAll('#schedDays input').forEach((c) => c.checked = true);
      $('schedFrom').value = '00:00'; $('schedTo').value = '23:59'; $('schedTitle').value = 'Morning service'; $('schedPrivacy').value = 'public'; }""")
    pg.screenshot(path='/home/claude/sched.png')
    pg.click('#btnSchedSave')
    pg.reload(); pg.wait_for_timeout(1500); pg.evaluate(SETUP)
    check(pg.evaluate("schedules.length") == 1, 'the schedule is still there after a reload')
    go(pg)
    check(pg.query_selector('#goTitle') is None and pg.query_selector('#goPick') is None, 'one match: nothing to fill in')
    s = press(pg); check(s['title'] == 'Morning service' and s['privacy'] == 'public', 'the scheduled details are sent')

    pg.evaluate("schedules.push(Object.assign({}, schedules[0], { id: 2, title: 'Youth night' }))")
    go(pg); pg.select_option('#goPick', '1'); check(press(pg)['title'] == 'Youth night', 'two matches: the picked one is sent')

    check(pg.evaluate("""() => { schedules = [{ id: 1, days: [0], from: '07:00', to: '10:30' }];
      return [new Date(2026, 11, 27, 6, 59), new Date(2026, 11, 27, 7, 0), new Date(2026, 11, 27, 10, 30), new Date(2026, 11, 27, 10, 31), new Date(2026, 11, 28, 8, 0)].map((d) => matchingSchedules(d).length).join(''); }""") == '01100', 'days and times are matched, both ends included')
    pg.evaluate("""() => { schedules = [];
      window.api.ytUpcoming = () => Promise.resolve({ ok: true, list: [{ id: 'abc', title: 'Christmas Eve', start: '2026-12-24T23:00:00Z' }] });
      window.api.ytUseScheduled = (id) => { window.__picked = id; return Promise.resolve({ ok: false, error: 'test stop' }); }; }""")
    go(pg)
    check(pg.input_value('#goUpcoming') == '' and pg.is_visible('#goTitle'), 'upcoming streams: the dropdown starts on New broadcast')
    pg.select_option('#goUpcoming', 'abc')
    check(not pg.is_visible('#goTitle'), 'picking a scheduled stream hides the new-broadcast boxes')
    n = pg.evaluate("window.__sent.length"); pg.click('#mBtns button.primary'); pg.wait_for_timeout(300)
    check(pg.evaluate("window.__picked") == 'abc' and pg.evaluate("window.__sent.length") == n, 'the picked stream is used and no new one is made')
    pg.evaluate("schedules = [{ id: 1, days: [0,1,2,3,4,5,6], from: '00:00', to: '23:59', title: 'T', description: '', privacy: 'public' }]")
    go(pg); check(pg.is_visible('#goUpcoming'), 'setting off (default): the dropdown also shows in a scheduled time'); pg.click('#mBtns button.ghost')
    pg.evaluate("$('ytUpcomingOutside').checked = true")
    go(pg); check(pg.query_selector('#goUpcoming') is None, 'setting on: hidden in a scheduled time'); pg.click('#mBtns button.ghost')
    pg.evaluate("$('ytUpcomingOutside').checked = false; window.api.ytUpcoming = () => Promise.resolve({ ok: true, list: [] })")
    go(pg); check(pg.query_selector('#goUpcoming') is None, 'nothing upcoming: no dropdown')
    pg.evaluate("window.__open = []; window.api.ytOpenLive = (id) => { window.__open.push(id); return Promise.resolve(); }; 0")
    pg.evaluate("closeModal()"); pg.click('#pStream'); check(pg.evaluate("window.__open.length === 1 && window.__open[0] === null"), 'clicking Stream at the top opens the live page')
    b.close()
print('\nALL PASSED' if not failed else f'\n{len(failed)} FAILED')
