/**
 * How big the viewer draws each point of a scan (no three.js here, so it can be unit-tested). A scan is a cloud of
 * about 20k to 200k coloured points on the item's visible surface; drawn as dots a little wider than the gaps between
 * neighbours, it reads as a solid shape instead of a haze, and the back of the item no longer shows through.
 *
 * The gap is measured on the cloud itself, not guessed from its size: around a sample of points, how many others lie
 * within a small ball. On a surface that count is density x pi r^2 whatever the surface's angle (on a sphere exactly),
 * so a flat, hollow or long item gets the right dots, where a bounding-box or sphere guess counts the empty space
 * around a handle, an arm or a strap. The median count ignores stray points (they have no neighbours) and edges.
 */

/** At most this many points are sampled (evenly) to measure the cloud. */
export const SURFACE_SAMPLES = 20_000
/** Of those, this many are the ball centres. */
const QUERIES = 2_000
/** Ball radius is tuned so the median point has about this many neighbours (enough to count, small next to the item). */
const TARGET_NEIGHBOURS = 16
/** Per axis, the share of points left out at each end when measuring the item's size (stray points far away). */
const SIZE_TAIL = 0.1
/**
 * Dot diameter over the mean spacing of the points. Points that fall at random need about 2x to leave few gaps; a
 * scan's points sit on each photo's pixel grid, from several photos at once, and close up with less.
 */
export const POINT_COVER = 1.8
/** Dot diameter limits, as shares of the item's diagonal: a fine haze at the low end, coarse confetti at the high end. */
export const POINT_MIN_SHARE = 0.002
export const POINT_MAX_SHARE = 0.03
/**
 * Smallest dot at the starting view, in CSS pixels. A dense cloud in a small phone viewer would otherwise draw dots
 * of a pixel or less, which read as noise; phones get a little more.
 */
export const POINT_MIN_PX = 1.5
export const POINT_MIN_PX_TOUCH = 2

export interface CloudSurface {
  /** The item's diagonal: its 10th to 90th percentile spread per axis, scaled up to the full size (strays ignored). */
  diag: number
  /** The surface area per point, as a length (1 / sqrt(points per unit area)), counting all `count` points. */
  spacing: number
}

/** Hash of a grid cell. */
const cellKey = (ix: number, iy: number, iz: number) => Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)

/**
 * Size and point spacing of `count` points, read by `at(i, out)` as x, y, z (evenly sampled down to SURFACE_SAMPLES).
 * Null when there are too few finite points or they do not spread out.
 */
