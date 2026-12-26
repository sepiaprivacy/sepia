import { useEffect, useState, type ReactNode } from 'react'
import { AppState, Platform } from 'react-native'
import * as Network from 'expo-network'
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError } from './types'

/** A page that waited a quarter of a minute for nothing waits once more, not twice. */
export const tryAgain = (count: number, error: unknown): boolean => {
  if (!(error instanceof ApiError)) return count < 2
  return error.status !== 401 && error.status !== 404 && count < (error.code === 'too_slow' ? 1 : 2)
}

/**
 * React Query wired to the app lifecycle: refetch on foreground and when the connection is back, pause polling in the
 * background. `networkMode: 'always'`: without a connection a page says so and offers to try again. The default would
 * hold the request back and leave a spinner.
 */
export function QueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          mutations: { networkMode: 'always' },
          queries: {
            networkMode: 'always',
            refetchOnReconnect: true,
            staleTime: 10_000,
            retry: tryAgain,
          },
        },
      }),
  )
  useEffect(() => {
    if (Platform.OS === 'web') return
    const sub = AppState.addEventListener('change', (status) => focusManager.setFocused(status === 'active'))
    // Phones have no "online" event of the browser's kind, which is what React Query listens for by itself.
    const net = Network.addNetworkStateListener((state) => onlineManager.setOnline(state.isConnected !== false))
    return () => {
      sub.remove()
      net.remove()
    }
  }, [])
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}
