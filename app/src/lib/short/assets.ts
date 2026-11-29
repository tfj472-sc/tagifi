/**
 * Everything a short video draws, loaded before the first frame: the caption fonts, the item photo, the TagiFi icon
 * and (lazily, with three.js) the 3D scan. A photo or model that cannot be loaded is left out, not fatal.
 */
import { SHORT_FONTS, type ShortAssets, type ShortImage } from './compositor'
import type { Turntable } from './turntable'

/** Size of the 3D render: the media card is 600 px square in the video. */
export const MODEL_SIZE = 600

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms))

/** Wait for the caption fonts (EB Garamond), at most a few seconds: offline, the frames use the serif fallback. */
export async function loadShortFonts(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return
  try {
    await Promise.race([Promise.all(SHORT_FONTS.map((f) => document.fonts.load(f))).then(() => document.fonts.ready), sleep(5000)])
  } catch {
    // a font that cannot load: the fallback serif draws the captions
  }
}

/** A same-origin image (no canvas taint), or null when it does not load (an item without a photo answers 404). */
export function loadImage(src: string): Promise<ShortImage | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => resolve(img.naturalWidth && img.naturalHeight ? { image: img, width: img.naturalWidth, height: img.naturalHeight } : null)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

export interface LoadedShortAssets {
  assets: ShortAssets
  /** Why the 3D scan is left out, when it could not be loaded. */
  modelError: string | null
  /** Free the WebGL context and three.js objects. */
  dispose: () => void
}

export async function loadShortAssets(o: {
  photoSrc: string | null
  logoSrc: string
  modelUrl: string | null
  iconPaths: string[]
  signal: AbortSignal
}): Promise<LoadedShortAssets> {
  const [, photo, logo] = await Promise.all([loadShortFonts(), o.photoSrc ? loadImage(o.photoSrc) : Promise.resolve(null), loadImage(o.logoSrc)])
  if (o.signal.aborted) throw o.signal.reason
  let turntable: Turntable | null = null
  let modelError: string | null = null
  if (o.modelUrl) {
    try {
      const { loadTurntable } = await import('./turntable')
      turntable = await loadTurntable(o.modelUrl, MODEL_SIZE, o.signal)
    } catch (e) {
      if (o.signal.aborted) throw o.signal.reason
      modelError = e instanceof Error && e.name === 'TurntableError' ? e.message : 'The 3D scan could not be loaded.'
    }
  }
  if (o.signal.aborted) {
    turntable?.dispose()
    throw o.signal.reason
  }
  return {
    assets: { photos: photo ? [photo] : [], logo, iconPaths: o.iconPaths, model: turntable },
    modelError,
    dispose: () => turntable?.dispose(),
  }
}
