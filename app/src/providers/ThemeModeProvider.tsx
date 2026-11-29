import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { CssBaseline, IconButton, Tooltip } from '@mui/material'
import { ThemeProvider } from '@mui/material/styles'
import BrightnessAutoIcon from '@mui/icons-material/BrightnessAuto'
import LightModeIcon from '@mui/icons-material/LightMode'
import DarkModeIcon from '@mui/icons-material/DarkMode'
import { THEME_STORAGE_KEY, ThemeModeContext, nextThemeMode, readStoredThemeMode, storeThemeMode, useThemeMode } from '../hooks/useThemeMode'
import type { ThemeMode, ThemeModeValue } from '../hooks/useThemeMode'
import { BackdropProvider } from '../components/design/Backdrop'
import { PAGE_BG, makeTheme } from './theme'

const DARK_QUERY = '(prefers-color-scheme: dark)'

function subscribeSystemScheme(onChange: () => void): () => void {
  const mq = typeof window.matchMedia === 'function' ? window.matchMedia(DARK_QUERY) : null
  if (!mq) return () => {}
  mq.addEventListener('change', onChange)
  return () => mq.removeEventListener('change', onChange)
}
const systemPrefersDark = (): boolean => typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches

/**
 * Holds the user's theme choice (persisted in localStorage 'halisi:theme') and provides the MUI theme, CssBaseline and
 * the page backdrop (BackdropProvider: the blurred item photo or the brand field behind every page; pages set it
 * with useBackdrop / useItemBackdrop from components/design).
 */
export function ThemeModeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(readStoredThemeMode)
  // read synchronously, so a dark-OS user never sees a light first frame
  const systemDark = useSyncExternalStore(subscribeSystemScheme, systemPrefersDark, () => false)
  const resolved = mode === 'system' ? (systemDark ? 'dark' : 'light') : mode

  const setMode = useCallback((m: ThemeMode) => {
    setModeState(m)
    storeThemeMode(m)
  }, [])
  const cycle = useCallback(() => setMode(nextThemeMode(mode)), [mode, setMode])

  // follow a change made in another tab
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === THEME_STORAGE_KEY) setModeState(readStoredThemeMode())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  // browser UI colour (address bar, PWA title bar) follows the shown mode, not only the OS
  useEffect(() => {
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
      m.content = PAGE_BG[resolved]
    })
  }, [resolved])

  const theme = useMemo(() => makeTheme(resolved), [resolved])
  const value = useMemo<ThemeModeValue>(() => ({ mode, resolved, setMode, cycle }), [mode, resolved, setMode, cycle])

  return (
    <ThemeModeContext.Provider value={value}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <BackdropProvider>{children}</BackdropProvider>
      </ThemeProvider>
    </ThemeModeContext.Provider>
  )
}

const LABEL: Record<ThemeMode, string> = { system: 'System', light: 'Light', dark: 'Dark' }

/** Header button: cycles System -> Light -> Dark. */
export function ThemeToggle() {
  const { mode, cycle } = useThemeMode()
  const title = `Theme: ${LABEL[mode]} (switch to ${LABEL[nextThemeMode(mode)]})`
  return (
    <Tooltip title={title}>
      <IconButton color="inherit" aria-label={title} onClick={cycle}>
        {mode === 'system' ? <BrightnessAutoIcon /> : mode === 'light' ? <LightModeIcon /> : <DarkModeIcon />}
      </IconButton>
    </Tooltip>
  )
}
