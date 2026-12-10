import { create } from 'zustand'
import { readStorage, removeStorage, writeStorage } from '@/lib/storage'
import { palettes, type ColorScheme } from '@/theme'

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
  const raw = readStorage(THEME_STORAGE_KEY)
  return isThemeMode(raw) ? raw : 'system'
}

export function writeStoredTheme(mode: ThemeMode) {
  if (mode === 'system') removeStorage(THEME_STORAGE_KEY)
  else writeStorage(THEME_STORAGE_KEY, mode)
}

export function nextThemeMode(mode: ThemeMode): ThemeMode {
  return mode === 'system' ? 'light' : mode === 'light' ? 'dark' : 'system'
}

export function resolveColorScheme(mode: ThemeMode, systemDark: boolean): ColorScheme {
  return mode === 'system' ? (systemDark ? 'dark' : 'light') : mode
}

export function applyThemeToDocument(mode: ThemeMode, scheme: ColorScheme) {
  const doc = globalThis.document
  const root = doc?.documentElement
  if (!root) return
  if (mode === 'system') delete root.dataset.theme
  else root.dataset.theme = mode
  root.style.colorScheme = scheme

  const metas = doc.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
  metas.forEach((meta) => {
    if (!meta.dataset.defaultMedia && meta.media) {
      meta.dataset.defaultMedia = meta.media
      meta.dataset.defaultContent = meta.content
    }
    if (mode === 'system') {
      if (meta.dataset.defaultMedia) meta.media = meta.dataset.defaultMedia
      if (meta.dataset.defaultContent) meta.content = meta.dataset.defaultContent
    } else {
      meta.removeAttribute('media')
      meta.content = palettes[scheme].bg
    }
  })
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
