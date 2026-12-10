/// <reference types="node" />
import { createCipheriv, createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { restore } from '@/lib/api/auth'
import { createQueryClient } from '@/lib/query/client'
import { apiRequest } from '@/lib/api/request'
import { clearTransport } from '@/lib/api/transport'

const path = '/api/v1/example?page=1'
const post = {
  method: 'POST',
  headers: { 'Idempotency-Key': 'write' },
  json: { password: '测试秘密' },
}

function server() {
  vi.stubGlobal('location', new URL('https://example.test'))
  const state = {
    exchanges: 0,
    calls: 0,
    mode: 'normal',
    lifetime: 90,
    times: [] as number[],
    paths: [] as string[],
    bodies: [] as string[],
  }
  let requestKey: Buffer, responseKey: Buffer, previous: Response
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/transport/keys')) {
      state.exchanges++
      const peer = createECDH('prime256v1')
      const publicKey = peer.generateKeys().toString('base64')
      const secret = peer.computeSecret(JSON.parse(String(init.body)).publicKey, 'base64')
      const salt = randomBytes(16)
      const key = (name: string) =>
        Buffer.from(hkdfSync('sha256', secret, salt, 'al-v1/' + name, 32))
      requestKey = key('request')
      responseKey = key('response')
      return Response.json({
        publicKey,
        keyId: salt.toString('base64'),
        serverTime: Math.floor(Date.now() / 1000),
        expiresIn: state.lifetime,
      })
    }
    state.calls++
    const headers = new Headers(init.headers)
    const get = (name: string) => headers.get('X-AL-' + name)!
    state.paths.push(url)
    state.times.push(Number(get('Time')))
    const aad = [
      'al-v1',
      get('Key'),
      get('Time'),
      get('Nonce'),
      init.method,
      url,
      headers.get('Idempotency-Key') ?? '',
    ].join('\n')
    const open = createDecipheriv('aes-256-gcm', requestKey, Buffer.from(get('Nonce'), 'base64'))
    open.setAAD(Buffer.from(aad))
    open.setAuthTag(Buffer.from(get('Tag'), 'base64'))
    const cipher = init.body
      ? Buffer.from(JSON.parse(String(init.body)), 'base64')
      : Buffer.alloc(0)
    state.bodies.push(Buffer.concat([open.update(cipher), open.final()]).toString())
    if (state.mode === 'skew' || (state.mode === 'skew-once' && state.calls === 1))
      return new Response(null, { status: 400, headers: { 'X-AL-Clock-Skew': '1' } })
    if (state.mode === 'timeout') {
      return new Response(
        new ReadableStream({
          start(controller) {
            init.signal!.addEventListener('abort', () => controller.error(init.signal!.reason), {
              once: true,
            })
          },
        }),
        { status: 401, headers: { 'X-AL-Tag': 'unreadable', 'X-Trace-Id': 'deadline' } },
      )
    }
    if (state.mode === 'unsigned') return new Response(null, { status: 401 })
    if (state.mode.startsWith('broken') && state.calls === 1)
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('disconnect'))
          },
        }),
        {
          status: state.mode === 'broken-503' ? 503 : 401,
          headers: { 'X-AL-Tag': 'unreadable', 'X-Trace-Id': 'original' },
        },
      )
    if (state.mode === 'expired')
      return new Response(null, { status: 400, headers: { 'X-AL-Expired': '1' } })
    if (state.mode === 'plain') return Response.json({ succeed: true, data: 'forged' })
    if (state.mode === 'replay') return previous.clone()
    const nonce = randomBytes(12)
    const seal = createCipheriv('aes-256-gcm', responseKey, nonce)
    const status = state.mode === 'broken-expired' ? 401 : 200
    seal.setAAD(Buffer.from(aad + '\n' + status))
    const json =
      status === 401
        ? '{"succeed":false,"code":"AUTHENTICATION_REQUIRED","message":"expired"}'
        : '{"succeed":true,"data":"verified"}'
    const body = Buffer.concat([seal.update(json), seal.final()])
    previous = Response.json(body.toString('base64'), {
      status: state.mode === 'status' ? 201 : status,
      headers: {
        'X-AL-Nonce': nonce.toString('base64'),
        'X-AL-Tag': seal.getAuthTag().toString('base64'),
      },
    })
    return previous.clone()
  })
  return state
}

afterEach(() => {
  clearTransport()
  vi.useRealTimers()
})

it('shares one exchange, authenticates empty GET and JSON, and keeps both AES keys non-exportable', async () => {
  const state = server()
  const derive = vi.spyOn(crypto.subtle, 'deriveKey')
  expect(await Promise.all([apiRequest(path), apiRequest(path, post)])).toEqual([
    'verified',
    'verified',
  ])
  expect(state.exchanges).toBe(1)
  expect(state.bodies.sort()).toEqual(['', JSON.stringify(post.json)])
  expect(derive).toHaveBeenCalledTimes(2)
  for (const result of derive.mock.results) {
    await expect(crypto.subtle.exportKey('raw', await result.value)).rejects.toThrow()
  }
})

