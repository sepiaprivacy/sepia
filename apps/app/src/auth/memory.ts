// Small per-device memories around sign-in: whether this device has signed in before (send returning visitors to
// /sign-in instead of /register), where to go after the magic-link round trip, and why they came (?intent=).

import { MAX_PEOPLE } from '@sepia/core'
import { kv } from '../lib/storage'

const HAS_ACCOUNT = 'sepia.hasAccount'
const RETURN_TO = 'sepia.returnTo'
const INTENT = 'sepia.intent'
const PEOPLE = 'sepia.people'
const SIGNUP_CONSENT = 'sepia.signupProductUpdates'
const CODE = 'sepia.accessCode'
const LINK_ASKED = 'sepia.linkAsked'
/** As long as a sign-in link works (apps/api/src/auth.ts). */
const LINK_WORKS_MS = 15 * 60_000
/** A code nobody came back to use is forgotten: it does not belong on a shared computer for ever. */
const CODE_KEPT_MS = 7 * 86_400_000

/** `people`: more than one person. Links and devices from before say `family` for it. */
export type Intent = 'audit' | 'protect' | 'people'

/** An access code on its way through sign-in. It stays on this device: never in a link we send, a log or an address. */
export interface PendingCode {
  code: string
  /** The person pressed the button with it filled in: use it once they are signed in. Otherwise it only fills the field. */
  use: boolean
  /** Why it did not work, to show beside it. */
  error?: string
}

/** Who pressed the button with a code filled in: the address they typed, or Google, which does not tell it before. */
export type CodeOwner = { email: string } | 'google'
const GOOGLE = 'google'
/** Google sign-in is one round trip. A code from one that was not finished is not left for whoever signs in next. */
const GOOGLE_ROUND_TRIP_MS = 15 * 60_000

/**
 * Enough to recognise the address again, without leaving it on a shared computer. It decides only whether to use a code
 * by itself: it protects nothing, so a small hash does (FNV-1a, twice, for 64 bits).
 */
export function ownerMark(email: string): string {
  const s = email.trim().toLowerCase()
  const fnv = (seed: number) => {
    let h = seed
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0
    return h.toString(16).padStart(8, '0')
  }
  return fnv(0x811c9dc5) + fnv(0x9747b28c)
}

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
    await kv.remove(PEOPLE)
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
  /**
   * A phone asks for a sign-in link: a random value that travels in the link and back, so that the link of this request is
   * known when it opens (app/auth/open.tsx). Asked again while the first still works, it is the same value: either email
   * will do. `make`: lib/random.ts.
   */
  async askForLink(make: () => string): Promise<string> {
    const ask = (await freshAsk()) ?? make()
    await kv.set(LINK_ASKED, { ask, at: Date.now() })
    return ask
  },
  /** Is this the link that this phone asked for in the last quarter of an hour? */
  async isOwnLink(ask: string | null | undefined): Promise<boolean> {
    return !!ask && ask === (await freshAsk())
  },
  async forgetLink() {
    await kv.remove(LINK_ASKED)
  },
  async setIntent(intent: Intent | null) {
    if (intent) await kv.set(INTENT, intent)
  },
  /** For how many people a plan was looked at before signing up, so that the plan step starts there. */
  async setPeople(people: number | null) {
    if (people) await kv.set(PEOPLE, people)
    else await kv.remove(PEOPLE)
  },
  async people(): Promise<number | null> {
    return parsePeople(await kv.get<number>(PEOPLE))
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
  /** A code to use after sign-in needs its owner: without one it is used for nobody. */
  async setCode(pending: PendingCode | null, owner?: CodeOwner) {
    if (pending?.code.trim()) await kv.set(CODE, { ...pending, code: cleanCode(pending.code), at: Date.now(), ...(owner ? { owner: owner === 'google' ? GOOGLE : ownerMark(owner.email) } : {}) })
    else await kv.remove(CODE)
  },
  /**
   * The code to use for the account that just signed in, or null. A code belongs to the person who typed it: when
   * somebody else signs in on this device it is forgotten, neither used nor shown to them.
   */
  async codeFor(email: string): Promise<string | null> {
    const pending = await memory.code()
    if (!pending?.use) return null
    const { owner, at } = (await kv.get<{ owner?: unknown; at: number }>(CODE))!
    if (owner === ownerMark(email) || (owner === GOOGLE && Date.now() - at <= GOOGLE_ROUND_TRIP_MS)) return pending.code
    await kv.remove(CODE)
    return null
  },
  /** Sign-in started another way: a code that waited for a Google round trip is not for this one. */
  async dropGoogleCode() {
    if ((await kv.get<{ owner?: unknown }>(CODE))?.owner === GOOGLE) await kv.remove(CODE)
  },
  async code(): Promise<PendingCode | null> {
    const v = await kv.get<{ code?: unknown; use?: unknown; error?: unknown; at?: unknown }>(CODE)
    if (!v || typeof v.code !== 'string' || typeof v.at !== 'number' || Date.now() - v.at > CODE_KEPT_MS) {
      if (v) await kv.remove(CODE)
      return null
    }
    return { code: v.code, use: v.use === true, ...(typeof v.error === 'string' ? { error: v.error } : {}) }
  },
  async intent(): Promise<Intent | null> {
    return parseIntent(await kv.get<string>(INTENT))
  },
}

async function freshAsk(): Promise<string | null> {
  const v = await kv.get<{ ask?: unknown; at?: unknown }>(LINK_ASKED)
  return typeof v?.ask === 'string' && typeof v.at === 'number' && Date.now() - v.at < LINK_WORKS_MS ? v.ask : null
}

/** A code as typed or from a link: one line, no longer than the API takes. */
export const cleanCode = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 80) : '')

/** Where to go back to after signing in. Not the pages a signed-out person passes on the way ("your account is deleted"). */
export const worthReturningTo = (path: string | null | undefined): path is string => !!path && !['/', '/home', '/goodbye', '/delete-account'].includes(path)

/**
 * Where a signed-out person goes who opened `path`, and the page to bring them to afterwards (Home needs no saying). Every page of the app itself is
 * reached from a link in one of our emails or a bookmark, so whoever opens one has an account, also in a browser that has
 * never seen them. `next` travels in the sign-in link, so it also works when that opens in another browser.
 */
export function signInAt(path: string, hasAccount: boolean): { pathname: '/sign-in' | '/register'; next: string | null } {
  const next = worthReturningTo(path) && isSafePath(path) ? path : null
  const inApp = isSafePath(path) && path !== '/' && path !== '/goodbye'
  return { pathname: hasAccount || inApp ? '/sign-in' : '/register', next }
}

/** A same-app path: starts with one slash, no scheme, no protocol-relative "//". */
export function isSafePath(path: string): boolean {
  return path.startsWith('/') && !path.startsWith('//') && !path.includes('://') && !path.includes('\\')
}

export function parseIntent(v: unknown): Intent | null {
  return v === 'audit' || v === 'protect' || v === 'people' ? v : v === 'family' ? 'people' : null
}

/** A number of people one plan can cover, from an address or this device. */
export function parsePeople(v: unknown): number | null {
  const n = Number(v)
  return Number.isInteger(n) && n >= 1 && n <= MAX_PEOPLE ? n : null
}
