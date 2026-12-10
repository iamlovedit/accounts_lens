import { AppError, responseError, type RequestAuth } from '@/lib/api/app-error'

const utf8 = new TextEncoder()
const curve = { name: 'ECDH', namedCurve: 'P-256' }

function encode(bytes: Uint8Array) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(text)
}

function decode(value: unknown, size?: number) {
  if (typeof value !== 'string') throw invalid()
  const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
  if (size !== undefined && bytes.length !== size) throw invalid()
  return bytes
}

function invalid() {
  return new AppError('protocol', '加密通信校验失败，请刷新页面后重试')
}

async function negotiate() {
  if (!globalThis.crypto?.subtle)
    throw new AppError('protocol', '加密通信需要支持 Web Crypto 的浏览器和 HTTPS 或 localhost')
  const pair = await crypto.subtle.generateKey(curve, false, ['deriveBits'])
  const publicKey = encode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
  const started = performance.now()
  const response = await fetch('/api/v1/transport/keys', {
    method: 'POST',
    credentials: 'include',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ publicKey }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw unverified(response, 'public')
  try {
    const { keyId, publicKey: peer, serverTime, expiresIn } = await response.json()
    if (
      !Number.isSafeInteger(serverTime) ||
      !Number.isSafeInteger(expiresIn) ||
      expiresIn <= 0 ||
      expiresIn > 86_400
    )
      throw invalid()
    const salt = decode(keyId, 16)
    const remote = await crypto.subtle.importKey('raw', decode(peer, 65), curve, false, [])
    const bits = await crypto.subtle.deriveBits(
      { name: 'ECDH', public: remote },
      pair.privateKey,
      256,
    )
    const secret = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey'])
    new Uint8Array(bits).fill(0)
    const derive = (direction: string, usage: KeyUsage) =>
      crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt, info: utf8.encode('al-v1/' + direction) },
        secret,
        { name: 'AES-GCM', length: 256 },
        false,
        [usage],
      )
    return {
      keyId: keyId as string,
      offset: serverTime * 1000 - performance.now(),
      expires: started + expiresIn * 1000 - Math.min(15_000, expiresIn * 100),
      request: await derive('request', 'encrypt'),
      response: await derive('response', 'decrypt'),
    }
  } catch {
    throw invalid()
  }
}

type Keys = Awaited<ReturnType<typeof negotiate>>
let current: Keys | undefined
let pending: Promise<Keys> | undefined
let expiryTimer: ReturnType<typeof setTimeout> | undefined

export function clearTransport() {
  clearTimeout(expiryTimer)
  current = undefined
  pending = undefined
}

// One caller cancelling must not abort negotiation for other concurrent requests.
async function acquire(signal: AbortSignal) {
  signal.throwIfAborted()
  if (current && current.expires > performance.now()) return current
  const shared = (pending ??= negotiate()
    .then((keys) => {
      if (pending !== shared) throw invalid()
      clearTimeout(expiryTimer)
      current = keys
      expiryTimer = setTimeout(
        () => {
          current = undefined
        },
        Math.max(0, keys.expires - performance.now()),
      )
      return keys
    })
    .finally(() => {
      if (pending === shared) pending = undefined
    }))
  let cancel: () => void
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
  })
  try {
    return await Promise.race([shared, aborted])
  } finally {
    signal.removeEventListener('abort', cancel!)
  }
}

type SendOptions = RequestInit & { signal: AbortSignal }
const identityPath = '/api/v1/auth/me'

function unverified(response: Response, auth: RequestAuth) {
  const info = {
    unverified: true,
    status: response.status,
    traceId: response.headers.get('X-Trace-Id') ?? undefined,
    auth,
  }
  if (!response.ok && response.status !== 401)
    return responseError(response.status, undefined, info)
  return new AppError('protocol', '无法验证服务器响应，请重试', info)
}

