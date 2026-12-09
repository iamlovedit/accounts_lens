// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { SORT_STORAGE_KEY, usePreferencesStore, VIEW_STORAGE_KEY } from '@/stores/preferences'

afterEach(() => {
  localStorage.clear()
  usePreferencesStore.getState().syncFromStorage()
})

it('persists view and sort preferences and ignores invalid storage values', () => {
  expect(usePreferencesStore.getState().view).toBe('卡片')
  expect(usePreferencesStore.getState().sort).toBe('recent')

  usePreferencesStore.getState().setView('表格')
  usePreferencesStore.getState().setSort('name')
  expect(localStorage.getItem(VIEW_STORAGE_KEY)).toBe('表格')
  expect(localStorage.getItem(SORT_STORAGE_KEY)).toBe('name')

  localStorage.setItem(VIEW_STORAGE_KEY, 'unknown')
  localStorage.setItem(SORT_STORAGE_KEY, 'unknown')
  usePreferencesStore.getState().syncFromStorage()
  expect(usePreferencesStore.getState().view).toBe('卡片')
  expect(usePreferencesStore.getState().sort).toBe('recent')
})

it('handles restricted storage without throwing', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('blocked')
  })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('blocked')
  })
  usePreferencesStore.getState().syncFromStorage()
  expect(usePreferencesStore.getState().view).toBe('卡片')
  expect(() => usePreferencesStore.getState().setView('表格')).not.toThrow()
})
