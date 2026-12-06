// Redcast video playback service.
//
// ONE place that knows "what video is playing, where, how far along" and that does Stop / Pause / Resume / Seek / Play.
// The desktop screen draws its Stop button and progress bar from it, and anything else (the phone remote page, later) can use
// the same thing through the same names, instead of pressing buttons on the screen:
//
//   service.state()            -> the snapshot described below
//   service.on(fn)             -> fn(state) is called whenever something worth showing changed; returns a function that stops listening
//   service.call(op, args)     -> the same commands by name, for a bridge that only has text ("video.state", "video.stop", ...)
//   service.play({ clipId, target })      target: 'stream' | 'tv' | 'both'  (default: the one used last)
//   service.pause()  service.resume()  service.toggle()  service.stop()  service.restart()  service.next()
//   service.seek({ fraction: 0..1 }  or  { seconds: n })
//   service.setLoop({ loop: true|false })
//
// Every command answers { ok: true, state } or { ok: false, error: 'words an operator can read', state }.
//
// state():
//   active        true while a video that was started is on the Output or on an external screen (even if paused)
//   status        'playing' | 'paused' | 'idle'
//   clipId, name  the video
//   positionSec, durationSec, remainingSec, progress (0..1), elapsedText ('1:05'), remainingText ('-2:41')
//   loop, target, onStream, screens (names of the external screens showing it)
//   queue         { index, length } (index -1 = not playing from the queue)
//
// The service holds no video of its own. The app gives it a "host" with read() and the few actions it can do, which keeps this
// file free of the screen and easy to test.
(function (root) {
  'use strict';
  const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
  const IDLE = { active: false, status: 'idle', clipId: null, name: '', positionSec: 0, durationSec: 0, remainingSec: 0, progress: 0, elapsedText: '0:00', remainingText: '-0:00', loop: false, target: 'stream', onStream: false, screens: [], queue: { index: -1, length: 0 } };

  function createPlaybackService(host) {
    const listeners = new Set();
    let lastKey = '';

    function state() {
      const r = host.read() || {};
      if (!r.clipId) return Object.assign({}, IDLE, { target: r.target || 'stream', loop: !!r.loop, queue: { index: r.queueIndex == null ? -1 : r.queueIndex, length: r.queueLength || 0 } });
      const dur = Number.isFinite(r.duration) && r.duration > 0 ? r.duration : 0;
      const pos = Math.min(Math.max(0, r.position || 0), dur || Infinity);
      const onAir = !!r.onStream || (r.screens || []).length > 0;
      const active = !!r.started && onAir && !r.ended;
      return {
        active, status: !active ? 'idle' : r.paused ? 'paused' : 'playing',
        clipId: r.clipId, name: r.name || '', positionSec: pos, durationSec: dur, remainingSec: dur ? Math.max(0, dur - pos) : 0,
        progress: dur ? Math.min(1, pos / dur) : 0, elapsedText: fmt(pos), remainingText: '-' + fmt(dur ? Math.max(0, dur - pos) : 0),
        loop: !!r.loop, target: r.target || 'stream', onStream: !!r.onStream, screens: (r.screens || []).slice(),
        queue: { index: r.queueIndex == null ? -1 : r.queueIndex, length: r.queueLength || 0 },
      };
    }
    // Tell the listeners, but only when what they would show is different (the position ticks several times a second; the text only changes each second).
    const keyOf = (s) => [s.active, s.status, s.clipId, s.elapsedText, s.remainingText, s.loop, s.target, s.onStream, s.screens.join('|'), s.queue.index, s.queue.length, Math.round(s.progress * 400)].join('~');
    function notify(force) {
      if (!listeners.size) return;
      const s = state(), key = keyOf(s);
      if (!force && key === lastKey) return;
      lastKey = key;
      listeners.forEach((fn) => { try { fn(s); } catch (e) { /* one bad listener must not stop the others */ } });
    }
    const on = (fn) => { listeners.add(fn); try { const s = state(); lastKey = keyOf(s); fn(s); } catch (e) { /* ignore */ } return () => listeners.delete(fn); };
    const done = (ok, error) => { const s = state(); notify(true); return ok ? { ok: true, state: s } : { ok: false, error, state: s }; };
    const needActive = () => (state().active ? null : 'No video is playing.');

    const api = {
      state, on, notify,
      async play(a) {
        a = a || {};
        const id = Number(a.clipId);
        if (!Number.isFinite(id)) return done(false, 'Say which video to play.');
        const target = ['stream', 'tv', 'both'].includes(a.target) ? a.target : undefined;
        try { await host.play(id, target); } catch (e) { return done(false, 'Could not play that video: ' + e.message); }
        return done(true);
      },
      pause() { const e = needActive(); if (e) return done(false, e); host.pause(); return done(true); },
      resume() { const e = needActive(); if (e) return done(false, e); host.resume(); return done(true); },
      toggle() { const e = needActive(); if (e) return done(false, e); if (state().status === 'playing') host.pause(); else host.resume(); return done(true); },
      stop() { const e = needActive(); if (e) return done(false, e); host.stop(); return done(true); },
      restart() { const e = needActive(); if (e) return done(false, e); host.seek(0); return done(true); },
      next() { const e = needActive(); if (e) return done(false, e); host.next(); return done(true); },
      seek(a) {
        const e = needActive(); if (e) return done(false, e);
        a = a || {}; const s = state(); if (!s.durationSec) return done(false, 'This video has no length to move through yet.');
        let t = a.seconds != null ? Number(a.seconds) : a.fraction != null ? Number(a.fraction) * s.durationSec : NaN;
        if (!Number.isFinite(t)) return done(false, 'Say where to go: seconds or fraction.');
        host.seek(Math.min(Math.max(0, t), Math.max(0, s.durationSec - 0.05)));
        return done(true);
      },
      setLoop(a) { host.setLoop(!!(a && a.loop)); return done(true); },
    };
    // The same commands by text name, for a bridge that can only send { op, args } (the phone remote page, later).
    const OPS = { 'video.state': () => ({ ok: true, state: state() }), 'video.play': api.play, 'video.pause': api.pause, 'video.resume': api.resume, 'video.toggle': api.toggle, 'video.stop': api.stop, 'video.restart': api.restart, 'video.next': api.next, 'video.seek': api.seek, 'video.loop': api.setLoop };
    api.ops = Object.keys(OPS);
    api.call = async (op, args) => (OPS[op] ? OPS[op](args || {}) : { ok: false, error: 'Unknown video command: ' + op });
    return api;
  }

  root.createPlaybackService = createPlaybackService;
  if (typeof module !== 'undefined' && module.exports) module.exports = { createPlaybackService };
})(typeof window !== 'undefined' ? window : globalThis);
