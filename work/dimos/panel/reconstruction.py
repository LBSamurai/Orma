"""Offline-only processing of an explicitly recorded Orma session.

No robot interfaces, transmission, room changes or routes. The two PLYs are
visualizations only. The visual solver and trainer never write to the source
capture or relay filenames, images or coordinates through the status channel.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass, replace
import fcntl
import json
import math
import os
from pathlib import Path
import re
import select
import shutil
import signal
import stat
import struct
import subprocess
import sys
import tempfile
import time

import cv2
import numpy as np
from PIL import Image
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

MIN_FRAMES = 6
MAX_FRAMES = 300
MAX_SPLATS = 450000
QUALITY_STEPS = 16000
QUICK_STEPS = 4000
MAX_VOXELS = 1200000
MAX_INPUT = 5 * 1024**3
MIN_SPACE = 1536 * 1024**2
# Optical x right, y down, z forward expressed in a forward-left-up frame.
OPTICAL = np.array([[0., 0., 1.], [-1., 0., 0.], [0., -1., 0.]])
# Initialization only. A Go2 URDF base is not guaranteed to be robot_pose.
# unitreerobotics/unitree_ros/robots/go2_description/urdf/go2_description.urdf
FRONT = np.array([.32715, -.00003, .04297])


class Problem(Exception):
    """Only predefined codes may be published to the UI."""


def check(ok, code='invalid'):
    if not ok:
        raise Problem(code)


def sample(size, limit):
    if size <= limit:
        return slice(None)
    return np.linspace(0, size - 1, limit, dtype=np.int64)


def private_file(path, limit):
    check(not path.is_symlink() and path.is_file() and path.stat().st_size <= limit)
    return path


def rows(root, name):
    records = []
    with private_file(root / (name + '.jsonl'), 128 << 20).open('rb') as index:
        for line in index:
            check(len(line) <= 8192 and len(records) < 400000)
            row = json.loads(line)
            t = row['t']
            check(type(t) in (float, int) and math.isfinite(t))
            if name in ('frames', 'clouds'):
                photo = name == 'frames'
                pattern = r'images/[0-9]{6}\.jpg' if photo else r'clouds/[0-9]{6}\.npy'
                check(re.fullmatch(pattern, row['path']))
                path = root / row['path']
                check(not path.parent.is_symlink())
                if photo:
                    w, h = row['width'], row['height']
                    check(type(w) is type(h) is int and 16 <= w <= 4096 and 16 <= h <= 2160)
                row['file'] = private_file(path, 32 << 20 if photo else 7 << 20)
            records.append(row)
    return sorted(records, key=lambda x: x['t'])


def voxel_keys(points, voxel):
    k = np.rint(points / voxel).astype(np.int64) + (1 << 20)
    return (k[:, 0] << 42) | (k[:, 1] << 21) | k[:, 2]


def merge_voxels(batches, voxel):
    points = np.concatenate(batches)
    # Pack three 21-bit indices for deduplication. Retain the actual return,
    # never the center of the bucket. Original .npy files remain intact.
    while True:
        keys = voxel_keys(points, voxel)
        points = points[np.unique(keys, return_index=True)[1]]
        if len(points) <= MAX_VOXELS:
            return points, voxel
        voxel *= 2


def load_points(record):
    xyz = np.load(record['file'], mmap_mode='r', allow_pickle=False)
    check(xyz.dtype == '<f4' and xyz.shape == (record['n'], 3)
          and 0 < len(xyz) <= 500000)
    check(np.isfinite(xyz).all() and np.abs(xyz).max() < 10000)
    return xyz


def merged_cloud(clouds, progress):
    batch, previous = [], np.empty((0, 3), dtype=np.float32)
    count, voxel = 0, .02
    for i, record in enumerate(clouds):
        xyz = load_points(record)
        batch.append(np.array(xyz))
        count += len(xyz)
        if count >= 2000000 or i == len(clouds) - 1:
            previous, voxel = merge_voxels([previous] + batch, voxel)
            batch.clear()
            count = 0
            progress('cloud', round(20 * (i + 1) / len(clouds)),
                     points=len(previous), voxelMm=round(voxel * 1000))
    check(len(previous), 'empty')
    return previous


@dataclass
class Camera:
    width: int
    height: int
    matrix: np.ndarray
    distortion: np.ndarray


@dataclass
class View:
    file: Path
    center: np.ndarray
    rotation: np.ndarray  # local (body or optical) to world


def calibration(root, dims):
    path = root / 'calibration.json'
    if not path.exists() and not path.is_symlink():
        return None
    try:
        data = json.loads(private_file(path, 32768).read_bytes())
        w, h = dims
        check(type(data['version']) is int and data['version'] == 1
              and (data['width'], data['height']) == dims)
        check(all(type(data[k]) in (int, float) for k in
                  ('width', 'height', 'fx', 'fy', 'cx', 'cy', 'videoOffsetMs', 'rmsPx')))
        for key in ('cameraToBody', 'centerInBody', 'distortion'):
            check(isinstance(data[key], list) and all(type(n) in (int, float) for n in data[key]))
        fx, fy, cx, cy = [float(data[k]) for k in ('fx', 'fy', 'cx', 'cy')]
        check(.1*w < fx < 5*w and .1*h < fy < 5*h and 0 < cx < w and 0 < cy < h)
        offset = float(data['videoOffsetMs']) / 1000
        check(abs(offset) <= .5 and 0 <= float(data['rmsPx']) <= 2)
        q = np.array(data['cameraToBody'], float)
        center = np.array(data['centerInBody'], float)
        dist = np.array(data['distortion'], float)
        check(q.shape == (4,) and .999 < np.linalg.norm(q) < 1.001)
        check(center.shape == (3,) and np.linalg.norm(center) < .8)
        check(dist.shape == (5,) and (np.abs(dist) <= 5).all())
        matrix = np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1.]])
        orientation = Rotation.from_quat(q).as_matrix()
        check(orientation[0, 2] > 0)  # optical z must point into the front hemisphere
        return Camera(w, h, matrix, dist), center, orientation, offset
    except (TypeError, KeyError, ValueError, Problem, OverflowError) as e:
        raise Problem('calibration') from e


def synced_views(frames, poses, clouds, offset):
    """Interpolate neighboring robot poses in the Mac receive clock.

    Source clocks may have unrelated epochs. A receive-time gate bounds local
    skew, but cannot calibrate transport latency or exposure delay.
    """
    if not poses or not clouds:
        return [], 0
    ts = np.array([p['t'] for p in poses])
    tc = np.array([p['t'] for p in clouds])
    data = np.array([p['pose'] for p in poses], dtype=float)
    check(data.shape == (len(poses), 7) and np.isfinite(data).all())
    qnorm = np.linalg.norm(data[:, 3:], axis=1)
    check(np.all((qnorm > .88) & (qnorm < 1.12)))
    data[:, 3:] /= qnorm[:, None]
    views, worst = [], 0
    for frame in frames:
        t = frame['t'] + offset
        i = int(np.searchsorted(ts, t))
        j = int(np.searchsorted(tc, t))
        left, right = max(i - 1, 0), min(i, len(ts) - 1)
        pose_dt = min(abs(ts[left] - t), abs(ts[right] - t))
        cloud_dt = min(abs(tc[max(j - 1, 0)] - t), abs(tc[min(j, len(tc)-1)] - t))
        if pose_dt > .100 or cloud_dt > .160:
            continue
        if ts[right] - ts[left] > .25:
            if pose_dt > .030:
                continue
            left = right = min((left, right), key=lambda k: abs(t-ts[k]))
        a, b = data[left], data[right]
        f = (t - ts[left]) / (ts[right] - ts[left]) if ts[left] < ts[right] else 0
        if .01 < f < .99 and (np.linalg.norm(b[:3] - a[:3]) > .45
                             or abs(a[3:] @ b[3:]) < .92):
            continue
        # Choose the shorter arc for antipodal quaternion signs.
        sign = 1 if a[3:] @ b[3:] >= 0 else -1
        q = a[3:] * (1-f) + b[3:] * (f * sign)
        xyz = a[:3] * (1-f) + b[:3] * f
        views.append(View(frame['file'], xyz, Rotation.from_quat(q).as_matrix()))
        worst = max(worst, cloud_dt, pose_dt)
    return views, round(1000 * worst)


def mount(views, center, rotation):
    return [replace(v, center=v.center + v.rotation @ center,
                    rotation=v.rotation @ rotation) for v in views]


def centers(views):
    return np.stack([v.center for v in views])


def check_views(views):
    check(len(views) >= MIN_FRAMES, 'fewFrames')
    # A pure rotation is not a useful photogrammetric baseline.
    check(np.linalg.norm(np.ptp(centers(views), axis=0)) >= .25, 'baseline')


def select_views(views, frames):
    """Keep local overlap while preferring sharp views on long recordings."""
    if len(views) <= MAX_FRAMES:
        return views
    score = {}
    for frame in frames:
        value = frame.get('sharpness', 0)
        if type(value) in (float, int) and 0 < value < 1e7:
            score[frame['file']] = value
    # Keep both ends. In each interior window break ties near the middle.
    selected = [views[0]]
    for group in np.array_split(np.arange(1, len(views)-1), MAX_FRAMES-2):
        middle = (group[0] + group[-1]) / 2
        best = max(group, key=lambda i: (score.get(views[i].file, 0), -abs(i-middle)))
        selected.append(views[best])
    return selected + [views[-1]]


def photo_pairs(body, recovery=False):
    """Suggest pairs only. The visual solver still verifies their geometry.

    Near consecutive frames preserve continuity. Look for revisits by comparing
    the camera positions and points along their estimated viewing rays. This
    also finds oblique views pointing at the same part of a room.
    """
    n = len(body)
    span = n if n <= (120 if recovery else 32) else (20 if recovery else 10)
    pairs = {(i, j) for i in range(n) for j in range(i+1, min(i+span+1, n))}
    if span >= n:
        return pairs
    eye = centers(mount(body, FRONT, OPTICAL))
    direction = np.stack([view.rotation[:, 0] for view in body])
    target = eye + 2 * direction
    for i in range(n):
        for gap in (16, 32, 64):
            if i+gap < n:
                pairs.add((i, i+gap))
        cost = np.linalg.norm(target-target[i], axis=1) + .4*np.linalg.norm(eye-eye[i], axis=1)
        candidates = np.flatnonzero((np.abs(np.arange(n)-i) > span) & (direction @ direction[i] > .2))
        for j in candidates[np.argsort(cost[candidates])[:12 if recovery else 5]]:
            pairs.add((min(i, j), max(i, j)))
    return pairs


def solve_photos(work, body, tools, progress, quick):
    """Estimate intrinsics and visual camera poses without treating noisy
    odometry as the camera trajectory. Only one connected model is retained.
    """
    if tools is not None:
        sys.path.insert(0, str(tools / 'python'))
    handler = signal.getsignal(signal.SIGTERM)
    try:
        import pycolmap as colmap
    except ImportError as e:
        raise Problem('noColmap') from e
    finally:
        # Native logging libraries may install their own termination handler
        # during import. Restore the app's cleanup handler before solving.
        signal.signal(signal.SIGTERM, handler)
    colmap.logging.minloglevel = colmap.logging.ERROR
    # Keep the main thread responsive to app cancellation during native calls.
    cancel = colmap.CancellationToken()
    with ThreadPoolExecutor(max_workers=1) as pool:
        try:
            return pool.submit(photogrammetry, colmap, work, body, cancel, progress, quick).result()
        except KeyboardInterrupt:
            cancel.cancel()
            raise


def photogrammetry(colmap, work, body, cancel, progress, quick):
    source = work / 'photos'
    source.mkdir()
    database = work / 'photos.db'
    lookup = {}
    for view in body:
        dest = source / view.file.name
        os.link(view.file, dest)
        lookup[dest.name] = view
    opts = colmap.FeatureExtractionOptions()
    opts.num_threads = 4
    opts.max_image_size = 1280 if quick else 1920
    opts.sift.max_num_features = 3072 if quick else 4096
    if not quick:
        opts.sift.peak_threshold = .005
    reader = colmap.ImageReaderOptions()
    reader.camera_model = 'SIMPLE_RADIAL'
    reader.default_focal_length_factor = .65
    colmap.extract_features(database, source, camera_mode=colmap.CameraMode.SINGLE,
                            reader_options=reader, extraction_options=opts,
                            device=colmap.Device.cpu, cancellation_token=cancel)
    with colmap.Database.open(database) as db:
        # On CPU guided matching compares descriptors quadratically. Reserve
        # it for low-texture scenes, where the extra matches are most useful.
        guided = not quick and db.num_keypoints() <= 1200 * len(body)
    tested = set()
    candidates = []
    for recovery in (False, True):
        pairs = sorted(photo_pairs(body, recovery) - tested)
        if recovery and (quick or not pairs):
            break
        pairing = colmap.ImportedPairingOptions()
        pairing.match_list_path = work / 'pairs.txt'
        matching = colmap.FeatureMatchingOptions()
        matching.num_threads = 4
        # Guided matching is expensive on CPU. Use it on the shortlist, then
        # search the remaining pairs with ordinary geometric verification.
        matching.guided_matching = guided and not recovery
        for start in range(0, len(pairs), 256):
            progress('matching', (34 if recovery else 26) + start*5//len(pairs),
                     retry=recovery, pairs=len(tested))
            chunk = pairs[start:start+256]
            (work / 'pairs.txt').write_text(''.join(
                f'{body[i].file.name} {body[j].file.name}\n' for i, j in chunk))
            colmap.match_image_pairs(database, matching_options=matching,
                                     pairing_options=pairing, device=colmap.Device.cpu,
                                     cancellation_token=cancel)
            tested.update(chunk)
        progress('alignment', 39 if recovery else 32, pairs=len(tested))
        model_dir = work / ('recovery' if recovery else 'models')
        model_dir.mkdir()
        mapper = colmap.IncrementalPipelineOptions()
        mapper.num_threads = 4
        mapper.random_seed = 42
        mapper.min_model_size = MIN_FRAMES
        mapper.max_num_models = 5
        mapper.max_runtime_seconds = 1800
        mapper.mapper.init_min_tri_angle = 6.
        models = colmap.incremental_mapping(database, source, model_dir, options=mapper,
                                            cancellation_token=cancel)
        for m in models.values():
            if m.num_reg_images() < MIN_FRAMES or not m.compute_mean_reprojection_error() <= 2.5:
                continue
            cam = next(iter(m.images.values())).camera
            f, _, _, k = cam.params
            if not (.15 * cam.width < f < 4 * cam.width and abs(k) <= 1):
                continue
            good = [p for p in m.points3D.values() if p.error <= 2.5 and p.track.length() >= 3]
            if len(good) >= 64:
                candidates.append((m, good))
        if any(m.num_reg_images() >= .80*len(body) for m, _ in candidates):
            break
    check(candidates, 'noMatch')
    model, sparse = max(candidates, key=lambda c: (c[0].num_reg_images(), len(c[1])))
    progress('alignment', 39, reprojection=round(model.compute_mean_reprojection_error(), 3))
    images = sorted(model.images.values(), key=lambda x: x.name)
    cam = images[0].camera
    f, cx, cy, k = cam.params
    check(.15 * cam.width < f < 4 * cam.width and abs(k) <= 1, 'noMatch')
    camera = Camera(cam.width, cam.height, cam.calibration_matrix(),
                    np.array([k, 0, 0, 0, 0]))
    tracked, visual = [], []
    for im in images:
        view = lookup[im.name]
        tracked.append(view)
        visual.append(View(view.file, im.projection_center(),
                           im.cam_from_world().rotation.matrix().T))
    sparse = sparse[::max(1, math.ceil(len(sparse) / 120000))]
    return camera, tracked, visual, np.stack([p.xyz for p in sparse]), np.stack([p.color for p in sparse])


def fit_visual(tracked, visual, sparse, cloud):
    """Fit a Sim(3) from camera motion, validate on independent LiDAR returns.
    A failed consistency check leaves the splat in visual space only.
    """
    prior = mount(tracked, FRONT, OPTICAL)
    src, dst = centers(visual), centers(prior)
    rotations = Rotation.from_matrix([b.rotation @ a.rotation.T for a, b in zip(visual, prior)])
    r = rotations.mean().as_matrix()
    x = (src - src.mean(0)) @ r.T
    scale = np.sum(x * (dst - dst.mean(0))) / max(np.sum(x*x), 1e-10)
    if not 1e-5 < scale < 1e4:
        return None
    t = np.median(dst - scale * src @ r.T, axis=0)
    # Refine the initial alignment against the *visual* camera trajectory.
    # Limit rotation drift by falling back to the heading prior on straight runs.
    for _ in range(3):
        keep = np.linalg.norm(scale * src @ r.T + t - dst, axis=1) < .20
        if keep.mean() < .75:
            return None
        a, b = src[keep], dst[keep]
        x, y = a-a.mean(0), b-b.mean(0)
        u, s, vt = np.linalg.svd(y.T @ x)
        if s[1] > .02*s[0]:
            r = u @ np.diag([1, 1, np.linalg.det(u @ vt)]) @ vt
        scale = np.sum((x @ r.T) * y) / max(np.sum(x*x), 1e-10)
        t = b.mean(0) - scale * r @ a.mean(0)
    residual = np.linalg.norm(scale * src @ r.T + t - dst, axis=1)
    angular = (Rotation.from_matrix(r).inv() * rotations).magnitude()
    if (scale <= 0 or np.median(residual) > .085 or np.quantile(residual, .9) > .18
            or np.median(angular) > math.radians(9) or np.quantile(angular, .9) > math.radians(16)):
        return None
    xyz = scale * sparse @ r.T + t
    distance, _ = cKDTree(cloud).query(xyz[sample(len(xyz), 18000)], distance_upper_bound=.12)
    if np.isfinite(distance).mean() < .35:
        return None
    return [replace(v, center=scale * r @ v.center + t, rotation=r @ v.rotation)
            for v in visual], xyz


def visible(xyz, view, matrix, width, height):
    relative = (xyz - view.center.astype('f4')) @ view.rotation.astype('f4')
    z = relative[:, 2]
    ids = np.flatnonzero((z > .18) & (z < 12.))
    uv = relative[ids, :2] / z[ids, None]
    uv *= [matrix[0, 0], matrix[1, 1]]
    uv += matrix[:2, 2]
    ok = (uv[:, 0] >= 0) & (uv[:, 1] >= 0) & (uv[:, 0] < width) & (uv[:, 1] < height)
    ids = ids[ok]
    px, py = uv[ok].astype(np.int32).T
    # Keep only the nearest surface per projected patch. The depth tolerance
    # accommodates voxel rounding without painting the hidden back wall.
    bins = px // 5 + ((width + 4)//5) * (py // 5)
    buf = np.full(((width + 4)//5) * ((height + 4)//5), np.inf, np.float32)
    np.minimum.at(buf, bins, z[ids])
    front = z[ids] <= buf[bins] + .04
    return ids[front], px[front], py[front], z[ids[front]]


def colorize(work, camera, views, cloud, aligned, progress, resolution):
    """Undistort once and use exactly the same pixels for fusion and Brush."""
    w, h = camera.width, camera.height
    ratio = min(1., resolution / max(w, h))
    width, height = round(w * ratio), round(h * ratio)
    matrix = camera.matrix.copy()
    matrix[0] *= width / w
    matrix[1] *= height / h
    maps = None
    if np.any(camera.distortion):
        matrix, _ = cv2.getOptimalNewCameraMatrix(camera.matrix, camera.distortion,
                                                     (w, h), 0, (width, height))
        check(np.isfinite(matrix).all() and .1 * width < matrix[0, 0] < 5 * width
              and .1 * height < matrix[1, 1] < 5 * height, 'calibration')
        maps = cv2.initUndistortRectifyMap(camera.matrix, camera.distortion,
                                          None, matrix, (width, height), cv2.CV_16SC2)
    path = work / 'images'
    path.mkdir()
    rgb = np.zeros_like(cloud)
    support = np.zeros(len(cloud), dtype=np.float32)
    hits = np.zeros(len(cloud), dtype=np.uint16)
    for i, view in enumerate(views):
        with Image.open(view.file, formats=['JPEG']) as raw:
            check(raw.size == (w, h))
            im = np.asarray(raw.convert('RGB'))
        if maps is not None:
            im = cv2.remap(im, *maps, cv2.INTER_LINEAR)
        elif (width, height) != (w, h):
            im = cv2.resize(im, (width, height), interpolation=cv2.INTER_AREA)
        if maps is None and (width, height) == (w, h):
            os.link(view.file, path / view.file.name)
        else:
            check(shutil.disk_usage(work).free >= MIN_SPACE, 'space')
            Image.fromarray(im).save(path / view.file.name, quality=98, subsampling=0)
        if aligned:
            ids, x, y, depth = visible(cloud, view, matrix, width, height)
            # Favor closer and more central observations.
            weight = 1 / (1 + depth ** 2 + ((x / width - .5)**2 + (y / height - .5)**2)*6)
            rgb[ids] += im[y, x] * weight[:, None]
            support[ids] += weight
            hits[ids] += 1
        if i % 10 == 0:
            progress('color', 40 + round(17 * i / len(views)))
    mask = support > 0
    rgb[mask] /= support[mask, None]
    rgb[~mask] = (148, 157, 167)
    return Camera(width, height, matrix, np.zeros(5)), np.rint(rgb).astype('u1'), hits


def export_cloud(output, xyz, rgb):
    header = ('ply\nformat binary_little_endian 1.0\n'
              f'element vertex {len(xyz)}\n'
              'property float x\nproperty float y\nproperty float z\n'
              'property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n')
    records = np.empty(len(xyz), dtype=[('xyz', '<f4', (3,)), ('rgb', 'u1', (3,))])
    records['xyz'], records['rgb'] = xyz, rgb
    with (output / 'cloud.ply').open('wb') as f:
        f.write(header.encode('ascii'))
        records.tofile(f)
    preview = records[sample(len(xyz), 60000)]
    compact = np.full((len(preview), 16), 255, dtype='u1')
    compact[:, :15] = np.ascontiguousarray(preview).view('u1').reshape(-1, 15)
    compact.tofile(output / 'preview.bin')


def export_views(output, camera, views):
    """Vertical field of view and normalized intrinsics of the rectified camera.
    Poses are optical-to-world quaternions (x,y,z,w), in the trained frame.
    No filenames, timestamps, labels or image data are sent to the viewer.
    """
    angle = math.degrees(2 * math.atan(camera.height / (2 * camera.matrix[1, 1])))
    k = camera.matrix
    lens = [camera.width/camera.height, k[0, 0]/camera.width,
            k[0, 2]/camera.width, k[1, 2]/camera.height]
    rows = [[*view.center, *Rotation.from_matrix(view.rotation).as_quat(), angle, *lens]
            for view in views]
    check(0 < len(rows) <= MAX_FRAMES)
    (output / 'views.json').write_text(json.dumps(rows, allow_nan=False, separators=(',', ':')))


def export_colmap(dataset, camera, views, xyz, rgb):
    """COLMAP binary PINHOLE rig without feature tracks. Camera rotations
    stored by COLMAP are world to optical, quaternion order wxyz.
    """
    check(len(xyz) >= 64 and np.isfinite(xyz).all(), 'noMatch')
    out = dataset / 'sparse' / '0'
    out.mkdir(parents=True)
    k = camera.matrix
    (out / 'cameras.bin').write_bytes(struct.pack(
        '<QiiQQ4d', 1, 1, 1, camera.width, camera.height, k[0, 0], k[1, 1], k[0, 2], k[1, 2]))
    with (out / 'images.bin').open('wb') as f:
        f.write(struct.pack('<Q', len(views)))
        for i, view in enumerate(views):
            world_to_camera = view.rotation.T
            q = Rotation.from_matrix(world_to_camera).as_quat()
            t = -world_to_camera @ view.center
            f.write(struct.pack('<i7di', i+1, q[3], *q[:3], *t, 1))
            f.write(view.file.name.encode('ascii') + b'\0' + struct.pack('<Q', 0))
    with (out / 'points3D.bin').open('wb') as f:
        points = np.zeros(len(xyz), dtype=[('id', '<u8'), ('xyz', '<f8', (3,)),
                                            ('rgb', 'u1', (3,)), ('error', '<f8'), ('track', '<u8')])
        points['id'] = np.arange(1, len(xyz)+1)
        points['xyz'], points['rgb'] = xyz, rgb
        f.write(struct.pack('<Q', len(points)))
        points.tofile(f)


def export_splats(source, dest, aligned):
    """Keep the standard .splat preview and add optional directional color.
    The original PLY retains all spherical harmonics and full precision.
    """
    private_file(source, 256 << 20)
    with source.open('rb') as f:
        check(f.readline(16).strip() == b'ply' and
              f.readline(64).strip() == b'format binary_little_endian 1.0', 'trainingFailed')
        fields, count = [], 0
        for _ in range(128):
            tokens = f.readline(512).decode('ascii').split()
            if tokens == ['end_header']:
                break
            if tokens[:2] == ['element', 'vertex']:
                count = int(tokens[2])
            elif tokens[:2] == ['property', 'float']:
                fields.append((tokens[2], '<f4'))
            else:
                check(tokens[:1] == ['comment'], 'trainingFailed')
        else:
            raise Problem('trainingFailed')
        dtype = np.dtype(fields)
        check(0 < count <= MAX_SPLATS and dtype.itemsize * count + f.tell() == source.stat().st_size,
              'trainingFailed')
        header_size = f.tell()
        a = np.fromfile(f, dtype=dtype, count=count)
    finite = np.isfinite(a.view('<f4').reshape(count, -1)).all(axis=1)
    check(finite.mean() >= .99, 'trainingFailed')
    # Brush 0.3 writes a default Y-axis comment even when it preserves the
    # odometry Z-up coordinates. Correct this hint for external PLY viewers.
    # Discard isolated invalid optimizer rows in both preview and full PLY.
    with source.open('r+b') as f:
        original = f.read(header_size)
        header = original.replace(b'comment Vertical axis: y\n',
                                  b'comment Vertical axis: z\n' if aligned else b'')
        if not finite.all():
            a = a[finite]
            header = header.replace(f'element vertex {count}\n'.encode(),
                                    f'element vertex {len(a)}\n'.encode())
            count = len(a)
        if header != original:
            f.seek(0)
            f.write(header)
            if len(header) != header_size or not finite.all():
                a.tofile(f)
                f.truncate()
    # SH DC coefficient to sRGB, log standard deviations and opacity logits.
    def values(prefix, n):
        return np.stack([a[prefix + str(i)] for i in range(n)], axis=1)
    scales = np.exp(np.clip(values('scale_', 3), -14, 8))
    alpha = 1 / (1 + np.exp(-np.clip(a['opacity'], -20, 20)))
    q = values('rot_', 4)
    norm = np.linalg.norm(q, axis=1)
    check((norm > 1e-8).all() and (alpha > .01).any(), 'trainingFailed')
    q /= norm[:, None]
    out = np.empty(count, dtype=[('xyz', '<f4', (3,)), ('scale', '<f4', (3,)),
                                     ('color', 'u1', (4,)), ('rotation', 'u1', (4,))])
    out['xyz'] = np.stack([a[k] for k in 'xyz'], axis=1)
    out['scale'] = scales
    out['color'][:, :3] = np.rint(np.clip(.5 + .28209479177*values('f_dc_', 3), 0, 1)*255)
    out['color'][:, 3] = np.rint(alpha * 255)
    out['rotation'] = np.clip(np.rint(q*128 + 128), 0, 255)
    out.tofile(dest)
    # Brush exports degree 2 as eight coefficients per channel, RGB planar.
    # Pack them into six RGBA8 texels per Gaussian. The PLY stays lossless.
    sh = values('f_rest_', 24)
    np.clip(np.rint(sh * 128 + 128), 0, 255).astype('u1').tofile(dest.with_suffix('.sh'))
    return count


def train(brush, dataset, output, steps, progress, aligned, resolution, refine):
    check(brush and brush.is_file() and os.access(brush, os.X_OK), 'noBrush')
    check(shutil.disk_usage(output).free >= MIN_SPACE, 'space')
    # Pass a private dataset directory only. Brush never scans arbitrary files
    # in the capture root or sees the App Support tree as a dataset.
    cmd = [str(brush), str(dataset), '--total-steps', str(steps),
           '--max-splats', str(MAX_SPLATS), '--max-resolution', str(resolution),
           '--refine-every', str(refine),
           '--sh-degree', '2', '--growth-stop-iter', str(max(1, steps*3//4)),
           '--export-every', str(steps), '--export-path', str(output),
           '--export-name', 'gaussian.ply']
    try:
        # Keep child handles separate from the JSON channel. On SIGTERM
        # (or timeout), reap the child before removing its working directory.
        with subprocess.Popen(cmd, cwd=dataset.parent, stdin=subprocess.DEVNULL,
                              env=dict(os.environ, RUST_LOG='brush_cli=info'),
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as p:
            try:
                deadline = time.monotonic() + 5400
                tail = b''
                while p.poll() is None:
                    check(time.monotonic() < deadline, 'trainingFailed')
                    if not select.select([p.stdout], [], [], 1)[0]:
                        continue
                    chunk = os.read(p.stdout.fileno(), 4096)
                    if not chunk:
                        break
                    # Parse only the numeric refinement counter. The log text
                    # may contain local paths and must never be propagated.
                    tail += chunk
                    for it in re.findall(rb'Refine iter ([0-9]+),', tail):
                        progress('training', 60 + min(38, int(it)*38//steps), iteration=min(steps, int(it)))
                    tail = tail.rsplit(b'\n', 1)[-1][-80:]
                check(p.wait(timeout=max(1, deadline-time.monotonic())) == 0, 'trainingFailed')
            finally:
                if p.poll() is None:
                    p.terminate()
                    try:
                        p.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        p.kill()
                        p.wait()
        return export_splats(output / 'gaussian.ply', output / 'preview.splat', aligned)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as e:
        raise Problem('trainingFailed') from e


def pipeline(root, work, output, frames, poses, clouds, xyz, brush, progress, steps, quick):
    check(len(frames) >= MIN_FRAMES, 'fewFrames')
    dims = (frames[0]['width'], frames[0]['height'])
    check(all((f['width'], f['height']) == dims for f in frames), 'calibration')
    rig = calibration(root, dims)
    views, delay = synced_views(frames, poses, clouds, rig[3] if rig else 0)
    progress('alignment', 22, syncMs=delay, synced=len(views))
    check(len(views) >= MIN_FRAMES, 'poses')
    views = select_views(views, frames)
    progress('alignment', 23, selected=len(views))
    check_views(views)
    check(shutil.disk_usage(work).free >= MIN_SPACE, 'space')
    for view in views:
        with Image.open(view.file, formats=['JPEG']) as im:
            check(im.size == dims)
            im.verify()
    aligned = True
    sparse = colors = None
    if rig:
        camera = rig[0]
        views = mount(views, rig[1], rig[2])
    else:
        try:
            camera, tracked, views, sparse, colors = solve_photos(
                work, views, brush.parent.parent if brush else None, progress, quick)
        except (RuntimeError, ValueError, TypeError) as e:
            raise Problem('noMatch') from e
        fit = fit_visual(tracked, views, sparse, xyz)
        if fit is not None:
            views, sparse = fit
        else:
            aligned = False
    progress('color', 40, registered=len(views), aligned=aligned, calibrated=bool(rig))
    dataset = work / 'dataset'
    dataset.mkdir()
    resolution = 960 if quick else 1920
    rectified, rgb, hits = colorize(dataset, camera, views, xyz, aligned, progress, resolution)
    export_cloud(output, xyz, rgb)
    export_views(output, rectified, views)
    progress('color', 58, colored=int(np.count_nonzero(hits)), resolution=max(rectified.width, rectified.height))
    # Bound seed memory independently of the size of the archived point cloud.
    # One observation can color a LiDAR return, but is weak evidence for
    # initializing the photo model. Keep singletons out of the training set.
    ids = np.flatnonzero(hits >= 2)
    ids = ids[sample(len(ids), 150000)]
    initial, initial_rgb = xyz[ids], rgb[ids]
    if sparse is not None:
        initial = np.concatenate((initial, sparse))
        initial_rgb = np.concatenate((initial_rgb, colors))
    export_colmap(dataset, rectified, views, initial, initial_rgb)
    refine = max(100, min(200, len(views)))
    progress('training', 60, steps=steps, refine=refine, seeds=len(initial))
    splats = train(brush, dataset, output, steps, progress, aligned, resolution, refine)
    progress('training', 99, splats=splats, iteration=steps)
    return 'ok' if rig else ('estimated' if aligned else 'visual')


def capture_manifest(root):
    check(re.fullmatch('[a-f0-9]{32}', root.name) and root.is_dir()
          and not any(p.is_symlink() for p in (root, root.parent, root.parent.parent)))
    return private_file(root / 'manifest.json', 32768)


def ready_meta(root, f):
    meta = json.load(f)
    check(meta['id'] == root.name and meta['version'] == 1 and meta['state'] == 'ready')
    return meta


@contextmanager
def locked(root):
    """Only one reconstruction can generate and publish derived files."""
    with capture_manifest(root).open('rb') as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as e:
            raise Problem('busy') from e
        yield ready_meta(root, f)


@contextmanager
def recorded_lidar(root):
    """Capture writes 'ready' atomically after closing its immutable streams.

    The viewer reads only those streams. It does not open the derived files
    being published by a reconstruction. Reject a changed capture on return.
    """
    def snapshot():
        files = [capture_manifest(root), private_file(root / 'clouds.jsonl', 128 << 20)]
        if (root / 'poses.jsonl').exists():
            files.append(private_file(root / 'poses.jsonl', 128 << 20))
        return [(s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns) for s in map(Path.stat, files)]

    before = snapshot()
    with capture_manifest(root).open('rb') as f:
        yield ready_meta(root, f)
    check(before == snapshot(), 'busy')


def replay_positions(root, clouds, center):
    """Positions relative to the preview, one per snapshot. Fail closed on gaps."""
    try:
        if not all(abs(r['resolution']-.05) < .0001 for r in clouds):
            return b''
        poses = rows(root, 'poses')
        t = np.array([r['t'] for r in poses])
        p = np.array([r['pose'] for r in poses], dtype=float)
        if len(t)<2 or p.shape != (len(t), 7) or not np.isfinite(p).all():
            return b''
        if np.any(np.abs((p[:, 3:]**2).sum(axis=1)-1) > .2):
            return b''
        dt = np.diff(t)
        if (dt.max() > 1 or np.any(np.linalg.norm(np.diff(p[:, :2], axis=0), axis=1) > .25+.75*dt)
                or np.max(np.abs(p[:, 2]-p[0, 2])) > .4 or np.max(np.abs(np.diff(p[:, 2]))) > .2):
            return b''
        stamps = np.array([r['t'] for r in clouds])
        right = np.searchsorted(t, stamps).clip(1, len(t)-1)
        nearest = np.where(abs(stamps-t[right]) < abs(stamps-t[right-1]), right, right-1)
        if np.max(abs(t[nearest]-stamps)) > .2:
            return b''
        return (p[nearest, :3]-center).astype('<f4').tobytes()
    except (Problem, ValueError, TypeError, KeyError, OSError):
        return b''


def lidar_preview(root):
    """Read only the recorded voxel maps. Return a bounded, private viewer payload.

    The Go2 resends a rolling map. XOR differences between consecutive maps
    preserve disappearing and returning points without treating repetitions
    as independent evidence. One real sample per 2 cm bin is retained.
    """
    with recorded_lidar(root) as meta:
        clouds = rows(root, 'clouds')
        check(len(clouds) == meta['clouds'] and 0 < len(clouds) <= 400000)
        check(sum(c['file'].stat().st_size for c in clouds) <= MAX_INPUT)
        previous = np.empty(0, dtype=np.int64)
        lookup, changes, counts, batches = {}, [], [], []
        cap = 150000
        replay = len(clouds) <= 12000
        reduced = False
        for record in clouds:
            xyz = load_points(record)
            keys, ix = np.unique(voxel_keys(xyz, .02), return_index=True)
            delta = np.setxor1d(keys, previous, assume_unique=True)
            previous = keys
            if len(keys) > cap:
                reduced = True
                break
            if len(changes) + len(delta) > 450000:
                replay = False
            fresh = []
            for key in delta.tolist():
                if key not in lookup:
                    lookup[key] = len(lookup)
                    fresh.append(key)
                if replay:
                    changes.append(lookup[key])
            if len(lookup) > cap:
                reduced = True
                break
            if fresh:
                batches.append(xyz[ix[np.searchsorted(keys, fresh)]])
            if replay:
                counts.append(len(delta))
        if reduced:
            # Keep memory and the private pipe bounded even on very large homes.
            xyz = merged_cloud(clouds, lambda *a, **k: None)
            xyz = xyz[sample(len(xyz), cap)].copy()
            replay = False
        else:
            xyz = np.concatenate(batches)
        # A visual datum only. Use the densest adjacent pair of 5 cm layers.
        # No pose, floor label or clearance is inferred from this origin.
        z = xyz[:, 2].astype(float)
        bins = np.rint((z - z.min()) / .05).astype(int)
        freq = np.bincount(bins)
        j = int(np.argmax(freq[:-1] + freq[1:])) if len(freq) > 1 else 0
        center = (xyz.min(axis=0) + xyz.max(axis=0)) / 2
        center[2] = z[(bins == j) | (bins == j+1)].mean()
        xyz -= center
        if not replay:
            counts, changes = [], []
        positions = replay_positions(root, clouds, center) if len(counts) >= 2 else b''
        # v3 preserves the offset from this centred inspection to the original
        # metric frame used by preview.bin and aligned Gaussian reconstructions.
        flags = 3 if positions else int(reduced)
        return (struct.pack('<4I', len(xyz), len(counts), len(changes), flags)
                + xyz.astype('<f4').tobytes() + np.asarray(counts, '<u4').tobytes()
                + np.asarray(changes, '<u4').tobytes() + positions
                + (center.astype('<f4').tobytes() if positions else b''))


def reconstruct(root, brush, emit, steps=None, quick=False):
    """Emit only counts and status. A failed rerun never replaces a trained result."""
    if steps is None:
        steps = QUICK_STEPS if quick else QUALITY_STEPS
    result = dict(kind='reconstruction', points=0, frames=0, colored=0, calibrated=False, quick=quick,
                  aligned=False, splats=0, registered=0, synced=0, syncMs=0, voxelMm=0, code='ok')

    def progress(stage, percent, **changes):
        previous = result.copy()
        result.update(stage=stage, percent=percent, **changes)
        if previous != result:
            emit(result.copy())

    try:
        with locked(root) as meta, tempfile.TemporaryDirectory(dir=root, prefix='.work-') as tmp:
            work = Path(tmp)
            output = work / 'out'
            output.mkdir()
            frames, poses, clouds = [rows(root, key) for key in ('frames', 'poses', 'clouds')]
            check((len(frames), len(poses), len(clouds)) ==
                  (meta['frames'], meta['poses'], meta['clouds']))
            check(sum(r['file'].stat().st_size for seq in (frames, clouds) for r in seq) <= MAX_INPUT)
            check(shutil.disk_usage(root).free > 128 << 20, 'space')
            progress('cloud', 1, frames=len(frames))
            xyz = merged_cloud(clouds, progress)
            try:
                code = pipeline(root, work, output, frames, poses, clouds, xyz, brush, progress, steps, quick)
            except Problem as e:
                code = str(e)
                if (code == 'invalid' or (root / 'gaussian.ply').exists()
                        or ((root / 'preview.bin').exists() and not result['colored'])):
                    raise
                if not (output / 'preview.bin').exists():
                    export_cloud(output, xyz, np.broadcast_to(np.array([148, 157, 167], 'u1'), xyz.shape))
            files = ['cloud.ply', 'preview.bin']
            if result['splats']:
                files += ['gaussian.ply', 'preview.splat', 'preview.sh']
            if not (output / 'views.json').exists():
                # When a partial rerun has no poses, don't mix older
                # registration results with the new unaligned cloud.
                (output / 'views.json').write_text('[]')
            files.append('views.json')
            summary = dict(result, stage='done', code=code, percent=100)
            (output / 'reconstruction.json').write_text(json.dumps(summary, allow_nan=False))
            # All work is on the capture volume. Publish each file atomically,
            # with the completed metadata last and no partial trainer exports.
            files.append('reconstruction.json')
            for name in files:
                target = root / name
                check(not target.is_symlink() and (not target.exists() or target.is_file()))
            for name in files:
                os.replace(output / name, root / name)
            progress('done', 100, code=code)
            return True
    except Problem as e:
        error = str(e)
    except (ValueError, KeyError, TypeError, IndexError, EOFError):
        error = 'invalid'
    except Exception:
        error = 'failed'
    progress('error', 0, code=error, splats=0)
    return False


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('id')
    parser.add_argument('--brush', type=Path)
    parser.add_argument('--survey', action='store_true')
    parser.add_argument('--quick', action='store_true')
    args = parser.parse_args()
    base = Path.home() / 'Library/Application Support/Orma/Scans3D'
    # Native packages may print log lines containing paths to stdout or stderr.
    # Only the JSON callback below can write to the original parent pipe.
    with os.fdopen(os.dup(1), 'w', buffering=1) as channel, open(os.devnull, 'wb') as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)

        def stop(*_):
            raise KeyboardInterrupt

        signal.signal(signal.SIGTERM, stop)
        cv2.setNumThreads(2)
        send = lambda record: print(json.dumps(record, allow_nan=False), file=channel)
        try:
            if not re.fullmatch('[a-f0-9]{32}', args.id):
                send(dict(kind='reconstruction', stage='error', percent=0, code='invalid'))
                return 1
            if args.survey:
                if stat.S_ISFIFO(os.fstat(channel.fileno()).st_mode):
                    try:
                        channel.buffer.write(lidar_preview(base / args.id))
                        return 0
                    except Problem as error:
                        return 75 if str(error) == 'busy' else 1
                    except Exception:
                        return 1
                return 1
            brush = args.brush.resolve() if args.brush else None
            return 0 if reconstruct(base / args.id, brush, send, quick=args.quick) else 1
        except KeyboardInterrupt:
            send(dict(kind='reconstruction', stage='error', percent=0, code='cancel'))
            return 130
        except BrokenPipeError:
            return 130


if __name__ == '__main__':
    sys.exit(main())
