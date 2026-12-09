import { lazy } from 'react'
import { createBrowserRouter, type RouteObject } from 'react-router'
import App from '@/App.tsx'
import { RouteError } from '@/components/RouteError'
import { accountPaths } from '@/features/accounts/paths'

const Accounts = lazy(async () => ({
  default: (await import('@/features/accounts/Accounts')).Accounts,
}))

export const routes: RouteObject[] = [
  {
    path: accountPaths.all,
    Component: App,
    ErrorBoundary: RouteError,
    children: [
      { index: true, Component: Accounts },
      { path: accountPaths.starred, caseSensitive: true, Component: Accounts },
      { path: accountPaths.ssh, caseSensitive: true, Component: Accounts },
      { path: accountPaths.platform, caseSensitive: true, Component: Accounts },
    ],
  },
  {
    path: '/setup',
    lazy: async () => ({ Component: (await import('@/features/setup/Setup')).Setup }),
    ErrorBoundary: RouteError,
  },
]

export const router = createBrowserRouter(routes)
