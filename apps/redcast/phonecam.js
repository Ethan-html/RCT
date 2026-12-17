// phonecam.js - use a phone as Camera 2 (optional; the server only runs while Camera 2 is set to "A phone").
// The phone opens a web page from a QR code, sends its camera to Redcast over WebRTC (video only), and Redcast's screen puts the picture on the
// Output like any other camera. This file is the main-process half: a small HTTPS server, the phone page, and a relay for the WebRTC hand-shake.
//   Why HTTPS: a phone browser only lets a web page use its camera on a secure page (https, or localhost). The church network has no real
//   certificate, so Redcast makes its own (self-signed, kept in the app's data folder). The phone says "not private" once; that is expected.
//   Hand-shake: the phone POSTs its offer (with every network address already in it) to /offer, the screen answers, the answer goes back
//   in the same reply. No second round trip and no extra server. The picture itself goes straight from the phone to this PC over Wi-Fi.
//   Safety: a long random token in the QR code (the part after # never leaves the phone except as a header), wrong tries slow down, one phone at a time.
const https = require('https');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = 8768; // 8765 sermon link, 8766 remote page, 8767 camera share

// ---------- a self-signed certificate, made with Node's own crypto (no extra program or package) ----------
const der = (tag, ...parts) => {
  const body = Buffer.concat(parts), n = body.length;
  const len = n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
};
const seq = (...p) => der(0x30, ...p);
const oid = (s) => {
  const a = s.split('.').map(Number), out = [a[0] * 40 + a[1]];
  a.slice(2).forEach((n) => { const b = [n & 127]; n >>= 7; while (n > 0) { b.unshift((n & 127) | 128); n >>= 7; } out.push(...b); });
  return der(0x06, Buffer.from(out));
};
const utc = (d) => der(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const nameCN = (cn) => seq(der(0x31, seq(oid('2.5.4.3'), der(0x0c, Buffer.from(cn)))));
const pem = (label, buf) => `-----BEGIN ${label}-----\n${buf.toString('base64').replace(/(.{64})/g, '$1\n')}\n-----END ${label}-----\n`;

function makeCert(ips) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sigAlg = seq(oid('1.2.840.113549.1.1.11'), der(0x05)); // sha256WithRSAEncryption
  const serial = crypto.randomBytes(16); serial[0] &= 0x7f; serial[0] |= 0x01;
  const names = [der(0x82, Buffer.from('localhost'))];
  (ips || []).forEach((ip) => { const p = String(ip).split('.').map(Number); if (p.length === 4 && p.every((n) => n >= 0 && n < 256)) names.push(der(0x87, Buffer.from(p))); });
  const ext = der(0xa3, seq(
    seq(oid('2.5.29.19'), der(0x01, Buffer.from([0xff])), der(0x04, seq(der(0x01, Buffer.from([0x00]))))),        // basicConstraints: not a CA
    seq(oid('2.5.29.37'), der(0x04, seq(oid('1.3.6.1.5.5.7.3.1')))),                                               // may be used as a web server
    seq(oid('2.5.29.17'), der(0x04, seq(...names)))                                                                 // names it is valid for
  ));
  const now = Date.now();
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), sigAlg, nameCN('Redcast phone camera'),
    seq(utc(new Date(now - 86400000)), utc(new Date(now + 365 * 86400000))), nameCN('Redcast phone camera'),
    publicKey.export({ type: 'spki', format: 'der' }), ext
  );
  const sig = crypto.sign('sha256', tbs, privateKey);
  const cert = seq(tbs, sigAlg, der(0x03, Buffer.concat([Buffer.from([0]), sig])));
  return { cert: pem('CERTIFICATE', cert), key: privateKey.export({ type: 'pkcs8', format: 'pem' }), ips: (ips || []).slice(), made: now };
}

