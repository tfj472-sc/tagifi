/**
 * Settings of the start screen's network background (NetBackground.tsx; netEffect.ts draws it with three.js): plain
 * data and pure functions, so the tests can import them without three.js or a DOM.
 *
 * The look follows Vanta.js's NET effect (nodes in two loose layers on a jittered grid, each slowly circling the
 * vertical axis at its own speed, an edge between nodes closer than NET_MAX_DISTANCE that fades with length, seen at
 * an angle by a camera that leans gently towards the pointer). Vanta itself is not used: its NET (0.5.24) relies on
 * THREE.VertexColors, which three.js removed, so with this app's three.js every edge comes out solid white, without
 * the fade, and the light theme shows no edges at all.
 */

export type NetMode = 'light' | 'dark'

export interface NetLook {
  /** Node and edge colour: sRGB components, 0..1. */
  rgb: readonly [number, number, number]
  /** Opacity of a near node. */
  node: number
  /** Opacity of the shortest edge; longer edges fade out, see edgeFade. */
  edge: number
}

const rgbOf = (hex: number): readonly [number, number, number] => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]

/**
 * Black and white only: light-grey nodes and edges on the near-black page, dark grey on the near-white page. Faint on
 * purpose: the gate's text and its glass card sit on top and must stay easy to read. Overlaps do not add up (max
 * blending), so these are also the most a pixel gets: the secondary text (ink2) over it keeps 4.5:1 where the centre
 * mask leaves at most 0.85 of it, and about 4:1 over a near dot's centre at the very edge of the screen; the primary
 * text keeps 4.5:1 everywhere (netWorstAlpha, checked by test/net-background.test.ts).
 */
export const NET_LOOK: Readonly<Record<NetMode, NetLook>> = {
  dark: { rgb: rgbOf(0xd6d6d6), node: 0.4, edge: 0.3 },
  light: { rgb: rgbOf(0x383838), node: 0.42, edge: 0.26 },
}

/** The strongest opacity one pixel of the net reaches (max blending: a near dot's centre, or the shortest edge). */
export const netWorstAlpha = (look: NetLook): number => Math.max(look.node, look.edge)

/** Nodes closer than this (world units) are joined by an edge (Vanta NET's maxDistance). */
export const NET_MAX_DISTANCE = 20

/** Opacity factor of an edge between nodes `d` apart: full for short edges, 0 at `max` (Vanta NET's fade). */
export const edgeFade = (d: number, max: number = NET_MAX_DISTANCE): number => Math.min(1, Math.max(0, (1 - d / max) * 2))

/** What the effect needs to know about the screen when it starts. */
export interface NetEnv {
  /** CSS px of the viewport */
  width: number
  height: number
  devicePixelRatio: number
  /** (pointer: coarse): a phone or tablet */
  coarsePointer: boolean
  /** (prefers-reduced-motion: reduce) */
  reducedMotion: boolean
}

export interface NetSettings {
  /** Grid cells per side; each cell holds two nodes, so (grid + 1)^2 * 2 nodes. */
  grid: number
  /** Distance between grid cells (world units). */
  spacing: number
  /** Device pixels per CSS pixel of the canvas. */
  pixelRatio: number
  /** Least time between two drawn frames, ms: 60 fps at most (also on 120 Hz screens), 30 on phones. */
  frameMs: number
  /** false: one still frame, no drift and no parallax (prefers-reduced-motion). */
  animate: boolean
}

/** A phone, a tablet or a narrow window: fewer nodes, fewer pixels, 30 frames a second. */
export const isSmallScreen = (env: Pick<NetEnv, 'width' | 'coarsePointer'>): boolean => env.coarsePointer || env.width < 600

export function netSettings(env: NetEnv): NetSettings {
  const small = isSmallScreen(env)
  const dpr = Number.isFinite(env.devicePixelRatio) && env.devicePixelRatio > 0 ? env.devicePixelRatio : 1
  return {
    grid: small ? 9 : 11,
    spacing: small ? 16 : 15,
    pixelRatio: Math.min(Math.max(dpr, 1), small ? 1.25 : 1.5),
    frameMs: small ? 1000 / 30 : 1000 / 60,
    animate: !env.reducedMotion,
  }
}

/** Number of nodes for `grid` (two per cell of a (grid + 1) x (grid + 1) grid). */
export const nodeCount = (grid: number): number => (grid + 1) * (grid + 1) * 2

/** The camera's view for a canvas aspect ratio (width / height). */
export interface NetView {
  /** Vertical field of view, degrees (three.js PerspectiveCamera.fov). */
  fov: number
  /**
   * Portrait screen: the picture is turned a quarter turn (the camera's up is its right), so Vanta's wide band of net
   * runs down the length of a phone instead of sitting as a strip across its middle.
   */
  turned: boolean
}

const deg = (rad: number) => (rad * 180) / Math.PI
const rad = (deg: number) => (deg * Math.PI) / 180
/** Vanta NET's vertical field of view, for landscape screens. */
const LANDSCAPE_FOV = 25
/** Below this aspect ratio the picture is turned. */
const TURN_BELOW = 0.85
/** Field of view across a turned (portrait) screen: a little closer than Vanta's 25 degrees, so a phone needs fewer nodes. */
const TURNED_ACROSS_FOV = 20

/**
 * Landscape: Vanta NET's 25 degrees. A nearly square window widens it, so the net stays as wide as on a square one. A
 * portrait screen turns the picture and keeps TURNED_ACROSS_FOV across the screen.
 */
export function netView(aspect: number): NetView {
  if (!(aspect > 0) || aspect >= 1) return { fov: LANDSCAPE_FOV, turned: false }
  if (aspect >= TURN_BELOW) return { fov: deg(2 * Math.atan(Math.tan(rad(LANDSCAPE_FOV / 2)) / aspect)), turned: false }
  return { fov: Math.min(70, deg(2 * Math.atan(Math.tan(rad(TURNED_ACROSS_FOV / 2)) / aspect))), turned: true }
}
