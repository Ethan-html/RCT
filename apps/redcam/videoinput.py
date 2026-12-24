"""
Camera pictures for Redcam: a camera input on this computer (USB / capture card) or Redcast's shared camera.

Used for the live preview and the scene thumbnails. It only opens a camera while someone is looking.
"""
import base64
import os
import re
import threading
import time

try:
    import cv2
    import numpy as np
    CV_ERROR = ""
except Exception as _exc:  # pragma: no cover
    cv2 = np = None
    CV_ERROR = f"OpenCV is not installed ({_exc}). Run: pip install opencv-python-headless numpy"

from flask import Response, jsonify


# ------------------------------------------------------------------ video inputs on this computer
if cv2 is not None:
    BACKEND = cv2.CAP_DSHOW if os.name == "nt" else cv2.CAP_ANY
else:  # pragma: no cover
    BACKEND = 0


REDCAST_CAM_URL = "http://127.0.0.1:8767"     # Redcast (same computer) keeps the capture card and shares a small live copy
REDCAST_INDEX = -2                               # the "Picture source" value that means "use Redcast's camera"


class RedcastCap:
    """Looks like a camera input to Redcam, but the pictures come from Redcast, which owns the capture card
    (a capture card can only be opened by one program). Only a small stream is read, and only while this is in use."""

    def __init__(self):
        self._lock = threading.Lock()
        self._jpg, self._seq, self._got = None, 0, 0
        self._alive, self._stop, self._resp = True, False, None
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self):
        import requests
        try:
            self._resp = requests.get(REDCAST_CAM_URL + "/camera/stream", stream=True, timeout=(2, 6))
            buf = b""
            for chunk in self._resp.iter_content(chunk_size=32768):
                if self._stop:
                    break
                buf += chunk
                while True:                                       # parse: --boundary, headers, Content-Length, picture
                    h = buf.find(b"\r\n\r\n")
                    if h < 0:
                        break
                    m = re.search(rb"Content-Length: (\d+)", buf[:h], re.I)
                    if not m:
                        buf = buf[h + 4:]
                        continue
                    n = int(m.group(1))
                    if len(buf) < h + 4 + n:
                        break
                    jpg, buf = buf[h + 4:h + 4 + n], buf[h + 4 + n:]
                    with self._lock:
                        self._jpg, self._seq = jpg, self._seq + 1
        except Exception:
            pass
        self._alive = False

    def isOpened(self):
        return self._alive

    def grab(self):                                               # wait briefly for a picture we have not used yet
        t0 = time.time()
        while self._alive and not self._stop and self._seq == self._got and time.time() - t0 < 0.2:
            time.sleep(0.01)
        if self._seq == self._got:
            return False
        self._got = self._seq
        return True

    def retrieve(self):
        with self._lock:
            jpg = self._jpg
        if not jpg:
            return False, None
        frame = cv2.imdecode(np.frombuffer(jpg, dtype=np.uint8), cv2.IMREAD_COLOR)
        return (frame is not None), frame

    def read(self):
        return (self.retrieve() if self.grab() else (False, None))

    def set(self, *_a):
        return False

    def release(self):
        self._stop = True
        self._alive = False
        try:
            if self._resp is not None:
                self._resp.close()
        except Exception:
            pass


def _open_device(index):
    """Open a camera / capture card. Returns a capture that has already delivered a frame, or None."""
    if index == REDCAST_INDEX:
        cap = RedcastCap()
        for _ in range(40):                                  # up to ~2 s for the first picture
            if cap.grab():
                return cap
            time.sleep(0.05)
        cap.release()
        return None
    for attempt in ("fast", "plain"):
        cap = None
        try:
            cap = cv2.VideoCapture(index, BACKEND)
            if cap is None or not cap.isOpened():
                if cap is not None:
                    cap.release()
                return None                                  # nothing there: don't retry
            if attempt == "fast":                            # most capture cards are much smoother as MJPG
                cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
                cap.set(cv2.CAP_PROP_FRAME_WIDTH, 1280)
                cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 720)
                cap.set(cv2.CAP_PROP_FPS, 30)
            for _ in range(30):
                ok, frame = cap.read()
                if ok and frame is not None:
                    try:
                        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
                    except Exception:
                        pass
                    return cap
                time.sleep(0.05)
        except Exception:
            pass
        if cap is not None:
            try:
                cap.release()
            except Exception:
                pass
    return None


def _thumb(frame, w=176):
    h = max(1, int(frame.shape[0] * w / frame.shape[1]))
    ok, buf = cv2.imencode(".jpg", cv2.resize(frame, (w, h), interpolation=cv2.INTER_AREA), [cv2.IMWRITE_JPEG_QUALITY, 65])
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode() if ok else ""


