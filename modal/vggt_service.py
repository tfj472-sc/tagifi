"""
TagiFi 3D service on Modal: a few photos of an item -> a coloured 3D point cloud (GLB) with VGGT.

    modal deploy modal/vggt_service.py

Secrets (Modal secret named "tagifi-3d"):
    TAGIFI_3D_SECRET   shared bearer token; the TagiFi API sends it (env TAGIFI_3D_SECRET in Vercel too)
    HF_TOKEN           Hugging Face token of an account that was granted access to VGGT_MODEL (gated)
    VGGT_MODEL         optional; default facebook/VGGT-1B-Commercial (commercial use allowed except military,
                       per Meta's model card). facebook/VGGT-1B is non-commercial only.

HTTP API (FastAPI, served by Modal; every route needs "Authorization: Bearer <TAGIFI_3D_SECRET>" except the GLB
download, whose job id is an unguessable 128-bit token):
    POST /jobs            {"images": ["<base64 jpeg/png/webp>", ...]}  2..12 images, each <= 2 MB decoded and
                          <= 4096 px per side (bad base64 or type: 415 at once; an oversized picture fails the job)
                          -> {"jobId": "...", "status": "queued"}
    GET  /jobs/{jobId}    -> {"status": "queued"|"running"|"done"|"error", "sha256"?, "bytes"?, "points"?,
                              "foreground"?: "masked"|"skipped", "error"?}
    GET  /models/{jobId}.glb   the GLB file (model/gltf-binary)

Pipeline: VGGT runs on the ORIGINAL photos (the background's texture helps it place each camera). Afterwards a
background-removal model (rembg's u2net, run on onnxruntime) masks the item in each of VGGT's own preprocessed images
(their content only, without VGGT's white padding), so every mask pixel lines up with a depth pixel. Only points on
the slightly eroded item masks are kept, and only those the other views agree on (each point is projected into the
other photos with VGGT's cameras and must land on their masks: a silhouette vote). Floating noise is removed
(statistical outliers, then small clusters far from the main body), the item is stood upright on the table it stands
on (else on the cameras' mean "up") and the cloud is centred on it. When the masks look wrong (almost empty or almost
full in most views), disagree between views, or leave too few points, the unmasked cloud is used instead, and the job
records which ("foreground": "masked" | "skipped").

Smoke test (an ephemeral app of its own: no HTTP, no secret, the weights volume mounted read-only; nothing deployed):
    modal run modal/vggt_service.py::smoke --out-dir /some/scratch/folder [--cases kitchen8,app4,mixed6] [--parity]
Pure helpers are tested locally with: python3 -I -B modal/test_foreground.py

Quality note: VGGT reconstructs cameras and point maps from real photos (it does not invent unseen sides), but with
only a few photos the result is a preview-quality point cloud, not a measurement.
"""

import base64
import binascii
import hashlib
import io
import os
import secrets
import time

import modal

APP_NAME = "tagifi-3d"
MAX_IMAGES = 12
MIN_IMAGES = 2
MAX_IMAGE_BYTES = 2 * 1024 * 1024
# TagiFi resizes scan photos to 1280 px; anything far bigger is refused before it is decoded (memory and CPU)
MAX_IMAGE_SIDE = 4096
DEFAULT_MODEL = "facebook/VGGT-1B-Commercial"

# Foreground masks: rembg's "u2net" (Apache-2.0, so commercial use is fine, unlike BRIA's RMBG). It is a general
# salient-object model (not people-only like u2net_human_seg) that works at 320x320: VGGT's images are 518 px wide,
# so the larger 1024 px models (isnet-general-use, BiRefNet) would spend ~10x the CPU on detail the erosion below
# throws away anyway; u2netp is faster but its masks are noticeably rougher. Its weights are baked into the image.
MASK_MODEL = "u2net"
MASK_HOME = "/opt/rembg"  # U2NET_HOME

app = modal.App(APP_NAME)

# PyPI's Linux torch is the CUDA build (2.8 GB of wheels with its NVIDIA libraries and triton, 0.2 GB without). The
# service runs on CPU unless TAGIFI_3D_GPU is set at deploy time, so a CPU deploy pins PyTorch's CPU wheels of the same
# versions ("+cpu" builds exist only on PyTorch's index); a GPU deploy installs exactly what it did before. Nothing else
# in the image requires torch (vggt's own dependencies, rembg and onnxruntime do not), so these stay as installed.
TORCH_CPU = not os.environ.get("TAGIFI_3D_GPU")
TORCH_PINS = ("torch==2.3.1+cpu", "torchvision==0.18.1+cpu") if TORCH_CPU else ("torch==2.3.1", "torchvision==0.18.1")

recon_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "libgl1", "libglib2.0-0")
    .pip_install(
        *TORCH_PINS,
        "numpy==1.26.4",
        "Pillow",
        "huggingface_hub",
        "einops",
        "safetensors",
        "trimesh",
        "scipy",
        "matplotlib",
        "opencv-python-headless",
        "onnxruntime",
        "requests",
        extra_index_url="https://download.pytorch.org/whl/cpu" if TORCH_CPU else None,
    )
    .run_commands("git clone --depth 1 https://github.com/facebookresearch/vggt /opt/vggt", "pip install -e /opt/vggt")
    .env({"PYTHONPATH": "/opt/vggt"})
    # Foreground masks, in layers of their own so the torch layers above stay cached. rembg 2.0.69 is the newest
    # release that still allows numpy 1.x (torch 2.3.1 needs numpy < 2); onnxruntime is pinned here too. rembg fetches
    # and verifies the weights below and is the smoke run's reference (--parity); jobs run the ONNX file directly
    # (see u2net_input).
    .pip_install("rembg==2.0.69", "onnxruntime==1.23.2", "numpy==1.26.4")
    .env({"U2NET_HOME": MASK_HOME})
    # The u2net weights are fetched now, at build time, from the URL pinned in rembg 2.0.69 and checked against the
    # MD5 pinned there; at run time a missing file turns masking off (it is never downloaded during a request).
    .run_commands(
        f"python -c \"from rembg import new_session; new_session('{MASK_MODEL}', providers=['CPUExecutionProvider'])\"",
        f"test -s {MASK_HOME}/{MASK_MODEL}.onnx",
    )
)

web_image = modal.Image.debian_slim(python_version="3.11").pip_install("fastapi[standard]")

models_volume = modal.Volume.from_name("tagifi-3d-models", create_if_missing=True)
weights_volume = modal.Volume.from_name("tagifi-3d-weights", create_if_missing=True)
jobs = modal.Dict.from_name("tagifi-3d-jobs", create_if_missing=True)
secret = modal.Secret.from_name("tagifi-3d")


MAX_POINTS = 200_000
CONF_PERCENTILE = 50.0  # unmasked: drop the least confident half of the points
# masked: the masks and the silhouette vote already removed the background, so keep most of the item (a 30th
# percentile cut punched holes in plain or less confident parts, worst with the app's 4-5 views)
FG_CONF_PERCENTILE = 10.0

MASK_THRESHOLD = 0.5  # u2net's soft mask -> item / background
MASK_MIN_PEAK = 0.5  # u2net's own output never reaching this anywhere: it found no item (an empty mask, not noise)
MASK_ERODE_PX = 3  # at 518 px: drops the halo of mixed item / background depths along the item's outline...
MASK_THIN_ERODE_PX = 1  # ...but parts narrower than 2 x 3 + 1 px (straps, handles, cables) lose only 1 px a side
MASK_MIN_COVER = 0.01  # a view whose mask covers less than this, or more than MASK_MAX_COVER, looks wrong...
MASK_MAX_COVER = 0.90
MASK_MIN_VIEWS = 0.5  # ...and masking is skipped unless at least this share of the views (and 2) look right
MIN_FG_POINTS = 4_000  # fewer item points than this: use the unmasked cloud

