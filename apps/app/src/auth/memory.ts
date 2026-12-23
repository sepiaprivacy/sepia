// Small per-device memories around sign-in: whether this device has signed in before (send returning visitors to
// /sign-in instead of /register), where to go after the magic-link round trip, and why they came (?intent=).

import { kv } from '../lib/storage'

const HAS_ACCOUNT = 'sepia.hasAccount'
const RETURN_TO = 'sepia.returnTo'
const INTENT = 'sepia.intent'
const SIGNUP_CONSENT = 'sepia.signupProductUpdates'

export type Intent = 'audit' | 'protect' | 'family'

export const memory = {
  async hasAccount(): Promise<boolean> {
    return (await kv.get<boolean>(HAS_ACCOUNT)) === true
  },
  async markHasAccount() {
    await kv.set(HAS_ACCOUNT, true)
  },
  /** After deleting the account: the next visit starts at /register. */
  async forgetAccount() {
    await kv.remove(HAS_ACCOUNT)
    await kv.remove(INTENT)
    await kv.remove(RETURN_TO)
  },
  /** Only in-app paths ("/invite?token=…"), never full URLs. */
  async setReturnTo(path: string | null) {
    if (path && isSafePath(path)) await kv.set(RETURN_TO, path)
    else await kv.remove(RETURN_TO)
  },
  async takeReturnTo(): Promise<string | null> {
    const path = await kv.get<string>(RETURN_TO)
    await kv.remove(RETURN_TO)
    return path && isSafePath(path) ? path : null
  },
  async peekReturnTo(): Promise<string | null> {
    const path = await kv.get<string>(RETURN_TO)
    return path && isSafePath(path) ? path : null
  },
  async setIntent(intent: Intent | null) {
    if (intent) await kv.set(INTENT, intent)
  },
  /**
   * The "product updates" box on /register, kept across the magic-link round trip (the account does not exist until
   * the link is opened). Sent once after sign-in by SignupConsentSync, with the wording version it showed.
   */
  async setSignupConsent(optedIn: boolean, wordingVersion: string) {
    await kv.set(SIGNUP_CONSENT, { optedIn, wordingVersion })
  },
  async takeSignupConsent(): Promise<{ optedIn: boolean; wordingVersion: string } | null> {
    const v = await kv.get<{ optedIn?: unknown; wordingVersion?: unknown }>(SIGNUP_CONSENT)
    await kv.remove(SIGNUP_CONSENT)
    return v && typeof v.optedIn === 'boolean' && typeof v.wordingVersion === 'string' ? { optedIn: v.optedIn, wordingVersion: v.wordingVersion } : null
  },
  async intent(): Promise<Intent | null> {
    const v = await kv.get<string>(INTENT)
    return v === 'audit' || v === 'protect' || v === 'family' ? v : null
  },
}

/** Where to go back to after signing in. Not the pages a signed-out person passes on the way ("your account is deleted"). */
export const worthReturningTo = (path: string | null | undefined): path is string => !!path && !['/', '/home', '/goodbye', '/delete-account'].includes(path)

/** A same-app path: starts with one slash, no scheme, no protocol-relative "//". */
export function isSafePath(path: string): boolean {
  return path.startsWith('/') && !path.startsWith('//') && !path.includes('://') && !path.includes('\\')
}

export function parseIntent(v: unknown): Intent | null {
  return v === 'audit' || v === 'protect' || v === 'family' ? v : null
}
