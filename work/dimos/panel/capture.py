"""Private, explicitly requested 3D captures. No network or robot controls.

t is measured at the sensor callback (video before preview conversion). It is
a common Mac receive clock, NOT a hardware sync guarantee. Source times, when
available, stay in separate clock domains for later offset estimation.
"""
import json
import math
import os
import queue
import shutil
import statistics
import threading
import time
import uuid
from collections import deque
from contextlib import ExitStack
from io import BytesIO
from pathlib import Path

ROOT = Path.home() / "Library/Application Support/Orma/Scans3D"
RESERVE = 2 * 1024**3
BUDGET = 4 * 1024**3
MAX_POINTS = 500_000
STREAMS = ("frames", "clouds", "poses", "imu")


def _number(value):
    return type(value) in (float, int) and abs(value) <= 2**63 and math.isfinite(value)


def source_time(data):
    """Numeric allowlist. Do not retain headers, network IDs or message bodies."""
    result = {}
    header = data.get("header")
    stamp = header.get("stamp") if isinstance(header, dict) else None
    if stamp is None:
        stamp = data.get("stamp", data.get("timestamp"))
    if isinstance(stamp, dict):
        sec = stamp.get("sec", stamp.get("secs"))
        ns = stamp.get("nanosec", stamp.get("nsecs"))
        if type(sec) is int and type(ns) is int and 0 <= sec < 2**33 and 0 <= ns < 10**9:
            result["stamp"] = [sec, ns]
    elif _number(stamp):
        result["sourceTime"] = stamp
    if _number(data.get("tick")):
        result["tick"] = data["tick"]
    return result


def _open(path):
    return os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb")


def _json(obj):
    return (json.dumps(obj, allow_nan=False, separators=(",", ":")) + "\n").encode()


def _moved(previous, current):
    if math.dist(previous[:3], current[:3]) >= .08:
        return True
    # q and -q represent the same orientation.
    a, b = previous[3:], current[3:]
    dot = sum(x*y for x, y in zip(a, b)) / (math.hypot(*a) * math.hypot(*b))
    return abs(dot) <= math.cos(math.radians(4) / 2)


def _quality(rgb):
    import numpy as np
    thumb = rgb.convert("L")
    thumb.thumbnail((320, 240))
    gray = np.asarray(thumb)
    a = gray.astype(np.float32)
    lap = (4*a[1:-1, 1:-1] - a[:-2, 1:-1] - a[2:, 1:-1]
           - a[1:-1, :-2] - a[1:-1, 2:])
    return round(float(lap.var()), 3), gray


