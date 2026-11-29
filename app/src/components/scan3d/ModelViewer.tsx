import { useEffect, useRef, useState } from 'react'
import { Box, Button, Chip, IconButton, LinearProgress, Stack, Tooltip, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import RestartAltIcon from '@mui/icons-material/RestartAlt'
import ThreeSixtyIcon from '@mui/icons-material/ThreeSixty'
import TouchAppIcon from '@mui/icons-material/TouchApp'
import {
  AmbientLight,
  DataTexture,
  DirectionalLight,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearSRGBColorSpace,
  PerspectiveCamera,
  Points,
  PointsMaterial,
  RGBAFormat,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type BufferGeometry,
  type Material,
  type Mesh,
  type Object3D,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { fitDistance, pointSize, robustFrame } from '../../lib/pointCloud'
import { cloudSurface, pointDiameter, pointsMaterialSize, POINT_MIN_PX, POINT_MIN_PX_TOUCH } from './pointSizing'

/**
 * Interactive viewer of a 3D scan (GLB) with three.js: orbit (drag), zoom (pinch, or Ctrl + scroll so the page still
 * scrolls), auto-rotate until the first drag (not with reduced motion). Scans are coloured point clouds (POINTS
 * primitives with vertex colours): each point is a round dot a little wider than the gaps between points, measured on
 * the cloud's own surface (./pointSizing.ts), so it reads as a solid shape; dots keep a world size (bigger when zooming
 * in) and are never smaller than a pixel or two at the starting view. Meshes render too, lit softly.
 *
 * Loaded lazily (React.lazy in Model3d.tsx), so three.js is only downloaded where a model is shown. Renders only while
 * on screen and moving; everything is released on unmount. On touch screens the first tap arms the controls, so a
 * finger scrolling past the viewer scrolls the page.
 */

const FOV = 40
const AUTO_ROTATE_SPEED = 1.6

type Phase = { kind: 'loading'; progress: number | null } | { kind: 'ready' } | { kind: 'error'; message: string }

interface Handle {
  reset: () => void
  setArmed: (on: boolean) => void
}

/** The GLB bytes, with download progress when the size is known. API errors come back as JSON with plain text. */
async function fetchModel(url: string, signal: AbortSignal, onProgress: (p: number | null) => void): Promise<ArrayBuffer> {
  let res: Response
  try {
    res = await fetch(url, { signal })
  } catch (e) {
    if (signal.aborted) throw e
    throw new Error('Could not download the 3D model. Check your connection.', { cause: e })
  }
  if (!res.ok) {
    let msg = `The 3D model could not be loaded (${res.status}).`
    try {
      const j = (await res.json()) as { error?: unknown }
      if (typeof j.error === 'string') msg = j.error
    } catch {
      // not JSON
    }
    throw new Error(msg)
  }
  const total = Number(res.headers.get('content-length')) || 0
  if (!res.body || !total) return res.arrayBuffer()
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let loaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    loaded += value.length
    onProgress(Math.min(1, loaded / total))
  }
  const out = new Uint8Array(loaded)
  let o = 0
  for (const c of chunks) {
    out.set(c, o)
    o += c.length
  }
  return out.buffer
}

/**
 * A round dot (points are squares otherwise): white everywhere, the disc in the alpha only. A canvas-drawn dot is
 * black outside the disc, which the smaller mipmaps (small dots) blend into a dark rim around every point.
 */
function dotTexture(): DataTexture {
  const n = 64
  const data = new Uint8Array(n * n * 4).fill(255)
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const edge = n / 2 - 0.5 - Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) // > 0 inside, 1 px soft edge
      data[(y * n + x) * 4 + 3] = Math.round(255 * Math.min(1, Math.max(0, edge)))
    }
  const t = new DataTexture(data, n, n, RGBAFormat)
  t.colorSpace = SRGBColorSpace
  t.generateMipmaps = true
  t.minFilter = LinearMipmapLinearFilter
  t.magFilter = LinearFilter
  t.needsUpdate = true
  return t
}

const prefersReducedMotion = (): boolean => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

type Positions = BufferGeometry['attributes'][string]

