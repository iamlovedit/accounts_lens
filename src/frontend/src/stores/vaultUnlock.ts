import { create } from 'zustand'

const DEFAULT_UNLOCK_MS = 5 * 60 * 1000

interface VaultUnlockState {
  expiresAt: number | null
  markUnlocked: (expiresAtIso?: string, now?: number) => void
  clearUnlock: () => void
}

export function formatUnlockRemaining(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export const useVaultUnlockStore = create<VaultUnlockState>((set) => ({
  expiresAt: null,
  markUnlocked: (expiresAtIso, now = Date.now()) => {
    const parsed = expiresAtIso ? Date.parse(expiresAtIso) : Number.NaN
    const expiresAt = Number.isFinite(parsed) && parsed > now ? parsed : now + DEFAULT_UNLOCK_MS
    set({ expiresAt })
  },
  clearUnlock: () => set({ expiresAt: null }),
}))
