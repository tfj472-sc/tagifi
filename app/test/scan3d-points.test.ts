// The 3D viewer's dot size (app/src/components/scan3d/pointSizing.ts): dots about as wide as the gaps between a scan's
// points, measured on the cloud's own surface, so 20k to 200k points read as a solid shape whatever the item's shape;
// strays ignored; a floor in CSS pixels at the starting view (higher on phones); the world size kept when zooming.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  POINT_COVER,
  POINT_MAX_SHARE,
  POINT_MIN_PX,
  POINT_MIN_PX_TOUCH,
  POINT_MIN_SHARE,
  cloudSurface,
  pointDiameter,
  pointPixels,
  pointsMaterialSize,
} from '../src/components/scan3d/pointSizing'

type P = [number, number, number]

/** mulberry32: the same points on every run */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const cloud = (n: number, gen: (r: () => number) => P, seed = 7): P[] => {
  const r = rng(seed)
  return Array.from({ length: n }, () => gen(r))
}
const reader = (pts: P[]) => (i: number, out: P) => {
  out[0] = pts[i][0]
  out[1] = pts[i][1]
  out[2] = pts[i][2]
}
const diameterOf = (pts: P[]) => {
  const s = cloudSurface(pts.length, reader(pts))
  assert.ok(s)
  return pointDiameter(s)
}
/** the dot a surface of this true area needs for n evenly spread points */
const ideal = (area: number, n: number) => POINT_COVER * Math.sqrt(area / n)

/** points on the faces of an a x b x c box, evenly by area */
const box = (a: number, b: number, c: number) => (r: () => number): P => {
  const areas = [b * c, b * c, a * c, a * c, a * b, a * b]
  let pick = r() * areas.reduce((x, y) => x + y, 0)
  let f = 0
  while (pick > areas[f] && f < 5) pick -= areas[f++]
  const u = r() - 0.5
  const v = r() - 0.5
  const side = f % 2 ? -0.5 : 0.5
  if (f < 2) return [side * a, u * b, v * c]
  if (f < 4) return [u * a, side * b, v * c]
  return [u * a, v * b, side * c]
}
const boxArea = (a: number, b: number, c: number) => 2 * (a * b + b * c + c * a)
/** a flat plate w x h, tilted (not aligned with the axes, as a scan's world frame rarely is) */
const tiltedPlate = (w: number, h: number) => (r: () => number): P => {
  const x = (r() - 0.5) * w
  const y = (r() - 0.5) * h
  const [ca, sa, cb, sb] = [Math.cos(0.5), Math.sin(0.5), Math.cos(0.9), Math.sin(0.9)]
  return [x * ca - y * sa * cb, x * sa + y * ca * cb, y * sb]
}
const sphere = (radius: number) => (r: () => number): P => {
  const z = r() * 2 - 1
  const t = r() * Math.PI * 2
  const q = Math.sqrt(1 - z * z)
  return [radius * q * Math.cos(t), radius * q * Math.sin(t), radius * z]
}
/** a thin hoop (a handle, a bangle, a strap): almost all of its bounding box is empty */
const hoop = (R: number, tube: number) => (r: () => number): P => {
  const a = r() * Math.PI * 2
  const b = r() * Math.PI * 2
  const d = R + tube * Math.cos(b)
  return [d * Math.cos(a), tube * Math.sin(b), d * Math.sin(a)]
}

const near = (got: number, want: number, tol: number, what: string) =>
  assert.ok(Math.abs(got / want - 1) <= tol, `${what}: ${got.toFixed(5)} vs ${want.toFixed(5)} (${((got / want - 1) * 100).toFixed(1)} %)`)

test('3D dots: as wide as the gaps between the points, measured on the item, whatever its shape', () => {
  for (const n of [20_000, 200_000]) {
    near(diameterOf(cloud(n, box(1, 1, 1))), ideal(boxArea(1, 1, 1), n), 0.15, `cube, ${n} points`)
    near(diameterOf(cloud(n, box(0.5, 0.8, 0.3))), ideal(boxArea(0.5, 0.8, 0.3), n), 0.15, `phone box, ${n} points`)
    near(diameterOf(cloud(n, box(4, 1, 0.2))), ideal(boxArea(4, 1, 0.2), n), 0.15, `long flat box, ${n} points`)
    near(diameterOf(cloud(n, tiltedPlate(2, 1))), ideal(2, n), 0.15, `tilted plate, ${n} points`)
    near(diameterOf(cloud(n, sphere(1))), ideal(4 * Math.PI, n), 0.15, `sphere, ${n} points`)
    near(diameterOf(cloud(n, hoop(1, 0.08))), ideal(4 * Math.PI * Math.PI * 1 * 0.08, n), 0.25, `hoop, ${n} points`)
  }
  // a guess from the bounding box would make a hoop's dots about 1.8 times too big
  const n = 50_000
  assert.ok(diameterOf(cloud(n, hoop(1, 0.08))) < ideal(boxArea(2.16, 0.16, 2.16), n) / 1.5)
})

