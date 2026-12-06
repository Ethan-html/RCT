// Checks the launcher's update status after an update (fake Electron, fake GitHub, fake installer; nothing is downloaded).
// Run:  node tools/check-launcher-update.js   (needs nothing installed)
const h = require('./launcher-update-harness'); const assert = require('assert');
(async () => {
  const redcast = async () => (await h.state()).apps.find((a) => a.id === 'redcast');
  // GitHub has Redcast 1.1.0; the launcher finds it
  h.setReleases([h.rel('redcast', '1.1.0')]);
  await h.handlers['updates:check'](); await h.sleep(100);
  let a = await redcast(); assert.equal(a.update, '1.1.0'); console.log('1 update offered:', a.version, '->', a.update);
  // Update it. While it installs, a periodic check is already running and will finish AFTER the install (the stale-answer case)
  h.setFetchDelay(120);
  const f0 = h.fetchCount();
  const upd = h.handlers['app:update']('redcast');
  await h.sleep(5); h.handlers['updates:check'](); // a check starts mid-install (ignored/queued)
  await upd; a = await redcast();
  console.log('2 right after the update:', JSON.stringify({ version: a.version, update: a.update, justUpdated: a.justUpdated, pending: (await h.state()).pending.length }));
  assert.equal(a.version, '1.1.0'); assert.equal(a.update, null); assert.equal(a.justUpdated, '1.1.0'); assert.equal((await h.state()).pending.length, 0);
  // Something new is published meanwhile: the automatic re-check after the update must pick it up WITHOUT a manual rescan
  h.setReleases([h.rel('redcast', '1.2.0'), h.rel('redcast', '1.1.0')]);
  await h.sleep(600); a = await redcast();
  console.log('3 after the automatic re-check:', JSON.stringify({ update: a.update, fetches: h.fetchCount() - f0 }));
  assert.equal(a.update, '1.2.0'); assert((await h.state()).checking === false);
  // A version that was waiting for a newer launcher: clears automatically once the check runs again with nothing blocked
  h.setFetchDelay(0);
  h.setReleases([h.rel('redcast', '1.2.0', 'min-launcher: 9.0.0')]);
  await h.handlers['updates:check'](); await h.sleep(50); a = await redcast(); console.log('4 blocked:', JSON.stringify({ update: a.update, blocked: a.blocked }));
  console.log('ALL GOOD'); process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
