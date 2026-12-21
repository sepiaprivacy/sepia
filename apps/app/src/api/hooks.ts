import { useQuery } from '@tanstack/react-query'
import { config } from '../lib/config'
import { api } from './client'

export const queryKeys = {
  me: ['me'] as const,
  dashboard: ['dashboard'] as const,
  request: (ref: string) => ['request', ref] as const,
}

export function useMe(enabled = true) {
  return useQuery({ queryKey: queryKeys.me, queryFn: () => api.me(), enabled })
}

/** The dashboard, refreshed every 30s while the app is in the foreground (focusManager pauses it otherwise). */
export function useDashboard() {
  return useQuery({ queryKey: queryKeys.dashboard, queryFn: () => api.dashboard(), refetchInterval: config.refreshMs, refetchIntervalInBackground: false })
}

export function useRequestDetail(ref: string) {
  return useQuery({ queryKey: queryKeys.request(ref), queryFn: () => api.request(ref), enabled: !!ref })
}
