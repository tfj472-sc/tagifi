import { createContext, useContext } from 'react'

/** What the user picked. 'system' follows the OS (prefers-color-scheme). */
export type ThemeMode = 'system' | 'light' | 'dark'
/** What is actually shown. */
export type ResolvedThemeMode = 'light' | 'dark'

export interface ThemeModeValue {
  mode: ThemeMode
  resolved: ResolvedThemeMode
  setMode: (m: ThemeMode) => void
  /** System -> Light -> Dark -> System */
  cycle: () => void
}

export const THEME_STORAGE_KEY = 'halisi:theme'
export const THEME_MODES: readonly ThemeMode[] = ['system', 'light', 'dark']

export const nextThemeMode = (m: ThemeMode): ThemeMode => THEME_MODES[(THEME_MODES.indexOf(m) + 1) % THEME_MODES.length]

const isThemeMode = (v: unknown): v is ThemeMode => v === 'system' || v === 'light' || v === 'dark'

export function readStoredThemeMode(): ThemeMode {
  try {
    const v = window.localStorage.getItem(THEME_STORAGE_KEY)
    return isThemeMode(v) ? v : 'system'
  } catch {
    return 'system' // storage blocked (private mode, sandboxed iframe)
  }
}

export function storeThemeMode(m: ThemeMode): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, m)
  } catch {
    // storage blocked: the choice lasts for this page load only
  }
}

export const ThemeModeContext = createContext<ThemeModeValue | null>(null)

/** The theme mode chosen in the header toggle. Needs <ThemeModeProvider> (inside AppProviders). */
export function useThemeMode(): ThemeModeValue {
  const v = useContext(ThemeModeContext)
  if (!v) throw new Error('useThemeMode() must be used inside <ThemeModeProvider>')
  return v
}
