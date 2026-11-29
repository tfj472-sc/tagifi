import { alpha, createTheme } from '@mui/material/styles'
import type { CSSObject, Shadows, Theme } from '@mui/material/styles'
import type { AlertColor } from '@mui/material/Alert'

/**
 * TagiFi theme (internal name Halisi): light / dark "frosted glass" over a blurred backdrop.
 *
 * Mood: an event page. A big, heavily blurred backdrop made from the item's photo (components/design/Backdrop.tsx,
 * or a calm Solana purple / green field without a photo), frosted translucent cards with 1 px hairline borders and
 * almost no shadow, generous spacing, muted metadata, pill buttons where only the key action is solid.
 *
 * - makeTheme(mode) builds the MUI theme. Paper, Card, AppBar, Dialog, Menu / Popover, Drawer, Alert, the outlined /
 *   filled TextField, Button and Chip are styled through component overrides, so plain MUI components need nothing.
 * - glassSx(mode) is the same surface for custom boxes: <Box sx={(t) => glassSx(t.palette.mode)} />.
 *   components/design/ has ready-made primitives on top of it (GlassCard, MetaRow, PillButton, SectionHeader, ItemHero).
 * - Where backdrop-filter is unsupported, or the user asks for reduced transparency, surfaces fall back to an
 *   almost opaque background so text stays readable.
 * - Contrast: body text (ink) and secondary text (ink2) stay >= 4.5:1 (WCAG AA) on the tinted backdrop even over a
 *   pure black (light mode) or pure white (dark mode) photo; on glass cards the margin is larger.
 * - The theme also sets CSS variables (--halisi-*) on :root; app/src/theme.css uses them for the wallet adapter.
 */

export type ResolvedMode = 'light' | 'dark'

/** Solana brand colours */
export const BRAND = { purple: '#9945FF', green: '#14F195' } as const

/** Page background per mode; also the browser UI colour (meta theme-color) and the base under the backdrop. */
export const PAGE_BG: Record<ResolvedMode, string> = { light: '#f7f5fc', dark: '#0e0b16' }

/** Corner radii in px. Use them as strings in sx (`${RADIUS.card}px`): a bare number in sx is scaled by shape.borderRadius. */
export const RADIUS = { card: 18, dialog: 22, menu: 14, media: 20, input: 12, tile: 10, pill: 999 } as const

// EB Garamond (Google Fonts, loaded in index.html) with serif fallbacks. Its small x-height needs a larger base
// size than a sans-serif to stay readable on phones (see typography.fontSize below).
const FONT = '"EB Garamond", Garamond, "Iowan Old Style", "Palatino Linotype", Georgia, "Times New Roman", serif'

/** backdrop-filter of every glass surface: strong blur and a little extra colour from what is behind */
const BLUR = 'blur(28px) saturate(180%)'
const NO_BACKDROP = '@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))'
const REDUCED_TRANSPARENCY = '@media (prefers-reduced-transparency: reduce)'

interface Tokens {
  ink: string // body text
  ink2: string // secondary / metadata text (AA on the backdrop)
  ink3: string // icons and other non-text marks (>= 3:1)
  glass: string // cards, papers
  glassStrong: string // dialogs, menus: things that sit on top of other content
  glassBar: string // the sticky header, which content scrolls under
  solid: string // fallback when backdrop-filter is unavailable
  border: string // 1 px hairline
  borderStrong: string // hairline of outlined buttons and chips
  inputBorder: string
  fill: string // faint neutral fill: icon tiles, quiet chips, card label strips
  hover: string
  shadow: string // cards: almost none
  shadowFloat: string // menus, dialogs, the media frame: soft and wide
  overlay: string // behind modal dialogs
  backdropTint: string // over the blurred photo, for legibility
  backdropFilter: string // on the photo itself
  toneGlow: number // opacity of a tone's glow over the tinted photo (kept low enough for AA)
}