/** The world-space points of several objects as one list: their count and a reader of point i. */
function worldPoints(parts: Array<{ obj: Object3D; pos: Positions }>) {
  const offsets: number[] = []
  let count = 0
  for (const p of parts) {
    offsets.push(count)
    count += p.pos.count
  }
  const v = new Vector3()
  const at = (i: number, out: [number, number, number]) => {
    let k = parts.length - 1
    while (k > 0 && offsets[k] > i) k--
    const p = parts[k]
    v.fromBufferAttribute(p.pos, i - offsets[k]).applyMatrix4(p.obj.matrixWorld)
    out[0] = v.x
    out[1] = v.y
    out[2] = v.z
  }
  return { count, at }
}

function disposeTree(root: Object3D) {
  root.traverse((o) => {
    const m = o as Partial<Mesh>
    ;(m.geometry as BufferGeometry | undefined)?.dispose()
    const mat = m.material as Material | Material[] | undefined
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose())
    else mat?.dispose()
  })
}

export default function ModelViewer({ url, label, ratio = '4 / 3' }: { url: string; label: string; ratio?: string }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const handle = useRef<Handle | null>(null)
  const [phase, setPhase] = useState<Phase>({ kind: 'loading', progress: null })
  const [attempt, setAttempt] = useState(0)
  const [rotating, setRotating] = useState(() => !prefersReducedMotion())
  // touch screens: controls start off so the page scrolls; a tap arms them
  const [touch] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true)
  const [armed, setArmed] = useState(false)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let disposed = false
    const ac = new AbortController()

    let renderer: WebGLRenderer
    try {
      renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })
    } catch {
      queueMicrotask(() => !disposed && setPhase({ kind: 'error', message: 'This browser cannot show 3D models (WebGL is turned off or not supported).' }))
      return () => {
        disposed = true
      }
    }
    // scan colours are stored as sRGB bytes and the points are unlit: write them to the screen as they are
    renderer.outputColorSpace = LinearSRGBColorSpace
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setClearColor(0x000000, 0)
    const canvas = renderer.domElement
    canvas.style.display = 'block'
    canvas.style.width = '100%'
    canvas.style.height = '100%'
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', label)
    host.appendChild(canvas)

    const scene = new Scene()
    const camera = new PerspectiveCamera(FOV, 4 / 3, 0.01, 1000)
    const controls = new OrbitControls(camera, canvas)
    controls.enableDamping = true
    controls.dampingFactor = 0.08
    controls.enablePan = false
    const reduced = prefersReducedMotion()
    controls.autoRotate = !reduced
    controls.autoRotateSpeed = AUTO_ROTATE_SPEED
    const arm = (on: boolean) => {
      controls.enabled = on
      canvas.style.touchAction = on ? 'none' : 'auto'
    }
    arm(!touch)

    const dot = dotTexture()
    const world = new Group()
    scene.add(world)
    scene.add(new AmbientLight(0xffffff, 1.4))
    const sun = new DirectionalLight(0xffffff, 1.6)
    sun.position.set(1, 2, 3)
    scene.add(sun)

    // ---- render on demand: while on screen and the view is moving ----
    let frame = 0
    let last = 0
    let dragging = false
    let onScreen = true
    let ready = false
    const tick = (t: number) => {
      frame = 0
      if (disposed || !ready || !onScreen || document.hidden) return
      const dt = last ? Math.min(0.1, (t - last) / 1000) : 1 / 60
      last = t
      const moved = controls.update(dt)
      renderer.render(scene, camera)
      if (controls.autoRotate || moved || dragging) frame = requestAnimationFrame(tick)
      else last = 0
    }
    const kick = () => {
      if (!frame && !disposed) frame = requestAnimationFrame(tick)
    }
    controls.addEventListener('change', kick)
    controls.addEventListener('start', () => {
      dragging = true
      if (controls.autoRotate) {
        controls.autoRotate = false
        setRotating(false)
      }
      kick()
    })
    controls.addEventListener('end', () => {
      dragging = false
      kick()
    })

    // the page keeps scrolling over the viewer; Ctrl / Cmd + scroll zooms the model
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) e.stopPropagation()
    }
    host.addEventListener('wheel', onWheel, { capture: true })

    let home = { pos: new Vector3(0, 0, 3), dist: 3 }
    // the dots' world diameter, once a point cloud is loaded; their material size also depends on the viewer's height
    let dots: { materials: PointsMaterial[]; diameter: number } | null = null
    const sizeDots = () => {
      if (!dots) return
      // a viewer without a height yet (hidden) is sized again by the resize observer
      const size = pointsMaterialSize(dots.diameter, { fovDeg: FOV, heightPx: host.clientHeight || 300, distance: home.pos.length(), minPx: touch ? POINT_MIN_PX_TOUCH : POINT_MIN_PX })
      for (const m of dots.materials) m.size = size
    }
    const resize = () => {
      const w = host.clientWidth
      const h = host.clientHeight
      if (!w || !h) return
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      sizeDots()
      kick()
    }
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null
    ro?.observe(host)
    resize()
    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver((es) => {
            onScreen = es.some((x) => x.isIntersecting)
            if (onScreen) kick()
          })
        : null
    io?.observe(host)
    const onVisible = () => !document.hidden && kick()
    document.addEventListener('visibilitychange', onVisible)

    handle.current = {
      reset: () => {
        camera.position.copy(home.pos)
        controls.target.set(0, 0, 0)
        controls.autoRotate = !reduced
        setRotating(controls.autoRotate)
        controls.update()
        kick()
      },
      setArmed: (on) => {
        arm(on)
        kick()
      },
    }

    void (async () => {
      try {
        const buf = await fetchModel(url, ac.signal, (p) => !disposed && setPhase({ kind: 'loading', progress: p }))
        if (disposed) return
        const gltf = await new GLTFLoader().parseAsync(buf, '')
        if (disposed) {
          disposeTree(gltf.scene)
          return
        }
        const root = gltf.scene
        root.updateMatrixWorld(true)
        const clouds: Points[] = []
        root.traverse((o) => {
          if ((o as Points).isPoints) clouds.push(o as Points)
        })
        // frame the model: robust centre and radius over all points (world space)
        const parts: Array<{ obj: Object3D; pos: Positions }> = []
        root.traverse((o) => {
          const g = (o as Partial<Mesh>).geometry as BufferGeometry | undefined
          const pos = g?.getAttribute('position')
          if (pos) parts.push({ obj: o, pos: pos as Positions })
        })
        const all = worldPoints(parts)
        const frameOf = robustFrame(all.count, all.at)
        if (!frameOf) throw new Error('This 3D model is empty.')
        const { center, radius } = frameOf
        root.position.set(-center[0], -center[1], -center[2])
        world.add(root)

        const dist = fitDistance(radius, FOV, camera.aspect || 4 / 3)
        home = { pos: new Vector3(0, radius * 0.35, dist), dist }

        // dots as wide as the gaps between the cloud's points (measured on its surface; else guessed from the radius)
        if (clouds.length) {
          const pts = worldPoints(clouds.flatMap((c) => {
            const pos = c.geometry.getAttribute('position') as Positions | undefined
            return pos ? [{ obj: c, pos }] : []
          }))
          const surface = cloudSurface(pts.count, pts.at)
          const diameter = surface ? pointDiameter(surface) : pointSize(radius, pts.count, FOV) * Math.tan(((FOV / 2) * Math.PI) / 180)
          const materials = clouds.map((c) => {
            const old = c.material
            const m = new PointsMaterial({
              sizeAttenuation: true,
              vertexColors: !!c.geometry.getAttribute('color'),
              map: dot,
              alphaTest: 0.5,
            })
            c.material = m
            if (Array.isArray(old)) old.forEach((x) => x.dispose())
            else old.dispose()
            return m
          })
          dots = { materials, diameter }
          sizeDots()
        }
        camera.position.copy(home.pos)
        camera.near = Math.max(dist / 200, 1e-4)
        camera.far = dist * 50
        camera.updateProjectionMatrix()
        controls.target.set(0, 0, 0)
        controls.minDistance = dist * 0.2
        controls.maxDistance = dist * 4
        controls.update()
        ready = true
        setPhase({ kind: 'ready' })
        kick()
      } catch (e) {
        if (disposed || ac.signal.aborted) return
        console.error(e)
        const message = e instanceof Error && e.message && !/JSON|Unexpected|glTF|buffer/i.test(e.message) ? e.message : 'This 3D model could not be read.'
        setPhase({ kind: 'error', message })
      }
    })()

    return () => {
      disposed = true
      ac.abort()
      if (frame) cancelAnimationFrame(frame)
      handle.current = null
      ro?.disconnect()
      io?.disconnect()
      document.removeEventListener('visibilitychange', onVisible)
      host.removeEventListener('wheel', onWheel, { capture: true })
      controls.dispose()
      disposeTree(world)
      dot.dispose()
      renderer.dispose()
      renderer.forceContextLoss() // browsers keep only a few WebGL contexts: free this one now
      canvas.remove()
    }
  }, [url, attempt, label, touch])

  const setControls = (on: boolean) => {
    setArmed(on)
    handle.current?.setArmed(on)
  }
  const pct = phase.kind === 'loading' && phase.progress !== null ? Math.round(phase.progress * 100) : null

  return (
    <Box
      sx={(t) => ({
        position: 'relative',
        aspectRatio: ratio,
        width: '100%',
        overflow: 'hidden',
        backgroundImage:
          t.palette.mode === 'dark'
            ? `radial-gradient(ellipse 80% 70% at 50% 40%, ${alpha('#ffffff', 0.09)} 0%, ${alpha('#ffffff', 0)} 70%), linear-gradient(180deg, #1b1626 0%, #0f0c17 100%)`
            : `radial-gradient(ellipse 80% 70% at 50% 40%, ${alpha('#ffffff', 0.95)} 0%, ${alpha('#ffffff', 0)} 70%), linear-gradient(180deg, #eeeaf6 0%, #dcd6ea 100%)`,
      })}
    >
      <Box ref={hostRef} sx={{ position: 'absolute', inset: 0, cursor: armed || !touch ? 'grab' : 'default', '&:active': { cursor: armed || !touch ? 'grabbing' : 'default' } }} />

      {phase.kind === 'loading' && (
        <Stack spacing={1} sx={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', px: 4, pointerEvents: 'none' }}>
          <ThreeSixtyIcon sx={{ fontSize: 40, color: 'text.secondary', opacity: 0.7 }} />
          <Typography variant="body2" color="text.secondary" aria-live="polite">
            Loading the 3D model{pct !== null ? ` · ${pct}%` : '…'}
          </Typography>
          <LinearProgress variant={pct !== null ? 'determinate' : 'indeterminate'} value={pct ?? undefined} sx={{ width: '60%', maxWidth: 220, borderRadius: 2 }} />
        </Stack>
      )}

      {phase.kind === 'error' && (
        <Stack spacing={1.5} sx={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', px: 3, textAlign: 'center' }}>
          <Typography variant="body2" color="text.secondary" role="alert">{phase.message}</Typography>
          <Button size="small" variant="outlined" onClick={() => {
              setPhase({ kind: 'loading', progress: null })
              setArmed(false)
              setAttempt((n) => n + 1)
            }}>
            Try again
          </Button>
        </Stack>
      )}

      {phase.kind === 'ready' && touch && !armed && (
        <Box
          component="button"
          type="button"
          onClick={() => setControls(true)}
          aria-label="Rotate the 3D model"
          sx={{ position: 'absolute', inset: 0, border: 0, p: 0, m: 0, background: 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', pb: 1.5 }}
        >
          <Chip icon={<TouchAppIcon />} label="Tap to rotate" size="small" sx={(t) => ({ bgcolor: alpha(t.palette.background.paper, 0.85), backdropFilter: 'blur(8px)', fontWeight: 700, pointerEvents: 'none' })} />
        </Box>
      )}

      {phase.kind === 'ready' && (
        <Stack direction="row" spacing={0.5} sx={{ position: 'absolute', right: 8, bottom: 8, alignItems: 'center' }}>
          {touch && armed && (
            <Button size="small" variant="contained" color="inherit" onClick={() => setControls(false)} sx={(t) => ({ bgcolor: alpha(t.palette.background.paper, 0.85), color: 'text.primary', boxShadow: 'none' })}>
              Done
            </Button>
          )}
          {(!touch || armed) && (
            <Tooltip title={rotating ? 'Reset view' : 'Reset view and spin'}>
              <IconButton size="small" aria-label="Reset the 3D view" onClick={() => handle.current?.reset()} sx={(t) => ({ bgcolor: alpha(t.palette.background.paper, 0.75), '&:hover': { bgcolor: alpha(t.palette.background.paper, 0.95) } })}>
                <RestartAltIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
        </Stack>
      )}
      {phase.kind === 'ready' && !touch && (
        <Typography variant="caption" color="text.secondary" sx={{ position: 'absolute', left: 10, bottom: 8, pointerEvents: 'none', opacity: 0.85 }}>
          Drag to rotate · Ctrl + scroll to zoom
        </Typography>
      )}
    </Box>
  )
}
