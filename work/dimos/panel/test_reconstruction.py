"""Simulated camera, LiDAR and poses only. Never opens a real capture."""
import json
import os
import struct
from pathlib import Path
import tempfile
import unittest

import cv2
import numpy as np
from PIL import Image
from scipy.spatial.transform import Rotation

import reconstruction as rec


def manifest(root, frames):
    info = dict(version=1, id=root.name, state='ready', poses=frames, clouds=frames, frames=frames)
    (root / 'manifest.json').write_text(json.dumps(info))


def scene(root, measured=True, count=10):
    (root / 'images').mkdir(parents=True)
    (root / 'clouds').mkdir()
    manifest(root, count)
    width, height, f = 640, 400, 420
    rng = np.random.default_rng(42)
    # A textured wall with offset panels at three different depths.
    textures = [cv2.resize(rng.integers(10, 250, (420, 600, 3), dtype='u1'),
                           (1800, 1260), interpolation=cv2.INTER_CUBIC) for _ in range(3)]
    y, x = np.mgrid[:height, :width]
    ray = np.stack([(x-width/2)/f, (y-height/2)/f, np.ones_like(x)], axis=2)
    streams = {key: [] for key in ('frames', 'poses', 'clouds')}
    for i, t in enumerate(np.linspace(-1, 1, count)):
        pose = np.array([.25 * np.sin(t * np.pi), t*.94, .36 + .05*t])
        rotation = Rotation.from_euler('z', -.24*t)
        camera = pose + rotation.apply(rec.FRONT)
        direction = ray @ (rotation.as_matrix() @ rec.OPTICAL).T
        for j, depth in enumerate([3.8, 2.8, 2.15]):
            point = camera + (depth-camera[0]) * direction / direction[:, :, 0, None]
            yy, zz = point[:, :, 1], point[:, :, 2]
            im = cv2.remap(textures[j], (yy*168 + 900).astype('f4'),
                           (zz*168 + 500).astype('f4'), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
            if j == 0:
                rgb, xyz = im, point
            else:
                mask = ((yy > .35) & (yy < 1.45) & (zz < .75) if j == 1
                        else (yy > -1.3) & (yy < -.35) & (zz > .20))
                rgb[mask], xyz[mask] = im[mask], point[mask]
        name = f'{i+1:06}'
        pts = xyz[::7, ::7].reshape(-1, 3).astype('<f4')
        jpg = 'images/' + name + '.jpg'
        npy = 'clouds/' + name + '.npy'
        Image.fromarray(rgb).save(root / jpg, quality=95)
        np.save(root / npy, pts, allow_pickle=False)
        streams['poses'].append(dict(t=i*.2, pose=[*pose, *rotation.as_quat()]))
        streams['clouds'].append(dict(t=i*.2+.01, n=len(pts), path=npy, resolution=.05))
        streams['frames'].append(dict(t=i*.2+.005, width=width, height=height, path=jpg))
    for k, entries in streams.items():
        (root / (k+'.jsonl')).write_text(''.join(json.dumps(row)+'\n' for row in entries))
    if measured:
        cal = dict(version=1, width=width, height=height, fx=f, fy=f, cx=width/2, cy=height/2,
                   distortion=[0]*5, cameraToBody=list(Rotation.from_matrix(rec.OPTICAL).as_quat()),
                   centerInBody=list(rec.FRONT), videoOffsetMs=-5, rmsPx=.35)
        (root / 'calibration.json').write_text(json.dumps(cal))


class Reconstruction(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / ('a' * 32)
        self.events = []

    def test_lidar_only_replay(self):
        root = self.root
        (root/'clouds').mkdir(parents=True)
        manifest(root, 4)
        xyz = np.array([[0, 0, -.05], [0, 0, 0], [1, 1, .05], [1, 1, .5]], '<f4')
        sets = [[0, 1, 1], [1, 0], [2, 3], [0, 3]]
        with (root/'clouds.jsonl').open('w') as f:
            for i, ids in enumerate(sets):
                path = f'clouds/{i:06}.npy'
                np.save(root/path, xyz[ids])
                print(json.dumps(dict(path=path, n=len(ids), t=i)), file=f)
        before = {p: p.read_bytes() for p in root.rglob('*') if p.is_file()}
        b = rec.lidar_preview(root)
        with rec.locked(root):
            self.assertEqual(rec.lidar_preview(root), b)
        self.assertEqual(struct.unpack_from('<4I', b), (4, 4, 8, 0))
        out = np.frombuffer(b, '<f4', count=12, offset=16).reshape((-1, 3))
        np.testing.assert_allclose(out[:, 2] - out[0, 2], xyz[:, 2] - xyz[0, 2], atol=1e-6)
        sizes = np.frombuffer(b, '<u4', count=4, offset=64)
        self.assertEqual(list(sizes), [2, 0, 4, 2])
        delta = np.frombuffer(b, '<u4', offset=80)
        current, start = set(), 0
        for size, ids in zip(sizes, sets):
            current ^= set(delta[start:start+size])
            start += size
            self.assertEqual(current, set(ids))
        self.assertEqual(before, {p: p.read_bytes() for p in root.rglob('*') if p.is_file()})
        (root/'clouds.jsonl').write_text('{"path":"../escape","t":0,"n":1}\n')
        with self.assertRaises(rec.Problem):
            rec.lidar_preview(root)

    def test_preview_requires_stable_ready_recording(self):
        scene(self.root, count=1)
        with self.assertRaisesRegex(rec.Problem, 'busy'):
            with rec.recorded_lidar(self.root):
                (self.root / 'poses.jsonl').write_text('')
        meta = self.root / 'manifest.json'
        meta.write_bytes(meta.read_bytes().replace(b'ready', b'recording'))
        with self.assertRaisesRegex(rec.Problem, 'invalid'):
            rec.lidar_preview(self.root)

    def test_positions_for_floor_require_consistent_tracking(self):
        self.root.mkdir()
        clouds = [dict(t=t, resolution=.05) for t in (0., .1)]
        poses = self.root/'poses.jsonl'
        def place(dx, t=.1):
            poses.write_text(''.join(json.dumps(dict(t=when, pose=[x,0,.38,0,0,0,1]))+'\n'
                                     for x, when in [(0, 0), (dx, t)]))
            return rec.replay_positions(self.root, clouds, np.array([.5, 0, 0]))
        self.assertEqual(place(2.), b'')
        self.assertEqual(place(.1, 2.), b'')
        np.testing.assert_allclose(np.frombuffer(place(.1), '<f4'), [-.5,0,.38,-.4,0,.38])
        clouds[1]['resolution'] = .1
        self.assertEqual(place(.1), b'')

    def test_colored_cloud_and_private_status(self):
        scene(self.root, count=7)
        self.assertTrue(rec.reconstruct(self.root, None, self.events.append))
        stats = self.events[-1]
        self.assertEqual(stats['code'], 'noBrush')
        self.assertTrue(stats['calibrated'] and stats['aligned'])
        self.assertGreater(stats['colored'], 1000)
        self.assertLessEqual(stats['syncMs'], 11)
        self.assertEqual(stats['registered'], 7)
        views = np.asarray(json.loads((self.root / 'views.json').read_bytes()))
        self.assertEqual(views.shape, (7, 12))
        np.testing.assert_allclose(views[3, 8:], [1.6, 420/640, .5, .5])
        np.testing.assert_allclose(views[:, 7], np.degrees(2*np.arctan(200/420)))
        np.testing.assert_allclose(Rotation.from_quat(views[3, 3:7]).as_matrix(), rec.OPTICAL)
        self.assertEqual(stats, json.loads((self.root / 'reconstruction.json').read_bytes()))
        self.assertNotIn(self.root.name, json.dumps(self.events))
        records = np.fromfile(self.root / 'preview.bin', 'u1').reshape(-1, 16)
        self.assertEqual(len(records), min(stats['points'], 60000))
        self.assertTrue((records[:, 15] == 255).all())
        self.assertGreater(records[:, 12].std(), 10)

    def test_cloud_only(self):
        scene(self.root, count=2)
        self.assertTrue(rec.reconstruct(self.root, None, self.events.append))
        stats = self.events[-1]
        self.assertEqual(stats['code'], 'fewFrames')
        self.assertFalse(stats['aligned'])
        self.assertEqual(stats['colored'], 0)
        self.assertFalse((self.root / 'preview.splat').exists())

    def test_invalid_calibration_and_successful_result_kept(self):
        scene(self.root, count=6)
        (self.root / 'calibration.json').write_text('{"rmsPx":12}')
        (self.root / 'gaussian.ply').write_text('original')
        self.assertFalse(rec.reconstruct(self.root, None, self.events.append))
        self.assertEqual(self.events[-1]['code'], 'calibration')
        self.assertEqual((self.root / 'gaussian.ply').read_text(), 'original')
        self.assertFalse((self.root / 'preview.bin').exists())

    def test_path_escape_busy_and_bad_state(self):
        scene(self.root, count=1)
        meta = self.root / 'manifest.json'
        original = meta.read_bytes()
        meta.write_bytes(original.replace(b'ready', b'recording'))
        self.assertFalse(rec.reconstruct(self.root, None, self.events.append))
        self.assertEqual(self.events[-1]['code'], 'invalid')
        meta.write_bytes(original)
        with rec.locked(self.root):
            self.assertFalse(rec.reconstruct(self.root, None, self.events.append))
            self.assertEqual(self.events[-1]['code'], 'busy')
        index = self.root / 'frames.jsonl'
        index.write_text(index.read_text().replace('images/', '../'))
        self.assertFalse(rec.reconstruct(self.root, None, self.events.append))
        self.assertEqual(self.events[-1]['code'], 'invalid')
        self.assertFalse(any(self.root.glob('.work-*')))

    def test_sync_and_double_cover(self):
        frames = [dict(t=i, file='') for i in (.05, .50, .98, 1.0)]
        poses = [dict(t=t, pose=[t, 0, 0, 0, 0, 0, q]) for t, q in [(0, 1), (.1, -1), (1., 1)]]
        views, skew = rec.synced_views(frames, poses, [dict(t=.01)], 0)
        self.assertEqual((len(views), skew), (1, 50))
        np.testing.assert_allclose(views[0].center, [.05, 0, 0])
        np.testing.assert_allclose(views[0].rotation, np.eye(3))

    def test_occlusion(self):
        points = np.array([[0, 0, 1], [0, 0, 2], [0, 0, -.2], [1, .6, 2]], 'f4')
        k = np.array([[60, 0, 80], [0, 60, 80], [0, 0, 1.]])
        ids = rec.visible(points, rec.View(Path(), np.zeros(3), np.eye(3)), k, 160, 160)[0]
        self.assertEqual(ids.tolist(), [0, 3])

    def test_select_sharp_local_frames_and_revisits(self):
        body = [rec.View(Path(str(i)), np.array([i%40/10,0.,0.]), np.eye(3))
                for i in range(600)]
        frames = [dict(file=v.file, sharpness=10 if i%2 else 1) for i, v in enumerate(body)]
        picked = rec.select_views(body, frames)
        self.assertEqual(len(picked), rec.MAX_FRAMES)
        self.assertIs(picked[0], body[0])
        self.assertIs(picked[-1], body[-1])
        self.assertGreater(sum(int(v.file.name)%2 for v in picked), 290)
        pairs = rec.photo_pairs(body[:115])
        self.assertIn((0, 40), pairs)
        self.assertIn((80, 90), pairs)
        self.assertLess(len(pairs), 115*114//2)
        self.assertEqual(len(rec.photo_pairs(body[:115], True)), 115*114//2)
        self.assertEqual(len(rec.photo_pairs(body[:23])), 253)
        self.assertTrue(all(i<j for i,j in pairs))

    def test_rotation_only_is_not_a_timing_error(self):
        with self.assertRaisesRegex(rec.Problem, 'baseline'):
            rec.check_views([rec.View(Path(), np.zeros(3), Rotation.from_euler('z', i).as_matrix())
                             for i in range(8)])

    def test_quick_mode_uses_scaled_intrinsics_and_multiview_seeds(self):
        from unittest.mock import patch
        scene(self.root, count=7)
        p = self.root/'calibration.json'
        cal = json.loads(p.read_bytes())
        cal.update(width=1280, height=800, fx=840, fy=840, cx=640, cy=400)
        p.write_text(json.dumps(cal))
        index = self.root/'frames.jsonl'
        frames = [json.loads(row) for row in index.read_text().splitlines()]
        for frame in frames:
            frame.update(width=1280, height=800)
            path = self.root/frame['path']
            with Image.open(path) as im:
                scaled = im.resize((1280, 800))
            scaled.save(path)
        index.write_text(''.join(json.dumps(f)+'\n' for f in frames))
        with patch.object(rec, 'train', side_effect=rec.Problem('noBrush')) as train:
            self.assertTrue(rec.reconstruct(self.root, None, self.events.append, quick=True))
        self.assertEqual(train.call_args.args[3], 4000)
        stats = self.events[-1]
        self.assertEqual(stats['resolution'], 960)
        self.assertGreater(stats['seeds'], 1000)
        self.assertLess(stats['seeds'], stats['colored'])
        pose = json.loads((self.root/'views.json').read_bytes())[0]
        np.testing.assert_allclose(pose[8:], [1.6,420/640,.5,.5])

    def test_preview_preserves_thin_surfaces_and_directional_color(self):
        self.root.mkdir()
        names = [*'xyz', 'opacity'] + [f'{key}_{i}' for key,n in
                 [('scale',3),('rot',4),('f_dc',3),('f_rest',24)] for i in range(n)]
        n = 150001
        data = np.zeros(n, dtype=[(name, '<f4') for name in names])
        data['rot_0'] = 1
        data['scale_2'][-1] = -12
        data['x'][-1] = 4
        data['f_rest_1'][-1] = .25
        data['f_rest_23'][-1] = -.125
        source, dest = self.root/'gaussian.ply', self.root/'preview.splat'
        with source.open('wb') as f:
            f.write(f'ply\nformat binary_little_endian 1.0\nelement vertex {n}\n'.encode())
            for name in names:
                f.write(f'property float {name}\n'.encode())
            f.write(b'end_header\n')
            data.tofile(f)
        self.assertEqual(rec.export_splats(source, dest, False), n)
        self.assertEqual(dest.stat().st_size, n*32)
        self.assertEqual(struct.unpack_from('<f', dest.read_bytes(), (n-1)*32)[0], 4)
        sh = (self.root/'preview.sh').read_bytes()
        self.assertEqual((len(sh), sh[-23], sh[-1]), (n*24, 160, 112))

    def test_registration_rejects_unrelated_geometry_and_bad_odometry(self):
        body = [rec.View(Path(), np.array([t, t*t, 0.]), np.eye(3))
                for t in np.linspace(-1, 1, 10)]
        optical = rec.mount(body, rec.FRONT, rec.OPTICAL)
        cloud = np.random.default_rng(42).random((300, 3))
        self.assertIsNotNone(rec.fit_visual(body, optical, cloud, cloud))
        self.assertIsNone(rec.fit_visual(body, optical, cloud, cloud + 4))
        body[-3].center[1] += 7
        self.assertIsNone(rec.fit_visual(body, optical, cloud, cloud))

    @unittest.skipUnless(os.environ.get('ORMA_TEST_BRUSH'), 'requires isolated Brush and PyCOLMAP')
    def test_trained_splats(self):
        scene(self.root, measured=False, count=16)
        brush = Path(os.environ['ORMA_TEST_BRUSH']).resolve()
        self.assertTrue(rec.reconstruct(self.root, brush, self.events.append, steps=20))
        stats = self.events[-1]
        self.assertEqual(stats['code'], 'estimated', stats)
        self.assertGreater(stats['colored'], 1000)
        self.assertGreater(stats['splats'], 100)
        self.assertFalse(stats['calibrated'])
        self.assertTrue(stats['aligned'])
        self.assertEqual(stats['registered'], 16)
        self.assertEqual(stats['pairs'], 120)
        self.assertEqual((self.root / 'preview.splat').stat().st_size, 32 * stats['splats'])
        self.assertEqual((self.root / 'preview.sh').stat().st_size, 24 * stats['splats'])
        with (self.root / 'gaussian.ply').open('rb') as f:
            self.assertIn(b'comment Vertical axis: z\n', f.read(512))
        self.assertFalse(any(self.root.glob('.work-*')))


if __name__ == '__main__':
    unittest.main()
