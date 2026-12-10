// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useTransientState } from '@/hooks/useTransientState'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function Probe() {
  const [value, trigger, clear] = useTransientState<string>(1000)
  return (
    <div>
      <span>{value ?? 'idle'}</span>
      <button onClick={() => trigger('copied')}>trigger</button>
      <button onClick={clear}>clear</button>
    </div>
  )
}

it('resets state automatically after the timeout and supports manual clearing', () => {
  vi.useFakeTimers()
  render(<Probe />)
  expect(screen.getByText('idle')).toBeTruthy()

  fireEvent.click(screen.getByText('trigger'))
  expect(screen.getByText('copied')).toBeTruthy()

  act(() => {
    vi.advanceTimersByTime(999)
  })
  expect(screen.getByText('copied')).toBeTruthy()

  act(() => {
    vi.advanceTimersByTime(1)
  })
  expect(screen.getByText('idle')).toBeTruthy()

  fireEvent.click(screen.getByText('trigger'))
  expect(screen.getByText('copied')).toBeTruthy()
  fireEvent.click(screen.getByText('clear'))
  expect(screen.getByText('idle')).toBeTruthy()
})
