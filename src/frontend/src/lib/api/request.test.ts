import { afterEach, describe, expect, it, vi } from 'vitest'
import { ErrorCode } from '@/generated/error-codes.generated'
import { AppError, getErrorMessage } from '@/lib/api/app-error'
import { createQueryClient } from '@/lib/query/client'
import { apiQuery, apiRequest } from '@/lib/api/request'

// Exercise the business contract above the separately tested encrypted wire format.
vi.mock('@/lib/api/transport', () => ({
  encryptedFetch: (path: string, init: RequestInit) => fetch(path, init),
  clearTransport: vi.fn(),
}))

function respond(body: unknown, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(body, { status })),
  )
}

function waitForAbort(signal: AbortSignal) {
  return new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}

afterEach(() => vi.useRealTimers())

describe('apiRequest', () => {
  it('unwraps successful data and sends browser cookies and JSON headers', async () => {
    let received: RequestInit | undefined
    vi.stubGlobal('fetch', async (_path: string, options: RequestInit) => {
      received = options
      return Response.json({ succeed: true, data: { id: 7 }, traceId: 'trace-1' })
    })

    await expect(
      apiRequest('/api/v1/users', {
        method: 'POST',
        json: { name: '张三' },
        headers: { 'X-Example': 'yes' },
      }),
    ).resolves.toEqual({ id: 7 })
    expect(received?.credentials).toBe('include')
    expect(received?.body).toBe('{"name":"张三"}')
    expect(new Headers(received?.headers).get('Content-Type')).toBe('application/json')
    expect(new Headers(received?.headers).get('X-Example')).toBe('yes')
  })

  it('preserves unknown business codes, status, trace and details', async () => {
    respond(
      {
        succeed: false,
        code: 'USER_CONFLICT',
        message: '用户名已存在',
        traceId: 'trace-1',
        details: { field: 'name' },
      },
      409,
    )

    await expect(apiRequest('/api/v1/users')).rejects.toMatchObject({
      kind: 'business',
      message: '用户名已存在',
      status: 409,
      code: 'USER_CONFLICT',
      traceId: 'trace-1',
      details: { field: 'name' },
      auth: 'required',
    })
  })

  it.each([400, 408, 429, 503])(
    'keeps new codes and selects the public message by HTTP status %i',
    async (status) => {
      respond({ succeed: false, code: 'FUTURE_CODE', message: '业务提示', traceId: 't' }, status)
      const error = await apiRequest('/api/value').catch((cause: unknown) => cause)
      expect(error).toMatchObject({
        code: 'FUTURE_CODE',
        status,
        traceId: 't',
        kind: status === 400 ? 'business' : 'http',
      })
      if (status === 400) expect(getErrorMessage(error)).toBe('业务提示')
      else expect(getErrorMessage(error)).not.toContain('业务提示')
    },
  )

  it('rejects a failure envelope even when HTTP incorrectly says success', async () => {
    respond({ succeed: false, code: 'INVALID_NAME', message: '名称不合法', traceId: 't' })
    await expect(apiRequest('/api/v1/users')).rejects.toMatchObject({
      kind: 'business',
      code: 'INVALID_NAME',
      status: 200,
    })
  })

  it('rejects HTTP failure even when the envelope incorrectly says success', async () => {
    respond({ succeed: true, data: { id: 7 }, traceId: 't' }, 403)
    await expect(apiRequest('/api/v1/users')).rejects.toMatchObject({
      kind: 'http',
      status: 403,
    })
  })

  it('does not display internal server details from a failure envelope', async () => {
    respond(
      {
        succeed: false,
        code: ErrorCode.InternalError,
        message: 'secret database details',
        traceId: 'trace-1',
      },
      500,
    )
    const error = await apiRequest('/api/v1/users').catch((error: unknown) => error)
    expect(error).toMatchObject({
      kind: 'http',
      status: 500,
      code: ErrorCode.InternalError,
      traceId: 'trace-1',
    })
    expect(getErrorMessage(error)).not.toContain('secret')
  })

  it.each([502, 503, 504])('keeps an HTML gateway failure as HTTP %i', async (status) => {
    vi.stubGlobal('fetch', async () => new Response('<html>upstream details</html>', { status }))
    const error = await apiRequest('/api/v1/users').catch((error: unknown) => error)
    expect(error).toMatchObject({ kind: 'http', status })
    expect(getErrorMessage(error)).not.toContain('html')
  })

  it('preserves HTTP status and header trace for an empty unauthorized response', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(null, {
          status: 401,
          headers: { 'X-Trace-Id': 'header-trace' },
        }),
    )
    await expect(apiRequest('/api/v1/users')).rejects.toMatchObject({
      kind: 'http',
      status: 401,
      traceId: 'header-trace',
      auth: 'required',
    })
  })

  it('retains a received 401 even if its response body cannot be read', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new TypeError('connection interrupted'))
            },
          }),
          { status: 401, headers: { 'X-Trace-Id': 'body-failure' } },
        ),
    )
    await expect(apiRequest('/api/v1/users')).rejects.toMatchObject({
      kind: 'http',
      status: 401,
      traceId: 'body-failure',
      auth: 'required',
    })
  })

  it.each([null, [], {}, { succeed: 'true' }, { succeed: false, message: 'bad' }])(
    'rejects a malformed successful response: %j',
    async (body) => {
      respond(body)
      await expect(apiRequest('/api/v1/users')).rejects.toMatchObject({ kind: 'protocol' })
    },
  )

  it('rejects invalid JSON on a successful response', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response('not JSON', {
          headers: { 'X-Trace-Id': 'protocol-trace' },
        }),
    )
    await expect(apiRequest('/api/v1/users')).rejects.toMatchObject({
      kind: 'protocol',
      status: 200,
      traceId: 'protocol-trace',
    })
  })

  it('retains response diagnostics if a successful response body loses its connection', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new TypeError('connection interrupted'))
            },
          }),
          { headers: { 'X-Trace-Id': 'network-trace' } },
        ),
    )
    await expect(apiRequest('/api/v1/users')).rejects.toMatchObject({
      kind: 'network',
      status: 200,
      traceId: 'network-trace',
    })
  })

  it('accepts an empty 204 response', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }))
    await expect(
      apiRequest('/api/v1/users/7', { method: 'DELETE', response: 'void' }),
    ).resolves.toBeUndefined()
  })

  it('accepts omitted null data in a valid success envelope', async () => {
    respond({ succeed: true, traceId: 't' })
    await expect(
      apiRequest<{ id: number }>('/api/v1/users/7', { response: 'optional' }),
    ).resolves.toBeUndefined()
  })

  it('marks a public login failure without treating it as session expiration', async () => {
    respond(
      {
        succeed: false,
        code: ErrorCode.InvalidCredentials,
        message: '账号或密码不正确',
        traceId: 't',
      },
      401,
    )
    await expect(apiRequest('/api/v1/auth/login', { auth: 'public' })).rejects.toMatchObject({
      status: 401,
      auth: 'public',
      message: '账号或密码不正确',
    })
  })

  it('normalizes a network rejection without exposing browser exception text', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch internal-host')
    })
    const error = await apiRequest('/api/v1/users').catch((error: unknown) => error)
    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({ kind: 'network' })
    expect(getErrorMessage(error)).not.toContain('internal-host')
  })

  it('aborts a timed-out request', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', (_path: string, { signal }: RequestInit) => waitForAbort(signal!))
    const result = expect(apiRequest('/api/v1/users', { timeoutMs: 50 })).rejects.toMatchObject({
      kind: 'timeout',
    })
    await vi.advanceTimersByTimeAsync(50)
    await result
    expect(vi.getTimerCount()).toBe(0)
  })

  it('times out while waiting for the response body, not only headers', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      async (_path: string, { signal }: RequestInit) =>
        new Response(
          new ReadableStream({
            start(controller) {
              signal!.addEventListener('abort', () => controller.error(signal!.reason), {
                once: true,
              })
            },
          }),
          { headers: { 'X-Trace-Id': 'timeout-trace' } },
        ),
    )
    const result = expect(apiRequest('/api/v1/users', { timeoutMs: 50 })).rejects.toMatchObject({
      kind: 'timeout',
      status: 200,
      traceId: 'timeout-trace',
    })
    await vi.advanceTimersByTimeAsync(50)
    await result
  })

  it('preserves caller cancellation even with a custom abort reason', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', (_path: string, { signal }: RequestInit) => waitForAbort(signal!))
    const result = apiRequest('/api/v1/users', { signal: controller.signal })
    controller.abort('navigation')
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('stays cancelled when the caller aborts while the response body is loading', async () => {
    const controller = new AbortController()
    let bodyStarted!: () => void
    const started = new Promise<void>((resolve) => {
      bodyStarted = resolve
    })
    vi.stubGlobal(
      'fetch',
      async (_path: string, { signal }: RequestInit) =>
        new Response(
          new ReadableStream({
            start(stream) {
              signal!.addEventListener('abort', () => stream.error(signal!.reason), { once: true })
              bodyStarted()
            },
          }),
        ),
    )
    const result = apiRequest('/api/v1/users', { signal: controller.signal })
    await started
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('does not start a request whose signal was already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    let started = false
    vi.stubGlobal('fetch', async () => {
      started = true
      return Response.json({ succeed: true })
    })
    await expect(apiRequest('/api/v1/users', { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(started).toBe(false)
  })

  it('cleans up the timeout and caller listener after success', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    respond({ succeed: true, data: 7, traceId: 't' })
    await apiRequest('/api/v1/users', { signal: controller.signal })
    expect(vi.getTimerCount()).toBe(0)
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
  })

  it('rejects non-API URLs before sending cookies', async () => {
    let started = false
    vi.stubGlobal('fetch', async () => {
      started = true
      return new Response()
    })
    await expect(apiRequest('https://other.example/api/users')).rejects.toThrow()
    expect(started).toBe(false)
  })

  it('hides unrecognized exception messages from users', () => {
    expect(getErrorMessage(new Error('internal implementation details'))).not.toContain('internal')
  })
})

describe('query response contracts', () => {
  it.each([200, 204])(
    'caches allowed empty %i results and rejects missing required data',
    async (status) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          status === 204 ? new Response(null, { status }) : Response.json({ succeed: true }),
        ),
      )
      const notifyError = vi.fn()
      const client = createQueryClient({ notifyError })
      try {
        for (const mode of ['optional', 'void'] as const) {
          await client.fetchQuery({
            queryKey: [mode],
            queryFn: () =>
              mode === 'optional'
                ? apiQuery<number>('/api/value', { response: mode })
                : apiQuery('/api/value', { response: mode }),
          })
          expect(client.getQueryData([mode])).toBeNull()
        }
        expect(notifyError).not.toHaveBeenCalled()
        await expect(
          client.fetchQuery({
            queryKey: ['required'],
            queryFn: () => apiQuery<number>('/api/value'),
          }),
        ).rejects.toMatchObject({ kind: 'protocol', status })
        expect(client.getQueryData(['required'])).toBeUndefined()
        expect(notifyError).toHaveBeenCalledTimes(1)
      } finally {
        client.clear()
      }
    },
  )

  it.each([0, false, ''])('preserves %j and discards data only in void mode', async (data) => {
    respond({ succeed: true, data })
    await expect(apiQuery('/api/value', { response: 'optional' })).resolves.toBe(data)
    await expect(apiRequest('/api/value', { response: 'void' })).resolves.toBeUndefined()
  })
})
