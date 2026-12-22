import { useQuery } from '@tanstack/react-query'
import { config, familiesEnabled } from '../lib/config'
import { api } from './client'

export const queryKeys = {
  me: ['me'] as const,
  dashboard: ['dashboard'] as const,
  letterPreview: ['letter-preview'] as const,
  request: (ref: string) => ['request', ref] as const,
  peopleSearch: ['people-search'] as const,
  hints: ['people-search-hints'] as const,
  /** Household queries are per user, not per profile: they survive a profile switch. */
  household: ['household'] as const,
  /** The login's own product-updates choice: per user, kept across profile switches. */
  marketing: ['marketing'] as const,
}

/** Product updates (opt-in email). Signed-in cloud/dev only; never per profile. */
export function useMarketingConsent(enabled = true) {
  return useQuery({ queryKey: queryKeys.marketing, queryFn: () => api.marketingConsent(), enabled: enabled && config.mode !== 'self' })
}

/** Query keys that belong to the active profile (cleared when you switch profiles). */
export const PROFILE_SCOPED = new Set(['me', 'dashboard', 'letter-preview', 'request', 'people-search', 'people-search-hints', 'billing'])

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

/** The people-search report; polled every 5s while a scan runs. */
export function usePeopleSearch() {
  return useQuery({
    queryKey: queryKeys.peopleSearch,
    queryFn: () => api.peopleSearch(),
    refetchInterval: (q) => (q.state.data?.scan?.status === 'running' ? 5_000 : config.refreshMs),
    refetchIntervalInBackground: false,
  })
}

/** Your household, or null. Never fetched in self mode. */
export function useHousehold(enabled = true) {
  return useQuery({
    queryKey: queryKeys.household,
    queryFn: () => api.household(),
    enabled: enabled && familiesEnabled,
    // Pending invites turn into members while you watch.
    refetchInterval: (q) => (q.state.data?.members.some((m) => m.status === 'invited') ? 10_000 : false),
  })
}