# ------------------------------------------------------------------ engine
class Engine:
    def __init__(self, env):
        self.env = env
        self.lock = threading.RLock()
        self.last_view = 0.0
        self.last_frame_at = 0.0
        self.source = "none"         # device | snapshot | none
        self.jpeg = b""
        self.frame_id = 0
        self._last_small = None
        self._last_frame = None      # newest full-size picture, for scene thumbnails
        self._thread = None
        self._video_gen = 0          # bumped when the camera input changes
        self._dev_wanted = -1
        self._open_index = -1
        self._yield_until = 0.0      # Redcast asked us to let go of the capture card until this time
        self._rc_at, self._rc_live = 0.0, False
        self._pending = None
        self._connecting = False
        self._device_lock = threading.Lock()

    def touch_view(self):
        self.last_view = time.time()

    def _want(self):
        return time.time() - self.last_view < 8

    def ensure_running(self):
        if cv2 is None:
            return
        with self.lock:
            if not (self._thread and self._thread.is_alive()):
                self._thread = threading.Thread(target=self._loop, daemon=True)
                self._thread.start()

    # ---- video: a camera input on this computer, or snapshots from the IP camera
    # ---- Redcast gets the capture card first
    def redcast_priority(self):
        """True while Redcast has asked us to let go, or while Redcast's camera is on (a capture card can only be opened by one program)."""
        now = time.monotonic()
        if now < self._yield_until:
            return True
        if now - self._rc_at > 3.0:
            self._rc_at = now
            try:
                import requests
                self._rc_live = bool(requests.get(REDCAST_CAM_URL + "/camera/status", timeout=0.5).json().get("camera"))
            except Exception:
                self._rc_live = False
        return self._rc_live

    def yield_device(self):
        """Redcast is about to open the capture card: drop it now and show Redcast's picture instead. Returns True if we were holding one."""
        held = self._open_index >= 0
        self._yield_until = time.monotonic() + 25.0
        if held:
            self._dev_wanted = REDCAST_INDEX
            self._video_gen += 1
        return held

    def scan_devices(self, limit=8):
        """Look for camera inputs on this computer. Each result carries a small live thumbnail."""
        out = []
        if cv2 is None:
            return out
        with self._device_lock:
            for i in range(limit):
                if i == self._open_index:                     # we are using it right now
                    small = self._last_small
                    h, w = (small.shape[:2] if small is not None else (0, 0))
                    out.append({"index": i, "label": f"Camera input {i}", "inUse": True,
                                "width": w, "height": h, "thumb": _thumb(small) if small is not None else ""})
                    continue
                cap = None
                try:
                    cap = cv2.VideoCapture(i, BACKEND)
                    if cap is None or not cap.isOpened():
                        continue
                    frame = None
                    for _ in range(20):
                        ok, f = cap.read()
                        if ok and f is not None and f.mean() > 0.5:
                            frame = f
                            break
                        time.sleep(0.05)
                    if frame is None:
                        continue
                    h, w = frame.shape[:2]
                    out.append({"index": i, "label": f"Camera input {i}", "inUse": False,
                                "width": w, "height": h, "thumb": _thumb(frame)})
                except Exception:
                    pass
                finally:
                    if cap is not None:
                        try:
                            cap.release()
                        except Exception:
                            pass
        return out

    def _start_connect(self, gen, index):
        if self._connecting:
            return
        self._connecting = True
        threading.Thread(target=self._connect_device, args=(gen, index), daemon=True).start()

    def _connect_device(self, gen, index):
        """Runs in the background so snapshots keep flowing while the device opens."""
        try:
            with self._device_lock:
                cap = _open_device(index)
            if cap is None:
                return
            if gen != self._video_gen or not self._want():
                cap.release()
                return
            with self.lock:
                old, self._pending = self._pending, (cap, index, gen)
            if old:
                old[0].release()
        except Exception:
            pass                                             # the loop tries again shortly
        finally:
            self._connecting = False

    def snapshot_jpeg(self, width=960, wait=5.0):
        """A fresh, larger picture from the chosen camera input (for scene thumbnails). None if it isn't live."""
        if cv2 is None:
            return None
        self.touch_view()
        self.ensure_running()
        start = self.frame_id
        t0 = time.time()
        while time.time() - t0 < wait:
            self.touch_view()
            if self.source == "device" and self._last_frame is not None and self.frame_id > start + 1:
                break
            time.sleep(0.05)
        else:
            return None
        frame = self._last_frame
        h = max(1, int(frame.shape[0] * width / frame.shape[1]))
        ok, buf = cv2.imencode(".jpg", cv2.resize(frame, (width, h), interpolation=cv2.INTER_AREA), [cv2.IMWRITE_JPEG_QUALITY, 85])
        return buf.tobytes() if ok else None

    def _snapshot_frame(self):
        try:
            data = self.env["camera_get"]("snapshot.jpg", timeout=3)
            return cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
        except Exception:
            return None

    def _loop(self):
        cap, fails, retry_at, last_cfg = None, 0, 0.0, 0.0
        gen = self._video_gen
        last_proc = 0.0
        try:
            while self._want():
                now = time.monotonic()
                if now - last_cfg > 1.0:                       # follow the Settings choice
                    last_cfg = now
                    try:
                        dev = int(self.env["get_settings"]().get("videoDevice", -1))
                    except (TypeError, ValueError):
                        dev = -1
                    if dev >= 0 and self.redcast_priority():   # Redcast has the capture card: use its picture, never open the card ourselves
                        dev = REDCAST_INDEX
                    if dev != self._dev_wanted:
                        self._dev_wanted = dev
                        self._video_gen += 1
                if gen != self._video_gen:                     # input changed: drop the old one, reconnect
                    gen = self._video_gen
                    if cap is not None:
                        cap.release()
                        cap, self._open_index = None, -1
                        self.source = "none"
                    retry_at = 0.0
                if cap is None and self._dev_wanted != -1:
                    if now >= retry_at and not self._connecting:
                        self._start_connect(gen, self._dev_wanted)
                        retry_at = now + (3 if self._dev_wanted == REDCAST_INDEX else 12)
                    with self.lock:
                        pend, self._pending = self._pending, None
                    if pend:
                        if pend[2] == gen:
                            cap, self._open_index, fails = pend[0], pend[1], 0
                        else:
                            pend[0].release()

                frame = None
                if cap is not None:
                    if not cap.grab():
                        fails += 1
                        if fails > 20:
                            cap.release()
                            cap, self._open_index, fails, retry_at = None, -1, 0, now + 3
                        time.sleep(0.04)
                        continue
                    fails = 0
                    if now - last_proc < 0.1:
                        continue
                    ok, frame = cap.retrieve()
                    if not ok:
                        frame = None
                    mode = "device"
                else:                                           # no input open (yet): use the IP camera's picture
                    if now - last_proc < 0.25:
                        time.sleep(0.03)
                        continue
                    frame = self._snapshot_frame()
                    mode = "snapshot"
                if frame is None:
                    if now - self.last_frame_at > 5:
                        self.source, self.jpeg = "none", b""
                    time.sleep(0.05)
                    continue
                last_proc = now
                self.last_frame_at = now
                self.source = mode
                self._publish(frame)
        finally:
            if cap is not None:
                cap.release()
            with self.lock:
                if self._pending:
                    self._pending[0].release()
                    self._pending = None
            self._video_gen += 1
            self._open_index = -1
            self.source, self.jpeg = "none", b""

    def _publish(self, frame):
        self._last_small = cv2.resize(frame, (320, 180), interpolation=cv2.INTER_AREA)
        self._last_frame = frame
        disp = cv2.resize(frame, (640, 360), interpolation=cv2.INTER_AREA)
        ok, buf = cv2.imencode(".jpg", disp, [cv2.IMWRITE_JPEG_QUALITY, 72])
        if ok:
            self.jpeg = buf.tobytes()
            self.frame_id += 1