it.each(['plain', 'replay', 'status'])(
  'rejects an unauthenticated or mismatched %s response',
  async (mode) => {
    const state = server()
    await apiRequest(path)
    state.mode = mode
    await expect(apiRequest(path)).rejects.toMatchObject({ kind: 'protocol' })
  },
)

it('discards missing keys without retrying writes, and rotates before expiry', async () => {
  const state = server()
  state.mode = 'expired'
  await expect(apiRequest(path, post)).rejects.toMatchObject({ status: 400 })
  expect(state.calls).toBe(1)
  state.mode = 'normal'
  vi.useFakeTimers({ toFake: ['Date', 'performance'] })
  await apiRequest(path)
  vi.setSystemTime(Date.now() - 120000)
  await apiRequest(path)
  expect(state.times[2]).toBe(state.times[1])
  expect(state.exchanges).toBe(2)
  vi.advanceTimersByTime(85000)
  await apiRequest(path)
  expect(state.exchanges).toBe(3)
})

it('allows one waiter to cancel independently', async () => {
  const state = server()
  const cancel = new AbortController()
  const first = apiRequest(path, { signal: cancel.signal })
  const second = apiRequest(path)
  cancel.abort()
  await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  await expect(second).resolves.toBe('verified')
  expect(state.exchanges).toBe(1)
  expect(state.calls).toBe(1)
})

it('renegotiates once for clock skew on reads but never repeats a write', async () => {
  const state = server()
  state.mode = 'skew-once'
  await expect(apiRequest(path)).resolves.toBe('verified')
  expect(state.exchanges).toBe(2)
  state.mode = 'skew'
  await expect(apiRequest(path)).rejects.toMatchObject({ status: 400 })
  expect(state.calls).toBe(4)
  await expect(apiRequest(path, post)).rejects.toMatchObject({ status: 400 })
  expect(state.calls).toBe(5)
})

it.each([0, -1, 1.5, 86401])('rejects an invalid server lifetime %s', async (lifetime) => {
  const state = server()
  state.lifetime = lifetime
  await expect(apiRequest(path)).rejects.toMatchObject({ kind: 'protocol' })
  expect(state.calls).toBe(0)
})

it.each(['broken-active', 'broken-expired'])(
  'checks identity before expiring a session on %s',
  async (mode) => {
    const state = server()
    state.mode = mode
    const expired = vi.fn()
    const client = createQueryClient({ notifyError: vi.fn(), onSessionExpired: expired })
    const mutation = client
      .getMutationCache()
      .build(client, { mutationFn: () => apiRequest(path, post) })
    await expect(mutation.execute(undefined)).rejects.toMatchObject({
      status: 401,
      traceId: 'original',
      confirmedUnauthorized: mode === 'broken-expired',
    })
    expect(state.paths).toEqual([path, '/api/v1/auth/me'])
    expect(state.bodies).toEqual([JSON.stringify(post.json), ''])
    expect(expired).toHaveBeenCalledTimes(mode === 'broken-expired' ? 1 : 0)
    client.clear()
  },
)

it('does not recurse or sign out on two unauthenticated identity responses', async () => {
  const state = server()
  state.mode = 'unsigned'
  await expect(restore(new AbortController().signal)).rejects.toMatchObject({
    status: 401,
    confirmedUnauthorized: false,
  })
  expect(state.calls).toBe(2)
})

it('uses the verified identity on recovery and does not probe a public login failure', async () => {
  const state = server()
  state.mode = 'broken-active'
  await expect(restore(new AbortController().signal)).resolves.toBe('verified')
  state.mode = 'unsigned'
  await expect(apiRequest('/api/v1/auth/login', { ...post, auth: 'public' })).rejects.toMatchObject(
    { status: 401, auth: 'public', confirmedUnauthorized: false },
  )
  expect(state.calls).toBe(3)
})

it('preserves status and trace when an encrypted error stream breaks', async () => {
  const state = server()
  state.mode = 'broken-503'
  await expect(apiRequest(path)).rejects.toMatchObject({
    kind: 'http',
    status: 503,
    traceId: 'original',
  })
  expect(state.calls).toBe(1)
})

it('keeps the received status on a body timeout without expiring the session', async () => {
  const state = server()
  await apiRequest(path)
  state.mode = 'timeout'
  await expect(apiRequest(path, { timeoutMs: 200 })).rejects.toMatchObject({
    kind: 'timeout',
    status: 401,
    traceId: 'deadline',
    confirmedUnauthorized: false,
  })
  expect(state.calls).toBe(2)
})
