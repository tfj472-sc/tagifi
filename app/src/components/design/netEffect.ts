import { BufferAttribute, BufferGeometry, CustomBlending, DynamicDrawUsage, LineSegments, MaxEquation, OneFactor, PerspectiveCamera, Points, Scene, ShaderMaterial, Vector3, WebGLRenderer } from 'three'
import { NET_LOOK, NET_MAX_DISTANCE, edgeFade, netSettings, netView, nodeCount } from './netConfig'
import type { NetMode } from './netConfig'

/**
 * The start screen's network background, drawn with three.js: a NET-like effect after Vanta.js (see netConfig.ts for
 * why Vanta itself is not used). Loaded only by NetBackground.tsx, with a dynamic import, so three.js stays out of the
 * main chunk.
 *
 * One fixed, full-viewport canvas behind the page (z-index -1, after the Backdrop layer, which stays underneath as the
 * fallback; pointer-events none: the pointer is read on window for the parallax). Nodes drift (each circles the
 * vertical axis at its own speed), edges join nodes closer than NET_MAX_DISTANCE and fade with length and depth; a
 * CSS mask keeps the net fainter in the middle, under the gate's text. Where edges and dots cross, the strongest one
 * shows (max blending), so crossings never build up into bright spots behind the text. A portrait screen sees the
 * picture turned a quarter (netView), so the net fills a phone. prefers-reduced-motion: one still frame. A hidden tab
 * draws nothing. At most 60 frames a second (30 on phones), also on a 120 Hz screen. A lost WebGL context removes the
 * canvas.
 */

export interface NetState {
  mode: NetMode
  reducedMotion: boolean
}

export interface NetHandle {
  /** New theme or motion preference: colours change in place; reduced motion stops on the current frame. */
  update(state: NetState): void
  /** No screen uses it any more (the login): fade out at once and stop drawing; destroy() follows shortly. */
  hide(): void
  /** Wanted again before destroy(): fade back in and draw on. */
  show(): void
  /** Stop, free the WebGL context and remove the canvas. */
  destroy(): void
}

/** Vanta NET's camera, looking at the origin; the parallax swings it around the vertical axis and up and down. */
const CAMERA = { angle: Math.atan2(150, 50), radius: Math.hypot(50, 150), y: 100 }
const PARALLAX = { angle: 0.22, y: 14 }
/** Per 60 fps frame: how far the camera moves towards the pointer's target (Vanta: 0.02). */
const EASE = 0.025
/** Radians per 60 fps frame of a node's circling, times a random factor in [-2, 2] (Vanta NET). */
const SPIN = 0.00025
/** View-space depth where nodes and edges are at full strength, and where they have faded to FAR_FADE. */
const DEPTH = { near: 130, far: 290 }
const FAR_FADE = 0.28
/** Node size in world units (the soft dot's diameter) and its smallest size on screen, CSS px. */
const NODE_SIZE = 0.55
const NODE_MIN_PX = 1.5
/** Edges kept per node at most: the buffer is sized once. */
const EDGES_PER_NODE = 12
const FADE_IN_MS = 900
/** Shorter than NetBackground's LINGER_MS, so the net has faded before its canvas is removed. */
const FADE_OUT_MS = 200
/** CSS mask of the canvas: about 40% strength in the middle, full towards the edges. */
const CENTER_MASK = 'radial-gradient(ellipse 46% 50% at 50% 50%, rgba(0, 0, 0, 0.4) 0%, rgba(0, 0, 0, 0.6) 55%, #000 100%)'

const DEPTH_FADE = /* glsl */ `
uniform vec2 uDepth;
float depthFade(float d) { return mix(${FAR_FADE.toFixed(2)}, 1.0, smoothstep(uDepth.y, uDepth.x, d)); }
`

const NODE_VERTEX = /* glsl */ `
${DEPTH_FADE}
uniform float uScale;
uniform float uSize;
uniform float uMinPx;
varying float vFade;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float d = max(-mv.z, 1.0);
  vFade = depthFade(d);
  gl_PointSize = max(uSize * uScale / d, uMinPx);
  gl_Position = projectionMatrix * mv;
}
`
// premultiplied output: with max blending (see MAX_BLEND) one colour times the strongest alpha stays premultiplied
const NODE_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uAlpha;
varying float vFade;
void main() {
  float r = length(gl_PointCoord - 0.5);
  float a = 1.0 - smoothstep(0.32, 0.5, r);
  if (a <= 0.0) discard;
  float alpha = uAlpha * vFade * a;
  gl_FragColor = vec4(uColor * alpha, alpha);
}
`
const EDGE_VERTEX = /* glsl */ `
${DEPTH_FADE}
attribute float alpha;
varying float vAlpha;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vAlpha = alpha * depthFade(-mv.z);
  gl_Position = projectionMatrix * mv;
}
`
const EDGE_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uAlpha;
varying float vAlpha;
void main() {
  float alpha = uAlpha * vAlpha;
  gl_FragColor = vec4(uColor * alpha, alpha);
}
`

