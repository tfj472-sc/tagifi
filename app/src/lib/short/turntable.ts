/**
 * One turntable turn of an item's 3D scan (a coloured point-cloud GLB) for the short video: an off-screen three.js
 * renderer (preserveDrawingBuffer, so the compositor can drawImage its canvas right after each render). Same model
 * handling as components/scan3d/ModelViewer.tsx: robust framing, round point sprites sized from the cloud's density,
 * vertex colours written to the screen as they are. Imported lazily (ShortPage), so three.js loads only there.
 */
import {
  AmbientLight,
  CanvasTexture,
  DirectionalLight,
  Group,
  LinearSRGBColorSpace,
  PerspectiveCamera,
  Points,
  PointsMaterial,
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
import { fitDistance, pointSize, robustFrame } from '../pointCloud'

const FOV = 40
/** Camera height over the item's centre, in radii: the slight top-down tilt of a product turntable. */
const LIFT = 0.38
/** The tilt rocks by this much (radians) over the turn, so the top and the sides both show. */
const ROCK = 0.07

export interface Turntable {
  /** The rendered square frame (size x size, transparent background). */
  canvas: HTMLCanvasElement
  /** Render the model turned by `progress` (0..1) of one full turn. */
  render: (progress: number) => void
  dispose: () => void
}

export class TurntableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'TurntableError'
  }
}

async function fetchGlb(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  let res: Response
  try {
    res = await fetch(url, { signal })
  } catch (e) {
    if (signal.aborted) throw e
    throw new TurntableError('Could not download the 3D scan.', { cause: e })
  }
  if (!res.ok) throw new TurntableError(`The 3D scan could not be loaded (${res.status}).`)
  return res.arrayBuffer()
}

function dotTexture(): CanvasTexture | null {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')
  if (!g) return null
  g.beginPath()
  g.arc(32, 32, 30, 0, Math.PI * 2)
  g.fillStyle = '#fff'
  g.fill()
  const t = new CanvasTexture(c)
  t.colorSpace = SRGBColorSpace
  return t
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

/** Download and frame the model at `url` (a Scan3dView's modelPath). Throws TurntableError when it cannot be shown. */
export async function loadTurntable(url: string, size: number, signal: AbortSignal): Promise<Turntable> {
  const buf = await fetchGlb(url, signal)
  if (signal.aborted) throw signal.reason
  let renderer: WebGLRenderer
  try {
    renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' })
  } catch (e) {
    throw new TurntableError('This browser cannot draw 3D (WebGL is turned off or not supported).', { cause: e })
  }
  const dot = dotTexture()
  const spin = new Group()
  const tilt = new Group()
  tilt.add(spin)
  const release = () => {
    disposeTree(spin)
    dot?.dispose()
    renderer.dispose()
    renderer.forceContextLoss() // browsers keep only a few WebGL contexts: free this one now
  }
  try {
    renderer.outputColorSpace = LinearSRGBColorSpace
    renderer.setPixelRatio(1)
    renderer.setSize(size, size, false)
    renderer.setClearColor(0x000000, 0)

    let gltf: Awaited<ReturnType<GLTFLoader['parseAsync']>>
    try {
      gltf = await new GLTFLoader().parseAsync(buf, '')
    } catch (e) {
      throw new TurntableError('This 3D scan could not be read.', { cause: e })
    }
    const root = gltf.scene
    spin.add(root)
    if (signal.aborted) throw signal.reason
    root.updateMatrixWorld(true)

    const parts: Array<{ obj: Object3D; pos: BufferGeometry['attributes'][string] }> = []
    const clouds: Points[] = []
    root.traverse((o) => {
      if ((o as Points).isPoints) clouds.push(o as Points)
      const pos = ((o as Partial<Mesh>).geometry as BufferGeometry | undefined)?.getAttribute('position')
      if (pos) parts.push({ obj: o, pos: pos as BufferGeometry['attributes'][string] })
    })
    const offsets: number[] = []
    let total = 0
    for (const p of parts) {
      offsets.push(total)
      total += p.pos.count
    }
    const v = new Vector3()
    const frame = robustFrame(total, (i, out) => {
      let k = parts.length - 1
      while (k > 0 && offsets[k] > i) k--
      const p = parts[k]
      v.fromBufferAttribute(p.pos, i - offsets[k]).applyMatrix4(p.obj.matrixWorld)
      out[0] = v.x
      out[1] = v.y
      out[2] = v.z
    })
    if (!frame) throw new TurntableError('This 3D scan is empty.')
    const { center, radius } = frame
    const nPoints = clouds.reduce((s, c) => s + c.geometry.getAttribute('position').count, 0)
    for (const c of clouds) {
      const old = c.material
      c.material = new PointsMaterial({
        size: pointSize(radius, nPoints, FOV),
        sizeAttenuation: true,
        vertexColors: !!c.geometry.getAttribute('color'),
        map: dot ?? undefined,
        alphaTest: dot ? 0.5 : 0,
      })
      if (Array.isArray(old)) old.forEach((m) => m.dispose())
      else old.dispose()
    }
    root.position.set(-center[0], -center[1], -center[2])

    const scene = new Scene()
    scene.add(tilt)
    scene.add(new AmbientLight(0xffffff, 1.4))
    const sun = new DirectionalLight(0xffffff, 1.6)
    sun.position.set(1, 2, 3)
    scene.add(sun)
    const dist = fitDistance(radius, FOV, 1)
    const camera = new PerspectiveCamera(FOV, 1, Math.max(dist / 200, 1e-4), dist * 50)
    camera.position.set(0, radius * LIFT, dist)
    camera.lookAt(0, 0, 0)

    let disposed = false
    return {
      canvas: renderer.domElement,
      render: (progress) => {
        if (disposed) return
        const p = Math.min(1, Math.max(0, progress))
        spin.rotation.y = p * Math.PI * 2
        tilt.rotation.x = Math.sin(p * Math.PI * 2) * ROCK
        renderer.render(scene, camera)
      },
      dispose: () => {
        if (disposed) return
        disposed = true
        release()
      },
    }
  } catch (e) {
    release()
    throw e
  }
}
