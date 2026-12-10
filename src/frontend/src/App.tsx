import { Suspense, useEffect, useState } from 'react'
import { Spin } from 'antd'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Outlet } from 'react-router'
import { AppProviders } from '@/providers/AppProviders'
import { Brand } from '@/components/Brand'
import { QueryError } from '@/components/QueryError'
import { resetSessionExpiration } from '@/lib/query/client'
import { restore, logout, type User } from '@/lib/api/auth'
import { Login } from '@/features/auth/Login'
import type { AccountsSession } from '@/features/accounts/Accounts'
import { useVaultUnlockStore } from '@/stores/vaultUnlock'

import '@/App.css'

function BootSplash() {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 150)
    return () => window.clearTimeout(timer)
  }, [])
  return (
    <main className="boot-splash" role="status" aria-label="正在加载">
      {visible && (
        <div className="boot-splash-inner">
          <Brand />
          <Spin size="small" />
        </div>
      )}
    </main>
  )
}

function Session({
  user,
  change,
}: {
  user: User | null | undefined
  change: (user: User | null) => void
}) {
  const client = useQueryClient()
  const clearUnlock = useVaultUnlockStore((state) => state.clearUnlock)
  const identity = useQuery({
    queryKey: ['identity'],
    queryFn: ({ signal }) => restore(signal),
    enabled: user === undefined,
    staleTime: Infinity,
    meta: { errorPresentation: 'local' },
  })
  useEffect(() => {
    void import('@/features/accounts/Accounts').catch(() => undefined)
  }, [])
  useEffect(() => {
    if (user === undefined && identity.data !== undefined) {
      resetSessionExpiration(client)
      change(identity.data)
    }
  }, [client, user, identity.data, change])
  const leave = useMutation({
    mutationFn: logout,
    onSuccess: () => {
      clearUnlock()
      client.clear()
      change(null)
    },
  })
  if (user === undefined) {
    if (identity.isError) {
      return (
        <main className="content">
          <QueryError
            error={identity.error}
            onRetry={() => void identity.refetch()}
            retrying={identity.isFetching}
          />
        </main>
      )
    }
    return <BootSplash />
  }
  if (!user)
    return (
      <Login
        enter={(next) => {
          clearUnlock()
          resetSessionExpiration(client)
          change(next)
        }}
      />
    )
  return (
    <Suspense fallback={<BootSplash />}>
      <Outlet
        key={user.id}
        context={
          { user, exit: () => leave.mutate(), leaving: leave.isPending } satisfies AccountsSession
        }
      />
    </Suspense>
  )
}
export default function App() {
  const [user, setUser] = useState<User | null>()
  const clearUnlock = useVaultUnlockStore((state) => state.clearUnlock)
  return (
    <AppProviders
      onSessionExpired={() => {
        clearUnlock()
        setUser(null)
      }}
    >
      <Session user={user} change={setUser} />
    </AppProviders>
  )
}
