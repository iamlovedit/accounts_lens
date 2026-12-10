// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppError } from '@/lib/api/app-error'
import { apiQuery, apiRequest } from '@/lib/api/request'
import { QueryError } from '@/components/QueryError'
import { AppProviders } from '@/providers/AppProviders'
import { SORT_STORAGE_KEY, usePreferencesStore, VIEW_STORAGE_KEY } from '@/stores/preferences'
import { THEME_STORAGE_KEY, useThemeStore } from '@/stores/theme'

// Exercise the business contract above the separately tested encrypted wire format.
vi.mock('@/lib/api/transport', () => ({
  encryptedFetch: (path: string, init: RequestInit) => fetch(path, init),
  clearTransport: vi.fn(),
}))

afterEach(() => {
  cleanup()
  localStorage.clear()
  delete document.documentElement.dataset.theme
  usePreferencesStore.getState().syncFromStorage()
  useThemeStore.getState().syncFromStorage()
})

function SaveButton({ local = false }: { local?: boolean }) {
  const mutation = useMutation({
    mutationFn: () =>
      apiRequest('/api/v1/users', { method: 'POST', response: 'void', json: { name: '张三' } }),
    meta: { errorPresentation: local ? 'local' : 'global' },
  })
  return (
    <>
      <button onClick={() => mutation.mutate()}>保存</button>
      {local && mutation.error && <p>表单错误：{mutation.error.message}</p>}
    </>
  )
}

function UserList() {
  const query = useQuery({
    queryKey: ['users'],
    queryFn: ({ signal }) => apiQuery<{ name: string }[]>('/api/v1/users', { signal }),
    meta: { errorPresentation: 'local' },
  })
  if (query.data !== undefined) return <p>{query.data[0].name}</p>
  if (query.isError)
    return (
      <QueryError
        error={query.error}
        onRetry={() => {
          void query.refetch()
        }}
      />
    )
  return <p>加载中</p>
}

function SessionFailure() {
  const query = useQuery({
    queryKey: ['session'],
    queryFn: async () => {
      throw new AppError('http', 'unauthorized', { status: 401 })
    },
  })
  return <p>{query.isPending ? '加载中' : '已完成'}</p>
}

function ExpireSessionButton() {
  const mutation = useMutation({
    mutationFn: async () => {
      throw new AppError('http', 'unauthorized', { status: 401 })
    },
  })
  return <button onClick={() => mutation.mutate()}>触发会话失效</button>
}

function CacheProbe() {
  const client = useQueryClient()
  return (
    <>
      <button onClick={() => client.setQueryData(['probe'], 'cached')}>写入缓存</button>
      <button onClick={() => client.invalidateQueries({ queryKey: ['probe'] })}>读取缓存</button>
      <CacheValue />
    </>
  )
}

function CacheValue() {
  const query = useQuery({ queryKey: ['probe'], enabled: false, queryFn: async () => 'unused' })
  return <p>{query.data ?? 'empty'}</p>
}

