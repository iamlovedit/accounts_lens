import { afterEach, expect, it } from 'vitest'
import { formatUnlockRemaining, useVaultUnlockStore } from '@/stores/vaultUnlock'

afterEach(() => {
  useVaultUnlockStore.getState().clearUnlock()
})

it('records explicit future expiry and falls back to 5 minutes when missing or expired', () => {
  const now = Date.parse('2026-12-09T10:00:00Z')
  const future = '2026-12-09T10:03:00Z'
  useVaultUnlockStore.getState().markUnlocked(future, now)
  expect(useVaultUnlockStore.getState().expiresAt).toBe(Date.parse(future))

  useVaultUnlockStore.getState().markUnlocked(undefined, now)
  expect(useVaultUnlockStore.getState().expiresAt).toBe(now + 5 * 60 * 1000)

  useVaultUnlockStore.getState().markUnlocked('2026-12-09T09:00:00Z', now)
  expect(useVaultUnlockStore.getState().expiresAt).toBe(now + 5 * 60 * 1000)

  useVaultUnlockStore.getState().clearUnlock()
  expect(useVaultUnlockStore.getState().expiresAt).toBeNull()
})

it('formats remaining unlock durations as m:ss', () => {
  expect(formatUnlockRemaining(0)).toBe('0:00')
  expect(formatUnlockRemaining(-1000)).toBe('0:00')
  expect(formatUnlockRemaining(5001)).toBe('0:06')
  expect(formatUnlockRemaining(299_000)).toBe('4:59')
})
