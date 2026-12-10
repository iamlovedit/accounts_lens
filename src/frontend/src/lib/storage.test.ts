// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { readStorage, removeStorage, writeStorage } from '@/lib/storage'

afterEach(() => {
  localStorage.clear()
})

it('reads, writes and removes localStorage entries safely', () => {
  expect(readStorage('k')).toBeNull()
  writeStorage('k', 'v')
  expect(readStorage('k')).toBe('v')
  removeStorage('k')
  expect(readStorage('k')).toBeNull()
})

it('swallows storage exceptions without throwing', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('blocked')
  })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('quota')
  })
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
    throw new Error('blocked')
  })
  expect(readStorage('k')).toBeNull()
  expect(() => writeStorage('k', 'v')).not.toThrow()
  expect(() => removeStorage('k')).not.toThrow()
})
