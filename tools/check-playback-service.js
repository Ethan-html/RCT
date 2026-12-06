// Checks apps/redcast/playback.js on its own (a fake player behind it): the state, every command, and the by-name commands the remote bridge uses.
// Run:  node tools/check-playback-service.js
const assert = require('assert');
const { createPlaybackService } = require('../apps/redcast/playback.js');
let n = 0; const ok = (m) => { n++; console.log('OK    ' + m); };
(async () => {
  const el = { paused: true, ended: false, position: 0, duration: 100, loop: false }, calls = [];
  const world = { clipId: 7, started: false, onStream: false, screens: [], target: 'stream', qi: -1, ql: 0 };
  const host = {
    read: () => (world.clipId ? { clipId: world.clipId, name: 'Sunday intro', started: world.started, paused: el.paused, ended: el.ended, position: el.position, duration: el.duration, loop: el.loop, target: world.target, onStream: world.onStream, screens: world.screens, queueIndex: world.qi, queueLength: world.ql } : { target: world.target }),
    play: async (id, t) => { calls.push(['play', id, t]); world.clipId = id; world.started = true; world.onStream = true; el.paused = false; },
    pause: () => { calls.push(['pause']); el.paused = true; }, resume: () => { calls.push(['resume']); el.paused = false; },
    stop: () => { calls.push(['stop']); el.paused = true; el.position = 0; world.started = false; world.onStream = false; },
    seek: (s) => { calls.push(['seek', s]); el.position = s; }, setLoop: (b) => { calls.push(['loop', b]); el.loop = b; }, next: () => calls.push(['next']),
  };
  const sv = createPlaybackService(host);

  assert.equal(sv.state().active, false); assert.equal(sv.state().status, 'idle'); ok('idle before anything is started');
  let r = await sv.stop(); assert.equal(r.ok, false); assert.match(r.error, /No video/); ok('Stop with nothing playing answers in words, not an error');
  world.started = true; el.paused = false; assert.equal(sv.state().active, false); ok('a started video that is not on the Output or a screen is not "active"');
  world.onStream = true; el.position = 65; let s = sv.state();
  assert.equal(s.active, true); assert.equal(s.status, 'playing'); assert.equal(s.elapsedText, '1:05'); assert.equal(s.remainingText, '-0:35'); assert.equal(s.remainingSec, 35); assert.equal(s.progress, 0.65);
  ok('playing: elapsed 1:05, remaining -0:35, progress 65%');
  world.onStream = false; world.screens = ['TV 1']; assert.equal(sv.state().active, true); ok('on an external screen only counts too');
  el.duration = 3725; el.position = 3700; s = sv.state(); assert.equal(s.elapsedText, '1:01:40'); assert.equal(s.remainingText, '-0:25'); ok('long videos show hours');
  el.duration = Infinity; s = sv.state(); assert.equal(s.progress, 0); assert.equal(s.durationSec, 0); ok('a video with no known length does not break the numbers');
  el.duration = 100; el.position = 30; world.onStream = true;

  const seen = []; const off = sv.on((st) => seen.push(st.elapsedText)); const first = seen.length;
  sv.notify(); sv.notify(); assert.equal(seen.length, first); ok('listeners are not told again when nothing changed');
  el.position = 31; sv.notify(); assert.equal(seen[seen.length - 1], '0:31'); ok('listeners are told when the second changes');
  el.position = 31.4; sv.notify(); const cnt = seen.length; sv.notify(); assert.equal(seen.length, cnt); ok('fractions of a second do not spam the listeners');

  r = await sv.pause(); assert.deepEqual(calls.pop(), ['pause']); assert.equal(r.state.status, 'paused'); ok('pause');
  r = await sv.resume(); assert.deepEqual(calls.pop(), ['resume']); assert.equal(r.state.status, 'playing'); ok('resume');
  r = await sv.toggle(); assert.equal(r.state.status, 'paused'); r = await sv.toggle(); assert.equal(r.state.status, 'playing'); ok('toggle');
  r = await sv.seek({ fraction: 0.5 }); assert.deepEqual(calls.pop(), ['seek', 50]); ok('seek by fraction');
  r = await sv.seek({ seconds: 500 }); const last = calls.pop(); assert(last[1] < 100 && last[1] > 99); ok('seek past the end stops just short of it');
  r = await sv.seek({ seconds: -5 }); assert.deepEqual(calls.pop(), ['seek', 0]); ok('seek before the start goes to 0');
  r = await sv.seek({}); assert.equal(r.ok, false); ok('seek with no position is refused with words');
  r = await sv.restart(); assert.deepEqual(calls.pop(), ['seek', 0]); ok('restart');
  r = await sv.setLoop({ loop: true }); assert.equal(r.state.loop, true); ok('loop on');
  r = await sv.next(); assert.deepEqual(calls.pop(), ['next']); ok('next in the queue');
  r = await sv.play({ clipId: 9, target: 'both' }); assert.deepEqual(calls.pop(), ['play', 9, 'both']); assert.equal(r.state.clipId, 9); ok('play a clip on a target');
  r = await sv.play({ clipId: 'x' }); assert.equal(r.ok, false); ok('play without a clip is refused');
  r = await sv.stop(); assert.deepEqual(calls.pop(), ['stop']); assert.equal(r.state.active, false); assert.equal(r.state.status, 'idle'); ok('stop ends it: not active any more');
  off();

  assert.deepEqual(sv.ops.slice().sort(), ['video.loop', 'video.next', 'video.pause', 'video.play', 'video.restart', 'video.resume', 'video.seek', 'video.state', 'video.stop', 'video.toggle']); ok('the by-name commands are all there');
  world.started = true; world.onStream = true; el.paused = false; el.position = 10;
  r = await sv.call('video.state'); assert.equal(r.ok, true); assert.equal(r.state.status, 'playing');
  r = await sv.call('video.pause'); assert.equal(r.state.status, 'paused'); r = await sv.call('video.seek', { fraction: 0.25 }); assert.equal(r.state.positionSec, 25);
  r = await sv.call('video.nope'); assert.equal(r.ok, false); ok('commands by name work, unknown ones are refused');
  console.log(`\nALL ${n} PASSED`);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
