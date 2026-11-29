import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { ResolvedMode } from '../../providers/theme'
import { SHORT_FPS, SHORT_SECONDS, shortSegments, type ShortCaption } from './captions'
import { loadShortAssets } from './assets'
import { createCompositor } from './compositor'
import { shortFilename } from './media'
import { recordCanvas, recorderSupport } from './record'
import { markPhotoKnown } from '../photoState'

/** What a short video is made from (ShortPage builds it from the chain data). Keep it memoised: a new one redraws the poster. */
export interface ShortInput {
  /** The Item PDA (base58). */
  item: string
  captions: ShortCaption[]
  mode: ResolvedMode
  /** The item photo URL (lib/photo.ts photoUrl), or null when the item is known to have none. */
  photoSrc: string | null
  /** The 3D model's URL (Scan3dView.modelPath), or null. */
  modelUrl: string | null
  /** For the file name. */
  name: string
}

export interface ShortVideoFile {
  blob: Blob
  /** Object URL of the blob, revoked when the video is replaced or the page closes. */
  url: string
  /** The same video as a File, made before any click, for navigator.share (iOS needs the call inside the tap). */
  file: File
  mime: string
  /** Set when the 3D scan could not be used, so the photo ran to the end card. */
  modelNote: string | null
}

export type ShortPhase =
  | { kind: 'idle' }
  | { kind: 'preparing' }
  | { kind: 'recording'; progress: number }
  | { kind: 'done'; video: ShortVideoFile }
  | { kind: 'error'; message: string }

/** Why a recording stopped early. */
class ShortStop extends Error {
  readonly why: 'cancel' | 'hidden' | 'unmount'
  constructor(why: 'cancel' | 'hidden' | 'unmount') {
    super(why)
    this.name = 'ShortStop'
    this.why = why
  }
}

export const NO_RECORDER_TEXT =
  'This browser cannot record video. Use Safari on iPhone (iOS 14.5 or later), or Chrome on Android or a computer.'
export const HIDDEN_TEXT = 'Recording stopped because the tab was hidden. Keep this tab open while the video is made, then try again.'
/** The poster: the frame at this time shows the name, the GENUINE line and the first fact. */
const POSTER_T = 2.4
const LOGO_SRC = '/icons/icon-192.png'

const iconPathsOf = (el: Element | null): string[] =>
  el ? Array.from(el.querySelectorAll('path'), (p) => p.getAttribute('d') ?? '').filter(Boolean) : []

/**
 * Make the short video on `canvasRef` (720 x 1280): start() loads fonts, photo and 3D scan, then records 15 s in
 * real time; the canvas is the live preview. cancel() stops it. Hiding the tab stops it too (browsers pause hidden
 * tabs, which would freeze the video). `iconRef`: an element holding the category icon's <svg>, drawn when there is no
 * photo. While idle the canvas shows a poster frame.
 */
export function useShortRender(canvasRef: RefObject<HTMLCanvasElement | null>, iconRef: RefObject<Element | null>, input: ShortInput | null) {
  const [phase, setPhase] = useState<ShortPhase>({ kind: 'idle' })
  const [posterTick, setPosterTick] = useState(0)
  const run = useRef<AbortController | null>(null)
  const [support] = useState(() => recorderSupport())

  // leaving the page stops a recording and frees the stream, the recorder and the 3D renderer
  useEffect(() => () => run.current?.abort(new ShortStop('unmount')), [])

  const url = phase.kind === 'done' ? phase.video.url : null
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url)
    },
    [url],
  )

  // the poster frame while idle (no 3D: just fonts and the photo)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !input) return
    const ac = new AbortController()
    loadShortAssets({ photoSrc: input.photoSrc, logoSrc: LOGO_SRC, modelUrl: null, iconPaths: iconPathsOf(iconRef.current), signal: ac.signal })
      .then((loaded) => {
        if (ac.signal.aborted) return
        // shared with every view of the item, like ItemPhoto does: an item without a photo answers 404
        if (input.photoSrc) markPhotoKnown(input.item, loaded.assets.photos.length > 0)
        if (run.current) return
        createCompositor(canvas, loaded.assets, { captions: input.captions, segments: shortSegments(false), mode: input.mode }).draw(POSTER_T)
      })
      .catch(() => {})
    return () => ac.abort()
  }, [canvasRef, iconRef, input, posterTick])

  const start = useCallback(async () => {
    const canvas = canvasRef.current
    if (!canvas || !input) return
    run.current?.abort(new ShortStop('cancel'))
    const ac = new AbortController()
    run.current = ac
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') ac.abort(new ShortStop('hidden'))
    }
    document.addEventListener('visibilitychange', onVisibility)
    let dispose = () => {}
    setPhase({ kind: 'preparing' })
    try {
      if (!support.ok) throw new Error(NO_RECORDER_TEXT)
      if (document.visibilityState === 'hidden') throw new ShortStop('hidden')
      const loaded = await loadShortAssets({
        photoSrc: input.photoSrc,
        logoSrc: LOGO_SRC,
        modelUrl: input.modelUrl,
        iconPaths: iconPathsOf(iconRef.current),
        signal: ac.signal,
      })
      dispose = loaded.dispose
      const segments = shortSegments(!!loaded.assets.model)
      const compositor = createCompositor(canvas, loaded.assets, { captions: input.captions, segments, mode: input.mode })
      setPhase({ kind: 'recording', progress: 0 })
      const blob = await recordCanvas({
        canvas,
        draw: compositor.draw,
        seconds: SHORT_SECONDS,
        fps: SHORT_FPS,
        mime: support.mime,
        signal: ac.signal,
        onProgress: (progress) => setPhase((p) => (p.kind === 'recording' ? { kind: 'recording', progress } : p)),
      })
      const mime = (blob.type || support.mime).split(';')[0]
      const file = new File([blob], shortFilename(input.name, mime), { type: mime })
      setPhase({ kind: 'done', video: { blob, url: URL.createObjectURL(blob), file, mime, modelNote: loaded.modelError } })
    } catch (e) {
      const stop = e instanceof ShortStop ? e : ac.signal.reason instanceof ShortStop ? ac.signal.reason : null
      // left the page, or a newer run took over
      if (stop?.why === 'unmount' || run.current !== ac) return
      if (stop?.why === 'cancel') {
        setPhase({ kind: 'idle' })
        setPosterTick((n) => n + 1)
      } else if (stop?.why === 'hidden') setPhase({ kind: 'error', message: HIDDEN_TEXT })
      else setPhase({ kind: 'error', message: e instanceof Error && e.message ? e.message : 'The video could not be made.' })
    } finally {
      document.removeEventListener('visibilitychange', onVisibility)
      dispose()
      if (run.current === ac) run.current = null
    }
  }, [canvasRef, iconRef, input, support])

  const cancel = useCallback(() => run.current?.abort(new ShortStop('cancel')), [])
  const reset = useCallback(() => {
    setPhase({ kind: 'idle' })
    setPosterTick((n) => n + 1)
  }, [])

  return { phase, start, cancel, reset, supported: support.ok }
}
