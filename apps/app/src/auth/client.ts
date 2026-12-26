import { Platform } from 'react-native'
import * as Linking from 'expo-linking'
import { createAuthClient } from 'better-auth/react'
import { magicLinkClient } from 'better-auth/client/plugins'
import { expoClient, storageAdapter } from '@better-auth/expo/client'
import { config } from '../lib/config'
import { secureStore } from '../lib/secure'
import { appHeaders } from '../lib/version'
import { authFetch } from '../lib/timeout'
import { isSafePath } from './memory'

const STORAGE_PREFIX = 'sepia'

/**
 * Better Auth against `${EXPO_PUBLIC_API_URL}/api/auth`. On iOS/Android the session cookie lives in SecureStore and
 * is sent by the expo plugin; on web the browser keeps the API's cookie (credentials: include).
 */
export const authClient = createAuthClient({
  baseURL: `${config.apiUrl}/api/auth`,
  // customFetchImpl: Better Auth passes a signal of its own for the session, and its `timeout` counts only without one.
  fetchOptions: { credentials: 'include', headers: appHeaders, ...(Platform.OS === 'web' ? null : { customFetchImpl: authFetch }) },
  plugins: [
    magicLinkClient(),
    expoClient({ scheme: config.scheme, storagePrefix: STORAGE_PREFIX, storage: secureStore }),
  ],
})

/**
 * Where the magic link (or Google) sends the person back to: the app's deep link on phones, this site on web.
 * `next` is an in-app path to continue to afterwards (e.g. "/invite?token=…"). `ask`, on a phone: which request this is
 * (memory.ts), so that the app knows the link of its own request when it opens.
 */
export function authCallbackURL(next?: string | null, ask?: string): string {
  const safeNext = next && isSafePath(next) ? next : null
  if (Platform.OS === 'web') {
    const base = `${globalThis.location?.origin ?? ''}/auth/callback`
    return safeNext ? `${base}?next=${encodeURIComponent(safeNext)}` : base
  }
  return Linking.createURL('/auth/callback', { scheme: config.scheme, queryParams: safeNext || ask ? { ...(ask ? { ask } : null), ...(safeNext ? { next: safeNext } : null) } : undefined })
}

/** Why a sign-in link did not sign anyone in. `offline`: it was never tried, so it still works. */
export type SignInFailure = 'expired' | 'too_many' | 'offline'

/**
 * iOS/Android: exchange the one-time token of a sign-in link for a session. The answer's cookie goes straight into
 * SecureStore (the expo plugin), so a session is never part of a link. Null when it worked.
 */
export async function exchangeSignInToken(token: string): Promise<SignInFailure | null> {
  let landed = ''
  const { data, error } = await authClient.magicLink.verify({
    query: { token },
    fetchOptions: {
      onError: ({ response }) => {
        landed = response?.url ?? ''
      },
    },
  })
  if (!error && data) return null
  return signInFailure(error?.status ?? 0, landed)
}

/**
 * The store reviewers' demo account: its address and key for a session. The path is a sign-in like any other to the expo
 * plugin (it keeps the cookie), and the sign-in listener is told by hand, because it only knows Better Auth's own paths.
 */
export async function signInWithKey(email: string, key: string): Promise<void> {
  const { error } = await authClient.$fetch('/sign-in/review', { method: 'POST', body: { email: email.trim(), key: key.trim() } })
  if (error) throw new Error((error as { message?: string }).message || 'That did not work. Check the connection and try again.')
  authClient.$store.notify('$sessionSignal')
}

/** Better Auth answers a bad token with a redirect that names the reason; `landed` is where it led. */
export function signInFailure(status: number, landed: string): SignInFailure {
  // too_many_signups: the API's limit on new accounts from one network in a day (apps/api/src/auth.ts).
  if (/[?&]error=too_many_signups\b/.test(landed)) return 'too_many'
  if (/[?&]error=/.test(landed)) return 'expired'
  return status === 0 || status >= 500 ? 'offline' : 'expired'
}

/** What a sign-in link in the email carries (apps/api/src/auth.ts signInLink). */
export interface OpenedLink {
  token: string
  next: string | null
  ask: string | null
}

/**
 * The same link for the installed app, from a browser on an Android phone: an address that names our app by its package, so
 * Android hands it to no other. Null anywhere else. An iPhone has no such address: `sepiaprivacy:` can be claimed by any
 * app, and the token in it is worth the account. There the link in the email opens the app by itself (universal links).
 * https://developer.chrome.com/docs/android/intents, https://www.rfc-editor.org/rfc/rfc8252#section-8.1
 */
export function appSignInURL({ token, next, ask }: OpenedLink, userAgent: string): string | null {
  if (!/Android/.test(userAgent)) return null
  const query = [['token', token], ['ask', ask], ['next', next]].flatMap(([k, v]) => (v ? [`${k}=${encodeURIComponent(v)}`] : [])).join('&')
  return `intent:///auth/open?${query}#Intent;scheme=${config.scheme};package=com.sepiaprivacy.app;end`
}

/** Sign this browser in with it instead: what a link asked for on the web does. */
export function webSignInURL(token: string, next: string | null): string {
  const back = encodeURIComponent(authCallbackURL(next))
  return `${config.apiUrl}/api/auth/magic-link/verify?token=${encodeURIComponent(token)}&callbackURL=${back}&newUserCallbackURL=${back}`
}

/**
 * Forget the session on this device without asking the server (after account deletion the server has already
 * deleted every session, so a normal sign-out call would fail). Native: drop the stored cookie. Web: the cookie now
 * names no session; Better Auth re-checks and reports signed out.
 */
export async function clearLocalAuth(): Promise<void> {
  try {
    // The expo plugin clears its stored cookie before the request goes out, so this works even though the server
    // answers that there is no session.
    await authClient.signOut()
  } catch {
    // expected: the session no longer exists
  }
  await dropStoredSession()
  authClient.$store.notify('$sessionSignal')
}

/** Native: the session kept on this phone goes. On the web the browser keeps it, not us. */
export async function dropStoredSession(): Promise<void> {
  if (Platform.OS === 'web') return
  const storage = storageAdapter(secureStore)
  await storage.setItemAsync(`${STORAGE_PREFIX}_cookie`, '{}').catch(() => {})
  await storage.setItemAsync(`${STORAGE_PREFIX}_session_data`, 'null').catch(() => {})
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
