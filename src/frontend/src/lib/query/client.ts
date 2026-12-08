import { isCancelledError, MutationCache, QueryCache, QueryClient } from '@tanstack/react-query'
import { AppError, getErrorMessage, isAbortError } from '@/lib/api/app-error'
import type { ErrorMeta } from '@/lib/query/meta'

const expiredSessions = new WeakSet<QueryClient>()

/** Call after a successful login/identity restoration, before resuming protected queries. */
export function resetSessionExpiration(client: QueryClient): void {
  expiredSessions.delete(client)
}

export interface QueryErrorHandlers {
  notifyError: (message: string, error: unknown) => void
  /** Clear in-memory identity and navigate to login in the authentication module. */
  onSessionExpired?: () => void | Promise<void>
}

function shouldRetryQuery(failureCount: number, error: Error): boolean {
  if (failureCount >= 2 || !(error instanceof AppError)) return false
  if (error.kind === 'network' || error.kind === 'timeout') return true
  return error.kind === 'http' && [408, 502, 503, 504].includes(error.status ?? 0)
}

export function createQueryClient(handlers: QueryErrorHandlers): QueryClient {
  const handleError = (error: unknown, meta?: ErrorMeta) => {
    if (isAbortError(error) || isCancelledError(error)) return

    if (error instanceof AppError && error.confirmedUnauthorized && error.auth === 'required') {
      // A mounted observer may rebuild its query after clear(). Bound the expiration
      // episode even when the authentication callback cannot immediately unmount it.
      if (expiredSessions.has(client)) return
      expiredSessions.add(client)
      // Cancels pending reads and removes mutation entries. Membership checks below also
      // prevent old in-flight writes from clearing a later session's cache.
      client.clear()
      handlers.notifyError('登录状态已失效，请重新登录', error)
      try {
        const completion = handlers.onSessionExpired?.()
        if (completion) {
          void completion.catch(() =>
            handlers.notifyError('登录状态更新失败，请刷新页面后重试', error),
          )
        }
      } catch {
        handlers.notifyError('登录状态更新失败，请刷新页面后重试', error)
      }
      return
    }

    if (meta?.errorPresentation === 'local' || meta?.errorPresentation === 'silent') return
    handlers.notifyError(getErrorMessage(error), error)
  }

  const queryCache = new QueryCache({
    onError: (error, query) => {
      if (queryCache.get(query.queryHash) === query) handleError(error, query.meta)
    },
  })
  const mutationCache = new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      if (mutationCache.getAll().some((cached) => cached === mutation)) {
        handleError(error, mutation.meta)
      }
    },
  })
  const client = new QueryClient({
    queryCache,
    mutationCache,
    defaultOptions: {
      queries: { retry: shouldRetryQuery },
      mutations: { retry: false },
    },
  })
  return client
}
