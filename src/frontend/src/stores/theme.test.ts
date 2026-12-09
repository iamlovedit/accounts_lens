// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import {
  applyThemeToDocument,
  nextThemeMode,
  readStoredTheme,
  resolveColorScheme,
  THEME_STORAGE_KEY,
  useThemeStore,
} from '@/stores/theme'

afterEach(() => {
  localStorage.clear()
  delete document.documentElement.dataset.theme
  document.documentElement.style.colorScheme = ''
  useThemeStore.getState().syncFromStorage()
})

it('defaults to system mode and ignores invalid stored values', () => {
  expect(readStoredTheme()).toBe('system')
  localStorage.setItem(THEME_STORAGE_KEY, 'sepia')
  expect(readStoredTheme()).toBe('system')
})

it('persists explicit theme modes and removes storage when returning to system', () => {
  useThemeStore.getState().setMode('dark')
  expect(useThemeStore.getState().mode).toBe('dark')
  expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')

  useThemeStore.getState().setMode('light')
  expect(useThemeStore.getState().mode).toBe('light')
  expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')

  useThemeStore.getState().setMode('system')
  expect(useThemeStore.getState().mode).toBe('system')
  expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull()
})

it('cycles system -> light -> dark -> system and resolves scheme correctly', () => {
  expect(nextThemeMode('system')).toBe('light')
  expect(nextThemeMode('light')).toBe('dark')
  expect(nextThemeMode('dark')).toBe('system')

  useThemeStore.getState().cycleMode()
  expect(useThemeStore.getState().mode).toBe('light')
  useThemeStore.getState().cycleMode()
  expect(useThemeStore.getState().mode).toBe('dark')
  useThemeStore.getState().cycleMode()
  expect(useThemeStore.getState().mode).toBe('system')

  expect(resolveColorScheme('system', true)).toBe('dark')
  expect(resolveColorScheme('system', false)).toBe('light')
  expect(resolveColorScheme('light', true)).toBe('light')
  expect(resolveColorScheme('dark', false)).toBe('dark')
})

it('applies data-theme and color-scheme on documentElement', () => {
  applyThemeToDocument('dark', 'dark')
  expect(document.documentElement.dataset.theme).toBe('dark')
  expect(document.documentElement.style.colorScheme).toBe('dark')

  applyThemeToDocument('system', 'light')
  expect(document.documentElement.dataset.theme).toBeUndefined()
  expect(document.documentElement.style.colorScheme).toBe('light')
})

it('handles localStorage failures gracefully', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('blocked')
  })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('quota')
  })
  expect(readStoredTheme()).toBe('system')
  expect(() => useThemeStore.getState().setMode('dark')).not.toThrow()
})
