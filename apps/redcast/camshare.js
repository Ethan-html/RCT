// Camera share. A capture card can only be opened by ONE program, so Redcast (which needs the full picture and the sound
// for the stream) keeps it, and gives Redcam a small live copy of the raw camera picture (640x360, no lower thirds).
// Only this computer can reach it (127.0.0.1). It does nothing, and costs nothing, until Redcam asks for a picture.
//   GET /camera/status      -> {"open":true,"camera":true|false}   (Redcast is running; the camera is on or not)
//   GET /camera/stream      -> live video (multipart JPEG, about 15 pictures a second) for as long as the connection stays open
//   GET /camera/frame.jpg   -> one picture
// Nothing is shown to the operator.
const http = require('http');

const PORT = 8767;
const BOUNDARY = 'rcframe';
const ONE_SHOT_MS = 3000; // after a single-picture request the screen keeps making pictures this long

function create(env) { // env: { setWanted(bool), status(): Promise<{camera:boolean}> }
  const clients = new Set();
  let latest = null, latestAt = 0, wanted = false, lastOneShot = 0, timer = null;

  const update = () => {
    const want = clients.size > 0 || Date.now() - lastOneShot < ONE_SHOT_MS;
    if (want !== wanted) { wanted = want; try { env.setWanted(want); } catch (e) { /* ignore */ } }
    if (want && !clients.size && !timer) timer = setTimeout(() => { timer = null; update(); }, ONE_SHOT_MS + 100);
  };

  function push(buf) { // a new picture from the screen
    latest = buf; latestAt = Date.now();
    const head = `--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${buf.length}\r\n\r\n`;
    clients.forEach((res) => {
      if (res.writableNeedDrain) return; // a slow viewer skips pictures instead of falling behind
      try { res.write(head); res.write(buf); res.write('\r\n'); } catch (e) { /* closed */ }
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = (req.url || '/').split('?')[0];
      if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
      if (url === '/camera/status') {
        let camera = false;
        try { camera = !!(await env.status()).camera; } catch (e) { /* screen did not answer */ }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ open: true, camera }));
      } else if (url === '/camera/frame.jpg') {
        const asked = Date.now();
        lastOneShot = asked; update();
        const t0 = Date.now();
        while ((!latest || latestAt < asked) && Date.now() - t0 < 1500) await new Promise((r) => setTimeout(r, 40));
        if (!latest || latestAt < asked) { res.writeHead(503); res.end(); return; }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
        res.end(latest);
      } else if (url === '/camera/stream') {
        res.writeHead(200, { 'Content-Type': `multipart/x-mixed-replace; boundary=${BOUNDARY}`, 'Cache-Control': 'no-store', Connection: 'close' });
        clients.add(res); update();
        res.on('close', () => { clients.delete(res); update(); });
        if (latest && Date.now() - latestAt < 2000) push(latest); // something to look at right away
      } else { res.writeHead(404); res.end(); }
    } catch (e) { try { res.writeHead(500); res.end(); } catch (e2) { /* ignore */ } }
  });
  server.on('error', () => { /* port busy: Redcam simply does not get the shared camera */ });
  const listen = () => { try { server.listen(PORT, '127.0.0.1'); } catch (e) { /* ignore */ } };
  return { listen, push };
}
module.exports = { create, PORT };
