import { useEffect, useSyncExternalStore } from 'react'
import { useTheme } from '@mui/material/styles'
// types only: erased from the build, so three.js is not pulled into this (main) chunk
import type { NetHandle, NetState } from './netEffect'

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

/** How long after the sign-up screen mounts three.js is loaded and the net starts: the screen paints first. */
const START_DELAY_MS = 150

/**
 * After the last NetBackground unmounts (the login), the net fades out at once (netEffect.ts FADE_OUT_MS) and stops
 * drawing; the canvas and its WebGL context wait this long for another one (React's StrictMode remount, a logout
 * right away) before they are destroyed.
 */
const LINGER_MS = 250

/**
 * One shared canvas for every NetBackground on the page, outside React (netEffect.ts appends it to <body>), so a
 * remount (StrictMode, a logout soon after a login) reuses it without a new WebGL context.
 */
interface Shared {
  /** NetBackgrounds mounted */
  users: number
  handle: NetHandle | null
  loading: boolean
  /** No WebGL2, the chunk failed to load, or the context was lost: the plain Backdrop for the rest of this page load. */
  dead: boolean
  state: NetState
  startTimer: number
  stopTimer: number
}

// in development the state outlives a hot update of this module (import.meta.hot.data), so the mounted screens and
// the new code agree on it
const shared: Shared = (import.meta.hot?.data.net as Shared | undefined) ?? {
  users: 0,
  handle: null,
  loading: false,
  dead: false,
  state: { mode: 'dark', reducedMotion: false },
  startTimer: 0,
  stopTimer: 0,
}

function start() {
  const s = shared
  if (s.dead || s.handle || s.loading || s.users === 0) return
  // no WebGL2 at all (three.js needs it): do not even download the effect
  if (typeof WebGL2RenderingContext === 'undefined') {
    s.dead = true
    return
  }
  s.loading = true
  import('./netEffect')
    .then(({ startNet }) => {
      s.loading = false
      if (s.users === 0 || s.dead || s.handle) return
      s.handle = startNet(s.state, () => {
        s.handle = null
        s.dead = true
      })
      if (!s.handle) s.dead = true
    })
    .catch(() => {
      s.loading = false
      s.dead = true
    })
}

function acquire() {
  const s = shared
  s.users++
  window.clearTimeout(s.stopTimer)
  if (s.handle) s.handle.show() // back within the linger: fades in again and draws on
  if (s.handle || s.loading || s.dead) return
  window.clearTimeout(s.startTimer)
  s.startTimer = window.setTimeout(start, START_DELAY_MS)
}

function release() {
  const s = shared
  s.users = Math.max(0, s.users - 1)
  if (s.users > 0) return
  window.clearTimeout(s.startTimer)
  window.clearTimeout(s.stopTimer)
  // after the rest of this effect pass, so a StrictMode remount (release, then acquire at once) does not flicker
  queueMicrotask(() => {
    if (s.users === 0) s.handle?.hide()
  })
  s.stopTimer = window.setTimeout(() => {
    if (s.users > 0) return
    s.handle?.destroy()
    s.handle = null
  }, LINGER_MS)
}

function setState(next: NetState) {
  shared.state = next
  shared.handle?.update(next)
}

// A hot update of this module or of netEffect.ts: free the old canvas and its WebGL context, then start one with the
// new code for the screens still mounted.
if (import.meta.hot) {
  import.meta.hot.data.net = shared
  import.meta.hot.dispose(() => {
    window.clearTimeout(shared.startTimer)
    shared.handle?.destroy()
    shared.handle = null
  })
  if (shared.users > 0) shared.startTimer = window.setTimeout(start, 0)
}

/** prefers-reduced-motion, live (a small matchMedia store: MUI's useMediaQuery would grow the startup chunk). */
const subscribeReducedMotion = (onChange: () => void) => {
  const mq = window.matchMedia?.(REDUCED_MOTION)
  mq?.addEventListener('change', onChange)
  return () => mq?.removeEventListener('change', onChange)
}
const reducedMotionNow = () => window.matchMedia?.(REDUCED_MOTION).matches === true

/**
 * The sign-up screen's "cyber space" background: drifting nodes joined by edges that fade with length (after Vanta.js's
 * NET effect; netEffect.ts, three.js in a lazy chunk, loaded only once this screen shows: the splash of a returning
 * visitor never loads it). A fixed full-viewport canvas behind the page and over the Backdrop, which stays underneath
 * as the fallback: no WebGL, a lost context or a failed download simply leave the Backdrop. Light-grey on the dark
 * theme, dark grey on the light theme, faint enough for the card and the text on top; one still frame with
 * prefers-reduced-motion; nothing drawn while the tab is hidden; fewer nodes and pixels on phones, at most 60 frames a
 * second. Renders nothing itself; after the last NetBackground unmounts (the login) the net fades out and the canvas
 * is freed.
 */
export function NetBackground() {
  const mode = useTheme().palette.mode
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, reducedMotionNow, () => false)
  // before acquire below, so the effect starts with the right colours and motion
  useEffect(() => {
    setState({ mode, reducedMotion })
  }, [mode, reducedMotion])
  useEffect(() => {
    acquire()
    return release
  }, [])
  return null
}
