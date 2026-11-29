/**
 * Records a canvas animation in real time: canvas.captureStream + MediaRecorder. The browser encodes the video
 * itself (MP4 on Safari, WebM or MP4 on Chrome); nothing leaves the device.
 */
import { SHORT_BITS_PER_SECOND, pickShortMime } from './media'

/** Whether this browser can record a canvas at all (MediaRecorder, captureStream and a type from SHORT_MIME_TYPES). */
export function recorderSupport(): { ok: true; mime: string } | { ok: false } {
  if (typeof MediaRecorder === 'undefined' || typeof HTMLCanvasElement === 'undefined' || typeof HTMLCanvasElement.prototype.captureStream !== 'function')
    return { ok: false }
  const mime = pickShortMime((t) => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(t))
  return mime ? { ok: true, mime } : { ok: false }
}

export interface RecordOptions {
  canvas: HTMLCanvasElement
  /** Draw the frame at t seconds. Called once per display frame while recording. */
  draw: (t: number) => void
  seconds: number
  fps: number
  mime: string
  bitsPerSecond?: number
  /** Aborting stops the recorder and its stream; the promise rejects with signal.reason. */
  signal: AbortSignal
  /** 0..1, at most about ten times a second. */
  onProgress?: (p: number) => void
}

/** How long the last frame is held after the end, so the encoder keeps it. */
const HOLD_MS = 300
/** In development, fewer frames drawn per second than this while recording logs a warning. */
const MIN_DEV_FPS = 25

const abortReason = (signal: AbortSignal): unknown => signal.reason ?? new DOMException('The recording was stopped.', 'AbortError')

/** Record `seconds` of the animation; resolves with the encoded video. */
export function recordCanvas(o: RecordOptions): Promise<Blob> {
  if (o.signal.aborted) return Promise.reject(abortReason(o.signal))
  const stream = o.canvas.captureStream(o.fps)
  const stopTracks = () => stream.getTracks().forEach((t) => t.stop())
  let rec: MediaRecorder
  try {
    rec = new MediaRecorder(stream, { mimeType: o.mime, videoBitsPerSecond: o.bitsPerSecond ?? SHORT_BITS_PER_SECOND })
  } catch (e) {
    stopTracks()
    return Promise.reject(e instanceof Error ? e : new Error('This browser cannot record video.'))
  }
  const chunks: Blob[] = []
  return new Promise<Blob>((resolve, reject) => {
    let raf = 0
    let settled = false
    let lastReport = -1
    // frames drawn while recording: the video has at most this many distinct frames
    let draws = 0
    const cleanup = () => {
      settled = true
      if (raf) cancelAnimationFrame(raf)
      o.signal.removeEventListener('abort', onAbort)
      stopTracks()
    }
    const fail = (e: unknown) => {
      if (settled) return
      cleanup()
      if (rec.state !== 'inactive') {
        try {
          rec.stop()
        } catch {
          // already stopping
        }
      }
      reject(e)
    }
    function onAbort() {
      fail(abortReason(o.signal))
    }
    o.signal.addEventListener('abort', onAbort)
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data)
    }
    rec.onerror = (e) => {
      const err = (e as Event & { error?: unknown }).error
      fail(err instanceof Error ? err : new Error('The browser stopped the recording.'))
    }
    rec.onstop = () => {
      if (settled) return
      cleanup()
      const type = rec.mimeType || o.mime
      // dev check: a frame that takes too long to draw makes a choppy video (it once ran at 7-10 fps)
      if (import.meta.env?.DEV && draws / o.seconds < MIN_DEV_FPS)
        console.warn(`short video: ${(draws / o.seconds).toFixed(1)} frames drawn per second while recording (want ${MIN_DEV_FPS}+): drawing a frame is too slow`)
      const blob = new Blob(chunks, { type })
      if (!blob.size) reject(new Error('The browser recorded an empty video.'))
      else resolve(blob)
    }

    let start = 0
    let endAt = 0
    const frame = (now: number) => {
      raf = 0
      if (settled) return
      if (!start) start = now
      const t = Math.min(o.seconds, (now - start) / 1000)
      try {
        o.draw(t)
        if (t < o.seconds) draws++
      } catch (e) {
        fail(e)
        return
      }
      const p = t / o.seconds
      if (o.onProgress && (p - lastReport >= 0.01 || p >= 1)) {
        lastReport = p
        o.onProgress(p)
      }
      if (t >= o.seconds) {
        // hold the last frame a moment so the recorder samples it, then stop
        if (!endAt) endAt = now
        if (now - endAt >= HOLD_MS) {
          if (rec.state !== 'inactive') rec.stop()
          return
        }
      }
      raf = requestAnimationFrame(frame)
    }
    try {
      o.draw(0)
      rec.start(1000)
    } catch (e) {
      fail(e)
      return
    }
    raf = requestAnimationFrame(frame)
  })
}
