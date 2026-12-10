// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAbortController } from '@/hooks/useAbortController'

afterEach(cleanup)

it('manages in-flight controllers, prevents overlap unless replacing, and aborts on unmount', () => {
  const controllers: Array<AbortController | null> = []

  function Probe() {
    const ctrl = useAbortController()
    return (
      <div>
        <button onClick={() => controllers.push(ctrl.start())}>start</button>
        <button onClick={() => controllers.push(ctrl.start(true))}>replace</button>
        <button onClick={() => controllers[0] && ctrl.finish(controllers[0])}>finish-first</button>
        <button onClick={ctrl.abort}>abort</button>
      </div>
    )
  }

  const { unmount } = render(<Probe />)
  fireEvent.click(screen.getByText('start'))
  fireEvent.click(screen.getByText('start'))
  expect(controllers[0]).toBeInstanceOf(AbortController)
  expect(controllers[1]).toBeNull()

  fireEvent.click(screen.getByText('replace'))
  expect(controllers[0]?.signal.aborted).toBe(true)
  expect(controllers[2]).toBeInstanceOf(AbortController)
  expect(controllers[2]?.signal.aborted).toBe(false)

  // Finishing an already-replaced controller does not clear the newer active one.
  fireEvent.click(screen.getByText('finish-first'))
  fireEvent.click(screen.getByText('start'))
  expect(controllers[3]).toBeNull()

  unmount()
  expect(controllers[2]?.signal.aborted).toBe(true)
})
