// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { OfflineBanner } from '@/components/OfflineBanner'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('shows an offline warning banner when connectivity drops and hides it when restored', () => {
  let online = true
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)

  render(<OfflineBanner />)
  expect(screen.queryByText(/当前网络连接已断开/)).toBeNull()

  act(() => {
    online = false
    window.dispatchEvent(new Event('offline'))
  })
  expect(screen.getByText(/当前网络连接已断开/)).toBeTruthy()

  act(() => {
    online = true
    window.dispatchEvent(new Event('online'))
  })
  expect(screen.queryByText(/当前网络连接已断开/)).toBeNull()
})
