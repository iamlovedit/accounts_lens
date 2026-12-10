import { useCallback, useEffect, useRef } from 'react'

export function useAbortController() {
  const active = useRef<AbortController | null>(null)

  const abort = useCallback(() => {
    active.current?.abort()
    active.current = null
  }, [])

  useEffect(() => abort, [abort])

  const start = useCallback((replace = false) => {
    if (active.current) {
      if (!replace) return null
      active.current.abort()
    }
    const controller = new AbortController()
    active.current = controller
    return controller
  }, [])

  const finish = useCallback((controller: AbortController) => {
    if (active.current === controller) active.current = null
  }, [])

  return { start, finish, abort }
}
