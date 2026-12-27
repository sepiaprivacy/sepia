import { Platform } from 'react-native'
import * as Application from 'expo-application'
import { useQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { APP_HEADER, APP_ROUTES, type AppStatus } from '@sepia/contracts'
import { config } from './config'
import { fetchWithin, READ_MS } from './timeout'

/**
 * Which app is calling, on phones only: `x-sepia-app: ios/1.0.0+12`. The API uses it to say that a version is too old
 * (apps/api/src/app-version.ts). It names the version and nothing about the person or the phone.
 */
export const appHeaders: Record<string, string> =
  Platform.OS === 'web' ? {} : { [APP_HEADER]: `${Platform.OS}/${Application.nativeApplicationVersion ?? '0.0.0'}+${Application.nativeBuildVersion ?? '0'}` }

/** Set when the API said this version is too old: by the check below, or by any call it refused with 426. */
let outdated: { storeUrl: string | null } | null = null
const listeners = new Set<() => void>()

export function setOutdated(next: { storeUrl: string | null } | null) {
  if (outdated?.storeUrl === next?.storeUrl && !outdated === !next) return
  outdated = next
  for (const l of listeners) l()
}

export const isOutdated = () => outdated

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

/** Null while this version is fine, or nothing is known (offline). Asked at the start and when the app comes back. */
export function useOutdated(): { storeUrl: string | null } | null {
  useQuery({
    queryKey: ['app-status'],
    enabled: Platform.OS !== 'web' && !config.mock,
    staleTime: 60_000,
    retry: 1,
    queryFn: async () => {
      const res = await fetchWithin(READ_MS, config.apiUrl + APP_ROUTES.appStatus.split(' ')[1]!, { headers: { accept: 'application/json', ...appHeaders }, credentials: 'omit' })
      if (!res.ok) throw new Error(`app status ${res.status}`)
      const status = (await res.json()) as AppStatus
      setOutdated(status.supported ? null : { storeUrl: status.storeUrl })
      return status
    },
  })
  return useSyncExternalStore(subscribe, isOutdated, isOutdated)
}
