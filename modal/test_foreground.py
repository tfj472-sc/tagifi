"""
Local tests of the 3D service's pure helpers (mask -> kept points, outlier and cluster removal, the fallback), on
synthetic data, without torch, rembg or Modal:

    python3 -I -B modal/test_foreground.py

Needs numpy and scipy. `modal` is replaced by a stub, so the service file is only imported, never run.
"""

import importlib.util
import math
import os
import sys
import unittest
from unittest import mock

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))


def load_service():
    sys.modules.setdefault("modal", mock.MagicMock())
    spec = importlib.util.spec_from_file_location("vggt_service_under_test", os.path.join(HERE, "vggt_service.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


svc = load_service()


def disk_masks(s, h, w, radius):
    yy, xx = np.mgrid[0:h, 0:w]
    disk = (yy - h / 2) ** 2 + (xx - w / 2) ** 2 <= radius**2
    return np.repeat(disk[None], s, axis=0)


def synthetic_scene(s=6, h=96, w=96, radius=30, noise=0, seed=0):
    """
    Each view sees an item (points on a sphere of radius 0.3 around (0, 0, 3)) inside a centred disk and a wall
    (a wide plane at z = 6) around it. `noise` item pixels get points flung far away (floating noise).
    Returns world points (S, H, W, 3), conf (S, H, W), images (S, H, W, 3), the item disk (S, H, W) bool.
    """
    rng = np.random.default_rng(seed)
    item = disk_masks(s, h, w, radius)
    pts = np.empty((s, h, w, 3))
    n_item = int(item.sum())
    d = rng.normal(size=(n_item, 3))
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    pts[item] = np.array([0.0, 0.0, 3.0]) + 0.3 * d
    n_bg = int((~item).sum())
    pts[~item] = np.stack([rng.uniform(-3, 3, n_bg), rng.uniform(-3, 3, n_bg), np.full(n_bg, 6.0)], axis=1)
    if noise:
        flat = np.flatnonzero(item.reshape(-1))
        far = rng.choice(flat, noise, replace=False)
        p = pts.reshape(-1, 3)
        p[far] = rng.uniform(-2.5, 2.5, size=(noise, 3)) + np.array([0.0, 0.0, 4.0])
    conf = rng.uniform(1.0, 10.0, size=(s, h, w))
    images = np.zeros((s, h, w, 3))
    images[item] = [0.9, 0.2, 0.1]  # red item
    images[~item] = [0.1, 0.5, 0.9]  # blue wall
    return pts, conf, images, item


def legacy_selection(world_points, conf, images):
    """TagiFi's export before masking (the old point_cloud_scene's selection, before centring)."""
    pts = world_points.reshape(-1, 3)
    c = conf.reshape(-1)
    cols = (np.clip(images.reshape(-1, 3), 0.0, 1.0) * 255).astype(np.uint8)
    keep = np.isfinite(pts).all(axis=1) & (c > 1e-5)
    if keep.any():
        keep &= c >= np.percentile(c[keep], svc.CONF_PERCENTILE)
    pts, cols = pts[keep], cols[keep]
    if len(pts) > svc.MAX_POINTS:
        idx = np.random.default_rng(0).choice(len(pts), svc.MAX_POINTS, replace=False)
        pts, cols = pts[idx], cols[idx]
    return pts, cols


def to_vggt_frame(pts, info):
    return (pts.astype(np.float64) * np.array(svc.GLTF_FLIP) + np.array(info["center"])) @ np.array(info["rotation"])


ITEM, MUG, TABLE = (230, 40, 30), (40, 200, 60), (30, 60, 220)  # colours of the multi-view scene's surfaces


def look_at(centre, target, up=(0.0, 1.0, 0.0)):
    """OpenCV camera (x right, y down, z forward) at `centre` looking at `target`, in a y-up world: (R, t)."""
    c, f = np.asarray(centre, float), np.asarray(target, float) - np.asarray(centre, float)
    f /= np.linalg.norm(f)
    down = -np.asarray(up, float) + (np.asarray(up, float) @ f) * f
    down /= np.linalg.norm(down)
    r = np.stack([np.cross(down, f), down, f])
    return r, -r @ c


def multiview_scene(s=8, h=120, w=160, mug=True, table=True, height=0.6, noise=0.0, seed=0):
    """
    Ray-cast views of a ball (the item, radius 0.15, resting on a table at y = 0) and a box (a mug beside it) from
    cameras on a ring, pitched down at the item, like VGGT's outputs: world points in the FIRST camera's frame,
    conf, images, extrinsic / intrinsic in that frame, per-pixel labels (0 none, 1 table, 2 item, 3 mug), and the
    true "up" in that frame.
    """
    rng = np.random.default_rng(seed)
    k = np.array([[150.0, 0, (w - 1) / 2], [0, 150.0, (h - 1) / 2], [0, 0, 1]])
    ball_c, ball_r = np.array([0.0, 0.15, 0.0]), 0.15
    box_lo, box_hi = np.array([0.36, 0.0, 0.02]), np.array([0.48, 0.16, 0.14])
    cams = []
    for i in range(s):
        a = 2 * math.pi * i / s + 0.3
        cams.append(look_at([1.0 * math.cos(a), height, 1.0 * math.sin(a)], [0.0, 0.12, 0.0]))
    vv, uu = np.mgrid[0:h, 0:w]
    pix = np.stack([uu.ravel(), vv.ravel(), np.ones(h * w)], axis=1) @ np.linalg.inv(k).T
    pts = np.full((s, h * w, 3), np.nan)
    labels = np.zeros((s, h * w), int)
    for i, (r, t) in enumerate(cams):
        o, d = -r.T @ t, pix @ r  # rays in the world: R^T K^-1 [u, v, 1]
        d /= np.linalg.norm(d, axis=1, keepdims=True)
        best = np.full(h * w, np.inf)
        oc = o - ball_c  # ball
        b = d @ oc
        disc = b * b - (oc @ oc - ball_r**2)
        hit = np.where(disc >= 0, -b - np.sqrt(np.maximum(disc, 0)), np.inf)
        hit[hit <= 0] = np.inf
        upd = hit < best
        best[upd], labels[i, upd] = hit[upd], 2
        if mug:  # box (slab method)
            with np.errstate(divide="ignore", invalid="ignore"):
                t1, t2 = (box_lo - o) / d, (box_hi - o) / d
            near, far = np.nanmax(np.minimum(t1, t2), axis=1), np.nanmin(np.maximum(t1, t2), axis=1)
            hit = np.where((near <= far) & (near > 0), near, np.inf)
            upd = hit < best
            best[upd], labels[i, upd] = hit[upd], 3
        if table:  # y = 0, 3 x 3
            with np.errstate(divide="ignore", invalid="ignore"):
                hit = np.where(d[:, 1] < 0, -o[1] / d[:, 1], np.inf)
            p = o + np.where(np.isfinite(hit), hit, 0)[:, None] * d
            hit[(np.abs(p[:, 0]) > 1.5) | (np.abs(p[:, 2]) > 1.5)] = np.inf
            upd = hit < best
            best[upd], labels[i, upd] = hit[upd], 1
        ok = np.isfinite(best)
        pts[i, ok] = o + (best[ok] * (1 + noise * rng.standard_normal(int(ok.sum()))))[:, None] * d[ok]
    r0, t0 = cams[0]
    world = pts @ r0.T + t0  # VGGT's world is the first camera's frame
    extr = np.stack([np.concatenate([r @ r0.T, (t - r @ r0.T @ t0)[:, None]], axis=1) for r, t in cams])
    intr = np.repeat(k[None], s, axis=0)
    labels = labels.reshape(s, h, w)
    conf = np.where(labels > 0, rng.uniform(2.0, 10.0, size=(s, h, w)), 0.0)
    images = np.zeros((s, h, w, 3))
    for lab, col in ((1, TABLE), (2, ITEM), (3, MUG)):
        images[labels == lab] = np.array(col) / 255.0
    return world.reshape(s, h, w, 3), conf, images, extr, intr, labels, r0 @ np.array([0.0, 1.0, 0.0])


def count_colour(cols, colour):
    return int((np.abs(cols.astype(int) - np.array(colour)) <= 1).all(axis=1).sum())


class ErodeMasks(unittest.TestCase):
    def test_square_shrinks_by_radius(self):
        m = np.zeros((1, 20, 20), bool)
        m[0, 5:15, 5:15] = True
        e = svc.erode_masks(m, 2)
        expect = np.zeros_like(m)
        expect[0, 7:13, 7:13] = True
        np.testing.assert_array_equal(e, expect)

    def test_image_border_counts_as_background(self):
        m = np.ones((2, 10, 12), bool)
        e = svc.erode_masks(m, 1)
        self.assertEqual(int(e[0].sum()), 8 * 10)
        self.assertFalse(e[:, 0].any() or e[:, -1].any() or e[:, :, 0].any() or e[:, :, -1].any())

    def test_radius_zero_is_a_copy_and_views_are_independent(self):
        m = np.zeros((2, 8, 8), bool)
        m[1, 2:6, 2:6] = True
        np.testing.assert_array_equal(svc.erode_masks(m, 0), m)
        e = svc.erode_masks(m, 1)
        self.assertFalse(e[0].any())
        self.assertEqual(int(e[1].sum()), 4)

    def test_threshold(self):
        np.testing.assert_array_equal(svc.binary_masks(np.array([[[0.2, 0.5, 0.9]]])), [[[False, True, True]]])

    def test_dilation_grows_by_radius_and_not_from_the_border(self):
        m = np.zeros((1, 20, 20), bool)
        m[0, 8:12, 8:12] = True
        expect = np.zeros_like(m)
        expect[0, 6:14, 6:14] = True
        np.testing.assert_array_equal(svc.dilate_masks(m, 2), expect)
        self.assertFalse(svc.dilate_masks(np.zeros((1, 9, 9), bool), 3).any(), "the image border is not item")

    def test_mask_core_keeps_thin_parts(self):
        # a 120 x 100 px body and straps of 3..10 px at 518 px: the body loses 3 px a side, a strap narrower than
        # 7 px only 1 px a side (plain 3 px erosion wipes it out)
        for width in (3, 4, 5, 6, 7, 10):
            m = np.zeros((1, 350, 518), bool)
            m[0, 150:250, 300:420] = True
            m[0, 100:300, 200 : 200 + width] = True
            core = svc.mask_core(m)
            np.testing.assert_array_equal(core[0, :, 280:440], svc.erode_masks(m, 3)[0, :, 280:440])
            strap = int(core[0, 120:280, 190:215].sum(axis=1).max())
            self.assertEqual(strap, width - 2 if width < 7 else width - 6, f"{width} px strap")


class MaskDecision(unittest.TestCase):
    def test_mostly_plausible_views_are_used(self):
        ok, usable, reason = svc.mask_decision([0.2, 0.3, 0.0, 0.25])
        self.assertTrue(ok)
        self.assertIsNone(reason)
        np.testing.assert_array_equal(usable, [True, True, False, True])

    def test_almost_empty_masks_skip(self):
        ok, _, reason = svc.mask_decision([0.001, 0.0, 0.3, 0.0, 0.002, 0.0])
        self.assertFalse(ok)
        self.assertIn("almost empty in 5 of 6", reason)

    def test_almost_full_masks_skip(self):
        ok, _, reason = svc.mask_decision([0.99, 0.97, 0.95, 0.4])
        self.assertFalse(ok)
        self.assertIn("almost full in 3 of 4", reason)

    def test_two_views_at_least(self):
        self.assertFalse(svc.mask_decision([0.3, 0.0])[0])
        self.assertTrue(svc.mask_decision([0.3, 0.2])[0])


class Denoise(unittest.TestCase):
    def test_statistical_outliers_drop_scattered_points(self):
        rng = np.random.default_rng(1)
        d = rng.normal(size=(5000, 3))
        surface = d / np.linalg.norm(d, axis=1, keepdims=True)
        scattered = rng.uniform(-5, 5, size=(60, 3))
        scattered = scattered[np.linalg.norm(scattered, axis=1) > 2]
        keep = svc.statistical_outliers(np.concatenate([surface, scattered]))
        self.assertGreater(keep[:5000].mean(), 0.97)
        self.assertLess(keep[5000:].mean(), 0.1)

    def test_cluster_keep_drops_small_far_clusters_only(self):
        rng = np.random.default_rng(2)
        main = rng.normal(scale=0.1, size=(6000, 3))
        big_other = rng.normal(scale=0.08, size=(1500, 3)) + [-1.0, 0.0, 0.0]  # 18 %: a real part, kept
        near = rng.normal(scale=0.004, size=(40, 3)) + [0.0, 0.36, 0.0]  # small, a voxel or two off the body: kept
        far = rng.normal(scale=0.01, size=(40, 3)) + [0.0, 1.6, 0.0]  # small and far: dropped
        far2 = rng.normal(scale=0.01, size=(25, 3)) + [40.0, -30.0, 9.0]  # a far stray beyond the grid: dropped
        pts = np.concatenate([main, big_other, near, far, far2])
        keep = svc.cluster_keep(pts)
        self.assertGreater(keep[:7500].mean(), 0.99)  # only a few sparse tail points of the blobs go
        self.assertGreater(keep[6000:7500].mean(), 0.99)
        self.assertTrue(keep[7500:7540].all(), "near cluster kept")
        self.assertFalse(keep[7540:].any(), "far clusters dropped")

    def test_cluster_keep_trivial_inputs(self):
        self.assertTrue(svc.cluster_keep(np.zeros((5, 3))).all())
        self.assertTrue(svc.cluster_keep(np.zeros((50, 3))).all())  # zero extent

    def test_capped(self):
        keep = np.array([True] * 7 + [False] * 3)
        np.testing.assert_array_equal(svc.capped(keep, 0.5)[0], keep)
        k, applied = svc.capped(keep, 0.2)
        self.assertFalse(applied)
        self.assertTrue(k.all())

    def test_robust_center_ignores_a_far_stray(self):
        rng = np.random.default_rng(3)
        pts = np.concatenate([rng.uniform(0, 2, size=(1000, 3)), [[500.0, -500.0, 500.0]]])
        np.testing.assert_allclose(svc.robust_center(pts), [1, 1, 1], atol=0.1)


class BuildCloud(unittest.TestCase):
    def test_masked_keeps_only_the_item_and_drops_floating_noise(self):
        pts, conf, images, item = synthetic_scene(noise=150)
        probs = np.where(item, 0.95, 0.03).astype(np.float32)
        out, cols, info = svc.build_cloud(pts, conf, images, probs)
        self.assertEqual(info["foreground"], "masked")
        self.assertNotIn("foregroundReason", info)
        self.assertEqual(info["usableViews"], 6)
        back = to_vggt_frame(out, info)
        r = np.linalg.norm(back - [0.0, 0.0, 3.0], axis=1)
        self.assertGreater(info["points"], svc.MIN_FG_POINTS)
        self.assertTrue((cols == [229, 51, 25]).all(), "only item colours (no wall)")
        self.assertLessEqual(float(np.quantile(r, 0.999)), 0.31)
        self.assertGreater(info["outliersRemoved"] + info["clusterPointsRemoved"], 0)
        self.assertLess(float(r.max()), 1.0, "floating points far from the item are gone")
        # centred on the item, in glTF axes
        np.testing.assert_allclose(np.median(out, axis=0), [0, 0, 0], atol=0.02)
        self.assertTrue(all(e < 0.7 for e in info["extent"]))

    def test_mask_alignment_is_per_pixel(self):
        # the mask of view 0 is shifted: its pixels' points must follow the mask, not the item
        pts, conf, images, item = synthetic_scene(s=4)
        probs = item.astype(np.float32)
        probs[0] = np.roll(item[0], 40, axis=1)  # view 0's mask now lies mostly on the wall
        _, cols, info = svc.build_cloud(pts, conf, images, probs, denoise=False)
        self.assertEqual(info["foreground"], "masked")
        self.assertTrue((cols == [25, 127, 229]).all(axis=1).any(), "wall pixels under the shifted mask are kept")

    def test_empty_masks_fall_back_to_the_unmasked_cloud(self):
        pts, conf, images, _ = synthetic_scene()
        out, cols, info = svc.build_cloud(pts, conf, images, np.zeros(conf.shape, np.float32), denoise=False)
        self.assertEqual(info["foreground"], "skipped")
        self.assertIn("almost empty", info["foregroundReason"])
        old_pts, old_cols = legacy_selection(pts, conf, images)
        np.testing.assert_allclose(to_vggt_frame(out, info), old_pts, atol=1e-5)
        np.testing.assert_array_equal(cols, old_cols)

    def test_full_masks_fall_back(self):
        pts, conf, images, _ = synthetic_scene()
        _, _, info = svc.build_cloud(pts, conf, images, np.ones(conf.shape, np.float32))
        self.assertEqual(info["foreground"], "skipped")
        self.assertIn("almost full", info["foregroundReason"])

    def test_too_few_item_points_fall_back(self):
        pts, conf, images, _ = synthetic_scene(s=2, h=64, w=64)
        probs = disk_masks(2, 64, 64, 9).astype(np.float32)  # ~2 % of each view: plausible, but too few points
        _, cols, info = svc.build_cloud(pts, conf, images, probs)
        self.assertEqual(info["foreground"], "skipped")
        self.assertIn("too few item points", info["foregroundReason"])
        self.assertTrue((cols == [25, 127, 229]).all(axis=1).any(), "the wall is back")

    def test_mask_shape_mismatch_and_no_masks(self):
        pts, conf, images, _ = synthetic_scene(s=3)
        info = svc.build_cloud(pts, conf, images, np.ones((3, 10, 10), np.float32))[2]
        self.assertEqual((info["foreground"], info["foregroundReason"]), ("skipped", "mask shape mismatch"))
        info = svc.build_cloud(pts, conf, images, None, "mask model unavailable")[2]
        self.assertEqual((info["foreground"], info["foregroundReason"]), ("skipped", "mask model unavailable"))

    def test_without_masks_and_denoise_matches_the_old_export(self):
        pts, conf, images, _ = synthetic_scene(s=3, h=40, w=40, radius=12)
        pts.reshape(-1, 3)[:7] = np.nan  # non-finite points are dropped, as before
        conf.reshape(-1)[7:20] = 0.0
        out, cols, info = svc.build_cloud(pts, conf, images, None, denoise=False)
        old_pts, old_cols = legacy_selection(pts, conf, images)
        self.assertEqual(len(out), len(old_pts))
        np.testing.assert_allclose(to_vggt_frame(out, info), old_pts, atol=1e-5)
        np.testing.assert_array_equal(cols, old_cols)

    def test_subsample_caps_points(self):
        pts, conf, images, item = synthetic_scene(s=8, h=260, w=260, radius=125)
        out, _, info = svc.build_cloud(pts, conf, images, item.astype(np.float32), denoise=False)
        self.assertEqual(info["foreground"], "masked")
        self.assertGreater(info["afterConfidence"], svc.MAX_POINTS)
        self.assertEqual(len(out), svc.MAX_POINTS)

    def test_no_points_is_an_error(self):
        pts, conf, images, _ = synthetic_scene(s=2, h=16, w=16, radius=4)
        with self.assertRaises(ValueError):
            svc.build_cloud(pts, np.zeros_like(conf), images, None)


class SilhouetteVote(unittest.TestCase):
    """Real camera geometry: the ball is the item; masks that wrongly take the mug or the table in some views."""

    @classmethod
    def setUpClass(cls):
        cls.scene = multiview_scene()

    def build(self, probs, **kw):
        world, conf, images, extr, intr, _, _ = self.scene
        return svc.build_cloud(world, conf, images, probs.astype(np.float32), extrinsic=extr, intrinsic=intr, **kw)

    def test_projection_matches_the_pixels(self):
        world, _, _, extr, intr, labels, _ = self.scene
        i, j = np.nonzero(labels[3] > 0)
        u, v, z = svc.project(world[3, i, j], extr[3], intr[3])
        np.testing.assert_allclose(u, j, atol=1e-6)
        np.testing.assert_allclose(v, i, atol=1e-6)
        self.assertTrue((z > 0).all())

    def test_correct_masks_keep_the_item_only(self):
        labels = self.scene[5]
        out, cols, info = self.build(labels == 2)
        self.assertEqual(info["foreground"], "masked")
        self.assertEqual(count_colour(cols, ITEM), len(cols))
        self.assertLess(info["silhouetteRemoved"], 0.01 * info["foregroundCandidates"])

    def test_a_mug_masked_in_one_or_two_views_is_dropped(self):
        labels = self.scene[5]
        for wrong in ([0], [0, 7]):  # the views where the mug is largest (elsewhere it is small and far: dropped)
            probs = labels == 2
            probs[wrong] |= labels[wrong] == 3
            without = svc.build_cloud(*self.scene[:3], probs.astype(np.float32))[1]  # no cameras, no vote
            _, cols, info = self.build(probs)
            self.assertEqual(info["foreground"], "masked")
            self.assertGreater(count_colour(without, MUG), 500, "the mug is in the cloud without the vote")
            self.assertLessEqual(count_colour(cols, MUG), 0.02 * count_colour(without, MUG), f"mug masked in {wrong}")
            self.assertGreater(count_colour(cols, ITEM), 0.97 * len(cols))

    def test_a_mask_leaking_onto_the_table_in_one_view_is_mostly_dropped(self):
        labels = self.scene[5]
        probs = labels == 2
        probs[0] = svc.dilate_masks((labels[0] == 2)[None], 10)[0]
        without = svc.build_cloud(*self.scene[:3], probs.astype(np.float32), denoise=False)[1]
        _, cols, info = self.build(probs, denoise=False)
        self.assertEqual(info["foreground"], "masked")
        self.assertGreater(count_colour(without, TABLE), 300)
        self.assertLess(count_colour(cols, TABLE), 0.25 * count_colour(without, TABLE))

    def test_masks_that_disagree_fall_back_to_the_unmasked_cloud(self):
        # each view "masks" a different patch of table (a room with no single item): plausible coverage, no agreement
        labels = self.scene[5]
        probs = np.zeros(labels.shape, bool)
        for i in range(len(probs)):
            probs[i, 70 + (i % 3) * 10 : 110, 10 + i * 15 : 40 + i * 15] = True
        _, cols, info = self.build(probs)
        self.assertEqual(info["foreground"], "skipped")
        self.assertIn("masks disagree between views", info["foregroundReason"])
        self.assertGreater(count_colour(cols, TABLE), 1000, "the unmasked cloud")

    def test_vote_needs_a_majority_of_the_views_that_see_a_point(self):
        m = np.zeros((3, 10, 10), bool)
        m[1, 4:6, 4:6] = True
        m[2, 4:6, 4:6] = True
        k = np.array([[10.0, 0, 5], [0, 10.0, 5], [0, 0, 1]])
        extr = np.repeat(np.concatenate([np.eye(3), np.zeros((3, 1))], axis=1)[None], 3, axis=0)
        intr = np.repeat(k[None], 3, axis=0)
        pts = np.array([[0.0, 0.0, 1.0], [0.3, 0.3, 1.0], [0.0, 0.0, -1.0]])  # on both masks / off both / behind
        keep, seen = svc.silhouette_vote(pts, np.zeros(3, int), m, extr, intr, dilate=0)
        np.testing.assert_array_equal(keep, [True, False, False])
        np.testing.assert_array_equal(seen, [2, 2, 0])
        m[2] = False  # one of two views says no: half is enough
        self.assertTrue(svc.silhouette_vote(pts[:1], np.zeros(1, int), m, extr, intr, dilate=0)[0][0])
        voters = np.array([True, False, True])  # an unusable view does not vote
        keep, seen = svc.silhouette_vote(pts[:1], np.zeros(1, int), m, extr, intr, voters=voters, dilate=0)
        self.assertEqual((bool(keep[0]), int(seen[0])), (False, 1))


class Levelling(unittest.TestCase):
    def test_the_item_stands_on_the_table(self):
        world, conf, images, extr, intr, labels, up = multiview_scene(noise=0.002)
        out, _, info = svc.build_cloud(world, conf, images, (labels == 2).astype(np.float32), extrinsic=extr, intrinsic=intr)
        self.assertEqual((info["foreground"], info["level"]), ("masked", "table"))
        rot = np.array(info["rotation"])
        np.testing.assert_allclose(rot @ rot.T, np.eye(3), atol=1e-9)
        tilt = math.degrees(math.acos(float(np.clip(rot @ up @ np.array(svc.OPENCV_UP), -1, 1))))
        self.assertLess(tilt, 1.0, "the table's normal is the model's up")
        expected = math.degrees(math.acos(float(up @ np.array(svc.OPENCV_UP))))
        self.assertGreater(expected, 15.0, "the first photo looks down at the item")
        self.assertAlmostEqual(info["levelTiltDeg"], expected, delta=1.0)
        from scipy.spatial import cKDTree

        back = to_vggt_frame(out, info)  # the stored centre and rotation invert the export exactly
        self.assertLess(float(cKDTree(world[labels == 2]).query(back)[0].max()), 1e-5)
        # the table, put through the same transform, is flat in glTF axes (y = constant) and below the item
        table = ((world[labels == 1] @ rot.T) - np.array(info["center"])) * np.array(svc.GLTF_FLIP)
        self.assertLess(float(table[:, 1].std()), 0.01 * float(table[:, [0, 2]].std()))
        self.assertLess(float(table[:, 1].mean()), float(out[:, 1].min()))

    def test_without_a_table_the_cameras_mean_up_is_used(self):
        world, conf, images, extr, intr, labels, up = multiview_scene(table=False)
        _, _, info = svc.build_cloud(world, conf, images, (labels == 2).astype(np.float32), extrinsic=extr, intrinsic=intr)
        self.assertEqual(info["level"], "cameras")
        rot = np.array(info["rotation"])
        self.assertLess(math.degrees(math.acos(float(np.clip(rot @ up @ np.array(svc.OPENCV_UP), -1, 1)))), 2.0)

    def test_a_wall_is_not_taken_for_the_table(self):
        rng = np.random.default_rng(7)
        floor = np.stack([rng.uniform(-1, 1, 3000), np.zeros(3000), rng.uniform(-1, 1, 3000)], axis=1)
        wall = np.stack([rng.uniform(-1, 1, 9000), rng.uniform(-2, 0, 9000), np.full(9000, 1.0)], axis=1)  # bigger
        res = svc.support_plane(np.concatenate([floor, wall]), np.array([0.0, -1.0, 0.0]), rng)
        self.assertIsNotNone(res)
        normal, _, share = res
        np.testing.assert_allclose(normal, [0.0, -1.0, 0.0], atol=2e-3)
        self.assertAlmostEqual(share, 0.25, delta=0.01)

    def test_rotation_between(self):
        for a in ([0.0, -1.0, 0.0], [0.0, 1.0, 0.0], [0.3, -0.9, 0.2], [1.0, 0.0, 0.0]):
            r = svc.rotation_between(a, svc.OPENCV_UP)
            np.testing.assert_allclose(r @ (np.array(a) / np.linalg.norm(a)), svc.OPENCV_UP, atol=1e-9)
            np.testing.assert_allclose(np.linalg.det(r), 1.0, atol=1e-9)

    def test_a_levelling_error_never_fails_the_scan(self):
        world, conf, images, extr, intr, labels, _ = multiview_scene()
        broken = mock.patch.object(svc, "support_plane", side_effect=np.linalg.LinAlgError("svd"))
        with broken, mock.patch("builtins.print"):
            _, _, info = svc.build_cloud(world, conf, images, (labels == 2).astype(np.float32), extrinsic=extr, intrinsic=intr)
        self.assertEqual((info["foreground"], info["level"], info["rotation"]), ("masked", "none", np.eye(3).tolist()))

    def test_no_cameras_no_levelling(self):
        pts, conf, images, item = synthetic_scene()
        info = svc.build_cloud(pts, conf, images, item.astype(np.float32))[2]
        self.assertEqual((info["level"], info["rotation"]), ("none", np.eye(3).tolist()))
        self.assertNotIn("silhouetteRemoved", info)


class FakeSession:
    """Stands in for onnxruntime.InferenceSession: u2net's output is a bright centred square."""

    def __init__(self, fail=False):
        self.fail = fail
        self.inputs = []

    def get_inputs(self):
        return [mock.Mock(name="input")]

    def run(self, _outputs, feed):
        if self.fail:
            raise RuntimeError("onnx broke")
        (x,) = feed.values()
        self.inputs.append(x)
        pred = np.full((1, 1, 320, 320), -3.0, dtype=np.float32)
        pred[:, :, 100:220, 100:220] = 4.0
        return [pred, pred]


class U2net(unittest.TestCase):
    def test_input_matches_rembg_normalisation(self):
        x = svc.u2net_input(np.full((350, 518, 3), 200, np.uint8))
        self.assertEqual((x.shape, x.dtype), ((1, 3, 320, 320), np.float32))
        # divided by the image's own maximum (rembg), then ImageNet mean / std per channel
        np.testing.assert_allclose(x[0, :, 0, 0], (1.0 - np.array(svc.U2NET_MEAN)) / np.array(svc.U2NET_STD), rtol=1e-6)

    def test_output_is_min_max_scaled_and_resized_back(self):
        pred = np.zeros((1, 1, 320, 320), np.float32)
        pred[:, :, 100:220, 100:220] = 7.0
        m = svc.u2net_output(pred, (518, 350))
        self.assertEqual((m.shape, m.dtype), ((350, 518), np.float32))
        self.assertAlmostEqual(float(m.min()), 0.0, places=6)
        self.assertGreater(float(m[175, 259]), 0.99)
        self.assertLess(float(m[5, 5]), 0.01)
        self.assertFalse(svc.u2net_output(np.ones((1, 1, 320, 320)), (64, 48)).any(), "flat output: no item")

    def test_output_is_empty_when_u2net_found_nothing(self):
        # u2net's probability peaks at 0.04 (a plain wall): rembg's stretch would make that blob a confident mask
        pred = np.full((1, 1, 320, 320), 0.002, np.float32)
        pred[:, :, 150:200, 150:200] = 0.04
        stretched = (pred[0, 0] - pred.min()) / (pred.max() - pred.min())
        self.assertGreater(float((stretched >= svc.MASK_THRESHOLD).mean()), 0.02, "what min-max alone would give")
        m = svc.u2net_output(pred, (518, 350))
        self.assertEqual(m.shape, (350, 518))
        self.assertFalse(m.any())
        ok, _, reason = svc.mask_decision(svc.mask_coverage(svc.binary_masks(np.repeat(m[None], 6, axis=0))))
        self.assertFalse(ok)
        self.assertIn("almost empty in 6 of 6", reason)
        pred[:, :, 150:200, 150:200] = 0.97  # a confident item: rembg's mask, unchanged
        np.testing.assert_allclose(svc.u2net_output(pred, (518, 350)).max(), 1.0)

    def test_padding_is_cut_off_before_masking(self):
        # VGGT pads a landscape photo with white rows when sent with a portrait one: u2net must see the content only
        images = np.random.default_rng(5).uniform(0.0, 0.95, size=(2, 120, 160, 3))
        images[1, :20] = 1.0
        images[1, -21:] = 1.0
        self.assertEqual(svc.content_box(images[0]), (0, 120, 0, 160))
        self.assertEqual(svc.content_box(images[1]), (20, 99, 0, 160))
        self.assertEqual(svc.content_box(np.ones((10, 12, 3))), (0, 10, 0, 12), "an all-white image is not cut")
        seen = []

        class Masker:
            def predict(self, rgb):
                seen.append(rgb.shape)
                return np.ones(rgb.shape[:2], np.float32)

        probs = svc.foreground_probs(Masker(), images)
        self.assertEqual(seen, [(120, 160, 3), (79, 160, 3)])
        self.assertTrue(probs[0].all())
        self.assertFalse(probs[1, :20].any() or probs[1, -21:].any(), "padding is background")
        self.assertTrue(probs[1, 20:99].all())

    def test_masker_and_foreground_probs(self):
        fake = FakeSession()
        images = np.random.default_rng(4).uniform(size=(3, 350, 518, 3))
        probs = svc.foreground_probs(svc.U2netMasker(fake), images)
        self.assertEqual(probs.shape, (3, 350, 518))
        self.assertEqual(len(fake.inputs), 3)
        cover = svc.mask_coverage(svc.binary_masks(probs))
        np.testing.assert_allclose(cover, (120 / 320) ** 2, atol=0.01)

    def test_masking_failures_fall_back(self):
        images = np.zeros((2, 32, 32, 3))
        self.assertEqual(svc.masked_or_reason(None, "mask model not in the image", images), (None, "mask model not in the image"))
        self.assertEqual(svc.masked_or_reason(None, None, images), (None, "mask model unavailable"))
        with mock.patch("builtins.print"):
            self.assertEqual(svc.masked_or_reason(svc.U2netMasker(FakeSession(fail=True)), None, images), (None, "masking failed"))

    def test_missing_weights_turn_masking_off(self):
        with mock.patch.dict(os.environ, {"U2NET_HOME": os.path.join(HERE, "no-such-dir")}):
            self.assertEqual(svc.load_mask_session(2), (None, "mask model not in the image"))


class Constants(unittest.TestCase):
    def test_glb_output_contract(self):
        pts, conf, images, item = synthetic_scene()
        out, cols, info = svc.build_cloud(pts, conf, images, item.astype(np.float32))
        self.assertEqual(out.dtype, np.float32)
        self.assertEqual(cols.dtype, np.uint8)
        self.assertEqual(out.shape[1], 3)
        self.assertEqual(cols.shape, (len(out), 3))
        self.assertTrue(math.isfinite(float(np.abs(out).max())))


if __name__ == "__main__":
    unittest.main(verbosity=1)