ENGINE = None


def init(app, camera_get, get_settings):
    """Register the video-input routes on the Flask app."""
    global ENGINE
    ENGINE = eng = Engine({"camera_get": camera_get, "get_settings": get_settings})

    def fail(msg, code=400):
        return jsonify({"status": "error", "message": str(msg)}), code

    # ---- video input
    @app.route("/api/video/devices")
    def video_devices():
        if cv2 is None:
            return fail(CV_ERROR, 503)
        if eng.redcast_priority():                        # opening each camera to take a picture can crash a capture card that Redcast is using
            return fail("Redcast is using the camera, so Redcam can't scan camera inputs right now. Choose \"Redcast's camera\" to see its picture here.", 409)
        return jsonify({"status": "ok", "devices": eng.scan_devices()})

    @app.route("/api/video/release", methods=["POST"])
    def video_release():
        """Redcast calls this just before it opens the capture card."""
        return jsonify({"status": "ok", "released": bool(eng.yield_device())})

    @app.route("/api/video/frame")
    def video_frame():
        """Latest picture from the chosen camera input (used by the controller's live preview)."""
        if cv2 is None:
            return fail(CV_ERROR, 503)
        eng.touch_view()
        eng.ensure_running()
        t0 = time.time()
        while not eng.jpeg and time.time() - t0 < 6.0:        # a capture card can take a few seconds to open
            time.sleep(0.04)
        if not eng.jpeg:
            return fail("No picture yet", 503)
        resp = Response(eng.jpeg, mimetype="image/jpeg")
        resp.headers["Cache-Control"] = "no-store"
        return resp

    return eng