test('3D dots: more points make smaller dots; the size scales with the item', () => {
  const sparse = diameterOf(cloud(20_000, box(1, 1, 1)))
  const dense = diameterOf(cloud(200_000, box(1, 1, 1)))
  near(sparse / dense, Math.sqrt(10), 0.15, 'sparse over dense')
  const small = cloud(30_000, box(0.5, 0.8, 0.3), 3)
  const big = small.map((p) => p.map((x) => x * 40 + 7) as P)
  near(diameterOf(big), diameterOf(small) * 40, 1e-6, 'scaled item')
})

test('3D dots: stray points, NaN and empty clouds', () => {
  const item = cloud(60_000, box(0.5, 0.8, 0.3), 11)
  const clean = diameterOf(item)
  const r = rng(5)
  const noisy: P[] = item.slice()
  for (let i = 0; i < 1200; i++) noisy.push([40 + r() * 60, -30 - r() * 50, r() * 90]) // 2 % background junk far away
  for (let i = 0; i < 10; i++) noisy.push([NaN, 0, 0], [0, Infinity, 0])
  near(diameterOf(noisy), clean, 0.1, 'with strays')
  // a little depth noise (a few mm on a phone box) does not shrink the dots
  const r2 = rng(9)
  const fuzzy = item.map((p) => p.map((x) => x + (r2() - 0.5) * 0.006) as P)
  assert.ok(diameterOf(fuzzy) >= clean * 0.95)

  assert.equal(cloudSurface(0, () => {}), null)
  assert.equal(cloudSurface(500, (_i, out) => out.fill(NaN)), null)
  assert.equal(cloudSurface(500, (_i, out) => out.fill(0.25)), null, 'all points in one place')
  assert.equal(cloudSurface(10, reader(cloud(10, box(1, 1, 1)))), null, 'too few points')
})

test('3D dots: kept between a fine haze and coarse confetti', () => {
  const few = cloud(300, sphere(1))
  const s = cloudSurface(few.length, reader(few))
  assert.ok(s)
  assert.ok(pointDiameter(s) <= POINT_MAX_SHARE * s.diag + 1e-12)
  assert.ok(pointDiameter({ ...s, spacing: 1e-9 }) >= POINT_MIN_SHARE * s.diag - 1e-12)
})

test('3D dots: three.js material size, with a pixel floor at the starting view (higher on phones)', () => {
  const fovDeg = 40
  const tan = Math.tan((20 * Math.PI) / 180)
  const distance = 3
  // big enough on screen: the material size is the world diameter over tan(fov / 2), dots match the projection
  const size = pointsMaterialSize(0.05, { fovDeg, heightPx: 400, distance, minPx: POINT_MIN_PX })
  near(size, 0.05 / tan, 1e-12, 'no floor')
  near(pointPixels(size, 400, distance), (0.05 * 400) / 2 / (distance * tan), 1e-12, 'projected')
  // a dense cloud in a phone-sized viewer is raised to the floor, and only there
  const tiny = 0.002
  const desk = pointsMaterialSize(tiny, { fovDeg, heightPx: 260, distance, minPx: POINT_MIN_PX })
  const phone = pointsMaterialSize(tiny, { fovDeg, heightPx: 260, distance, minPx: POINT_MIN_PX_TOUCH })
  near(pointPixels(desk, 260, distance), POINT_MIN_PX, 1e-9, 'desktop floor')
  near(pointPixels(phone, 260, distance), POINT_MIN_PX_TOUCH, 1e-9, 'phone floor')
  assert.ok(phone > desk)
  // world-sized dots: twice as close, twice as big on screen (sizeAttenuation)
  near(pointPixels(size, 400, distance / 2), 2 * pointPixels(size, 400, distance), 1e-12, 'zoom')
})

test('3D dots: a 20k to 200k point scan reads as a solid shape in the phone and desktop viewers', () => {
  // the viewer's own framing: fitDistance of the robust radius, camera raised by 0.35 radius
  const fovDeg = 40
  const radius = 0.55 // about the robust radius of the 0.5 x 0.8 x 0.3 box
  const dist = (radius / Math.sin((20 * Math.PI) / 180)) * 1.12
  const depth = Math.hypot(dist, 0.35 * radius)
  let last = Infinity
  for (const n of [20_000, 50_000, 100_000, 200_000]) {
    const d = diameterOf(cloud(n, box(0.5, 0.8, 0.3), n))
    for (const [heightPx, minPx] of [
      [262, POINT_MIN_PX_TOUCH],
      [420, POINT_MIN_PX],
    ]) {
      const px = pointPixels(pointsMaterialSize(d, { fovDeg, heightPx, distance: depth, minPx }), heightPx, depth)
      // the dots cover the gaps: on screen at least as wide as the spacing, never a blur of huge blobs
      const spacingPx = (Math.sqrt(boxArea(0.5, 0.8, 0.3) / n) * heightPx) / 2 / (depth * Math.tan((20 * Math.PI) / 180))
      assert.ok(px >= minPx - 1e-9 && px >= 1.5 * spacingPx && px <= 12, `${n} points, ${heightPx} px viewer: ${px.toFixed(2)} px dots, ${spacingPx.toFixed(2)} px spacing`)
    }
    assert.ok(d < last)
    last = d
  }
})
