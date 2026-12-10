// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { copyVisibleText } from '@/lib/clipboard'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

it('uses navigator.clipboard.writeText when available', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  expect(await copyVisibleText('hello')).toBe('copied')
  expect(writeText).toHaveBeenCalledWith('hello')
})

it('falls back to selecting a visible element and execCommand when clipboard API fails', async () => {
  vi.stubGlobal('navigator', {
    clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
  })
  const node = document.createElement('code')
  node.textContent = '001234'
  document.body.appendChild(node)

  document.execCommand = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false)
  expect(await copyVisibleText('001234', node)).toBe('copied')
  expect(await copyVisibleText('001234', node)).toBe('selected')
})

it('falls back to an offscreen textarea when no visible element is passed', async () => {
  vi.stubGlobal('navigator', {})
  document.execCommand = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false)
  expect(await copyVisibleText('cmd-text')).toBe('copied')
  expect(await copyVisibleText('cmd-text')).toBe('failed')
  expect(document.querySelector('textarea')).toBeNull()
})
