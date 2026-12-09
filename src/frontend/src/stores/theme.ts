import { create } from 'zustand'
import type { ColorScheme } from '@/theme'

export type ThemeMode = 'system' | 'light' | 'dark'

export const THEME_STORAGE_KEY = 'accounts-lens.theme'

export const themeModeLabel: Record<ThemeMode, string> = {
  system: '跟随系统',
  light: '浅色模式',
  dark: '深色模式',
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'system' || value === 'light' || value === 'dark'
}

export function readStoredTheme(): ThemeMode {
  try {
    const raw = globalThis.localStorage?.getItem(THEME_STORAGE_KEY)
    return isThemeMode(raw) ? raw : 'system'
  } catch {
    return 'system'
  }
}

export function writeStoredTheme(mode: ThemeMode) {
  try {
    if (mode === 'system') globalThis.localStorage?.removeItem(THEME_STORAGE_KEY)
    else globalThis.localStorage?.setItem(THEME_STORAGE_KEY, mode)
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export function nextThemeMode(mode: ThemeMode): ThemeMode {
  return mode === 'system' ? 'light' : mode === 'light' ? 'dark' : 'system'
}

export function resolveColorScheme(mode: ThemeMode, systemDark: boolean): ColorScheme {
  return mode === 'system' ? (systemDark ? 'dark' : 'light') : mode
}

export function applyThemeToDocument(mode: ThemeMode, scheme: ColorScheme) {
  const root = globalThis.document?.documentElement
  if (!root) return
  if (mode === 'system') delete root.dataset.theme
  else root.dataset.theme = mode
  root.style.colorScheme = scheme
}

interface ThemeState {
  mode: ThemeMode
  setMode: (mode: ThemeMode) => void
  cycleMode: () => void
  syncFromStorage: () => void
}

export const useThemeStore = create<ThemeState>((set) => ({
  mode: readStoredTheme(),
  setMode: (mode) => {
    writeStoredTheme(mode)
    set({ mode })
  },
  cycleMode: () =>
    set((state) => {
      const mode = nextThemeMode(state.mode)
      writeStoredTheme(mode)
      return { mode }
    }),
  syncFromStorage: () => set({ mode: readStoredTheme() }),
}))