// ---------- the PC's addresses on the local network, best first ----------
// A PC often has more than one: the real Wi-Fi / cable plus virtual ones (VMware, VirtualBox, Hyper-V / WSL, Docker, VPNs). The virtual ones are
// not reachable from a phone, so they go last (and an address ending in .1 is usually such an adapter's own end). The pairing box lets the
// operator step to the next address if the first guess is wrong.
const VIRTUAL = /vmware|vmnet|virtualbox|vbox|vethernet|hyper-v|wsl|docker|podman|tailscale|zerotier|hamachi|vpn|tap-|tun\d|loopback|bluetooth|npcap|pseudo/i;
function lanAddresses() {
  const out = [], nets = os.networkInterfaces();
  Object.keys(nets).forEach((k) => (nets[k] || []).forEach((n) => { if (n.family === 'IPv4' && !n.internal) out.push({ ip: n.address, name: k }); }));
  const rank = (e) => {
    const ip = e.ip;
    let r = /^192\.168\./.test(ip) ? 0 : /^10\./.test(ip) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : /^169\.254\./.test(ip) ? 9 : 3;
    if (/wi-?fi|wlan|wireless|ethernet|^en\d|^eth/i.test(e.name) && !VIRTUAL.test(e.name)) r -= 0.5;
    if (VIRTUAL.test(e.name)) r += 20;
    if (/\.1$/.test(ip)) r += 5;
    return r;
  };
  return out.sort((a, b) => rank(a) - rank(b)).map((e) => e.ip);
}

