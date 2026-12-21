import { useEffect, useState, type ReactNode } from 'react'
import { AppState, Platform } from 'react-native'
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError } from './types'

/** React Query wired to the app lifecycle: refetch on foreground, pause polling in the background. */
export function QueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 10_000,
            retry: (count, error) => !(error instanceof ApiError && (error.status === 401 || error.status === 404)) && count < 2,
          },
        },
      }),
  )
  useEffect(() => {
    if (Platform.OS === 'web') return
    const sub = AppState.addEventListener('change', (status) => focusManager.setFocused(status === 'active'))
    return () => sub.remove()
  }, [])
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}
