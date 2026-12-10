import { encryptedFetch } from '@/lib/api/transport'
import { AppError, responseError } from '@/lib/api/app-error'
import type { RequestAuth } from '@/lib/api/app-error'

export interface ApiRequestOptions extends Omit<RequestInit, 'credentials'> {
  json?: unknown
  timeoutMs?: number
  /** Mark login and other public endpoints explicitly to avoid expiring an active session. */
  auth?: RequestAuth
}

interface SuccessEnvelope {
  succeed: true
  data?: unknown
  traceId?: string
}

interface FailureEnvelope {
  succeed: false
  code: string
  message: string
  traceId?: string
  details?: unknown
}

function isEnvelope(value: unknown): value is SuccessEnvelope | FailureEnvelope {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const envelope = value as Record<string, unknown>
  if (envelope.traceId !== undefined && typeof envelope.traceId !== 'string') return false
  return (
    envelope.succeed === true ||
    (envelope.succeed === false &&
      typeof envelope.code === 'string' &&
      envelope.code.trim().length > 0 &&
      typeof envelope.message === 'string' &&
      envelope.message.trim().length > 0)
  )
}

type RequiredData = ApiRequestOptions & { response?: 'required' }
type OptionalData = ApiRequestOptions & { response: 'optional' }
type NoData = ApiRequestOptions & { response: 'void' }
type Options = RequiredData | OptionalData | NoData

export function apiRequest<T>(path: string, options?: RequiredData): Promise<T>
export function apiRequest<T>(path: string, options: OptionalData): Promise<T | undefined>
export function apiRequest(path: string, options: NoData): Promise<void>
export function apiRequest(path: string, options?: Options) {
  return request(path, options)
}

// TanStack Query reserves undefined for missing cache entries.
export function apiQuery<T>(path: string, options?: RequiredData): Promise<T>
export function apiQuery<T>(path: string, options: OptionalData): Promise<T | null>
export function apiQuery(path: string, options: NoData): Promise<null>
export async function apiQuery(path: string, options?: Options) {
  return (await request(path, options)) ?? null
}

async function request(path: string, options: Options = {}): Promise<unknown> {
  // Keep credentialed requests on this application's API origin.
  if (!path.startsWith('/api/')) throw new TypeError('API paths must start with /api/')

  const {
    response: mode = 'required',
    json,
    timeoutMs = 15_000,
    auth = 'required',
    signal,
    ...init
  } = options
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('timeoutMs must be a positive finite number')
  }
  if (json !== undefined && init.body != null) {
    throw new TypeError('Use either json or body, not both')
  }
  if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError')

  const headers = new Headers(init.headers)
  if (!headers.has('Accept')) headers.set('Accept', 'application/json')
  if (json !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const body = json === undefined ? init.body : JSON.stringify(json)
  const controller = new AbortController()
  let cancellation: 'caller' | 'timeout' | undefined
  const cancel = (reason: 'caller' | 'timeout') => {
    if (controller.signal.aborted) {
      return
    }
    cancellation = reason
    controller.abort()
  }
  const onAbort = () => cancel('caller')
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => cancel('timeout'), timeoutMs)
  let response: Response | undefined

  try {
    response = await encryptedFetch(
      path,
      {
        ...init,
        body,
        headers,
        credentials: 'include',
        signal: controller.signal,
      },
      auth,
    )

    // Read inside the timeout/cancellation scope: receiving headers isn't completion.
    const text = response.status === 204 ? undefined : await response.text()
    let payload: unknown
    try {
      payload = text === undefined ? { succeed: true } : JSON.parse(text)
    } catch (cause) {
      if (response.ok) {
        throw new AppError('protocol', '服务器响应格式异常，请稍后重试', {
          status: response.status,
          traceId: response.headers.get('X-Trace-Id') ?? undefined,
          auth,
          cause,
        })
      }
    }

    const envelope = isEnvelope(payload) ? payload : undefined
    const traceId = envelope?.traceId ?? response.headers.get('X-Trace-Id') ?? undefined
    if (!response.ok || envelope?.succeed === false) {
      const failure = envelope?.succeed === false ? envelope : undefined
      throw responseError(response.status, failure?.message, {
        code: failure?.code,
        traceId,
        details: failure?.details,
        auth,
      })
    }
    if (!envelope || (mode === 'required' && envelope.data === undefined)) {
      throw new AppError('protocol', '服务器响应格式异常，请稍后重试', {
        status: response.status,
        traceId,
        auth,
      })
    }
    return mode === 'void' ? undefined : envelope.data
  } catch (cause) {
    if (cancellation === 'caller') throw new DOMException('请求已取消', 'AbortError')
    if (cause instanceof AppError) throw cause
    // A broken response body must not hide an HTTP failure already received in headers.
    if (response && !response.ok) {
      throw responseError(response.status, undefined, {
        traceId: response.headers.get('X-Trace-Id') ?? undefined,
        auth,
        cause,
      })
    }
    if (cancellation === 'timeout') {
      throw new AppError('timeout', '请求超时，请检查网络后重试', {
        status: response?.status,
        traceId: response?.headers.get('X-Trace-Id') ?? undefined,
        auth,
        cause,
      })
    }
    throw new AppError('network', '网络连接失败，请检查网络后重试', {
      status: response?.status,
      traceId: response?.headers.get('X-Trace-Id') ?? undefined,
      auth,
      cause,
    })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
