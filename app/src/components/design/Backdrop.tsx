import { useEffect, useMemo, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { Box } from '@mui/material'
import { useTheme } from '@mui/material/styles'
import type { Theme } from '@mui/material/styles'
import { PAGE_BG, backdropField, tokens, withAlpha } from '../../providers/theme'
import { BackdropContext, useBackdrop } from './useBackdrop'
import type { BackdropApi, BackdropRequest, BackdropTone } from './useBackdrop'

interface Entry extends BackdropRequest {
  owner: string
}

const PALETTE_TONES = ['primary', 'secondary', 'success', 'error', 'warning', 'info'] as const
type PaletteTone = (typeof PALETTE_TONES)[number]
const isPaletteTone = (v: string): v is PaletteTone => (PALETTE_TONES as readonly string[]).includes(v)
const toneColor = (theme: Theme, tone: BackdropTone | null): string | null =>
  !tone ? null : isPaletteTone(tone) ? theme.palette[tone].main : tone

/** url("...") with the characters that could end the CSS string percent-encoded. */
const cssUrl = (src: string) => `url("${src.replace(/["\\\n\r]/g, (ch) => encodeURIComponent(ch))}")`

/**
 * Holds the page backdrop and paints it: one fixed, full-viewport layer behind the app (z-index -1).
 * Mounted once by ThemeModeProvider; pages set the image with useBackdrop() / useItemBackdrop() / <SetBackdrop>.
 * Children are passed through untouched, so a backdrop change re-renders only the layer.
 */
export function BackdropProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<Entry[]>([])
  const api = useMemo<BackdropApi>(
    () => ({
      set: (owner, { src, tone }) =>
        setEntries((list) => {
          const i = list.findIndex((e) => e.owner === owner)
          if (i < 0) return [...list, { owner, src, tone }]
          if (list[i].src === src && list[i].tone === tone) return list
          const next = list.slice()
          next[i] = { owner, src, tone }
          return next
        }),
      clear: (owner) => setEntries((list) => (list.some((e) => e.owner === owner) ? list.filter((e) => e.owner !== owner) : list)),
    }),
    [],
  )
  const top = entries.length ? entries[entries.length - 1] : null

  return (
    <BackdropContext.Provider value={api}>
      <BackdropLayer src={top?.src ?? null} tone={top?.tone ?? null} />
      {children}
    </BackdropContext.Provider>
  )
}

/** JSX form of useBackdrop, for pages that prefer it: <SetBackdrop src={url} tone="error" />. Renders nothing. */
export function SetBackdrop({ src, tone }: { src?: string | null; tone?: BackdropTone | null }) {
  useBackdrop(src, tone)
  return null
}

/**
 * The layer itself. The element's own background is the brand field (PAGE_BG + soft radial light); ::before is the
 * photo (blurred 96 px, saturated, scaled past the edges so the blur does not fade them), ::after the legibility
 * tint. Both fade in once the image has loaded (no fade with prefers-reduced-motion) and stay off when it fails.
 * Static, so the browser rasterises the blur once; scrolling only composites it.
 */
function BackdropLayer({ src, tone }: { src: string | null; tone: BackdropTone | null }) {
  const theme = useTheme()
  const mode = theme.palette.mode
  // the last image that loaded: kept while a new one loads, so the old one fades out instead of vanishing
  const [loaded, setLoaded] = useState<string | null>(null)

  useEffect(() => {
    if (!src) return
    let alive = true
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => {
      if (alive) setLoaded(src)
    }
    img.src = src
    return () => {
      alive = false
      img.onload = null
    }
  }, [src])

  const on = !!src && loaded === src
  const color = toneColor(theme, tone)
  const t = tokens(mode)
  const tint = `linear-gradient(${t.backdropTint}, ${t.backdropTint})`
  const style = {
    backgroundImage: backdropField(mode, color),
    '--halisi-bd-img': loaded ? cssUrl(loaded) : 'none',
    '--halisi-bd-tint': color ? `radial-gradient(ellipse 90% 60% at 50% 0%, ${withAlpha(color, t.toneGlow)}, ${withAlpha(color, 0)} 70%), ${tint}` : tint,
    '--halisi-bd-filter': t.backdropFilter,
  } as CSSProperties

  return (
    <Box
      aria-hidden
      data-halisi-backdrop={on ? 'image' : 'field'}
      style={style}
      sx={{
        position: 'fixed',
        inset: 0,
        height: '100lvh', // iOS: still covers the screen while the toolbar collapses
        zIndex: -1,
        pointerEvents: 'none',
        overflow: 'hidden',
        contain: 'strict',
        backgroundColor: PAGE_BG[mode],
        '&::before, &::after': {
          content: '""',
          position: 'absolute',
          opacity: 0,
          transition: 'opacity 700ms ease',
        },
        '&::before': {
          inset: '-12%',
          backgroundImage: 'var(--halisi-bd-img)',
          backgroundSize: 'cover',
          backgroundPosition: 'center',
          filter: 'var(--halisi-bd-filter)',
          transform: 'translateZ(0)',
        },
        '&::after': { inset: 0, backgroundImage: 'var(--halisi-bd-tint)' },
        '&[data-halisi-backdrop="image"]::before, &[data-halisi-backdrop="image"]::after': { opacity: 1 },
        '@media (prefers-reduced-motion: reduce)': { '&::before, &::after': { transition: 'none' } },
        // reduced transparency: the brand field only, no photo showing through
        '@media (prefers-reduced-transparency: reduce)': { '&::before, &::after': { display: 'none' } },
        '@media print': { display: 'none' },
      }}
    />
  )
}