/**
 * Overlaps keep the strongest edge or dot (MAX, core in WebGL2; the factors are ignored) instead of stacking up: normal
 * blending let crossings reach about twice an edge's opacity, which dipped the contrast of the text over them.
 */
const MAX_BLEND = { transparent: true, blending: CustomBlending, blendEquation: MaxEquation, blendSrc: OneFactor, blendDst: OneFactor } as const

const rand = (a: number, b: number) => a + Math.random() * (b - a)
const randInt = (a: number, b: number) => Math.floor(a + Math.random() * (b - a + 1))

/** Nodes as in Vanta NET: a jittered grid (odd rows shifted half a cell), one node below and one above each cell. */
function makeNodes(grid: number, spacing: number): Float32Array {
  const out = new Float32Array(nodeCount(grid) * 3)
  let k = 0
  for (let i = 0; i <= grid; i++) {
    for (let j = 0; j <= grid; j++) {
      const y = randInt(-3, 3)
      const x = (i - grid / 2) * spacing + randInt(-5, 5)
      const z = (j - grid / 2) * spacing + randInt(-5, 5) + (i % 2 ? spacing * 0.5 : 0)
      out[k++] = x
      out[k++] = y - randInt(5, 15)
      out[k++] = z
      out[k++] = x + randInt(-5, 5)
      out[k++] = y + randInt(5, 15)
      out[k++] = z + randInt(-5, 5)
    }
  }
  return out
}

/** A WebGL2 context for the canvas, or null (no WebGL2, blocked, or only a slow software renderer): no console noise. */
function webgl2(canvas: HTMLCanvasElement): WebGL2RenderingContext | null {
  try {
    return canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: true,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
      failIfMajorPerformanceCaveat: true,
    })
  } catch {
    return null
  }
}

/**
 * Start the background. Returns null when WebGL is unavailable (the page keeps the plain Backdrop). `onLost` runs
 * once if the browser takes the WebGL context away later; the canvas is already gone then.
 */