export function cloudSurface(count: number, at: (i: number, out: [number, number, number]) => void): CloudSurface | null {
  if (!(count > 0)) return null
  const step = Math.max(1, Math.floor(count / SURFACE_SAMPLES))
  const visited = Math.ceil(count / step)
  const xyz = new Float64Array(visited * 3)
  const p: [number, number, number] = [0, 0, 0]
  let m = 0
  for (let i = 0; i < count; i += step) {
    at(i, p)
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) continue
    xyz[m * 3] = p[0]
    xyz[m * 3 + 1] = p[1]
    xyz[m * 3 + 2] = p[2]
    m++
  }
  if (m < 16) return null

  // the ball centres (every qStep-th sampled point) also give the item's size
  const qStep = Math.max(1, Math.floor(m / QUERIES))
  const nq = Math.ceil(m / qStep)
  const axis = new Float64Array(nq)
  const ext = [0, 0, 0]
  for (let a = 0; a < 3; a++) {
    for (let k = 0; k < nq; k++) axis[k] = xyz[k * qStep * 3 + a]
    axis.sort()
    ext[a] = axis[Math.ceil((1 - SIZE_TAIL) * (nq - 1))] - axis[Math.floor(SIZE_TAIL * (nq - 1))]
  }
  const diag = Math.hypot(ext[0], ext[1], ext[2]) / (1 - 2 * SIZE_TAIL)
  if (!(diag > 0)) return null

  // a grid of cells as big as the ball, hashed into `buckets` linked lists (head / next): no allocation per point
  const buckets = 1 << Math.ceil(Math.log2(2 * m))
  const mask = buckets - 1
  const head = new Int32Array(buckets)
  const next = new Int32Array(m)
  const seen = new Int32Array(27)
  const counts = new Float64Array(nq)
  // first ball: as if the points covered about diag^2 / 2 of surface; then rescaled from the median count (∝ r^2)
  let r = Math.sqrt((TARGET_NEIGHBOURS * diag * diag) / (2 * Math.PI * m))
  let median = 0
  for (let pass = 0; pass < 6; pass++) {
    head.fill(-1)
    for (let i = 0; i < m; i++) {
      const b = cellKey(Math.floor(xyz[i * 3] / r), Math.floor(xyz[i * 3 + 1] / r), Math.floor(xyz[i * 3 + 2] / r)) & mask
      next[i] = head[b]
      head[b] = i
    }
    const r2 = r * r
    for (let k = 0; k < nq; k++) {
      const q = k * qStep
      const x = xyz[q * 3]
      const y = xyz[q * 3 + 1]
      const z = xyz[q * 3 + 2]
      const ix = Math.floor(x / r)
      const iy = Math.floor(y / r)
      const iz = Math.floor(z / r)
      let ns = 0
      let c = 0
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (let dz = -1; dz <= 1; dz++) {
            const b = cellKey(ix + dx, iy + dy, iz + dz) & mask
            let dup = false
            for (let t = 0; t < ns; t++) if (seen[t] === b) dup = true
            if (dup) continue // two of the 27 cells in one bucket: count its points once
            seen[ns++] = b
            // a bucket may also hold far cells: they are only more candidates, each checked by distance
            for (let j = head[b]; j >= 0; j = next[j]) {
              if (j === q) continue
              const ex = xyz[j * 3] - x
              const ey = xyz[j * 3 + 1] - y
              const ez = xyz[j * 3 + 2] - z
              if (ex * ex + ey * ey + ez * ez < r2) c++
            }
          }
      counts[k] = c
    }
    median = counts.sort()[nq >> 1]
    if (median >= TARGET_NEIGHBOURS / 2 && median <= TARGET_NEIGHBOURS * 3) break
    r *= median > 0 ? Math.min(4, Math.sqrt(TARGET_NEIGHBOURS / median)) : 3
  }
  // density of the sample: median / (pi r^2); each visited index stands for count / visited points of the cloud
  const spacing = median > 0 ? Math.sqrt((Math.PI * r * r * visited) / (median * count)) : r
  return { diag, spacing }
}

/** World diameter of each dot for this surface. */
export function pointDiameter(s: CloudSurface): number {
  return Math.min(POINT_MAX_SHARE * s.diag, Math.max(POINT_MIN_SHARE * s.diag, POINT_COVER * s.spacing))
}

export interface PointView {
  /** Vertical field of view, degrees. */
  fovDeg: number
  /** Height of the drawing area, CSS pixels. */
  heightPx: number
  /** Camera distance of the starting view. */
  distance: number
  /** Smallest dot there, CSS pixels (POINT_MIN_PX, or POINT_MIN_PX_TOUCH on phones). */
  minPx: number
}

/**
 * three.js PointsMaterial `size` (with sizeAttenuation) that draws dots `diameter` wide in the world, raised so they
 * are at least `minPx` at the starting view. three.js scales a point by heightPx / 2 / depth only, not by the field of
 * view, so the world size is divided by tan(fov / 2). Dots keep their world size: they grow when zooming in (the
 * surface stays closed) and shrink when zooming out.
 */
export function pointsMaterialSize(diameter: number, v: PointView): number {
  const t = Math.tan(((v.fovDeg / 2) * Math.PI) / 180)
  const px = (diameter * v.heightPx) / 2 / (v.distance * t)
  const d = px > 0 && px < v.minPx ? (diameter * v.minPx) / px : diameter
  return d / t
}

/** On-screen dot diameter in CSS pixels for a material size at this depth (what three.js draws, before the DPR). */
export function pointPixels(size: number, heightPx: number, depth: number): number {
  return (size * heightPx) / 2 / depth
}
