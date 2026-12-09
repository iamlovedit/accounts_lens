// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BRAND_NAME, useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useUnlockRemaining } from '@/hooks/useUnlockRemaining'
import { useVaultUnlockStore } from '@/stores/vaultUnlock'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useVaultUnlockStore.getState().clearUnlock()
  document.title = BRAND_NAME
})

function Probe({ page }: { page?: string }) {
  useDocumentTitle(page)
  const remaining = useUnlockRemaining()
  return <div>{remaining ?? 'locked'}</div>
}

it('updates document title and tracks unlock countdown until expiry', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-09T10:00:00Z'))
  const { rerender } = render(<Probe page="SSH 密钥" />)
  expect(document.title).toBe(`SSH 密钥 · ${BRAND_NAME}`)
  expect(screen.getByText('locked')).toBeTruthy()

  act(() => {
    useVaultUnlockStore.getState().markUnlocked('2026-12-09T10:00:03Z')
  })
  expect(screen.getByText('0:03')).toBeTruthy()

  act(() => {
    vi.advanceTimersByTime(1000)
  })
  expect(screen.getByText('0:02')).toBeTruthy()

  act(() => {
    vi.advanceTimersByTime(2500)
  })
  expect(screen.getByText('locked')).toBeTruthy()

  rerender(<Probe />)
  expect(document.title).toBe(BRAND_NAME)
})