export async function encryptedFetch(path: string, init: SendOptions, auth: RequestAuth) {
  try {
    return await send(path, init, auth, true)
  } catch (error) {
    const restoring = path === identityPath && (init.method ?? 'GET').toUpperCase() === 'GET'
    if (
      init.signal.aborted ||
      !(error instanceof AppError && error.unverified && error.status === 401) ||
      (auth === 'public' && !restoring)
    )
      throw error

    // Only a separately authenticated identity response can invalidate the session.
    // Never carry over a write body, idempotency key or the original operation.
    let identity: Response
    try {
      identity = await send(
        identityPath,
        { credentials: 'include', signal: init.signal },
        'public',
        false,
      )
    } catch {
      if (init.signal.aborted) throw new AppError('timeout', '请求超时，请稍后重试', error)
      throw error
    }
    if (identity.status === 401)
      throw responseError(401, undefined, { auth, traceId: error.traceId })
    if (restoring && identity.ok) return identity
    throw error
  }
}

async function send(
  path: string,
  init: SendOptions,
  auth: RequestAuth,
  allowRenewal: boolean,
): Promise<Response> {
  const url = new URL(path, location.origin)
  if (
    url.origin !== location.origin ||
    !url.pathname.startsWith('/api/') ||
    url.hash ||
    (init.body != null && typeof init.body !== 'string')
  )
    throw invalid()
  const keys = await acquire(init.signal)
  const headers = new Headers(init.headers)
  const method = (init.method ?? 'GET').toUpperCase()
  const time = String(Math.floor((performance.now() + keys.offset) / 1000))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const nonce = encode(iv)
  const aad = [
    'al-v1',
    keys.keyId,
    time,
    nonce,
    method,
    url.pathname + url.search,
    headers.get('Idempotency-Key') ?? '',
  ].join('\n')
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: utf8.encode(aad) },
      keys.request,
      utf8.encode(init.body ?? ''),
    ),
  )
  headers.set('X-AL-Key', keys.keyId)
  headers.set('X-AL-Time', time)
  headers.set('X-AL-Nonce', nonce)
  headers.set('X-AL-Tag', encode(sealed.subarray(-16)))
  if (sealed.length > 16) headers.set('Content-Type', 'application/json')
  init.signal.throwIfAborted()
  const response = await fetch(path, {
    ...init,
    method,
    headers,
    redirect: 'error',
    cache: 'no-store',
    body: sealed.length > 16 ? JSON.stringify(encode(sealed.subarray(0, -16))) : undefined,
  })
  if (!response.headers.has('X-AL-Tag')) {
    const skew = response.headers.get('X-AL-Clock-Skew') === '1'
    if (response.status === 400 && (skew || response.headers.get('X-AL-Expired') === '1')) {
      if (current === keys) current = undefined
      if (method === 'GET' && allowRenewal) return send(path, init, auth, false)
      throw new AppError('protocol', skew ? '通信时间偏差过大，请重试' : '加密密钥已失效，请重试', {
        status: 400,
        auth,
      })
    }
    throw unverified(response, auth)
  }
  try {
    const text = await response.text()
    const cipher = text ? decode(JSON.parse(text)) : new Uint8Array()
    const data = new Uint8Array(cipher.length + 16)
    data.set(cipher)
    data.set(decode(response.headers.get('X-AL-Tag'), 16), cipher.length)
    const plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: decode(response.headers.get('X-AL-Nonce'), 12),
        additionalData: utf8.encode(aad + '\n' + response.status),
      },
      keys.response,
      data,
    )
    init.signal.throwIfAborted()
    return new Response(plain.byteLength ? plain : null, {
      status: response.status,
      headers: response.headers,
    })
  } catch {
    const error = unverified(response, auth)
    // The request layer gives explicit caller cancellation precedence over the deadline.
    if (init.signal.aborted) throw new AppError('timeout', '请求超时，请稍后重试', error)
    throw error
  }
}