describe('AppProviders', () => {
  it.each(['omitted', 'asynchronous'] as const)(
    'bounds a mounted protected query expiration when the callback is %s',
    async (mode) => {
      let attempts = 0
      let expirationCalls = 0
      function ProtectedView() {
        const query = useQuery({
          queryKey: ['mounted-protected'],
          queryFn: async () => {
            attempts++
            throw new AppError('http', 'unauthorized', { status: 401 })
          },
        })
        return <p>{query.isError ? '会话请求失败' : '加载中'}</p>
      }
      const callback =
        mode === 'omitted'
          ? undefined
          : () => {
              expirationCalls++
              return new Promise<void>(() => {})
            }
      render(
        <AppProviders onSessionExpired={callback}>
          <ProtectedView />
        </AppProviders>,
      )
      await waitFor(() => expect(attempts).toBeGreaterThanOrEqual(2))
      // Allow React to rebuild the removed query; a repeated-clear loop would keep fetching.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30))
      })
      expect(attempts).toBe(2)
      expect(expirationCalls).toBe(mode === 'omitted' ? 0 : 1)
      expect(screen.getAllByText('登录状态已失效，请重新登录')).toHaveLength(1)
      expect(screen.getByText('会话请求失败')).toBeInTheDocument()
    },
  )

  it('displays one global business error for a failed mutation in StrictMode', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json(
        { succeed: false, code: 'USER_CONFLICT', message: '用户名已存在', traceId: 't' },
        { status: 409 },
      ),
    )
    render(
      <StrictMode>
        <AppProviders>
          <SaveButton />
        </AppProviders>
      </StrictMode>,
    )
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText('用户名已存在')).toBeInTheDocument()
    expect(screen.getAllByText('用户名已存在')).toHaveLength(1)
  })

  it('shows a local form error without a global toast', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json(
        { succeed: false, code: 'USER_CONFLICT', message: '用户名已存在', traceId: 't' },
        { status: 409 },
      ),
    )
    render(
      <AppProviders>
        <SaveButton local />
      </AppProviders>,
    )
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText('表单错误：用户名已存在')).toBeInTheDocument()
    expect(screen.queryByText('用户名已存在')).not.toBeInTheDocument()
  })

  it('renders a local query error and reloads the data when retry is clicked', async () => {
    let shouldFail = true
    vi.stubGlobal('fetch', async () =>
      shouldFail
        ? Response.json(
            { succeed: false, code: 'USER_NOT_FOUND', message: '用户不存在', traceId: 't' },
            { status: 404 },
          )
        : Response.json({ succeed: true, data: [{ name: '张三' }], traceId: 't' }),
    )
    render(
      <AppProviders>
        <UserList />
      </AppProviders>,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('用户不存在')
    shouldFail = false
    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }))
    expect(await screen.findByText('张三')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('invokes the injected session-expiration callback', async () => {
    let expired = false
    render(
      <AppProviders
        onSessionExpired={() => {
          expired = true
        }}
      >
        <SessionFailure />
      </AppProviders>,
    )
    await waitFor(() => expect(expired).toBe(true))
    expect(await screen.findByText('登录状态已失效，请重新登录')).toBeInTheDocument()
  })

  it('uses the latest session callback after the provider rerenders', async () => {
    let originalCalls = 0
    let currentCalls = 0
    const view = render(
      <AppProviders
        onSessionExpired={() => {
          originalCalls++
        }}
      >
        <ExpireSessionButton />
      </AppProviders>,
    )
    view.rerender(
      <AppProviders
        onSessionExpired={() => {
          currentCalls++
        }}
      >
        <ExpireSessionButton />
      </AppProviders>,
    )
    fireEvent.click(screen.getByRole('button', { name: '触发会话失效' }))
    await waitFor(() => expect(currentCalls).toBe(1))
    expect(originalCalls).toBe(0)
  })

  it('keeps query data when the provider rerenders', async () => {
    const view = render(
      <AppProviders>
        <CacheProbe />
      </AppProviders>,
    )
    fireEvent.click(screen.getByRole('button', { name: '写入缓存' }))
    expect(await screen.findByText('cached')).toBeInTheDocument()
    view.rerender(
      <AppProviders>
        <CacheProbe />
      </AppProviders>,
    )
    expect(screen.getByText('cached')).toBeInTheDocument()
  })

  it('does not display an error when a query is cancelled on unmount', async () => {
    vi.stubGlobal(
      'fetch',
      (_path: string, { signal }: RequestInit) =>
        new Promise<never>((_resolve, reject) => {
          signal!.addEventListener('abort', () => reject(signal!.reason))
        }),
    )
    const view = render(
      <AppProviders>
        <UserList />
      </AppProviders>,
    )
    view.rerender(
      <AppProviders>
        <p>其他页面</p>
      </AppProviders>,
    )
    await waitFor(() => expect(screen.getByText('其他页面')).toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText(/网络连接失败/)).not.toBeInTheDocument()
  })

  it('syncs theme, view and sort preferences across tabs on storage events', () => {
    render(
      <AppProviders>
        <p>ok</p>
      </AppProviders>,
    )
    localStorage.setItem(VIEW_STORAGE_KEY, '表格')
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: VIEW_STORAGE_KEY }))
    })
    expect(usePreferencesStore.getState().view).toBe('表格')

    localStorage.setItem(SORT_STORAGE_KEY, 'name')
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: SORT_STORAGE_KEY }))
    })
    expect(usePreferencesStore.getState().sort).toBe('name')

    localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY }))
    })
    expect(useThemeStore.getState().mode).toBe('dark')
  })
})
