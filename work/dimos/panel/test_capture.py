"""Synthetic timestamps, sensor samples and images only. No robot or real rooms."""
import asyncio
import io
import json
import math
import stat
import tempfile
import threading
import time
import unittest
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import av
import numpy as np
from PIL import Image

import capture as a
import sensors as s


def image(w=128, h=72, flat=False):
    arr = np.zeros((h, w, 3), dtype=np.uint8)
    if not flat:
        arr[(np.indices((h, w))//8).sum(axis=0) % 2 == 0] = 220
    frame = av.VideoFrame.from_ndarray(arr, format="rgb24")
    frame.pts = 140
    frame.time_base = Fraction(1, 90000)
    return frame


def rows(scan, name):
    return [json.loads(v) for v in (scan.path / (name + ".jsonl")).read_text().splitlines()]


class Case(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "Orma/Scans3D"
        self.enterContext(patch.object(a, "ROOT", self.root))
        self.disk = self.enterContext(patch.object(a.shutil, "disk_usage",
                                                 return_value=SimpleNamespace(free=100*1024**3)))
        self.out = io.StringIO()
        self.m = s.Monitor(self.out)

    def start(self):
        self.m.post.bus = object()  # No methods. Would raise on any request.
        scan = a.Capture()
        with patch.object(s, "Capture", return_value=scan):
            self.m.command(f"capture3d {time.time()}\n".encode())
        self.assertTrue(scan.worker.is_alive() or scan.done.is_set())
        self.addCleanup(scan.worker.join, 2)
        self.addCleanup(scan.stop)
        return scan

    def finish(self, scan, stop=b"end3d\n"):
        self.m.command(stop)
        self.assertTrue(scan.done.wait(3))
        self.m.report_capture(True)
        self.assertIsNone(self.m.capture)
        return scan.report()

    def test_inactive_and_stale(self):
        for m in (self.m, s.Monitor(io.StringIO(), probe=True)):
            m.message(dict(topic=s.POSE, data={}))
            m.command(f"capture3d {time.time()}\n".encode())
            self.assertIsNone(m.capture)
            m.post.bus = object()
            for ts in ("bad", "inf", "nan", time.time()-2, time.time()+4, "0 ../test"):
                m.command(f"capture3d {ts}\n".encode())
                self.assertIsNone(m.capture)
            if m.probe:
                m.command(f"capture3d {time.time()}\n".encode())
                self.assertIsNone(m.capture)
        self.assertFalse(self.root.exists())

    def test_priority_stop_cancels_batched_start_and_ends_active_scan(self):
        self.m.post.bus = object()
        now = time.time()
        lines = f"capture3d {now}\nstopmove {now}\n".encode()
        with patch.object(self.m.post, "request") as request, patch.object(s.os, "read", return_value=lines):
            self.m.receive()
            self.assertEqual(request.call_args.args[0], "stopmove")
            self.assertIsNone(self.m.capture)
            self.assertEqual(json.loads(self.out.getvalue())["code"], "stale")
            self.assertFalse(self.root.exists())
            scan = self.start()
            scan.cloud(1., np.ones((3, 3)), {}, .05)
            self.m.receive()
            self.assertTrue(scan.halt.is_set())
            self.assertEqual(request.call_count, 2)
            self.assertEqual(self.finish(scan)["state"], "ready")

    def test_record_native_video_pose_imu_and_unreduced_cloud(self):
        scan = self.start()
        self.m.command(f"capture3d {time.time()}\n".encode())
        self.assertIs(scan, self.m.capture)
        header = dict(stamp=dict(sec=10, nanosec=999), frame_id="privateText")
        pose = dict(position=dict(x=1, y=2, z=3), orientation=dict(x=0, y=0, z=0, w=1))
        self.m.message(dict(topic=s.POSE, data=dict(header=header, pose=pose)))
        self.m.message(dict(topic=s.POSE, data=dict(header=header, pose=pose)))
        self.m.message(dict(topic=s.STATE, data=dict(tick=24, imu_state=dict(
            rpy=[1, 2, 3], accelerometer=[0, 0, 9.81], gyroscope=[1, 2, 3],
            quaternion=[1, 0, 0, 0], other="privateText"))))
        points = np.zeros((53000, 3))
        points[-1] = [1.315, 2, 3]
        self.m.message(dict(topic=s.CLOUD, data=dict(header=header, resolution=.05,
                                                    data=dict(points=points))))
        self.m.video_on = True
        class Track:
            frame = image(1280, 720)

            async def recv(self):
                if self.frame is None:
                    raise EOFError
                frame, self.frame = self.frame, None
                return frame
        with self.assertRaises(EOFError):
            asyncio.run(self.m.frames(Track()))
        result = self.finish(scan)
        self.assertEqual(result["state"], "ready")
        self.assertEqual(result["points"], 53000)
        self.assertEqual(result["poses"], 2)
        self.assertEqual(result["imu"], 1)
        self.assertEqual(result["frames"], 1)
        self.assertRegex(result["id"], "^[a-f0-9]{32}$")
        self.assertEqual([x["pose"] for x in rows(scan, "poses")], [[1,2,3,0,0,0,1]]*2)
        self.assertEqual(rows(scan, "poses")[0]["stamp"], [10, 999])
        self.assertEqual(rows(scan, "imu")[0]["tick"], 24)
        self.assertEqual(rows(scan, "imu")[0]["rpy"], [1,2,3])
        self.assertEqual(rows(scan, "imu")[0]["gyroscope"], [1,2,3])
        self.assertEqual(rows(scan, "imu")[0]["accelerometer"], [0,0,9.81])
        cloud = rows(scan, "clouds")[0]
        self.assertEqual(cloud["resolution"], .05)
        self.assertEqual(cloud["path"], "clouds/000001.npy")
        np.testing.assert_allclose(np.load(scan.path / cloud["path"], allow_pickle=False), points)
        frame = rows(scan, "frames")[0]
        self.assertGreaterEqual(frame["t"], cloud["t"])
        self.assertEqual(frame["path"], "images/000001.jpg")
        self.assertEqual([frame["pts"], frame["timeBase"]], [140, [1, 90000]])
        with Image.open(scan.path / frame["path"]) as rgb:
            self.assertEqual(rgb.size, (1280, 720))
        events = [json.loads(line) for line in self.out.getvalue().splitlines()]
        view = next(v for v in events if v["kind"] == "video")
        self.assertEqual((view["w"],view["nativeWidth"],view["nativeHeight"]), (960,1280,720))
        self.assertEqual(view["stamp"], frame["t"])
        self.assertEqual(next(v["stamp"] for v in events if v["kind"] == "pose"), rows(scan,"poses")[0]["t"])
        self.assertEqual(next(v["stamp"] for v in events if v["kind"] == "cloud"), cloud["t"])
        self.assertEqual(next(v["n"] for v in events if v["kind"] == "cloud"), 52000)
        for event in events:
            if event["kind"] == "capture3d":
                self.assertFalse(set(event).intersection({"path", "xyz", "jpeg", "pose", "rpy"}))
        self.assertEqual(stat.S_IMODE(scan.path.stat().st_mode), 0o700)
        for file in scan.path.rglob("*"):
            if file.is_file():
                self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o600)
                if file.suffix in (".json", ".jsonl"):
                    self.assertNotIn("privateText", file.read_text())
        manifest = json.loads((scan.path / "manifest.json").read_text())
        self.assertFalse(manifest["hardwareSync"])
        self.assertEqual(manifest["clock"], "mac_monotonic_receive_s")
        self.assertEqual(manifest["code"], "ok")

    def test_reject_duplicates_and_blur_keep_rotation(self):
        scan = self.start()
        pose = [0, 0, 0, 0, 0, 0, 1]
        neg = [0, 0, 0, 0, 0, 0, -1]
        rotated = [0, 0, 0, 0, 0, math.sin(.1), math.cos(.1)]
        scan.video(1, image(), (1, pose))
        scan.video(2, image(), (2, neg))
        scan.video(3, image(flat=True), (3, rotated))
        deadline = time.monotonic() + 2
        while scan.count["rejected"] < 2 and time.monotonic() < deadline:
            time.sleep(.005)
        scan.video(4, image(), (4, rotated))
        scan.video(5, image(), (5, [.2] + rotated[1:]))
        result = self.finish(scan)
        self.assertEqual((result["duplicates"], result["blurred"]), (1, 1))
        self.assertEqual([v["t"] for v in rows(scan, "frames")], [1, 4, 5])

    def test_capture_hints_and_closer_views(self):
        pose = [0, 0, 0, 0, 0, 0, 1]
        self.assertFalse(a._moved(pose, [.05]+pose[1:]))
        self.assertTrue(a._moved(pose, [.09]+pose[1:]))
        rng = np.random.default_rng(42)
        gray = rng.integers(0, 255, (180,320), dtype='u1')
        desc, hint = a._visual_link(None, gray)
        self.assertIsNone(hint)
        self.assertIsNotNone(desc)
        self.assertIsNone(a._visual_link(desc, gray)[1])
        self.assertEqual(a._visual_link(desc, np.zeros_like(gray))[1], 'texture')
        self.assertEqual(a._visual_link(desc, rng.integers(0,255,gray.shape,dtype='u1'))[1], 'overlap')
        scan = a.Capture()
        scan._image(dict(t=1), (image(flat=True), pose))
        self.assertEqual(scan.report()['hint'], 'light')
        self.assertNotIn('descriptors', scan.report())

    def test_nonblocking_overflow_and_disconnect(self):
        lock = threading.Event()
        real = a.Capture._collect
        def delayed(scan):
            lock.wait(2)
            real(scan)
        with patch.object(a.Capture, "_collect", delayed):
            scan = self.start()
            for i in range(7):
                scan.cloud(i, np.zeros((2,3)), {}, .05)
            self.m.command(b"stop\n")
            self.assertTrue(self.m.stop.is_set())
            self.assertTrue(scan.halt.is_set())
            self.assertEqual(scan.report()["state"], "saving")
            scan.cloud(8, np.zeros((2,3)), {}, .05)
            lock.set()
            result = self.finish(scan)
        self.assertEqual(result["code"], "interrupted")
        self.assertEqual((result["clouds"], result["dropped"]), (3, 4))
        self.assertEqual(result["state"], "ready")

    def test_disk_reserve_budget_empty_and_symlink(self):
        self.disk.return_value.free = a.RESERVE
        scan = self.start()
        self.assertTrue(scan.done.wait(2))
        self.m.report_capture()
        self.assertEqual(scan.report()["code"], "storage")
        self.assertFalse(scan.path.exists())
        self.disk.return_value.free = 100*1024**3
        scan = self.start()
        self.assertEqual(self.finish(scan)["code"], "empty")
        with patch.object(a, "BUDGET", 1024):
            scan = self.start()
            scan.cloud(0, np.zeros((1,3)), {}, .05)
            scan.cloud(1, np.zeros((400,3)), {}, .05)
            self.assertTrue(scan.done.wait(2))
            self.m.report_capture()
            self.assertEqual(scan.report()["code"], "limit")
            self.assertEqual(scan.report()["clouds"], 1)
            self.assertEqual(scan.report()["state"], "ready")
        linked = self.root.parent / "linked"
        linked.symlink_to(self.root, target_is_directory=True)
        with patch.object(a, "ROOT", linked):
            scan = self.start()
            self.assertTrue(scan.done.wait(2))
            self.assertEqual(scan.report()["code"], "storage")
            self.assertFalse(scan.path.exists())

    def test_imu_allowlist_and_timestamps(self):
        self.assertEqual(a.source_time(dict(header={"stamp": dict(sec=0, nanosec=-1)},
                                             tick=float("nan"))), {})
        self.assertEqual(a.source_time(dict(stamp=10**400)), {})
        scan = self.start()
        scan.imu(1, dict(imu_state=dict(rpy=[False,0,0], quaternion=[0,1,2,float("inf")])))
        self.assertEqual(self.finish(scan)["imu"], 0)

if __name__ == "__main__":
    unittest.main()
