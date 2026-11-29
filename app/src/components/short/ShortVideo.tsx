import { Box } from '@mui/material'
import type { SxProps, Theme } from '@mui/material'

/**
 * The finished short, looping silently. A WebM from MediaRecorder has no duration in its header, so the browser
 * reports Infinity until it has seen the end: on load, seek far past the end once, read the real duration, go back.
 * `onDuration` gets the length in seconds.
 */
export function ShortVideo({ src, label, onDuration, sx }: { src: string; label: string; onDuration?: (seconds: number) => void; sx?: SxProps<Theme> }) {
  const onLoaded = (v: HTMLVideoElement) => {
    if (Number.isFinite(v.duration) && v.duration > 0) {
      onDuration?.(v.duration)
      return
    }
    const done = () => {
      if (!Number.isFinite(v.duration)) return
      v.removeEventListener('durationchange', done)
      v.removeEventListener('timeupdate', done)
      onDuration?.(v.duration)
      v.currentTime = 0
      void v.play().catch(() => {})
    }
    v.addEventListener('durationchange', done)
    v.addEventListener('timeupdate', done)
    v.currentTime = Number.MAX_SAFE_INTEGER
  }
  return (
    <Box
      component="video"
      src={src}
      aria-label={label}
      playsInline
      muted
      loop
      autoPlay
      controls
      preload="auto"
      // React sets muted only as a property; iOS checks the attribute before it autoplays inline
      ref={(el: HTMLVideoElement | null) => {
        if (!el) return
        el.defaultMuted = true
        el.muted = true
        el.setAttribute('muted', '')
      }}
      onLoadedMetadata={(e) => onLoaded(e.currentTarget)}
      sx={[{ display: 'block', width: '100%', aspectRatio: '9 / 16', objectFit: 'cover', bgcolor: 'black' }, ...(Array.isArray(sx) ? sx : [sx])]}
    />
  )
}