const TOKENS: Record<ResolvedMode, Tokens> = {
  light: {
    ink: '#16121f',
    ink2: 'rgba(22, 18, 31, 0.72)',
    ink3: 'rgba(22, 18, 31, 0.56)',
    glass: 'rgba(255, 255, 255, 0.5)',
    glassStrong: 'rgba(255, 255, 255, 0.8)',
    glassBar: 'rgba(255, 255, 255, 0.55)',
    solid: '#fbfaff',
    border: 'rgba(22, 18, 31, 0.09)',
    borderStrong: 'rgba(22, 18, 31, 0.16)',
    inputBorder: 'rgba(22, 18, 31, 0.3)',
    fill: 'rgba(22, 18, 31, 0.045)',
    hover: 'rgba(22, 18, 31, 0.06)',
    shadow: '0 1px 2px rgba(30, 16, 60, 0.04)',
    shadowFloat: '0 2px 6px rgba(30, 16, 60, 0.06), 0 16px 48px rgba(30, 16, 60, 0.14)',
    overlay: 'rgba(24, 14, 46, 0.24)',
    backdropTint: 'rgba(248, 246, 252, 0.7)',
    backdropFilter: 'blur(96px) saturate(170%) brightness(1.06)',
    toneGlow: 0.06,
  },
  dark: {
    ink: '#f5f2fb',
    ink2: 'rgba(245, 242, 251, 0.72)',
    ink3: 'rgba(245, 242, 251, 0.56)',
    glass: 'rgba(22, 17, 34, 0.46)',
    glassStrong: 'rgba(26, 21, 39, 0.84)',
    glassBar: 'rgba(14, 11, 22, 0.52)',
    solid: '#1a1527',
    border: 'rgba(255, 255, 255, 0.09)',
    borderStrong: 'rgba(255, 255, 255, 0.18)',
    inputBorder: 'rgba(255, 255, 255, 0.28)',
    fill: 'rgba(255, 255, 255, 0.06)',
    hover: 'rgba(255, 255, 255, 0.08)',
    shadow: '0 1px 2px rgba(0, 0, 0, 0.18)',
    shadowFloat: '0 2px 8px rgba(0, 0, 0, 0.3), 0 20px 56px rgba(0, 0, 0, 0.5)',
    overlay: 'rgba(4, 2, 10, 0.5)',
    backdropTint: 'rgba(13, 10, 21, 0.7)',
    backdropFilter: 'blur(96px) saturate(160%) brightness(0.85)',
    toneGlow: 0.08,
  },
}

/** The design tokens of a mode, for components that draw their own surfaces (components/design/*). */
export const tokens = (mode: ResolvedMode): Readonly<Tokens> => TOKENS[mode]

/**
 * `color` at opacity `a`. MUI's alpha() handles #hex, rgb(), hsl() and color(); anything else (a named colour,
 * a CSS variable) goes through color-mix().
 */
export function withAlpha(color: string, a: number): string {
  try {
    return alpha(color, a)
  } catch {
    return `color-mix(in srgb, ${color} ${Math.round(a * 100)}%, transparent)`
  }
}

/**
 * The calm brand field shown when the backdrop has no photo: soft Solana purple and green light, or soft light in
 * `tone` (any CSS colour) when one is given. A background-image value, painted over PAGE_BG.
 */
export function backdropField(mode: ResolvedMode, tone?: string | null): string {
  const dark = mode === 'dark'
  const a = tone ?? BRAND.purple
  const b = tone ? BRAND.purple : BRAND.green
  const glow = (c: string, o: number, shape: string) => `radial-gradient(${shape}, ${withAlpha(c, o)} 0%, ${withAlpha(c, 0)} 70%)`
  return [
    glow(a, dark ? 0.26 : 0.2, 'ellipse 70% 55% at 8% 0%'),
    glow(b, dark ? (tone ? 0.12 : 0.1) : 0.16, 'ellipse 60% 50% at 96% 12%'),
    glow(a, dark ? 0.14 : 0.1, 'ellipse 70% 60% at 72% 100%'),
    glow(b, dark ? 0.07 : 0.1, 'ellipse 50% 45% at 0% 88%'),
  ].join(', ')
}

type GlassLevel = 'surface' | 'raised' | 'bar'

/**
 * Translucent background + blur + hairline border, with the opaque fallbacks. No radius or shadow.
 * The fallbacks change only the --glass-bg variable, never background-color itself: emotion emits at-rules after
 * the whole rule, so a fallback background-color would beat a component's own colour (a filled Alert, a Paper
 * with sx bgcolor) and put white text on a near-white surface.
 * (emotion adds -webkit-backdrop-filter by itself.)
 */
function glassBase(mode: ResolvedMode, level: GlassLevel = 'surface'): CSSObject {
  const t = TOKENS[mode]
  return {
    '--glass-bg': level === 'raised' ? t.glassStrong : level === 'bar' ? t.glassBar : t.glass,
    backgroundColor: 'var(--glass-bg)',
    backdropFilter: BLUR,
    border: `1px solid ${t.border}`,
    [NO_BACKDROP]: { '--glass-bg': t.solid },
    [REDUCED_TRANSPARENCY]: { '--glass-bg': t.solid, backdropFilter: 'none' },
  }
}

/**
 * The frosted surface for custom boxes (a hero panel, a sticky pay bar):
 *   <Box sx={(t) => ({ ...glassSx(t.palette.mode), p: 2 })} />
 * `raised` is more opaque with a soft floating shadow, for things that sit over other content.
 * The radius is a px string, so it means the same in sx and in styled().
 */