# Silhouette vote: every masked point is projected into the other views (VGGT's own cameras) and must land on their
# masks, grown by VOTE_DILATE_PX for VGGT's pose / depth error, in at least VOTE_MIN_INSIDE of the views that see it.
VOTE_DILATE_PX = 3
VOTE_MIN_INSIDE = 0.5
VOTE_MAX_DROP = 0.25  # more than this share failing: the masks disagree (no single item) -> the unmasked cloud

# Levelling: the item is turned upright on the plane it stands on (RANSAC over the scene's confident points, normal
# within LEVEL_MAX_TILT_DEG of the cameras' mean "up", holding LEVEL_MIN_SHARE of them), else on the cameras' mean up.
LEVEL_SAMPLE = 60_000
LEVEL_ITERS = 400
LEVEL_TOL = 0.004  # plane inlier distance, as a share of the scene's robust diagonal
LEVEL_MIN_SHARE = 0.20
LEVEL_MAX_TILT_DEG = 40.0
LEVEL_MIN_AGREE = 0.3  # the cameras' up vectors must roughly agree (length of their mean) to be used at all

SOR_NEIGHBOURS = 16  # statistical outlier removal: mean distance to the 16 nearest points...
SOR_STD_RATIO = 2.0  # ...more than 2 standard deviations above the mean is a floating point
SOR_MAX_DROP = 0.20  # a step that would remove more than this share of the points is skipped (something is off)
CLUSTER_GRID = 48  # cluster voxels: the item's robust extent / 48
CLUSTER_MIN_FRACTION = 0.02  # a cluster with fewer points than this share of the cloud is "small"...
CLUSTER_NEAR_VOXELS = 3.0  # ...and dropped when farther than this many voxels from the kept clusters
CLUSTER_MAX_DROP = 0.35
DENOISE_WORKERS = 8

GLTF_FLIP = (1.0, -1.0, -1.0)  # OpenCV camera axes (y down, z forward) -> glTF (y up, z toward the viewer)


# ---- pure helpers (numpy / scipy only: tested locally by modal/test_foreground.py) ----


def binary_masks(probs, threshold: float = MASK_THRESHOLD):
    """(S, H, W) soft masks in [0, 1] -> bool item masks."""
    import numpy as np

    return np.asarray(probs, dtype=np.float32) >= threshold


def _square_filter(masks, radius: int, grow: bool):
    """Binary erosion (grow False) or dilation (grow True) of each (H, W) mask by a (2r+1)^2 square; pixels outside
    the image count as background either way."""
    import numpy as np

    m = np.asarray(masks, dtype=bool)
    if radius <= 0:
        return m.copy()
    for axis in (-2, -1):
        n = m.shape[axis]
        pad = [(0, 0)] * m.ndim
        pad[axis] = (radius, radius)
        p = np.moveaxis(np.pad(m, pad, constant_values=False), axis, 0)
        acc = np.full((n,) + p.shape[1:], not grow, dtype=bool)
        for k in range(2 * radius + 1):
            if grow:
                acc |= p[k : k + n]
            else:
                acc &= p[k : k + n]
        m = np.moveaxis(acc, 0, axis)
    return m


def erode_masks(masks, radius: int = MASK_ERODE_PX):
    """Binary erosion of each (H, W) mask by a (2r+1)^2 square; pixels outside the image count as background."""
    return _square_filter(masks, radius, grow=False)


def dilate_masks(masks, radius: int = VOTE_DILATE_PX):
    """Binary dilation of each (H, W) mask by a (2r+1)^2 square (the image's border does not grow it)."""
    return _square_filter(masks, radius, grow=True)


def mask_core(masks, radius: int = MASK_ERODE_PX, thin_radius: int = MASK_THIN_ERODE_PX):
    """
    The pixels whose depth is kept: each mask eroded by `radius` px (the outline's halo of mixed item / background
    depths), except its thin parts (what an opening by `radius` removes: narrower than 2 x radius + 1 px), which are
    eroded by thin_radius only, so a strap or a handle is not wiped out. The silhouette vote checks them like the rest.
    """
    import numpy as np

    m = np.asarray(masks, dtype=bool)
    core = erode_masks(m, radius)
    if thin_radius >= radius:
        return core
    thin = m & ~dilate_masks(core, radius)
    return core | (erode_masks(m, thin_radius) & thin)


def mask_coverage(masks):
    """Share of each view's pixels on the item, (S,)."""
    import numpy as np

    m = np.asarray(masks, dtype=bool)
    return m.reshape(m.shape[0], -1).mean(axis=1)


def mask_decision(coverage, min_cover: float = MASK_MIN_COVER, max_cover: float = MASK_MAX_COVER, min_views: float = MASK_MIN_VIEWS):
    """
    Whether the masks can be trusted: (use, usable views (S,) bool, reason when not). A view whose mask is almost
    empty (the model missed the item) or almost full (it took the whole scene) is left out of the masked cloud;
    when that is most of the views, masking is skipped altogether.
    """
    import math

    import numpy as np

    c = np.asarray(coverage, dtype=np.float64)
    usable = (c >= min_cover) & (c <= max_cover)
    need = max(2, math.ceil(min_views * len(c)))
    if int(usable.sum()) >= need:
        return True, usable, None
    empty, full = int((c < min_cover).sum()), int((c > max_cover).sum())
    what = "almost empty" if empty >= full else "almost full"
    return False, usable, f"masks look wrong ({what} in {max(empty, full)} of {len(c)} views)"


def confident(candidates, conf, percentile: float):
    """candidates (N,) bool, conf (N,) -> the candidates at or above the given percentile of their confidence."""
    import numpy as np

    keep = candidates.copy()
    if keep.any():
        keep &= conf >= np.percentile(conf[keep], percentile)
    return keep


def capped(keep, max_drop: float):
    """keep, unless it would drop more than max_drop of the points (then keep everything): (keep, applied)."""
    import numpy as np

    keep = np.asarray(keep, dtype=bool)
    if keep.size == 0 or (1.0 - keep.mean()) <= max_drop:
        return keep, True
    return np.ones_like(keep), False


def statistical_outliers(pts, k: int = SOR_NEIGHBOURS, std_ratio: float = SOR_STD_RATIO, workers: int = DENOISE_WORKERS):
    """Keep mask (N,): points whose mean distance to their k nearest points is within mean + std_ratio * std."""
    import numpy as np
    from scipy.spatial import cKDTree

    n = len(pts)
    if n <= k + 1:
        return np.ones(n, dtype=bool)
    d, _ = cKDTree(pts).query(pts, k=k + 1, workers=workers)
    md = d[:, 1:].mean(axis=1)
    return md <= md.mean() + std_ratio * md.std()