export function startNet(initial: NetState, onLost: () => void): NetHandle | null {
  const env = {
    width: window.innerWidth,
    height: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
    coarsePointer: window.matchMedia?.('(pointer: coarse)').matches === true,
    reducedMotion: initial.reducedMotion,
  }
  const settings = netSettings(env)

  const canvas = document.createElement('canvas')
  const gl = webgl2(canvas)
  if (!gl) return null
  let renderer: WebGLRenderer
  try {
    renderer = new WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true, depth: false, stencil: false, premultipliedAlpha: true })
  } catch {
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return null
  }
  renderer.setPixelRatio(settings.pixelRatio)
  renderer.setClearColor(0x000000, 0)

  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.dataset.tagifiNet = ''
  Object.assign(host.style, {
    position: 'fixed',
    inset: '0',
    height: '100lvh', // iOS: still covers the screen while the toolbar collapses (as the Backdrop does)
    zIndex: '-1',
    pointerEvents: 'none',
    overflow: 'hidden',
    contain: 'strict',
    // fainter behind the middle of the screen, where the gate's text and card sit
    maskImage: CENTER_MASK,
    webkitMaskImage: CENTER_MASK,
    opacity: '0',
    transition: initial.reducedMotion ? 'none' : `opacity ${FADE_IN_MS}ms ease`,
  } satisfies Partial<CSSStyleDeclaration>)
  Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%' })
  host.appendChild(canvas)
  document.body.appendChild(host)

  // nodes
  const nodes = makeNodes(settings.grid, settings.spacing)
  const count = nodes.length / 3
  const spin = new Float32Array(count).map(() => rand(-2, 2) * SPIN)
  const nodeGeometry = new BufferGeometry()
  const nodeAttr = new BufferAttribute(nodes, 3).setUsage(DynamicDrawUsage)
  nodeGeometry.setAttribute('position', nodeAttr)
  const look = NET_LOOK[initial.mode]
  const depth = { value: [DEPTH.near, DEPTH.far] }
  const nodeMaterial = new ShaderMaterial({
    vertexShader: NODE_VERTEX,
    fragmentShader: NODE_FRAGMENT,
    uniforms: {
      uColor: { value: new Vector3(...look.rgb) },
      uAlpha: { value: look.node },
      uDepth: depth,
      uScale: { value: 1 },
      uSize: { value: NODE_SIZE },
      uMinPx: { value: NODE_MIN_PX * settings.pixelRatio },
    },
    ...MAX_BLEND,
    depthTest: false,
    depthWrite: false,
  })
  const points = new Points(nodeGeometry, nodeMaterial)
  points.frustumCulled = false

  // edges
  const maxEdges = count * EDGES_PER_NODE
  const edgePos = new Float32Array(maxEdges * 6)
  const edgeAlpha = new Float32Array(maxEdges * 2)
  const edgeGeometry = new BufferGeometry()
  const edgePosAttr = new BufferAttribute(edgePos, 3).setUsage(DynamicDrawUsage)
  const edgeAlphaAttr = new BufferAttribute(edgeAlpha, 1).setUsage(DynamicDrawUsage)
  edgeGeometry.setAttribute('position', edgePosAttr)
  edgeGeometry.setAttribute('alpha', edgeAlphaAttr)
  edgeGeometry.setDrawRange(0, 0)
  const edgeMaterial = new ShaderMaterial({
    vertexShader: EDGE_VERTEX,
    fragmentShader: EDGE_FRAGMENT,
    uniforms: { uColor: { value: new Vector3(...look.rgb) }, uAlpha: { value: look.edge }, uDepth: depth },
    ...MAX_BLEND,
    depthTest: false,
    depthWrite: false,
  })
  const lines = new LineSegments(edgeGeometry, edgeMaterial)
  lines.frustumCulled = false

  const scene = new Scene()
  scene.add(lines, points)
  const camera = new PerspectiveCamera(25, 1, 1, 2000)

  // the camera eases towards the pointer's target (-1..1 on both axes, 0 in the middle of the screen)
  const target = { x: 0, y: 0 }
  const cam = { x: 0, y: 0 }
  let turned = false
  const worldUp = new Vector3(0, 1, 0)
  const placeCamera = () => {
    // on a turned (portrait) picture the screen's axes are swapped: across the screen is up and down in the scene
    const swing = turned ? cam.y : cam.x
    const lift = turned ? -cam.x : cam.y
    const a = CAMERA.angle - swing * PARALLAX.angle
    camera.position.set(CAMERA.radius * Math.cos(a), CAMERA.y + lift * PARALLAX.y, CAMERA.radius * Math.sin(a))
    // turned: up is the camera's right, so the picture is a quarter turn round
    if (turned) camera.up.copy(camera.position).negate().cross(worldUp).normalize()
    else camera.up.copy(worldUp)
    camera.lookAt(0, 0, 0)
  }

  const drift = (dt: number) => {
    for (let i = 0; i < count; i++) {
      const a = spin[i] * dt
      const c = Math.cos(a)
      const s = Math.sin(a)
      const x = nodes[i * 3]
      const z = nodes[i * 3 + 2]
      nodes[i * 3] = x * c - z * s
      nodes[i * 3 + 2] = x * s + z * c
    }
    nodeAttr.needsUpdate = true
  }

  const max2 = NET_MAX_DISTANCE * NET_MAX_DISTANCE
  const buildEdges = () => {
    let e = 0
    outer: for (let i = 0; i < count; i++) {
      const ax = nodes[i * 3]
      const ay = nodes[i * 3 + 1]
      const az = nodes[i * 3 + 2]
      for (let j = i + 1; j < count; j++) {
        const dx = ax - nodes[j * 3]
        const dy = ay - nodes[j * 3 + 1]
        const dz = az - nodes[j * 3 + 2]
        const d2 = dx * dx + dy * dy + dz * dz
        if (d2 >= max2) continue
        const fade = edgeFade(Math.sqrt(d2))
        if (fade <= 0) continue
        const p = e * 6
        edgePos[p] = ax
        edgePos[p + 1] = ay
        edgePos[p + 2] = az
        edgePos[p + 3] = nodes[j * 3]
        edgePos[p + 4] = nodes[j * 3 + 1]
        edgePos[p + 5] = nodes[j * 3 + 2]
        edgeAlpha[e * 2] = fade
        edgeAlpha[e * 2 + 1] = fade
        if (++e >= maxEdges) break outer
      }
    }
    edgeGeometry.setDrawRange(0, e * 2)
    // upload only the part in use
    edgePosAttr.clearUpdateRanges()
    edgePosAttr.addUpdateRange(0, e * 6)
    edgePosAttr.needsUpdate = true
    edgeAlphaAttr.clearUpdateRanges()
    edgeAlphaAttr.addUpdateRange(0, e * 2)
    edgeAlphaAttr.needsUpdate = true
  }

  const draw = () => renderer.render(scene, camera)

  const resize = () => {
    const w = Math.max(1, host.clientWidth)
    const h = Math.max(1, host.clientHeight)
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    const view = netView(camera.aspect)
    camera.fov = view.fov
    turned = view.turned
    camera.updateProjectionMatrix()
    // device px per world unit at distance 1, for the node size
    nodeMaterial.uniforms.uScale.value = (h * renderer.getPixelRatio()) / (2 * Math.tan(((camera.fov / 2) * Math.PI) / 180))
  }

  let state = initial
  let raf = 0
  let last = 0
  let lastDrawn = 0
  let stopped = false
  let shown = false
  /** hide(): no screen wants the net; it is fading out and draws nothing */
  let away = false
  const fade = (ms: number) => (state.reducedMotion ? 'none' : `opacity ${ms}ms ease`)

  const reveal = () => {
    if (shown) return
    shown = true
    // after the first frame is on screen, so the canvas fades in drawn rather than blank
    requestAnimationFrame(() => {
      if (!stopped && !away) host.style.opacity = '1'
    })
  }

  const frame = (now: number) => {
    raf = 0
    if (stopped || away || document.hidden || state.reducedMotion) return
    raf = requestAnimationFrame(frame)
    const due = lastDrawn + settings.frameMs
    if (lastDrawn && now < due - 2) return
    // time in 60 fps frames, as Vanta counts it; a long pause (a busy main thread) does not jump ahead
    const dt = last ? Math.min(5, Math.max(0.2, (now - last) / (1000 / 60))) : 1
    last = now
    // on a fixed schedule, so a 144 Hz screen averages the cap (not every third frame); after a stall, from now on
    lastDrawn = lastDrawn && now - due < settings.frameMs ? due : now
    drift(dt)
    const k = 1 - Math.pow(1 - EASE, dt)
    cam.x += (target.x - cam.x) * k
    cam.y += (target.y - cam.y) * k
    placeCamera()
    buildEdges()
    draw()
    reveal()
  }
  const play = () => {
    if (!raf && !stopped && !away && !document.hidden && !state.reducedMotion) {
      last = 0
      raf = requestAnimationFrame(frame)
    }
  }
  const pause = () => {
    if (raf) cancelAnimationFrame(raf)
    raf = 0
  }
  /** One frame as things stand (reduced motion, a theme change or a resize while still). */
  const still = () => {
    placeCamera()
    buildEdges()
    draw()
    reveal()
  }

  const onPointer = (e: PointerEvent) => {
    const w = window.innerWidth || 1
    const h = window.innerHeight || 1
    target.x = Math.min(1, Math.max(-1, (e.clientX / w) * 2 - 1))
    target.y = Math.min(1, Math.max(-1, (e.clientY / h) * 2 - 1))
  }
  const onVisibility = () => (document.hidden ? pause() : play())
  const ro = new ResizeObserver(() => {
    if (stopped) return
    resize()
    if (!away && (state.reducedMotion || document.hidden)) still()
  })

  const teardown = (contextLost: boolean) => {
    if (stopped) return
    stopped = true
    pause()
    ro.disconnect()
    window.removeEventListener('pointermove', onPointer)
    window.removeEventListener('pointerdown', onPointer)
    document.removeEventListener('visibilitychange', onVisibility)
    canvas.removeEventListener('webglcontextlost', onContextLost)
    nodeGeometry.dispose()
    edgeGeometry.dispose()
    nodeMaterial.dispose()
    edgeMaterial.dispose()
    renderer.dispose()
    if (!contextLost) renderer.forceContextLoss() // browsers keep only a few WebGL contexts: free this one now
    host.remove()
  }
  function onContextLost() {
    teardown(true)
    onLost()
  }

  canvas.addEventListener('webglcontextlost', onContextLost)
  window.addEventListener('pointermove', onPointer, { passive: true })
  window.addEventListener('pointerdown', onPointer, { passive: true })
  document.addEventListener('visibilitychange', onVisibility)
  ro.observe(host)

  try {
    resize()
    placeCamera()
    if (state.reducedMotion) still()
    else {
      buildEdges()
      play()
    }
  } catch {
    teardown(false)
    return null
  }

  return {
    update(next) {
      if (stopped) return
      const prev = state
      state = next
      if (next.mode !== prev.mode) {
        const l = NET_LOOK[next.mode]
        for (const m of [nodeMaterial, edgeMaterial]) (m.uniforms.uColor.value as Vector3).set(...l.rgb)
        nodeMaterial.uniforms.uAlpha.value = l.node
        edgeMaterial.uniforms.uAlpha.value = l.edge
      }
      if (next.reducedMotion) {
        pause()
        host.style.transition = 'none'
        target.x = target.y = cam.x = cam.y = 0
        still()
      } else {
        play()
      }
    },
    hide() {
      if (stopped || away) return
      away = true
      pause()
      host.style.transition = fade(FADE_OUT_MS)
      host.style.opacity = '0'
    },
    show() {
      if (stopped || !away) return
      away = false
      host.style.transition = fade(FADE_IN_MS)
      if (shown) host.style.opacity = '1'
      if (state.reducedMotion) still()
      else play()
    },
    destroy() {
      teardown(false)
    },
  }
}
