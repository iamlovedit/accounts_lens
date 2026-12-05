import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { App as AntdApp, ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { createQueryClient } from '@/lib/query/client'
import type { QueryErrorHandlers } from '@/lib/query/client'
import { createTheme, type ColorScheme } from '@/theme'

interface AppProvidersProps {
  children: ReactNode
  onSessionExpired?: QueryErrorHandlers['onSessionExpired']
}

function QueryProvider({ children, onSessionExpired }: AppProvidersProps) {
  const { message } = AntdApp.useApp()
  const [runtime] = useState(() => {
    const handlers: QueryErrorHandlers = {
      notifyError: (content) => {
        void message.error(content)
      },
      onSessionExpired,
    }
    return {
      client: createQueryClient(handlers),
      setSessionHandler: (handler: AppProvidersProps['onSessionExpired']) => {
        handlers.onSessionExpired = handler
      },
    }
  })
  useEffect(() => {
    runtime.setSessionHandler(onSessionExpired)
  }, [runtime, onSessionExpired])

  return <QueryClientProvider client={runtime.client}>{children}</QueryClientProvider>
}

const DARK_QUERY = '(prefers-color-scheme: dark)'
const themes = { light: createTheme('light'), dark: createTheme('dark') }

function subscribeToScheme(notify: () => void) {
  const media = window.matchMedia?.(DARK_QUERY)
  media?.addEventListener?.('change', notify)
  return () => media?.removeEventListener?.('change', notify)
}

function currentScheme(): ColorScheme {
  return window.matchMedia?.(DARK_QUERY)?.matches ? 'dark' : 'light'
}

/** Ant Design locale and tokens. The scheme follows the system, as App.css does. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const scheme = useSyncExternalStore(subscribeToScheme, currentScheme)
  return (
    <ConfigProvider locale={zhCN} button={{ autoInsertSpace: false }} theme={themes[scheme]}>
      {children}
    </ConfigProvider>
  )
}

export function AppProviders({ children, onSessionExpired }: AppProvidersProps) {
  return (
    <ThemeProvider>
      <AntdApp component={false}>
        <QueryProvider onSessionExpired={onSessionExpired}>{children}</QueryProvider>
      </AntdApp>
    </ThemeProvider>
  )
}