// ---------- the page the phone opens ----------
const PHONE_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#000000"><title>Redcast camera</title>
<link rel="manifest" href="/manifest.json"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<style>
  :root{color-scheme:dark;--text:#f2f3f5;--red:#c8282d;--ok:#2fb36d;--amber:#f0b429}
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none}
  html,body{height:100%;margin:0;background:#000;overflow:hidden;overscroll-behavior:none}
  body{color:var(--text);font:15px/1.3 system-ui,Segoe UI,Arial,sans-serif}
  #stage{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#000}
  video{width:100%;height:100%;object-fit:contain;background:#000}
  #nosleep{position:absolute;width:2px;height:2px;opacity:.01;pointer-events:none}
  /* the live light: always on top of the picture, in a corner */
  #badge{position:fixed;left:calc(10px + env(safe-area-inset-left));top:calc(8px + env(safe-area-inset-top));display:flex;align-items:center;gap:7px;padding:5px 11px 5px 9px;border-radius:20px;background:rgba(0,0,0,.6);font-weight:800;font-size:14px;letter-spacing:.04em;max-width:70vw}
  #dot{width:12px;height:12px;border-radius:50%;background:#777;flex:none}
  #badge.live #dot{background:var(--ok);box-shadow:0 0 0 0 rgba(47,179,109,.7);animation:pulse 1.6s infinite}
  #badge.wait #dot{background:var(--amber)} #badge.bad #dot{background:var(--red)}
  @keyframes pulse{70%{box-shadow:0 0 0 9px rgba(47,179,109,0)}100%{box-shadow:0 0 0 0 rgba(47,179,109,0)}}
  #msg{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  /* the ON AIR light: only lit while Camera 2 is really on the Output (the stream / screen), otherwise it is not there at all */
  #air{position:fixed;right:calc(10px + env(safe-area-inset-right));top:calc(8px + env(safe-area-inset-top));padding:5px 14px;border-radius:20px;background:var(--red);font-weight:800;font-size:15px;letter-spacing:.08em;box-shadow:0 0 14px rgba(200,40,45,.9)}
  body.onair::after{content:"";position:fixed;inset:0;border:5px solid var(--red);pointer-events:none}
  #hint{position:fixed;left:0;right:0;top:50%;transform:translateY(-50%);text-align:center;color:#9aa0ab;padding:0 24px}
  #bar{position:fixed;right:calc(10px + env(safe-area-inset-right));bottom:calc(8px + env(safe-area-inset-bottom));display:flex;gap:8px}
  button{position:relative;overflow:hidden;font:inherit;font-weight:700;color:inherit;padding:0 16px;height:42px;min-width:84px;border-radius:21px;border:1px solid rgba(255,255,255,.25);background:rgba(20,22,26,.82);touch-action:none}
  button.go{background:var(--red);border-color:var(--red)} button.arm{background:var(--amber);border-color:var(--amber);color:#111}
  button .fill{position:absolute;left:0;top:0;bottom:0;width:0;background:var(--red);transition:none}
  button.hold .fill{width:100%;transition:width 1.5s linear} button span{position:relative}
  button[disabled]{opacity:.45}
  .hide{display:none!important}
</style></head><body>
<div id="stage"><video id="v" playsinline muted autoplay></video><video id="nosleep" playsinline muted loop></video></div>
<div id="hint">Turn the phone sideways, then press Start the camera.<br>Keep this page open.</div>
<div id="badge"><span id="dot"></span><span id="msg">Ready</span></div>
<div id="air" class="hide">&#9679; LIVE</div>
<div id="bar"><button id="flip" class="hide">Flip</button><button id="go" class="go"><i class="fill"></i><span>Start the camera</span></button></div>
<script>
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var token = (/[#&]t=([a-f0-9]+)/.exec(location.hash) || [])[1] || '';
  try { if (token) localStorage.setItem('rcpt', token); else token = localStorage.getItem('rcpt') || ''; } catch (e) {} // a home-screen icon opens without the code in the link, so it is kept here
  var stream = null, pc = null, running = false, facing = 'environment', timer = null, lock = null, tries = 0, busy = false, armed = false, armT = null, holdT = null, nsStream = null;
  function say(t, kind) { $('msg').textContent = t; $('badge').className = kind || ''; }
  function api(path, body) {
    return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Token': token }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ('Error ' + r.status)); return j; }); });
  }
  var VID = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
  function grab(face, exact) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.reject(new Error('Open this page from the QR code on the church PC (the link starts with https).'));
    var fm = exact ? { exact: face } : { ideal: face };
    return navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: fm, width: VID.width, height: VID.height, frameRate: VID.frameRate } })
      .catch(function () { return navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: fm } }); });
  }
  // keep the screen awake: the real way (Wake Lock), and a fallback for phones without it (a tiny moving picture that is always playing)
  function wakeLock() {
    try { if (navigator.wakeLock && !lock) navigator.wakeLock.request('screen').then(function (l) { lock = l; l.addEventListener('release', function () { lock = null; }); }).catch(function () {}); } catch (e) {}
    try {
      if (!nsStream) { var c = document.createElement('canvas'); c.width = c.height = 16; var x = c.getContext('2d'), n = 0; setInterval(function () { x.fillStyle = (n++ % 2) ? '#000' : '#010101'; x.fillRect(0, 0, 16, 16); }, 500); nsStream = c.captureStream(2); }
      var ns = $('nosleep'); if (ns.srcObject !== nsStream) ns.srcObject = nsStream; ns.play().catch(function () {});
    } catch (e) {}
  }
  var standalone = (window.matchMedia && matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches) || navigator.standalone;
  function canFs() { var d = document.documentElement; return !!(d.requestFullscreen || d.webkitRequestFullscreen); }
  function inFs() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }
  function fullscreen() { try { var d = document.documentElement; if (inFs()) return; var f = d.requestFullscreen || d.webkitRequestFullscreen; if (f) { var r = f.call(d, { navigationUI: 'hide' }); if (r && r.catch) r.catch(function () {}); } } catch (e) {} }
  document.addEventListener('click', function () { if (running && !inFs()) fullscreen(); }, true); // a tap on the picture tries again if the bar came back
  if (!canFs() && !standalone) $('hint').innerHTML += '<br><small>To hide the browser bar: Share, then Add to Home Screen, and open it from there.</small>';
  function closePc() { if (pc) { try { pc.onconnectionstatechange = null; pc.close(); } catch (e) {} pc = null; } }
  function later(ms) { clearTimeout(timer); if (running) timer = setTimeout(connect, ms); }
  function attach(p) {
    stream.getVideoTracks().forEach(function (t) { var s = p.addTrack(t, stream); try { var q = s.getParameters(); if (!q.encodings || !q.encodings.length) q.encodings = [{}]; q.encodings[0].maxBitrate = 6000000; q.degradationPreference = 'maintain-resolution'; s.setParameters(q).catch(function () {}); } catch (e) {} });
  }
  function connect() {
    if (!running || !stream) return;
    closePc(); say(tries ? 'LOST - trying again' : 'CONNECTING', 'wait');
    var p = pc = new RTCPeerConnection({ iceServers: [] });
    attach(p);
    p.onconnectionstatechange = function () {
      if (p !== pc) return;
      if (p.connectionState === 'connected') { tries = 0; say('CONNECTED', 'live'); poll(); }
      else if (p.connectionState === 'failed' || p.connectionState === 'closed') { tries++; say('LOST - trying again', 'bad'); showAir(false); later(1500); }
      else if (p.connectionState === 'disconnected') { say('LOST - trying again', 'bad'); showAir(false); clearTimeout(timer); timer = setTimeout(function () { if (p === pc && p.connectionState !== 'connected') { tries++; connect(); } }, 4000); }
    };
    p.createOffer().then(function (o) { return p.setLocalDescription(o); }).then(function () {
      return new Promise(function (res) { if (p.iceGatheringState === 'complete') return res(); var done = function () { p.removeEventListener('icegatheringstatechange', ch); res(); }; var ch = function () { if (p.iceGatheringState === 'complete') done(); }; p.addEventListener('icegatheringstatechange', ch); setTimeout(done, 2500); });
    }).then(function () { return api('/offer', { sdp: p.localDescription.sdp }); })
      .then(function (a) { if (p !== pc) return; return p.setRemoteDescription({ type: 'answer', sdp: a.sdp }); })
      .catch(function (e) { if (p !== pc) return; tries++; var bad = /token|Not allowed/i.test(e.message); say(bad ? 'Code not valid - scan again' : 'WAITING for Redcast', bad ? 'bad' : 'wait'); if (!bad) later(3000); });
  }
  // Is this camera on the air right now? The PC says so (Camera 2 is on the Output). The LIVE light is only on then, and only while connected.
  var onair = false, pollT = null;
  function showAir(v) { onair = !!v; var on = onair && pc && pc.connectionState === 'connected'; $('air').classList.toggle('hide', !on); document.body.classList.toggle('onair', !!on); }
  function poll() {
    clearTimeout(pollT);
    if (!running) { showAir(false); return; }
    api('/state').then(function (j) { showAir(j.onair); }).catch(function () { showAir(false); }).then(function () { pollT = setTimeout(poll, 1000); });
  }
  function ended() { if (running && !busy) { say('Camera stopped - press Start', 'bad'); stop(true); } }
  function setGo(label, cls) { $('go').querySelector('span').textContent = label; $('go').className = cls || ''; }
  function disarm() { armed = false; clearTimeout(armT); clearTimeout(holdT); $('go').classList.remove('hold'); if (running) setGo('Stop'); }
  function start() {
    $('go').disabled = true; say('STARTING', 'wait'); wakeLock(); fullscreen();
    grab(facing, false).then(function (s) {
      stream = s; running = true; tries = 0; $('hint').classList.add('hide');
      var v = $('v'); v.srcObject = s; v.play().catch(function () {});
      setGo('Stop'); $('go').disabled = false; $('flip').classList.remove('hide');
      s.getVideoTracks()[0].onended = ended;
      wakeLock(); connect();
    }).catch(function (e) { $('go').disabled = false; say(/denied|NotAllowed|Permission/i.test(e.name + e.message) ? 'Camera blocked - allow it, then press Start' : e.message, 'bad'); });
  }
  function stop(keepMsg) {
    running = false; disarm(); clearTimeout(timer); closePc(); showAir(false);
    if (stream) stream.getTracks().forEach(function (t) { t.onended = null; t.stop(); }); stream = null; $('v').srcObject = null;
    try { if (lock) lock.release(); } catch (e) {} lock = null;
    try { $('nosleep').pause(); } catch (e) {}
    try { if (document.fullscreenElement) document.exitFullscreen(); } catch (e) {}
    api('/bye').catch(function () {});
    setGo('Start the camera', 'go'); $('flip').classList.add('hide'); $('hint').classList.remove('hide'); if (!keepMsg) say('Stopped', '');
  }
  // Start is one press. Stop needs a press (it turns amber and says HOLD TO STOP) and then a long press (1.5 seconds, a fill shows the time).
  var go = $('go');
  go.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  go.addEventListener('pointerdown', function (e) {
    if (!running) return;
    e.preventDefault(); try { go.setPointerCapture(e.pointerId); } catch (x) {}
    if (!armed) { armed = true; setGo('Hold to stop', 'arm'); clearTimeout(armT); armT = setTimeout(disarm, 4000); return; }
    clearTimeout(armT); go.classList.add('hold'); setGo('Keep holding...', 'arm hold');
    holdT = setTimeout(function () { stop(); }, 1500);
  });
  function release() { if (!running || !armed) return; clearTimeout(holdT); if (go.classList.contains('hold')) { go.classList.remove('hold'); setGo('Hold to stop', 'arm'); clearTimeout(armT); armT = setTimeout(disarm, 4000); } }
  go.addEventListener('pointerup', release); go.addEventListener('pointercancel', release);
  go.addEventListener('click', function () { if (!running) start(); });
  // Flip: the old camera has to be let go first, or most phones refuse to open the other one.
  $('flip').addEventListener('click', function () {
    if (!stream || busy) return; busy = true;
    var want = facing === 'environment' ? 'user' : 'environment', old = stream.getVideoTracks()[0];
    old.onended = null; old.stop();
    var done = function (s, f) {
      facing = f; var nt = s.getVideoTracks()[0]; stream = s; $('v').srcObject = s; $('v').play().catch(function () {}); nt.onended = ended;
      var snd = pc && pc.getSenders().filter(function (x) { return x.track === null || (x.track && x.track.kind === 'video'); })[0];
      if (snd) snd.replaceTrack(nt).catch(function () { connect(); }); else connect();
    };
    grab(want, true).then(function (s) { done(s, want); })
      .catch(function () { return grab(facing, false).then(function (s) { done(s, facing); }); })
      .catch(function (e) { say(e.message, 'bad'); })
      .then(function () { busy = false; });
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && running) { wakeLock(); if (!pc || pc.connectionState !== 'connected') connect(); } });
  if (!token) { say('Open from the QR code', 'bad'); go.disabled = true; }
  else if (!window.isSecureContext) say('Use the https link', 'bad');
})();
</script></body></html>`;

function create(env) { // env: { log(text), dataDir, offer(sdp): Promise<{sdp}|null>, bye(): void, state(): { live }, noteTry?: fn }
  const log = (m) => { try { env.log('Phone camera: ' + m); } catch (e) { /* ignore */ } };
  let server = null, ip = '', token = '', onAir = false;
  const fails = new Map(); // ip -> { n, until }
  const file = (n) => path.join(env.dataDir, n);

  function loadToken() {
    if (token) return token;
    try { const j = JSON.parse(fs.readFileSync(file('phonecam.json'), 'utf8')); if (/^[a-f0-9]{32}$/.test(j.token)) token = j.token; } catch (e) { /* first time */ }
    if (!token) { token = crypto.randomBytes(16).toString('hex'); try { fs.writeFileSync(file('phonecam.json'), JSON.stringify({ token })); } catch (e) { /* ignore */ } }
    return token;
  }
  function resetToken() { // a new code: every phone that was paired stops working
    token = crypto.randomBytes(16).toString('hex');
    try { fs.writeFileSync(file('phonecam.json'), JSON.stringify({ token })); } catch (e) { /* ignore */ }
    try { env.bye(); } catch (e) { /* ignore */ }
    return token;
  }
  function loadCert(ips) {
    try {
      const j = JSON.parse(fs.readFileSync(file('phonecam-cert.json'), 'utf8'));
      if (j.cert && j.key && Date.now() - j.made < 300 * 86400000 && ips.every((a) => (j.ips || []).includes(a))) return j;
    } catch (e) { /* make a new one */ }
    const c = makeCert(ips);
    try { fs.writeFileSync(file('phonecam-cert.json'), JSON.stringify(c)); } catch (e) { /* ignore */ }
    log('made a new certificate for ' + (ips.join(', ') || 'this PC'));
    return c;
  }
  const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  const ipOf = (req) => (req.socket && req.socket.remoteAddress) || '';
  const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };

  function handle(req, res) {
    const url = (req.url || '/').split('?')[0], who = ipOf(req);
    if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      res.end(PHONE_PAGE); return;
    }
    if (req.method === 'GET' && url === '/manifest.json') {
      res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ name: 'Redcast camera', short_name: 'Camera', start_url: '/', display: 'fullscreen', orientation: 'landscape', background_color: '#000000', theme_color: '#000000' })); return;
    }
    if (req.method !== 'POST' || (url !== '/offer' && url !== '/bye' && url !== '/state')) { json(res, 404, { error: 'Not found' }); return; }
    const f = fails.get(who);
    if (f && f.until > Date.now()) { json(res, 429, { error: 'Not allowed right now. Wait a minute.' }); return; }
    if (!same(req.headers['x-token'] || '', loadToken())) {
      const n = ((f && f.n) || 0) + 1; fails.set(who, { n, until: n >= 5 ? Date.now() + Math.min(600000, 60000 * (n - 4)) : 0 });
      json(res, 403, { error: 'Not allowed (this code is not valid)' }); return;
    }
    fails.delete(who);
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 200000) req.destroy(); });
    req.on('end', async () => {
      try {
        if (url === '/state') { json(res, 200, { onair: onAir }); return; }
        if (url === '/bye') { try { env.bye(); } catch (e) { /* ignore */ } json(res, 200, { ok: true }); return; }
        const sdp = String((JSON.parse(body || '{}')).sdp || '');
        if (!/^v=0/.test(sdp)) { json(res, 400, { error: 'Bad request' }); return; }
        const a = await env.offer(sdp);
        if (a && a.sdp) json(res, 200, { sdp: a.sdp }); else json(res, 503, { error: 'Redcast is not ready for a phone camera (is it switched on in Settings?)' });
      } catch (e) { json(res, 500, { error: 'Something went wrong: ' + e.message }); }
    });
  }

  function info() {
    const ips = lanAddresses();
    return { on: !!server, port: PORT, ips, url: server && ip ? `https://${ip}:${PORT}/#t=${loadToken()}` : '', host: ip };
  }
  function setOnAir(v) { onAir = !!v; }
  function nextHost() { // the first guess was the wrong network card: step to the next address
    const ips = lanAddresses(); if (!ips.length) return info();
    ip = ips[(Math.max(0, ips.indexOf(ip)) + 1) % ips.length]; log('address for the phone: ' + ip);
    return info();
  }
  function start() {
    return new Promise((resolve) => {
      if (server) { resolve(Object.assign({ ok: true }, info())); return; }
      let c;
      try { ip = lanAddresses()[0] || ''; c = loadCert(lanAddresses()); loadToken(); } catch (e) { log('could not start: ' + e.message); resolve({ ok: false, error: e.message }); return; }
      const s = https.createServer({ key: c.key, cert: c.cert }, handle);
      s.on('error', (e) => { log('server error: ' + e.message); if (!server) resolve({ ok: false, error: e.code === 'EADDRINUSE' ? 'Port ' + PORT + ' is already in use by another program.' : e.message }); });
      s.on('tlsClientError', () => { /* a phone that has not accepted the certificate yet: normal */ });
      s.listen(PORT, '0.0.0.0', () => { server = s; log('listening on ' + (ip || 'this PC') + ':' + PORT); resolve(Object.assign({ ok: true }, info())); });
    });
  }
  function stop() {
    const s = server; server = null;
    onAir = false;
    if (s) { try { s.close(); if (s.closeAllConnections) s.closeAllConnections(); } catch (e) { /* ignore */ } log('stopped'); }
  }
  return { start, stop, info, nextHost, setOnAir, resetToken, isOn: () => !!server };
}

module.exports = { create, makeCert, lanAddresses, PORT, PHONE_PAGE };
