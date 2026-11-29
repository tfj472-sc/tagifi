/**
 * Framing math for the 3D viewer (no three.js here, so it can be unit-tested). A scan's point cloud often carries a
 * few stray points far from the item (background, mismatched depth), so the viewer frames a robust centre and radius
 * instead of the bounding box.
 */

/**
 * Of a radius-sorted sample, the share of points the frame must contain. High enough that the corners of a flat or
 * long item (a box, a picture frame, a bag with its strap) stay in view on every turn, low enough to drop a few
 * percent of stray points.
 */
export const FIT_QUANTILE = 0.98
/** At most this many points are sampled to frame the cloud. */
export const FIT_SAMPLES = 20_000

function median(v: Float64Array): number {
  const s = Float64Array.from(v).sort()
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/**
 * Centre (per-axis median) and radius (the FIT_QUANTILE distance from it) of `count` points, read by `at(i, out)` as
 * world-space x, y, z. Evenly sampled down to FIT_SAMPLES. Null when there are no finite points.
 */
export function robustFrame(count: number, at: (i: number, out: [number, number, number]) => void): { center: [number, number, number]; radius: number } | null {
  if (count <= 0) return null
  const step = Math.max(1, Math.floor(count / FIT_SAMPLES))
  const xs: number[] = []
  const ys: number[] = []
  const zs: number[] = []
  const p: [number, number, number] = [0, 0, 0]
  for (let i = 0; i < count; i += step) {
    at(i, p)
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) continue
    xs.push(p[0])
    ys.push(p[1])
    zs.push(p[2])
  }
  if (!xs.length) return null
  const center: [number, number, number] = [median(Float64Array.from(xs)), median(Float64Array.from(ys)), median(Float64Array.from(zs))]
  const d = new Float64Array(xs.length)
  for (let i = 0; i < xs.length; i++) d[i] = Math.hypot(xs[i] - center[0], ys[i] - center[1], zs[i] - center[2])
  d.sort()
  const radius = d[Math.min(d.length - 1, Math.floor(FIT_QUANTILE * (d.length - 1)))]
  return { center, radius: radius > 0 ? radius : 1 }
}

/**
 * World size of each point so the cloud reads as a surface: about the spacing of `count` points spread over an
 * item of this radius, kept between 0.6 % and 4 % of the radius. `fovDeg`: three.js attenuates point sizes by depth
 * only (not by the field of view), so the size is scaled up to match the perspective.
 */
export function pointSize(radius: number, count: number, fovDeg: number): number {
  const spacing = (2.4 * radius) / Math.sqrt(Math.max(1, count))
  const s = Math.min(0.04 * radius, Math.max(0.006 * radius, spacing))
  return s / Math.tan(((fovDeg / 2) * Math.PI) / 180)
}

/** Camera distance that fits a sphere of `radius` in the view (vertical fov, aspect = width / height). */
export function fitDistance(radius: number, fovDeg: number, aspect: number): number {
  const vHalf = ((fovDeg / 2) * Math.PI) / 180
  const hHalf = Math.atan(Math.tan(vHalf) * Math.max(0.1, aspect))
  return (radius / Math.sin(Math.min(vHalf, hHalf))) * 1.12
}
