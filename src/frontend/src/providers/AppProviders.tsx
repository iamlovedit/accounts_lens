import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { App as AntdApp, ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { createQueryClient } from '@/lib/query/client'
import type { QueryErrorHandlers } from '@/lib/query/client'
import { SORT_STORAGE_KEY, usePreferencesStore, VIEW_STORAGE_KEY } from '@/stores/preferences'
import {
  applyThemeToDocument,
  resolveColorScheme,
  THEME_STORAGE_KEY,
  useThemeStore,
} from '@/stores/theme'
import { createTheme } from '@/theme'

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

function isSystemDark(): boolean {
  return window.matchMedia?.(DARK_QUERY)?.matches ?? false
}

/** Ant Design locale and tokens. Supports system, light and dark modes via Zustand. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const mode = useThemeStore((state) => state.mode)
  const syncFromStorage = useThemeStore((state) => state.syncFromStorage)
  const syncPreferences = usePreferencesStore((state) => state.syncFromStorage)
  const systemDark = useSyncExternalStore(subscribeToScheme, isSystemDark)
  const scheme = resolveColorScheme(mode, systemDark)

  useLayoutEffect(() => {
    applyThemeToDocument(mode, scheme)
  }, [mode, scheme])

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === THEME_STORAGE_KEY) syncFromStorage()
      if (event.key === null || event.key === VIEW_STORAGE_KEY || event.key === SORT_STORAGE_KEY) {
        syncPreferences()
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [syncFromStorage, syncPreferences])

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