export function glassSx(mode: ResolvedMode, opts: { raised?: boolean } = {}): CSSObject {
  const t = TOKENS[mode]
  return {
    ...glassBase(mode, opts.raised ? 'raised' : 'surface'),
    backgroundImage: 'none',
    borderRadius: `${RADIUS.card}px`,
    boxShadow: opts.raised ? t.shadowFloat : t.shadow,
  }
}

/** Near-zero shadows: glass is separated by its hairline, not by elevation. */
function makeShadows(mode: ResolvedMode): Shadows {
  const rgb = mode === 'dark' ? '0, 0, 0' : '30, 16, 60'
  const near = mode === 'dark' ? 0.18 : 0.03
  const list = ['none']
  for (let e = 1; e <= 24; e++) {
    const far = mode === 'dark' ? Math.min(0.12 + e * 0.012, 0.42) : Math.min(0.02 + e * 0.004, 0.12)
    list.push(`0 1px 2px rgba(${rgb}, ${near}), 0 ${Math.round(e * 0.8 + 1)}px ${Math.round(e * 2.5 + 4)}px rgba(${rgb}, ${far.toFixed(3)})`)
  }
  return list as Shadows
}

export function makeTheme(mode: ResolvedMode): Theme {
  const t = TOKENS[mode]
  const dark = mode === 'dark'
  // Colours are picked for WCAG AA: text colours >= 4.5:1 on the page and on glass, status colours >= 3:1 under white
  // headline text (the verdict banner) and >= 4.5:1 as text on the dark page.
  const primary = dark ? '#b07cff' : '#7236dc'
  return createTheme({
    palette: {
      mode,
      primary: { main: primary },
      secondary: { main: dark ? '#14f195' : '#067a52' },
      success: { main: dark ? '#2a9454' : '#2e7d32' },
      error: { main: dark ? '#e0464c' : '#d32f2f' },
      warning: { main: dark ? '#c27100' : '#b45309' },
      info: { main: dark ? '#3389d6' : '#0277bd' },
      background: { default: PAGE_BG[mode], paper: dark ? '#17121f' : '#ffffff' },
      text: dark
        ? { primary: t.ink, secondary: t.ink2, disabled: 'rgba(245, 242, 251, 0.45)' }
        : { primary: t.ink, secondary: t.ink2, disabled: 'rgba(22, 18, 31, 0.42)' },
      divider: t.border,
    },
    shape: { borderRadius: 14 },
    shadows: makeShadows(mode),
    typography: {
      fontFamily: FONT,
      fontSize: 16, // MUI's base is 14; EB Garamond reads small at 14
      button: { textTransform: 'none', fontWeight: 600, letterSpacing: '0.01em' },
      h1: { fontWeight: 700, letterSpacing: '-0.01em', lineHeight: 1.1 },
      h2: { fontWeight: 700, letterSpacing: '-0.01em', lineHeight: 1.12 },
      h3: { fontWeight: 700, letterSpacing: '-0.01em', lineHeight: 1.15 },
      h4: { fontWeight: 700, letterSpacing: '-0.005em', lineHeight: 1.2 },
      h5: { fontWeight: 600 },
      h6: { fontWeight: 600 },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          ':root': {
            '--halisi-font': FONT,
            '--halisi-ink': t.ink,
            '--halisi-ink-2': t.ink2,
            '--halisi-ink-3': t.ink3,
            '--halisi-page-bg': PAGE_BG[mode],
            '--halisi-glass': t.glass,
            '--halisi-glass-strong': t.glassStrong,
            '--halisi-glass-solid': t.solid,
            '--halisi-glass-border': t.border,
            '--halisi-glass-border-strong': t.borderStrong,
            '--halisi-glass-blur': BLUR,
            '--halisi-fill': t.fill,
            '--halisi-shadow': t.shadow,
            '--halisi-shadow-lg': t.shadowFloat,
            '--halisi-overlay': t.overlay,
            '--halisi-hover': t.hover,
            '--halisi-focus': primary,
            '--halisi-backdrop-tint': t.backdropTint,
            '--halisi-radius-card': `${RADIUS.card}px`,
            '--halisi-radius-menu': `${RADIUS.menu}px`,
            '--halisi-radius-dialog': `${RADIUS.dialog}px`,
            '--halisi-disabled-bg': dark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(22, 18, 31, 0.08)',
            '--halisi-disabled-ink': dark ? 'rgba(245, 242, 251, 0.5)' : 'rgba(22, 18, 31, 0.45)',
          },
          html: { backgroundColor: PAGE_BG[mode], colorScheme: mode },
          // transparent so the fixed backdrop layer (components/design/Backdrop.tsx, z-index -1, painted above the
          // html background) shows through
          body: { backgroundColor: 'transparent' },
          '::selection': { backgroundColor: alpha(primary, dark ? 0.4 : 0.25) },
        },
      },
      MuiPaper: {
        styleOverrides: {
          root: { ...glassBase(mode), backgroundImage: 'none' },
        },
      },
      MuiCard: {
        defaultProps: { variant: 'outlined' },
        styleOverrides: {
          root: { borderRadius: RADIUS.card, backgroundImage: 'none', boxShadow: t.shadow },
        },
      },
      MuiAppBar: {
        styleOverrides: {
          root: {
            ...glassBase(mode, 'bar'),
            backgroundImage: 'none',
            color: t.ink,
            border: 0,
            borderBottom: `1px solid ${t.border}`,
            boxShadow: 'none',
          },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: { ...glassBase(mode, 'raised'), backgroundImage: 'none', borderRadius: RADIUS.dialog, boxShadow: t.shadowFloat },
          backdrop: {
            backgroundColor: t.overlay,
            backdropFilter: 'blur(8px)',
            [REDUCED_TRANSPARENCY]: { backdropFilter: 'none' },
          },
        },
      },
      MuiPopover: {
        // also Menu and Select menus
        styleOverrides: {
          paper: { ...glassBase(mode, 'raised'), backgroundImage: 'none', borderRadius: RADIUS.menu, boxShadow: t.shadowFloat },
        },
      },
      MuiMenu: {
        styleOverrides: { list: { padding: 4 } },
      },
      MuiMenuItem: {
        styleOverrides: { root: { borderRadius: RADIUS.tile } },
      },
      MuiDrawer: {
        styleOverrides: {
          paper: { ...glassBase(mode, 'raised'), backgroundImage: 'none', boxShadow: t.shadowFloat },
        },
      },
      MuiAlert: {
        styleOverrides: {
          // Standard and outlined alerts: tinted glass. Text colours stay MUI's (computed for AA on the tint).
          root: ({ ownerState, theme }) => {
            if (ownerState.variant === 'filled') return { borderRadius: RADIUS.input }
            const c = (ownerState.color ?? ownerState.severity ?? 'success') as AlertColor
            const main = theme.palette[c].main
            const tint = alpha(main, dark ? 0.16 : 0.1)
            return {
              ...glassBase(mode),
              borderRadius: RADIUS.input,
              backgroundImage: `linear-gradient(${tint}, ${tint})`,
              border: `1px solid ${alpha(main, ownerState.variant === 'outlined' ? 0.6 : dark ? 0.32 : 0.24)}`,
            }
          },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: { borderRadius: RADIUS.input, backgroundColor: dark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(255, 255, 255, 0.42)' },
          notchedOutline: { borderColor: t.inputBorder },
        },
      },
      MuiFilledInput: {
        styleOverrides: {
          root: {
            borderTopLeftRadius: RADIUS.input,
            borderTopRightRadius: RADIUS.input,
            backgroundColor: t.fill,
            '&:hover': { backgroundColor: t.hover },
            '&.Mui-focused': { backgroundColor: t.hover },
          },
        },
      },
      MuiButton: {
        // pills; the solid (contained) one is the key action, so it gets no shadow and needs no other emphasis
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: ({ ownerState }) => {
            const text = ownerState.variant === 'text' || ownerState.variant === undefined
            const px = ownerState.size === 'small' ? (text ? 8 : 12) : ownerState.size === 'large' ? (text ? 16 : 24) : text ? 12 : 18
            return {
              borderRadius: RADIUS.pill,
              paddingLeft: px,
              paddingRight: px,
              ...(ownerState.variant === 'outlined' && ownerState.color !== 'inherit' && { backgroundColor: t.fill }),
              ...(ownerState.variant === 'outlined' && ownerState.color === 'inherit' && { borderColor: t.borderStrong }),
            }
          },
          sizeLarge: { minHeight: 48, fontSize: '1.06rem' },
        },
      },
      MuiButtonGroup: {
        styleOverrides: { root: { borderRadius: RADIUS.pill } },
      },
      MuiChip: {
        styleOverrides: {
          root: ({ ownerState }) => ({
            ...(ownerState.color === 'default' && ownerState.variant !== 'outlined' && { backgroundColor: t.fill, border: `1px solid ${t.border}` }),
            ...(ownerState.variant === 'outlined' && ownerState.color === 'default' && { borderColor: t.borderStrong }),
          }),
        },
      },
      MuiTabs: {
        styleOverrides: { indicator: { height: 2, borderRadius: 2 } },
      },
      MuiTooltip: {
        styleOverrides: { tooltip: { borderRadius: 8 } },
      },
    },
  })
}
