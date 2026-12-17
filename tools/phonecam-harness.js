// Test helper for check-redcast-cam2.py: runs the real apps/redcast/phonecam.js (the HTTPS server and the phone page) on its own, with the
// screen's side of the hand-shake handed to the test over a plain local HTTP control port (127.0.0.1:9777).
//   GET /start -> { ok, url, token }     GET /pending -> { id, sdp } or {}     POST /answer { id, sdp|null }     GET /byes -> { n }     GET /stop
const http = require('http'), os = require('os'), fs = require('fs'), path = require('path');
const phonecam = require('../apps/redcast/phonecam');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phonecam-'));
let nextId = 1, pending = null, waiters = new Map(), byes = 0;
const pc = phonecam.create({
  log: (t) => console.log(t), dataDir: dir,
  offer: (sdp) => new Promise((resolve) => { const id = nextId++; waiters.set(id, resolve); pending = { id, sdp }; setTimeout(() => { if (waiters.delete(id)) resolve(null); }, 15000); }),
  bye: () => { byes++; },
});
http.createServer((req, res) => {
  const out = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/start') { pc.start().then((r) => out({ ok: r.ok, url: r.url, error: r.error, token: (/#t=([a-f0-9]+)/.exec(r.url || '') || [])[1] })); return; }
  if (req.url === '/pending') { const p = pending; pending = null; out(p || {}); return; }
  if (req.url === '/byes') { out({ n: byes }); return; }
  if (req.url.startsWith('/onair')) { pc.setOnAir(/v=1/.test(req.url)); out({ ok: true }); return; }
  if (req.url === '/stop') { pc.stop(); out({ ok: true }); return; }
  if (req.url === '/reset') { pc.resetToken(); out({ ok: true, url: pc.info().url }); return; }
  if (req.method === 'POST' && req.url === '/answer') { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { const j = JSON.parse(b); const w = waiters.get(j.id); if (w) { waiters.delete(j.id); w(j.sdp ? { sdp: j.sdp } : null); } out({ ok: !!w }); }); return; }
  res.writeHead(404); res.end();
}).listen(9777, '127.0.0.1', () => console.log('harness ready'));
