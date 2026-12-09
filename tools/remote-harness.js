// Test harness for the phone remote page: runs the REAL apps/redcast/remote.js server (port 8766, PIN 1234) and hands every button press to the REAL
// desktop page (app.js) through a tiny bridge on port 9100, the way Electron's main process does. Used by tools/check-redcast-remote.py.
//   node tools/remote-harness.js
// The desktop page (opened in a test browser with a stand-in for window.api) long-polls  GET http://127.0.0.1:9100/next  for { id, op, args }
// and answers with  POST /result  { id, out }.  Snapshots are served from the file named in SNAP (a small JPEG).
const http = require('http'), fs = require('fs'), path = require('path');
const remote = require(path.join(__dirname, '..', 'apps', 'redcast', 'remote.js'));
const jobs = [], waiters = [], results = new Map(); let seq = 1;
const snap = process.env.SNAP && fs.existsSync(process.env.SNAP) ? 'data:image/jpeg;base64,' + fs.readFileSync(process.env.SNAP).toString('base64') : null;
const env = {
  log() {}, snapshot: async () => snap,
  call: (op, args) => new Promise((resolve) => {
    const id = seq++, job = { id, op, args }; results.set(id, resolve);
    const w = waiters.shift(); if (w) w(job); else jobs.push(job);
    setTimeout(() => { if (results.has(id)) { results.delete(id); resolve({ ok: false, error: 'The church PC did not answer. Is Redcast open?' }); } }, 15000);
  }),
};
const r = remote.create(env); r.setPin('1234'); r.listen();
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type' };
http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  if (req.url === '/next') {
    const j = jobs.shift(); if (j) { res.writeHead(200, cors); res.end(JSON.stringify(j)); return; }
    const t = setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); res.writeHead(204, cors); res.end(); }, 15000);
    const w = (job) => { clearTimeout(t); res.writeHead(200, cors); res.end(JSON.stringify(job)); }; waiters.push(w); return;
  }
  if (req.url === '/result' && req.method === 'POST') {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { try { const m = JSON.parse(b), f = results.get(m.id); if (f) { results.delete(m.id); f(m.out); } } catch (e) { /* ignore */ } res.writeHead(200, cors); res.end('ok'); }); return;
  }
  res.writeHead(404, cors); res.end();
}).listen(9100, '127.0.0.1', () => console.log('harness ready'));
