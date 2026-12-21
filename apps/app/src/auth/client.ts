import { Platform } from 'react-native'
import * as SecureStore from 'expo-secure-store'
import * as Linking from 'expo-linking'
import { createAuthClient } from 'better-auth/react'
import { magicLinkClient } from 'better-auth/client/plugins'
import { expoClient, getSetCookie, storageAdapter } from '@better-auth/expo/client'
import { config } from '../lib/config'

const STORAGE_PREFIX = 'brokerhub'

/**
 * Better Auth against `${EXPO_PUBLIC_API_URL}/api/auth`. On iOS/Android the session cookie lives in SecureStore and
 * is sent by the expo plugin; on web the browser keeps the API's cookie (credentials: include).
 */
export const authClient = createAuthClient({
  baseURL: `${config.apiUrl}/api/auth`,
  fetchOptions: { credentials: 'include' },
  plugins: [
    magicLinkClient(),
    expoClient({ scheme: config.scheme, storagePrefix: STORAGE_PREFIX, storage: SecureStore }),
  ],
})

/** Where the magic link sends the person back to: the app's deep link on phones, this site on web. */
export function magicLinkCallbackURL(): string {
  if (Platform.OS === 'web') return `${globalThis.location?.origin ?? ''}/auth/callback`
  return Linking.createURL('/auth/callback', { scheme: config.scheme })
}

/**
 * Native magic-link return. The API's expo() server plugin appends the session's Set-Cookie to the deep link as
 * `?cookie=`; store it where the expo client plugin reads it, then tell Better Auth to reload the session.
 */
export async function acceptCallbackCookie(setCookie: string): Promise<void> {
  if (Platform.OS === 'web' || !setCookie) return
  const storage = storageAdapter(SecureStore)
  const key = `${STORAGE_PREFIX}_cookie`
  const prev = (await storage.getItemAsync(key)) ?? undefined
  await storage.setItemAsync(key, getSetCookie(setCookie, prev))
  authClient.$store.notify('$sessionSignal')
}

/** Cookie header for our own API calls on native (web relies on the browser's cookie jar). */
export async function authCookieHeader(): Promise<string | null> {
  if (Platform.OS === 'web') return null
  try {
    const cookie = await authClient.getCookie()
    return cookie || null
  } catch {
    return null
  }
}