def cluster_keep(
    pts,
    grid: int = CLUSTER_GRID,
    min_fraction: float = CLUSTER_MIN_FRACTION,
    near_voxels: float = CLUSTER_NEAR_VOXELS,
    workers: int = DENOISE_WORKERS,
):
    """
    Keep mask (N,) that drops small clusters far from the main body. Points are binned into voxels of the cloud's
    robust extent (1st to 99th percentile) / grid; touching voxels (26-neighbourhood) form clusters. The largest
    cluster and every cluster holding at least min_fraction of the points are kept, and so are smaller ones within
    near_voxels of those (a handle or strap with a gap in it); the rest are floating noise.
    """
    import numpy as np
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    from scipy.spatial import cKDTree

    pts = np.asarray(pts, dtype=np.float64)
    n = len(pts)
    if n < 10:
        return np.ones(n, dtype=bool)
    ext = float((np.percentile(pts, 99, axis=0) - np.percentile(pts, 1, axis=0)).max())
    if not ext > 0:
        return np.ones(n, dtype=bool)
    voxel = ext / grid
    ijk = np.floor((pts - pts.min(axis=0)) / voxel).astype(np.int64)
    ijk = np.clip(ijk, 0, (1 << 20) - 3) + 1  # far strays share edge voxels (still far); +1 so neighbours stay >= 0
    dims = ijk.max(axis=0) + 2
    strides = np.array([dims[1] * dims[2], dims[2], 1], dtype=np.int64)
    keys = ijk @ strides
    uniq, inv = np.unique(keys, return_inverse=True)
    inv = inv.reshape(-1)
    nv = len(uniq)
    rows, cols = [], []
    for off in [(a, b, c) for a in (-1, 0, 1) for b in (-1, 0, 1) for c in (-1, 0, 1) if (a, b, c) > (0, 0, 0)]:
        nk = uniq + int(np.dot(off, strides))
        j = np.minimum(np.searchsorted(uniq, nk), nv - 1)
        hit = uniq[j] == nk
        rows.append(np.nonzero(hit)[0])
        cols.append(j[hit])
    r, c = np.concatenate(rows), np.concatenate(cols)
    graph = coo_matrix((np.ones(len(r), dtype=np.int8), (r, c)), shape=(nv, nv))
    ncomp, vlab = connected_components(graph, directed=False)
    plab = vlab[inv]
    sizes = np.bincount(plab, minlength=ncomp)
    keep_comp = sizes >= min_fraction * n
    keep_comp[int(sizes.argmax())] = True
    small = ~keep_comp & (sizes > 0)
    if small.any():
        vijk = np.stack([uniq // strides[0], (uniq // strides[1]) % dims[1], uniq % dims[2]], axis=1).astype(np.float64)
        body = keep_comp[vlab]
        dist, _ = cKDTree(vijk[body]).query(vijk[~body], k=1, workers=workers)
        nearest = np.full(ncomp, np.inf)
        np.minimum.at(nearest, vlab[~body], dist)
        keep_comp |= small & (nearest <= near_voxels)
    return keep_comp[plab]


def robust_center(pts):
    """Per-axis median: the same centre the app's viewer frames (app/src/lib/pointCloud.ts robustFrame)."""
    import numpy as np

    return np.median(np.asarray(pts, dtype=np.float64), axis=0)


def project(points, extrinsic, intrinsic):
    """World points (N, 3) -> pixel coordinates u, v and depth z in one view. VGGT's cameras are OpenCV-style
    (x_cam = R X + t, extrinsic = [R | t]) and pixel (row i, column j) is at (u, v) = (j, i), as it unprojects them."""
    import numpy as np

    e = np.asarray(extrinsic, dtype=np.float64)
    cam = np.asarray(points, dtype=np.float64) @ e[:, :3].T + e[:, 3]
    z = cam[:, 2]
    with np.errstate(divide="ignore", invalid="ignore", over="ignore"):
        uvw = cam @ np.asarray(intrinsic, dtype=np.float64).T
        return uvw[:, 0] / z, uvw[:, 1] / z, z


def silhouette_vote(
    points,
    src_view,
    masks,
    extrinsic,
    intrinsic,
    voters=None,
    dilate: int = VOTE_DILATE_PX,
    min_inside: float = VOTE_MIN_INSIDE,
):
    """
    Cross-view check of masked points. Each point (seen in view src_view) is projected into every other voting view
    and looked up in that view's item mask, grown by `dilate` px. A real item point lies inside the item's outline in
    every view, hidden or not; a point that only one view's wrong mask let in (a nearby object, the table around the
    item, a background-coloured ghost patch) lands on the background in the others, or outside their frames (a scene
    with no single item). Returns (keep (N,) bool: inside in at least min_inside of the other views where it lands
    in frame, and in frame in at least one; seen (N,) how many other views have it in frame).
    """
    import numpy as np

    pts = np.asarray(points, dtype=np.float64)
    src = np.asarray(src_view)
    grown = dilate_masks(masks, dilate)
    s, h, w = grown.shape
    seen = np.zeros(len(pts), dtype=np.int16)
    inside = np.zeros(len(pts), dtype=np.int16)
    for j in range(s):
        if voters is not None and not voters[j]:
            continue
        u, v, z = project(pts, extrinsic[j], intrinsic[j])
        with np.errstate(invalid="ignore"):
            ui, vi = np.rint(u), np.rint(v)
            k = np.flatnonzero((z > 0) & (ui >= 0) & (ui < w) & (vi >= 0) & (vi < h) & (src != j))
        seen[k] += 1
        inside[k] += grown[j, vi[k].astype(np.intp), ui[k].astype(np.intp)]
    return (seen > 0) & (inside >= min_inside * seen), seen


def camera_up(extrinsic):
    """The cameras' mean "up" in VGGT's world (each camera's -y axis, i.e. -R[1]) as a unit vector, and how well the
    cameras agree on it (length of the mean of their unit up vectors, 0..1)."""
    import numpy as np

    ups = -np.asarray(extrinsic, dtype=np.float64)[:, 1, :3]
    ups = ups / np.linalg.norm(ups, axis=1, keepdims=True)
    mean = ups.mean(axis=0)
    agree = float(np.linalg.norm(mean))
    return (mean / agree if agree > 0 else np.array([0.0, -1.0, 0.0])), agree


def camera_centres(extrinsic):
    """Each camera's position in VGGT's world, -R^T t, (S, 3)."""
    import numpy as np

    e = np.asarray(extrinsic, dtype=np.float64)
    return -np.einsum("sji,sj->si", e[:, :, :3], e[:, :, 3])


def support_plane(pts, up, rng, iters: int = LEVEL_ITERS, tol: float = LEVEL_TOL, max_tilt_deg: float = LEVEL_MAX_TILT_DEG):
    """
    The plane holding most of `pts` (RANSAC, then a least-squares refit on its inliers) among planes whose normal is
    within max_tilt_deg of `up`: the table or floor the item stands on, not a wall behind it. Returns (unit normal
    turned towards `up`, a point on the plane, share of pts within tol x the robust diagonal of it) or None.
    """
    import math

    import numpy as np

    p = np.asarray(pts, dtype=np.float64)
    p = p[np.isfinite(p).all(axis=1)]
    n = len(p)
    if n < 50:
        return None
    diag = float(np.linalg.norm(np.percentile(p, 99, axis=0) - np.percentile(p, 1, axis=0)))
    if not diag > 0:
        return None
    dist_tol = tol * diag
    cos_max = math.cos(math.radians(max_tilt_deg))
    tri = rng.integers(0, n, size=(iters, 3))
    a = p[tri[:, 0]]
    nrm = np.cross(p[tri[:, 1]] - a, p[tri[:, 2]] - a)
    length = np.linalg.norm(nrm, axis=1)
    good = length > 1e-9 * diag * diag
    nrm[good] /= length[good, None]
    nrm[~good] = 0.0
    nrm *= np.where(nrm @ up < 0, -1.0, 1.0)[:, None]
    hyp = np.flatnonzero(good & (nrm @ up >= cos_max))
    if len(hyp) == 0:
        return None
    best, best_count = -1, 0
    for chunk in np.array_split(hyp, max(1, len(hyp) // 32)):
        counts = (np.abs(p @ nrm[chunk].T - np.einsum("ij,ij->i", a[chunk], nrm[chunk])) <= dist_tol).sum(axis=0)
        if counts.max() > best_count:
            best, best_count = int(chunk[int(counts.argmax())]), int(counts.max())
    if best < 0:
        return None
    normal, point = nrm[best], a[best]
    for _ in range(2):  # refit on the inliers: three random points are a noisy estimate of the plane's tilt
        inl = p[np.abs((p - point) @ normal) <= dist_tol]
        if len(inl) < 3:
            return None
        point = inl.mean(axis=0)
        normal = np.linalg.svd(inl - point, full_matrices=False)[2][-1]
        normal = normal if normal @ up >= 0 else -normal
    if normal @ up < cos_max:
        return None
    share = float((np.abs((p - point) @ normal) <= dist_tol).mean())
    return normal, point, share


def rotation_between(a, b):
    """The smallest rotation (3, 3) turning direction a into direction b."""
    import numpy as np

    a = np.asarray(a, dtype=np.float64) / np.linalg.norm(a)
    b = np.asarray(b, dtype=np.float64) / np.linalg.norm(b)
    v, c = np.cross(a, b), float(a @ b)
    s = float(np.linalg.norm(v))
    if s < 1e-12:
        if c > 0:
            return np.eye(3)
        axis = np.cross(a, [1.0, 0.0, 0.0])
        if np.linalg.norm(axis) < 1e-6:
            axis = np.cross(a, [0.0, 0.0, 1.0])
        axis /= np.linalg.norm(axis)
        return 2.0 * np.outer(axis, axis) - np.eye(3)
    k = np.array([[0.0, -v[2], v[1]], [v[2], 0.0, -v[0]], [-v[1], v[0], 0.0]])
    return np.eye(3) + k + k @ k * ((1.0 - c) / (s * s))


OPENCV_UP = (0.0, -1.0, 0.0)  # "up" of VGGT's world (the first camera's frame, y down); GLTF_FLIP turns it into +y


def level_rotation(scene_pts, extrinsic, rng, item_pts=None):
    """
    Rotation (3, 3) of VGGT's world that stands the item upright (its support plane's normal, or else the cameras'
    mean up, turned into OPENCV_UP by the smallest rotation, so the first photo's heading is kept), with how it was
    found: "table" | "cameras" | "none", and the tilt corrected in degrees. Without it the model keeps the first
    photo's tilt (phones pitch down at items on a table), and the viewer's turntable makes it wobble.
    """
    import math

    import numpy as np

    up, agree = camera_up(extrinsic)
    if not agree >= LEVEL_MIN_AGREE:
        return np.eye(3), "none", 0.0
    normal, method = up, "cameras"
    plane = support_plane(scene_pts, up, rng)
    if plane is not None:
        nrm, point, share = plane
        cams_above = float(np.median((camera_centres(extrinsic) - point) @ nrm)) > 0
        item_above = item_pts is None or float(np.median((np.asarray(item_pts) - point) @ nrm)) > 0
        if share >= LEVEL_MIN_SHARE and cams_above and item_above:
            normal, method = nrm, "table"
    target = np.array(OPENCV_UP)
    tilt = math.degrees(math.acos(max(-1.0, min(1.0, float(normal @ target)))))
    return rotation_between(normal, target), method, round(tilt, 2)


def build_cloud(
    world_points,
    conf,
    images,
    fg_probs=None,
    skip_reason=None,
    denoise: bool = True,
    seed: int = 0,
    extrinsic=None,
    intrinsic=None,
):
    """
    The kept points of a reconstruction: world_points (S, H, W, 3), conf (S, H, W) and images (S, H, W, 3) in
    [0, 1] are VGGT's pixel-aligned outputs; fg_probs (S, H, W) in [0, 1] is the item mask of those same images
    (None: no masks, skip_reason says why); extrinsic (S, 3, 4) and intrinsic (S, 3, 3) are VGGT's cameras (None:
    no silhouette vote, no levelling). Returns (points (N, 3) float32 in glTF axes, levelled and centred on the
    item, colours (N, 3) uint8, info). info["foreground"] is "masked" or "skipped" (then info["foregroundReason"]);
    VGGT's world point = (point * GLTF_FLIP + info["center"]) @ info["rotation"].
    With fg_probs and cameras None and denoise False this is exactly the cloud TagiFi exported before (re-centred).
    """
    import numpy as np

    conf = np.asarray(conf)
    pts_all = np.asarray(world_points).reshape(-1, 3)
    conf_all = conf.reshape(-1)
    base = np.isfinite(pts_all).all(axis=1) & np.isfinite(conf_all) & (conf_all > 1e-5)
    info = {"foreground": "skipped", "foregroundReason": skip_reason, "candidates": int(base.sum())}
    cams = (
        extrinsic is not None
        and intrinsic is not None
        and np.shape(extrinsic) == (conf.shape[0], 3, 4)
        and np.shape(intrinsic) == (conf.shape[0], 3, 3)
        and bool(np.isfinite(extrinsic).all() and np.isfinite(intrinsic).all())
    )
    scene = confident(base, conf_all, CONF_PERCENTILE)  # TagiFi's unmasked selection: the fallback, and levelling's scene

    keep = None
    if fg_probs is not None:
        probs = np.asarray(fg_probs)
        if probs.shape != conf.shape:
            info["foregroundReason"] = "mask shape mismatch"
        else:
            raw = binary_masks(probs)
            cover = mask_coverage(raw)
            ok, usable, reason = mask_decision(cover)
            info["coverage"] = [round(float(x), 4) for x in cover]
            info["usableViews"] = int(usable.sum())
            if ok:
                fg = mask_core(raw) & usable[:, None, None]
                cand = base & fg.reshape(-1)
                info["foregroundCandidates"] = int(cand.sum())
                keep = confident(cand, conf_all, FG_CONF_PERCENTILE)
                if cams and keep.any():
                    kidx = np.flatnonzero(keep)
                    src = kidx // raw[0].size  # the view each point comes from
                    vote, _ = silhouette_vote(pts_all[kidx], src, raw & usable[:, None, None], extrinsic, intrinsic, usable)
                    failed = 1.0 - float(vote.mean())
                    info["silhouetteRemoved"] = int((~vote).sum())
                    if failed > VOTE_MAX_DROP:
                        reason = f"masks disagree between views ({failed:.0%} of the item points)"
                        keep = None
                    else:
                        keep[kidx[~vote]] = False
                if keep is not None and int(keep.sum()) < MIN_FG_POINTS:
                    reason = f"too few item points ({int(keep.sum())})"
                    keep = None
            if keep is None:
                info["foregroundReason"] = reason
    if keep is not None:
        info["foreground"] = "masked"
        info.pop("foregroundReason", None)
    else:
        keep = scene

    idx = np.flatnonzero(keep)
    info["afterConfidence"] = int(len(idx))
    if len(idx) > MAX_POINTS:
        idx = idx[np.random.default_rng(seed).choice(len(idx), MAX_POINTS, replace=False)]
    pts = pts_all[idx].astype(np.float64)
    cols = (np.clip(np.asarray(images).reshape(-1, 3)[idx], 0.0, 1.0) * 255).astype(np.uint8)
    info["afterSubsample"] = int(len(pts))
    if len(pts) == 0:
        raise ValueError("no confident points: take sharper photos from more angles around the item")

    if denoise:
        sor, info["outlierStep"] = capped(statistical_outliers(pts), SOR_MAX_DROP)
        info["outliersRemoved"] = int((~sor).sum())
        pts, cols = pts[sor], cols[sor]
        clus, info["clusterStep"] = capped(cluster_keep(pts), CLUSTER_MAX_DROP)
        info["clusterPointsRemoved"] = int((~clus).sum())
        pts, cols = pts[clus], cols[clus]

    rot, info["level"], info["levelTiltDeg"] = np.eye(3), "none", 0.0
    if cams:
        rng = np.random.default_rng(seed + 1)
        sidx = np.flatnonzero(scene)
        sample = pts_all[rng.choice(sidx, min(LEVEL_SAMPLE, len(sidx)), replace=False)] if len(sidx) else pts
        item = pts if info["foreground"] == "masked" else None
        try:
            rot, info["level"], info["levelTiltDeg"] = level_rotation(sample, extrinsic, rng, item)
        except Exception as e:  # levelling is an improvement, never a reason for a scan to fail
            print(f"[3d] levelling failed: {type(e).__name__}")
    pts = pts @ rot.T
    center = robust_center(pts)
    pts = (pts - center) * np.array(GLTF_FLIP)
    info["center"] = [float(x) for x in center]
    info["rotation"] = [[float(x) for x in row] for row in rot]
    info["points"] = int(len(pts))
    lo, hi = np.percentile(pts, 1, axis=0), np.percentile(pts, 99, axis=0)
    info["extent"] = [round(float(x), 4) for x in (hi - lo)]
    return pts.astype(np.float32), cols, info


# u2net's input and output exactly as rembg 2.0.69's U2netSession prepares and reads them (BaseSession.normalize,
# U2netSession.predict). Importing rembg itself at run time would also import pymatting, whose numba kernels compile
# on import (80 s per cold start in the smoke run), so the service runs the same ONNX file on onnxruntime directly;
# `smoke --parity` checks the masks against rembg's own.
U2NET_SIZE = (320, 320)
U2NET_MEAN = (0.485, 0.456, 0.406)
U2NET_STD = (0.229, 0.224, 0.225)


def u2net_input(rgb):
    """(H, W, 3) uint8 -> u2net's (1, 3, 320, 320) float32 input."""
    import numpy as np
    from PIL import Image

    im = np.array(Image.fromarray(rgb).convert("RGB").resize(U2NET_SIZE, Image.Resampling.LANCZOS))
    im = im / max(float(np.max(im)), 1e-6)
    x = (im - np.array(U2NET_MEAN)) / np.array(U2NET_STD)
    return np.expand_dims(x.transpose((2, 0, 1)), 0).astype(np.float32)


def u2net_output(pred, size, min_peak: float = MASK_MIN_PEAK):
    """
    u2net's first output (1, 1, 320, 320) -> (H, W) float32 soft mask in [0, 1] at size = (W, H). rembg stretches
    the output to [0, 1], which turns a view where u2net found nothing (its probability peaking at, say, 0.02) into a
    confident blob of background; such a view (peak below min_peak) gets an empty mask instead. When u2net found
    something (peak near 1) the mask is rembg's.
    """
    import numpy as np
    from PIL import Image

    p = np.asarray(pred, dtype=np.float64)[:, 0, :, :]
    lo, hi = float(np.min(p)), float(np.max(p))
    if not hi >= min_peak:
        return np.zeros((size[1], size[0]), dtype=np.float32)
    p = np.squeeze((p - lo) / (hi - lo)) if hi > lo else np.zeros(p.shape[1:])
    mask = Image.fromarray((p.clip(0, 1) * 255).astype("uint8"), mode="L").resize(size, Image.Resampling.LANCZOS)
    return np.asarray(mask, dtype=np.float32) / 255.0


class U2netMasker:
    def __init__(self, session):
        self.session = session
        self.input_name = session.get_inputs()[0].name

    def predict(self, rgb):
        """(H, W, 3) uint8 -> (H, W) float32 soft item mask."""
        pred = self.session.run(None, {self.input_name: u2net_input(rgb)})[0]
        return u2net_output(pred, (rgb.shape[1], rgb.shape[0]))


def load_mask_session(threads: int):
    """u2net on onnxruntime from the weights baked into the image, or (None, why). Never downloads."""
    path = os.path.join(os.environ.get("U2NET_HOME") or MASK_HOME, f"{MASK_MODEL}.onnx")
    if not os.path.isfile(path):
        return None, "mask model not in the image"
    try:
        import onnxruntime as ort

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        return U2netMasker(ort.InferenceSession(path, sess_options=opts, providers=["CPUExecutionProvider"])), None
    except Exception as e:  # masking is an improvement, never a reason for a scan to fail
        print(f"[3d] mask model failed to load: {type(e).__name__}")
        return None, "mask model failed to load"


def content_box(img):
    """(top, bottom, left, right) of an (H, W, 3) image in [0, 1] without VGGT's white padding: the rows and columns
    of exactly 1.0 at its edges, which VGGT adds when the photos' shapes differ (portrait and landscape mixed)."""
    import numpy as np

    white = np.asarray(img) >= 1.0
    rows, cols = white.all(axis=(1, 2)), white.all(axis=(0, 2))
    h, w = rows.size, cols.size
    if rows.all() or cols.all():
        return 0, h, 0, w
    return int(rows.argmin()), h - int(rows[::-1].argmin()), int(cols.argmin()), w - int(cols[::-1].argmin())


def foreground_probs(masker, images):
    """
    Item masks (S, H, W) float32 in [0, 1] of VGGT's preprocessed images (S, H, W, 3) in [0, 1], pixel-aligned.
    u2net sees only each image's content (padding cut off, then masked as background): with the white bars in, the
    same photo got a different mask depending on which other photos it was sent with.
    """
    import numpy as np

    out = np.zeros(images.shape[:3], dtype=np.float32)
    for i, img in enumerate(images):
        top, bottom, left, right = content_box(img)
        m = masker.predict((np.clip(img[top:bottom, left:right], 0.0, 1.0) * 255).round().astype(np.uint8))
        if m.shape != (bottom - top, right - left):
            raise ValueError(f"mask {m.shape} does not match image {(bottom - top, right - left)}")
        out[i, top:bottom, left:right] = m
    return out


def masked_or_reason(session, session_error, images):
    """(fg_probs or None, reason when None): any masking failure falls back to the unmasked cloud."""
    if session is None:
        return None, session_error or "mask model unavailable"
    try:
        return foreground_probs(session, images), None
    except Exception as e:
        print(f"[3d] masking failed: {type(e).__name__}")
        return None, "masking failed"


def infer(model, device: str, dtype, paths: list[str]) -> dict:
    """VGGT on the photos at `paths` -> numpy outputs, incl. world_points_from_depth and images (S, H, W, 3)."""
    import numpy as np
    import torch
    from vggt.utils.geometry import unproject_depth_map_to_point_map
    from vggt.utils.load_fn import load_and_preprocess_images
    from vggt.utils.pose_enc import pose_encoding_to_extri_intri

    # crop mode: 518 px wide, height rounded to a multiple of 14, centre-cropped to 518 (white padding only when
    # the photos' shapes differ). Masks are computed on these exact pixels, so they line up with the depth maps.
    images = load_and_preprocess_images(paths).to(device)
    if device == "cuda":
        with torch.no_grad(), torch.cuda.amp.autocast(dtype=dtype):
            predictions = model(images)
    else:
        with torch.no_grad():
            predictions = model(images)

    extrinsic, intrinsic = pose_encoding_to_extri_intri(predictions["pose_enc"], images.shape[-2:])
    predictions["extrinsic"] = extrinsic
    predictions["intrinsic"] = intrinsic
    out = {}
    for key, value in predictions.items():
        if isinstance(value, torch.Tensor):
            out[key] = value.float().cpu().numpy().squeeze(0)
    # depth unprojection is usually more accurate than the point-map branch (VGGT README)
    out["world_points_from_depth"] = unproject_depth_map_to_point_map(out["depth"], out["extrinsic"], out["intrinsic"])
    out["images"] = np.transpose(images.float().cpu().numpy(), (0, 2, 3, 1))  # (S, H, W, 3) in [0, 1]
    return out


def point_cloud_scene(out: dict, fg_probs=None, skip_reason=None, denoise: bool = True):
    """Coloured point cloud from VGGT's depth branch (our own export: the repo's visual_util needs gradio)."""
    import numpy as np
    import trimesh

    pts, cols, info = build_cloud(
        out["world_points_from_depth"],
        out["depth_conf"],
        out["images"],
        fg_probs,
        skip_reason,
        denoise,
        extrinsic=out.get("extrinsic"),
        intrinsic=out.get("intrinsic"),
    )
    rgba = np.concatenate([cols, np.full((len(cols), 1), 255, dtype=np.uint8)], axis=1)
    return trimesh.Scene(trimesh.PointCloud(pts, colors=rgba)), info


# Modal requires a payment method for every GPU type, so by default this runs on CPU (covered by the free monthly
# credit, no card). Deploy with TAGIFI_3D_GPU=T4 (or L4) once a payment method is added, for ~10x faster jobs.
GPU = os.environ.get("TAGIFI_3D_GPU") or None
MASK_THREADS = 4 if GPU else 8


@app.cls(
    gpu=GPU,
    cpu=None if GPU else 8.0,
    memory=None if GPU else 16384,
    image=recon_image,
    volumes={"/models": models_volume, "/weights": weights_volume},
    secrets=[secret],
    timeout=900,
    scaledown_window=120,
    max_containers=2,
    # Memory snapshot (deployed apps only): a cold start restores the container as it was right after load(), with
    # VGGT built and its weights in memory, instead of reading them from the weights volume again. Modal takes one
    # snapshot per worker type during the first cold starts, and a redeploy takes new ones.
    enable_memory_snapshot=True,
)
class Reconstructor:
    @modal.enter(snap=True)
    def load(self):
        self._load_model()

    def _load_model(self):
        # Before the snapshot: VGGT from the weights volume into CPU memory. Nothing here may touch CUDA: no GPU is
        # attached while a snapshot is taken, and an early torch.cuda call would leave CUDA with no devices.
        # (A plain method: inside a Modal class, self.<an @modal.enter method>() raises KeyError.)
        from vggt.models.vggt import VGGT

        self.model_id = os.environ.get("VGGT_MODEL") or DEFAULT_MODEL
        token = os.environ.get("HF_TOKEN") or None
        self.model = VGGT.from_pretrained(self.model_id, cache_dir="/weights", token=token).eval()
        weights_volume.commit()  # keep the downloaded weights for the next snapshot or cold start

    @modal.enter(snap=False)
    def setup(self):
        # After every restore (or right after load() when no snapshot is used): the device, torch's threads and
        # onnxruntime's thread pool belong to the machine this container runs on, so none of them is in the snapshot.
        import torch

        # A restore updates the env from the secret but keeps the snapshot's model: reload if VGGT_MODEL changed.
        if (os.environ.get("VGGT_MODEL") or DEFAULT_MODEL) != self.model_id:
            self.model = None  # free the old ~5 GB of weights before loading the new ones
            self._load_model()
        self.device = "cuda" if torch.cuda.is_available() else "cpu"
        if self.device == "cuda":
            self.dtype = torch.bfloat16 if torch.cuda.get_device_capability()[0] >= 8 else torch.float16
            self.model = self.model.to(self.device)  # a host-to-GPU copy, far quicker than reading the weights
        else:
            self.dtype = None  # full float32 on CPU
            torch.set_num_threads(8)
        self.mask_session, self.mask_error = load_mask_session(MASK_THREADS)

    @modal.method()
    def run(self, job_id: str, images_b64: list[str]) -> dict:
        import tempfile

        jobs[job_id] = {**jobs.get(job_id, {}), "status": "running", "startedAt": time.time()}
        with tempfile.TemporaryDirectory() as tmp:
            from PIL import Image

            paths = []
            for i, b64 in enumerate(images_b64):
                p = os.path.join(tmp, f"{i:02d}.img")
                with open(p, "wb") as f:
                    f.write(base64.b64decode(b64, validate=True))
                # a small file can declare a huge picture: read only the header and refuse it before decoding
                with Image.open(p) as im:
                    w, h = im.size
                if w > MAX_IMAGE_SIDE or h > MAX_IMAGE_SIDE:
                    raise ValueError(f"photo {i + 1} is {w}x{h} px; {MAX_IMAGE_SIDE} px per side at most")
                paths.append(p)
            t0 = time.time()
            out = infer(self.model, self.device, self.dtype, paths)

        t1 = time.time()
        fg_probs, reason = masked_or_reason(self.mask_session, self.mask_error, out["images"])
        t2 = time.time()
        scene, info = point_cloud_scene(out, fg_probs, reason)
        t3 = time.time()
        glb = scene.export(file_type="glb")
        digest = hashlib.sha256(glb).hexdigest()
        with open(f"/models/{job_id}.glb", "wb") as f:
            f.write(glb)
        models_volume.commit()
        points = int(sum(len(g.vertices) for g in scene.geometry.values() if hasattr(g, "vertices")))
        print(
            f"[3d] views={len(paths)} foreground={info['foreground']} reason={info.get('foregroundReason')} "
            f"level={info['level']} points={points} infer={t1 - t0:.1f}s masks={t2 - t1:.1f}s cloud={t3 - t2:.1f}s"
        )
        result = {
            "status": "done",
            "sha256": digest,
            "bytes": len(glb),
            "points": points,
            "foreground": info["foreground"],
            "finishedAt": time.time(),
        }
        if info.get("foregroundReason"):
            result["foregroundReason"] = info["foregroundReason"]
        jobs[job_id] = {**jobs.get(job_id, {}), **result}
        return result


@app.function(image=web_image, secrets=[secret], volumes={"/models": models_volume})
@modal.asgi_app()
def api():
    from fastapi import FastAPI, Header, HTTPException
    from fastapi.responses import FileResponse
    from pydantic import BaseModel

    web = FastAPI(title="TagiFi 3D")

    def check(auth: str | None) -> None:
        # trimmed like TagiFi's TAGIFI_3D_SECRET; compared as bytes, so a non-ASCII header is a 401, not a 500
        expected = os.environ.get("TAGIFI_3D_SECRET", "").strip()
        if not expected or not auth or not secrets.compare_digest(auth.encode("utf-8", "replace"), f"Bearer {expected}".encode("utf-8")):
            raise HTTPException(status_code=401, detail="unauthorized")

    class JobIn(BaseModel):
        images: list[str]

    @web.post("/jobs")
    def create(body: JobIn, authorization: str | None = Header(default=None)):
        check(authorization)
        if not (MIN_IMAGES <= len(body.images) <= MAX_IMAGES):
            raise HTTPException(status_code=400, detail=f"send {MIN_IMAGES}..{MAX_IMAGES} images")
        for b64 in body.images:
            if len(b64) > MAX_IMAGE_BYTES * 4 // 3 + 4:
                raise HTTPException(status_code=413, detail="image too large")
            # the whole image, strictly, here: bad data is refused before a worker (and its cold start) is paid for
            try:
                raw = base64.b64decode(b64, validate=True)
            except (binascii.Error, ValueError):
                raise HTTPException(status_code=415, detail="images must be base64 JPEG, PNG or WebP") from None
            if len(raw) > MAX_IMAGE_BYTES:
                raise HTTPException(status_code=413, detail="image too large")
            if not (raw.startswith(b"\xff\xd8\xff") or raw.startswith(b"\x89PNG") or (raw[:4] == b"RIFF" and raw[8:12] == b"WEBP")):
                raise HTTPException(status_code=415, detail="images must be JPEG, PNG or WebP")
        job_id = secrets.token_hex(16)
        jobs[job_id] = {"status": "queued", "createdAt": time.time(), "count": len(body.images)}
        call = Reconstructor().run.spawn(job_id, body.images)
        jobs[job_id] = {**jobs[job_id], "callId": call.object_id}
        return {"jobId": job_id, "status": "queued"}

    @web.get("/jobs/{job_id}")
    def status(job_id: str, authorization: str | None = Header(default=None)):
        check(authorization)
        job = jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="no such job")
        if job.get("status") in ("queued", "running") and job.get("callId"):
            try:
                modal.FunctionCall.from_id(job["callId"]).get(timeout=0)
            except TimeoutError:
                pass
            except Exception as e:  # the reconstruction raised
                job = {**job, "status": "error", "error": str(e)[:300]}
                jobs[job_id] = job
            job = jobs.get(job_id, job)
        # TagiFi's API reads status, sha256, bytes, points and error, and ignores the rest
        return {k: job[k] for k in ("status", "sha256", "bytes", "points", "foreground", "error", "count") if k in job}

    @web.get("/models/{job_id}.glb")
    def model(job_id: str):
        if len(job_id) != 32 or any(c not in "0123456789abcdef" for c in job_id):
            raise HTTPException(status_code=400, detail="bad id")
        path = f"/models/{job_id}.glb"
        if not os.path.exists(path):
            # maybe written by a worker after this container last looked: reload only on a miss (a model already
            # seen here is served without a volume round trip)
            models_volume.reload()
            if not os.path.exists(path):
                raise HTTPException(status_code=404, detail="not ready")
        # no CORS header: only TagiFi's API fetches models from here (browsers get them through TagiFi)
        return FileResponse(path, media_type="model/gltf-binary", headers={"Cache-Control": "public, max-age=86400"})

    return web


# ---- smoke test: `modal run modal/vggt_service.py::smoke --out-dir <folder>` ----
# A separate ephemeral app: it does not deploy or touch the "tagifi-3d" app, its secret, jobs or models. The weights
# volume is mounted read-only and the cached weights are read offline (no token); if none are cached, the public
# facebook/VGGT-1B is downloaded into the container's own disk for this test only.

smoke_app = modal.App("tagifi-3d-smoke")
SMOKE_EXAMPLES = "/opt/vggt/examples"
# name: (example, "evenN" or view indices in send order, positions in that list cropped to a 3:4 portrait)
SMOKE_CASES = {
    "kitchen8": ("kitchen", "even8", ()),  # a lego bulldozer on a table: 8 of its 25 views, spread evenly
    "app4": ("kitchen", (0, 12, 6, 18), ()),  # the app's front / back / sides order, about 90 degrees apart
    "mixed6": ("kitchen", (0, 12, 6, 18, 3, 21), (1, 3)),  # portrait and landscape mixed: VGGT pads with white
}


def _preview_png(clouds: list[tuple[str, "object", "object"]], max_points: int = 40_000) -> bytes:
    """Rows of (title, points glTF axes, colours): front, side and top scatter views, nearest points drawn last."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    views = [("front", 0, 1, 2, 1.0, 1.0), ("side", 2, 1, 0, -1.0, 1.0), ("top", 0, 2, 1, 1.0, -1.0)]
    fig, axes = plt.subplots(len(clouds), 3, figsize=(12, 4 * len(clouds)), dpi=90, squeeze=False)
    for row, (title, pts, cols) in enumerate(clouds):
        rng = np.random.default_rng(1)
        sel = rng.choice(len(pts), min(max_points, len(pts)), replace=False) if len(pts) else np.arange(0)
        p, c = pts[sel], cols[sel] / 255.0
        for col, (name, h, v, d, sh, sv) in enumerate(views):
            ax = axes[row][col]
            order = np.argsort(p[:, d])
            x, y = sh * p[order, h], sv * p[order, v]
            ax.scatter(x, y, c=c[order], s=0.6, linewidths=0)
            if len(x):
                lo_x, hi_x = np.percentile(x, [1, 99])
                lo_y, hi_y = np.percentile(y, [1, 99])
                half = 0.6 * max(hi_x - lo_x, hi_y - lo_y, 1e-6)
                cx, cy = (lo_x + hi_x) / 2, (lo_y + hi_y) / 2
                ax.set_xlim(cx - half, cx + half)
                ax.set_ylim(cy - half, cy + half)
            ax.set_aspect("equal")
            ax.set_xticks([])
            ax.set_yticks([])
            ax.set_title(f"{title} - {name} ({len(pts):,} pts)", fontsize=9)
    fig.tight_layout()
    buf = io.BytesIO()
    fig.savefig(buf, format="png")
    plt.close(fig)
    return buf.getvalue()


def _masks_png(images, probs) -> bytes:
    """Each view with its eroded item mask (outside darkened), to check the masks line up with the pixels."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    keep = mask_core(binary_masks(probs))
    n = len(images)
    cols = 4
    rows = (n + cols - 1) // cols
    fig, axes = plt.subplots(rows, cols, figsize=(3 * cols, 2.6 * rows), dpi=80, squeeze=False)
    for i in range(rows * cols):
        ax = axes[i // cols][i % cols]
        ax.axis("off")
        if i < n:
            shown = images[i] * np.where(keep[i][..., None], 1.0, 0.25)
            ax.imshow(np.clip(shown, 0, 1))
            ax.set_title(f"view {i}: {keep[i].mean() * 100:.0f}% item", fontsize=8)
    fig.tight_layout()
    buf = io.BytesIO()
    fig.savefig(buf, format="png")
    plt.close(fig)
    return buf.getvalue()


def _smoke_paths(case: str, tmp: str) -> list[str]:
    """The photos of a smoke case, in send order; the listed positions cropped to a centred 3:4 portrait."""
    import glob

    import numpy as np
    from PIL import Image

    example, views, portrait = SMOKE_CASES[case]
    all_paths = sorted(glob.glob(os.path.join(SMOKE_EXAMPLES, example, "images", "*")))
    if isinstance(views, str):  # "evenN": N views spread evenly
        n = max(2, min(int(views[4:]), len(all_paths)))
        views = sorted({int(round(x)) for x in np.linspace(0, len(all_paths) - 1, n)})
    paths = [all_paths[i] for i in views if i < len(all_paths)]
    for pos in portrait:
        with Image.open(paths[pos]) as im:
            w, h = im.size
            left = (w - h * 3 // 4) // 2
            out = os.path.join(tmp, f"{case}_{pos:02d}.png")
            im.convert("RGB").crop((left, 0, left + h * 3 // 4, h)).save(out)
        paths[pos] = out
    return paths


def _rembg_parity(imgs, probs) -> dict:
    """rembg's own u2net session on the same pixels (each image's content) must give the same masks, except in a
    view where u2net found nothing (peak below MASK_MIN_PEAK), which the service leaves empty."""
    import numpy as np
    from PIL import Image
    from rembg import new_session  # imports pymatting (numba compiles for ~80 s): smoke runs only, on request

    ref = new_session(MASK_MODEL, providers=["CPUExecutionProvider"])
    diffs, ious = [], []
    for img, prob in zip(imgs, probs):
        top, bottom, left, right = content_box(img)
        pil = Image.fromarray((np.clip(img[top:bottom, left:right], 0.0, 1.0) * 255).round().astype(np.uint8))
        r = np.asarray(ref.predict(pil)[0].convert("L"), dtype=np.float32) / 255.0
        mine = prob[top:bottom, left:right]
        diffs.append(float(np.abs(r - mine).max()))
        a, b = binary_masks(r), binary_masks(mine)
        ious.append(float((a & b).sum() / max(1, (a | b).sum())))
    return {"maxAbsDiff": max(diffs), "minIoU": min(ious)}


def _smoke_case(model, session, session_error, case: str, tmp: str, parity: bool) -> tuple[dict, dict]:
    import numpy as np
    import trimesh

    timings = {}
    paths = _smoke_paths(case, tmp)
    t = time.time()
    out = infer(model, "cpu", None, paths)
    timings["inference"] = time.time() - t
    t = time.time()
    probs, reason = masked_or_reason(session, session_error, out["images"])
    timings["masks"] = time.time() - t

    wp, conf, imgs = out["world_points_from_depth"], out["depth_conf"], out["images"]
    cams = {"extrinsic": out["extrinsic"], "intrinsic": out["intrinsic"]}
    rembg_parity = None
    if parity and probs is not None:
        t = time.time()
        try:
            rembg_parity = _rembg_parity(imgs, probs)
        except Exception as e:
            rembg_parity = {"error": f"{type(e).__name__}: {str(e)[:200]}"}
        timings["rembgParity"] = time.time() - t
    t = time.time()
    before = build_cloud(wp, conf, imgs, None, "smoke: today's export", denoise=False)
    timings["cloudBefore"] = time.time() - t
    t = time.time()
    after = build_cloud(wp, conf, imgs, probs, reason, denoise=True, **cams)  # what a job now exports
    timings["cloudAfter"] = time.time() - t
    unmasked = build_cloud(wp, conf, imgs, None, "smoke: unmasked + denoise", denoise=True, **cams)
    # the fallback: masks that cover nothing must give the unmasked cloud, not an error
    fallback = build_cloud(wp, conf, imgs, np.zeros(conf.shape, np.float32), None, denoise=False, **cams)[2]

    t = time.time()
    rows = [(f"{case} before (today)", before[0], before[1]), (f"{case} after", after[0], after[1])]
    files = {f"{case}_preview.png": _preview_png(rows)}
    if probs is not None:
        files[f"{case}_masks.png"] = _masks_png(imgs, probs)
    for name, (p, c, _) in ((f"{case}_before.glb", before), (f"{case}_after.glb", after)):
        rgba = np.concatenate([c, np.full((len(c), 1), 255, dtype=np.uint8)], axis=1)
        files[name] = trimesh.Scene(trimesh.PointCloud(p, colors=rgba)).export(file_type="glb")
    timings["previews"] = time.time() - t
    summary = {
        "views": [os.path.basename(p) for p in paths],
        "imageShape": list(imgs.shape),
        "rembgParity": rembg_parity,
        "before": {k: v for k, v in before[2].items() if k != "rotation"},
        "after": after[2],
        "unmaskedDenoised": {
            k: unmasked[2][k] for k in ("points", "outliersRemoved", "clusterPointsRemoved", "level", "levelTiltDeg", "extent")
        },
        "fallbackCheck": {k: fallback.get(k) for k in ("foreground", "foregroundReason", "points")},
        "glbBytes": {k: len(v) for k, v in files.items() if k.endswith(".glb")},
        "timings": {k: round(v, 2) for k, v in timings.items()},
    }
    return summary, files


@smoke_app.function(image=recon_image, cpu=8.0, memory=16384, timeout=2400, volumes={"/weights": weights_volume.read_only()})
def smoke_reconstruct(cases: str = "kitchen8", parity: bool = False) -> dict:
    import tempfile

    import torch
    from vggt.models.vggt import VGGT

    timings = {}
    t = time.time()
    torch.set_num_threads(8)
    model, model_id, tried = None, None, []
    for candidate in dict.fromkeys([os.environ.get("VGGT_MODEL") or DEFAULT_MODEL, "facebook/VGGT-1B"]):
        try:  # offline from the read-only cache: no token, no writes
            model = VGGT.from_pretrained(candidate, cache_dir="/weights", local_files_only=True)
            model_id = candidate
            break
        except Exception as e:
            tried.append(f"{candidate}: {type(e).__name__}")
    if model is None:  # public weights into this container only
        model_id = "facebook/VGGT-1B"
        model = VGGT.from_pretrained(model_id, cache_dir="/tmp/hf")
        tried.append(f"{model_id}: downloaded")
    model = model.to("cpu").eval()
    timings["modelLoad"] = time.time() - t
    t = time.time()
    session, session_error = load_mask_session(8)
    timings["maskModelLoad"] = time.time() - t

    results, files = {}, {}
    with tempfile.TemporaryDirectory() as tmp:
        for case in [c for c in cases.split(",") if c]:
            if case not in SMOKE_CASES:
                results[case] = {"error": f"unknown case (one of {', '.join(SMOKE_CASES)})"}
                continue
            results[case], case_files = _smoke_case(model, session, session_error, case, tmp, parity)
            files.update(case_files)
    summary = {
        "model": model_id,
        "modelTried": tried,
        "maskModel": MASK_MODEL if session is not None else None,
        "maskModelError": session_error,
        "timings": {k: round(v, 2) for k, v in timings.items()},
        "cases": results,
    }
    return {"summary": summary, "files": files}


@smoke_app.local_entrypoint()
def smoke(out_dir: str = "", cases: str = "kitchen8", parity: bool = False):
    import json
    import tempfile

    res = smoke_reconstruct.remote(cases, parity)
    folder = out_dir or tempfile.mkdtemp(prefix="tagifi-3d-smoke-")
    os.makedirs(folder, exist_ok=True)
    for name, data in res["files"].items():
        with open(os.path.join(folder, name), "wb") as f:
            f.write(data)
    with open(os.path.join(folder, "summary.json"), "w") as f:
        json.dump(res["summary"], f, indent=2)
    print(json.dumps(res["summary"], indent=2))
    print(f"wrote {', '.join(sorted(res['files']))} and summary.json to {folder}")
