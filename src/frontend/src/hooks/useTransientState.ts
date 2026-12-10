import { useCallback, useEffect, useRef, useState } from 'react'

export function useTransientState<T>(durationMs: number) {
  const [value, setValue] = useState<T | undefined>(undefined)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const clear = useCallback(() => {
    window.clearTimeout(timer.current)
    timer.current = undefined
    setValue(undefined)
  }, [])

  const trigger = useCallback(
    (next: T) => {
      setValue(next)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => {
        timer.current = undefined
        setValue(undefined)
      }, durationMs)
    },
    [durationMs],
  )

  return [value, trigger, clear] as const
}