def _visual_link(previous, gray):
    """Cheap capture hint only. Never reject a photo on descriptor counts."""
    import numpy as np
    # Keep OpenCV and its separate FFmpeg runtime out of the PyAV process.
    # One high-contrast patch per tile, normalized against exposure changes.
    tile = 16
    rows, cols = (np.array(gray.shape) - 8) // tile
    if rows * cols < 12:
        return None, 'texture'
    a = gray.astype('f4')
    dx = a[4:-4, 5:-3] - a[4:-4, 3:-5]
    dy = a[5:-3, 4:-4] - a[3:-5, 4:-4]
    energy = (dx*dx + dy*dy)[:rows*tile, :cols*tile]
    cells = energy.reshape(rows, tile, cols, tile).transpose(0, 2, 1, 3)
    peaks = cells.reshape(rows, cols, -1).argmax(axis=2)
    y, x = np.indices(peaks.shape)*tile
    patches = np.lib.stride_tricks.sliding_window_view(a, (9, 9))
    samples = patches[y+peaks//tile, x+peaks%tile].reshape(-1, 81)
    samples -= samples.mean(axis=1, keepdims=True)
    norm = np.linalg.norm(samples, axis=1)
    good = norm > 9*8
    if good.sum() < 12:
        return None, 'texture'
    current = samples[good] / norm[good, None]
    if previous is not None:
        scores = previous @ current.T
        top = np.partition(scores, -2, axis=1)[:, -2:]
        shared = (top[:, 1] > .76) & (top[:, 1]-top[:, 0] > .05)
        if np.unique(scores.argmax(axis=1)[shared]).size < 6:
            return current, 'overlap'
    return current, None


class _Limit(Exception):
    pass


class Capture:
    """One writer thread per active scan. Producers never wait for disk/codec."""
    def __init__(self):
        self.id = uuid.uuid4().hex
        self.path = ROOT / self.id
        self.created_directory = False
        self.started = time.monotonic()
        self.created = time.time()
        self.stopped = None
        self.interrupted = False
        self.halt = threading.Event()
        self.done = threading.Event()
        self.jobs = queue.Queue(maxsize=256)
        self.slots = {name: threading.BoundedSemaphore(3) for name in ("frames", "clouds")}
        self.worker = threading.Thread(target=self._write, daemon=True, name="Orma3D")
        self.count = dict(frames=0, clouds=0, points=0, poses=0, imu=0, dropped=0,
                          rejected=0, blurred=0, duplicates=0, weakLinks=0, lowLight=0)
        self.descriptors = None
        self.hint = None
        self.bytes = 0
        self.latest_pose = None
        self.last_candidate = self.last_image = -math.inf
        self.last_pose = None
        self.scores = deque(maxlen=12)
        self.final = None

    def start(self):
        self.worker.start()

    def stop(self, interrupted=False):
        if not self.halt.is_set():
            self.interrupted = interrupted
            self.stopped = time.monotonic()
            self.halt.set()

    def report(self):
        if self.final is not None:
            return self.final.copy()
        return dict(id=self.id, state="saving" if self.halt.is_set() else "recording",
                    code="ok", elapsed=round((self.stopped or time.monotonic()) - self.started, 2),
                    hint=self.hint, **self.count)

    def _submit(self, kind, meta, payload=None):
        if self.halt.is_set() or self.done.is_set():
            return
        slot = self.slots.get(kind)
        if slot and not slot.acquire(blocking=False):
            self.count["dropped"] += 1
            return
        try:
            self.jobs.put_nowait((kind, meta, payload))
        except queue.Full:
            if slot:
                slot.release()
            self.count["dropped"] += 1

    def pose(self, t, value, data):
        self.latest_pose = t, value
        self._submit("poses", dict(t=t, pose=value, **source_time(data)))

    def imu(self, t, data):
        imu = data.get("imu_state") if isinstance(data, dict) else None
        if not isinstance(imu, dict):
            return
        values = {}
        for key in ("rpy", "gyroscope", "accelerometer", "quaternion"):
            raw = imu.get(key)
            n = 4 if key == "quaternion" else 3
            if (isinstance(raw, list) and len(raw) >= n and
                    all(_number(v) and abs(v) < 1e5 for v in raw[:n])):
                values[key] = raw[:n]
        if values:
            self._submit("imu", dict(t=t, **values, **source_time(data)))

    def cloud(self, t, points, data, resolution):
        # The decoder owns one immutable array per message. Pass the original
        # array to the worker before decimation for the UI, never the JPEG/JSON.
        if len(points) > MAX_POINTS:
            self.count["dropped"] += 1
            return
        self._submit("clouds", dict(t=t, resolution=resolution, **source_time(data)), points)

    def video(self, t, frame, latest_pose):
        if t - self.last_candidate < .125:
            return
        self.last_candidate = t
        if not (16 <= frame.width <= 4096 and 16 <= frame.height <= 2160):
            self.count["dropped"] += 1
            return
        pose = latest_pose[1] if latest_pose and 0 <= t - latest_pose[0] <= .35 else None
        meta = dict(t=t, width=frame.width, height=frame.height)
        if pose is not None:
            meta["priorPoseAgeMs"] = round(1000*(t - latest_pose[0]), 3)
        if _number(frame.pts) and frame.time_base:
            meta.update(pts=frame.pts, timeBase=[frame.time_base.numerator, frame.time_base.denominator])
        self._submit("frames", meta, (frame, pose))

    def _image(self, meta, payload):
        frame, pose = payload
        if pose is not None and self.last_pose is not None:
            if not _moved(self.last_pose, pose):
                self.count["duplicates"] += 1
                return
        elif meta["t"] - self.last_image < .5:
            self.count["duplicates"] += 1
            return
        rgb = frame.reformat(format="rgb24").to_image()
        score, gray = _quality(rgb)
        light = round(float(gray.mean()))
        # Reject near-uniform/blurred views. Keep trying at the same location
        # until a sharp candidate has actually been accepted.
        limit = min(55., max(4., .18*statistics.median(self.scores))) if self.scores else 4.
        if score < limit:
            self.hint = 'light' if light < 40 or light > 220 else 'blur'
            self.count["blurred"] += 1
            return
        self.descriptors, self.hint = _visual_link(self.descriptors, gray)
        if self.hint == 'overlap':
            self.count['weakLinks'] += 1
        if light < 40 or light > 220:
            self.hint = 'light'
            self.count['lowLight'] += 1
        buff = BytesIO()
        rgb.save(buff, "JPEG", quality=95, subsampling=0)
        self.last_pose, self.last_image = pose, meta["t"]
        self.scores.append(score)
        meta.update(sharpness=score, brightness=light, path=f'images/{self.count["frames"]+1:06}.jpg')
        return buff.getbuffer()

    def _cloud(self, meta, points):
        import numpy as np
        a = np.asarray(points, dtype="<f4")
        a = a[np.isfinite(a).all(axis=1) & (np.abs(a).max(axis=1) < 1e4)]
        if not len(a):
            return
        buff = BytesIO()
        np.save(buff, a, allow_pickle=False)
        meta.update(n=len(a), path=f'clouds/{self.count["clouds"]+1:06}.npy')
        return buff.getbuffer()

    def _store(self, files, kind, meta, payload):
        blob = None
        if kind in self.slots:
            try:
                blob = self._image(meta, payload) if kind == "frames" else self._cloud(meta, payload)
            except (ValueError, TypeError, OverflowError, OSError):
                self.count["dropped"] += 1
                return
            if blob is None:
                self.count["rejected"] += 1
                return
        line = _json(meta)
        size = len(line) + (len(blob) if blob is not None else 0)
        if self.bytes + size > BUDGET:
            raise _Limit()
        if blob is not None:
            if shutil.disk_usage(self.path).free < RESERVE + size:
                raise _Limit()
            with _open(self.path / meta["path"]) as file:
                file.write(blob)
        files[kind].write(line)
        self.bytes += size
        self.count[kind] += 1
        self.count["points"] += meta.get("n", 0)

    def _manifest(self, stats):
        with _open(self.path / ".manifest") as file:
            file.write(_json(dict(version=1, **stats, bytes=self.bytes,
                                  source="go2_webrtc", createdAt=self.created,
                                  clock="mac_monotonic_receive_s", hardwareSync=False,
                                  poseFormat="xyz_m_qxyzw", cloudFormat="voxel_xyz_m_f32",
                                  calibration=None)))
        os.replace(self.path / ".manifest", self.path / "manifest.json")

    def _collect(self):
        root = self.path.parent
        for directory in (root.parent, root):
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            if directory.is_symlink() or directory.stat().st_uid != os.getuid():
                raise PermissionError()
        if shutil.disk_usage(root).free < RESERVE + 16*1024**2:
            raise OSError()
        self.path.mkdir(mode=0o700)
        self.created_directory = True
        for folder in ("images", "clouds"):
            (self.path / folder).mkdir(mode=0o700)
        with ExitStack() as stack:
            files = {k: stack.enter_context(_open(self.path / (k + ".jsonl"))) for k in STREAMS}
            self._manifest(self.report())
            while not self.halt.is_set() or not self.jobs.empty():
                try:
                    kind, meta, payload = self.jobs.get(timeout=.1)
                except queue.Empty:
                    continue
                try:
                    self._store(files, kind, meta, payload)
                finally:
                    if kind in self.slots:
                        self.slots[kind].release()
                    del payload

    def _write(self):
        code = "ok"
        try:
            self._collect()
            if self.interrupted:
                code = "interrupted"
        except _Limit:
            code = "limit"
            self.count["dropped"] += 1 + self.jobs.qsize()
        except Exception:
            # Never forward path names, sensor data or exception strings.
            code = "storage"
        self.stop()
        result = self.report()
        if code == "storage":
            result.update(state="error", code=code)
        elif not result["clouds"] and not result["frames"]:
            result.update(state="error", code="empty" if code == "ok" else code)
        else:
            result.update(state="ready", code=code)
        if self.created_directory:
            try:
                self._manifest(result)
            except Exception:
                result.update(state="error", code="storage")
        self.final = result
        self.done.set()
