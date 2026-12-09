import { useEffect, useState } from 'react'
import { formatUnlockRemaining, useVaultUnlockStore } from '@/stores/vaultUnlock'

export function useUnlockRemaining(): string | null {
  const expiresAt = useVaultUnlockStore((state) => state.expiresAt)
  const clearUnlock = useVaultUnlockStore((state) => state.clearUnlock)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (expiresAt === null) return
    const tick = () => {
      const current = Date.now()
      if (current >= expiresAt) {
        clearUnlock()
      } else {
        setNow(current)
      }
    }
    tick()
    const id = window.setInterval(tick, 1000)
    return () => window.clearInterval(id)
  }, [expiresAt, clearUnlock])

  if (expiresAt === null || expiresAt <= now) return null
  return formatUnlockRemaining(expiresAt - now)
}
