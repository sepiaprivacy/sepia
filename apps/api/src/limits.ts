// Request limits, in one place: how large a request body may be, and how often the routes that send email or start
// paid work may be called. Kept in memory (one API instance in production; a restart resets the counters, which only
// ever helps the caller). Every number can be changed with RATE_LIMIT_* in the environment (docs/CONVENTIONS.md).
//
// Why each limit exists:
//   body size       the API container also runs every agent turn; a few huge requests must not exhaust its memory
//   sign-in links   each one is an email to an address the caller chose. Counted per address AND network, because the
//                   link is the only way in: somebody who asks for links to another person's address uses up their own
//                   network's number, not that person's. A higher number per address over all networks still keeps one
//                   inbox from being flooded.
//   sign-ups        new accounts per network address per day (each account starts a scan and reserves a mailbox).
//                   A phone carrier, an office or a campus puts many real people behind one address, so the two
//                   per-address numbers are set for a busy shared address, not for one household.
//   adding emails   each one is a confirmation email to an address the caller chose: per login, per address, per network
//                   address, and per person (their sign-in address), so a new account does not start at zero
//   access codes    tries per login and per network address, so nobody can work through a list of words
//   scans           per login, over every profile it manages (the per-profile daily limit is in people-search.ts)

import { createHash } from 'node:crypto'
import { samePersonEmail } from '@sepia/db'
import type { Context, MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Env } from './env.ts'
import { createRateLimiter, type RateLimiter } from './waitlist.ts'

/** JSON routes of the app. The largest real request (the optional details form) is a few kilobytes. */
export const MAX_BODY = 256 * 1024
/** Webhooks: an SNS notification is at most 256 KB (the mail itself is read from S3); provider events are smaller. */
export const MAX_WEBHOOK_BODY = 1024 * 1024
const WEBHOOK_PATHS = new Set(['/api/inbound/ses', '/api/mail/postmark', '/api/billing/revenuecat'])

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export interface RateLimits {
  signInPerEmail: number
  signInPerEmailDay: number
  signInPerEmailAll: number
  signInPerIp: number
  signInPerIpDay: number
  signUpsPerIp: number
  emailsPerLogin: number
  emailsPerAddress: number
  emailsPerIp: number
  emailsPerPerson: number
  scansPerLogin: number
  codesPerLogin: number
  codesPerIp: number
}

export const DEFAULT_RATE_LIMITS: RateLimits = {
  /** Sign-in links to one address, asked for from one network, per 15 minutes. A link lasts that long. */
  signInPerEmail: 5,
  /** The same per day. */
  signInPerEmailDay: 10,
  /** Sign-in links to one address per day from every network together. One network can use only its own 10 of them. */
  signInPerEmailAll: 50,
  /** Sign-in links asked for from one network address per hour (a carrier or office shares one). */
  signInPerIp: 60,
  /** The same per day: one network cannot use up a small email plan, which would leave nobody able to sign in. */
  signInPerIpDay: 200,
  /** New accounts from one network address per day. */
  signUpsPerIp: 50,
  /** Confirmation emails one login may cause per hour. */
  emailsPerLogin: 20,
  /** Confirmation emails to one address per day, whoever asks. */
  emailsPerAddress: 5,
  /** Confirmation emails asked for from one network address per day, over every account behind it. */
  emailsPerIp: 30,
  /** Confirmation emails one person may cause in 30 days, over every profile and every account of theirs. */
  emailsPerPerson: 30,
  /** Scans one login may start per day, over all the profiles it manages (cloud only, like the per-profile limit). */
  scansPerLogin: 8,
  /** Access codes one login may try per day, right or wrong. */
  codesPerLogin: 10,
  /** Access codes tried from one network address per day. */
  codesPerIp: 50,
}

/** RATE_LIMIT_SIGN_IN_PER_EMAIL and friends. A value that is not a whole number of 1 or more keeps the default. */
export function readRateLimits(raw: NodeJS.ProcessEnv): RateLimits {
  const n = (name: string, fallback: number) => {
    const v = Number(raw[name]?.trim())
    return Number.isInteger(v) && v >= 1 ? v : fallback
  }
  const d = DEFAULT_RATE_LIMITS
  return {
    signInPerEmail: n('RATE_LIMIT_SIGN_IN_PER_EMAIL', d.signInPerEmail),
    signInPerEmailDay: n('RATE_LIMIT_SIGN_IN_PER_EMAIL_DAY', d.signInPerEmailDay),
    signInPerEmailAll: n('RATE_LIMIT_SIGN_IN_PER_EMAIL_ALL', d.signInPerEmailAll),
    signInPerIp: n('RATE_LIMIT_SIGN_IN_PER_IP', d.signInPerIp),
    signInPerIpDay: n('RATE_LIMIT_SIGN_IN_PER_IP_DAY', d.signInPerIpDay),
    signUpsPerIp: n('RATE_LIMIT_SIGN_UPS_PER_IP', d.signUpsPerIp),
    emailsPerLogin: n('RATE_LIMIT_EMAILS_PER_LOGIN', d.emailsPerLogin),
    emailsPerAddress: n('RATE_LIMIT_EMAILS_PER_ADDRESS', d.emailsPerAddress),
    emailsPerIp: n('RATE_LIMIT_EMAILS_PER_IP', d.emailsPerIp),
    emailsPerPerson: n('RATE_LIMIT_EMAILS_PER_PERSON', d.emailsPerPerson),
    scansPerLogin: n('RATE_LIMIT_SCANS_PER_LOGIN', d.scansPerLogin),
    codesPerLogin: n('RATE_LIMIT_CODES_PER_LOGIN', d.codesPerLogin),
    codesPerIp: n('RATE_LIMIT_CODES_PER_IP', d.codesPerIp),
  }
}

export type LimitResult = { ok: true } | { ok: false; retryAfter: number }

export interface Limits {
  /** A sign-in link asked for. `ip` null (no proxy header, no socket: only in-process calls) skips the per-IP count. */
  signIn(email: string, ip: string | null): LimitResult
  /** A new account is being made: counts it. */
  signUp(ip: string | null): LimitResult
  /** Could this network address still make a new account today? Counts nothing (asked before the link is emailed). */
  signUpAllowed(ip: string | null): boolean
  /** A confirmation email asked for: by which login (and its sign-in address), to which address, from where. */
  addEmail(login: { id: string; email: string | null }, address: string, ip: string | null): LimitResult
  scan(userId: string): LimitResult
  /** An access code tried, right or wrong. */
  redeemCode(userId: string, ip: string | null): LimitResult
}

/** Addresses are counted by a hash, so the limiter's memory holds no email address. */
const keyOf = (value: string) => createHash('sha256').update(value.trim().toLowerCase()).digest('base64url').slice(0, 22)

/** One home has one IPv4 address but billions of IPv6 ones: those are counted by their network, the first 64 bits. */
export function networkOf(ip: string | null): string | null {
  if (!ip?.includes(':') || ip.includes('.')) return ip
  const [head = '', tail] = ip.split('::')
  const groups = (part: string) => (part ? part.split(':') : [])
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - groups(head).length - groups(tail).length)
  const all = [...groups(head), ...Array<string>(zeros).fill('0'), ...groups(tail ?? '')]
  return `${all.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`
}

export function createLimits(env: Pick<Env, 'raw'>, now: () => number = Date.now): Limits {
  const max = readRateLimits(env.raw)
  const make = (limit: number, windowMs: number): RateLimiter => createRateLimiter(limit, windowMs, now)
  const signInEmail = make(max.signInPerEmail, 15 * MINUTE)
  const signInEmailDay = make(max.signInPerEmailDay, DAY)
  const signInEmailAll = make(max.signInPerEmailAll, DAY)
  const signInIp = make(max.signInPerIp, HOUR)
  const signInIpDay = make(max.signInPerIpDay, DAY)
  const signUpIp = make(max.signUpsPerIp, DAY)
  const emailLogin = make(max.emailsPerLogin, HOUR)
  const emailAddress = make(max.emailsPerAddress, DAY)
  const emailIp = make(max.emailsPerIp, DAY)
  const emailPerson = make(max.emailsPerPerson, 30 * DAY)
  const scanLogin = make(max.scansPerLogin, DAY)
  const codeLogin = make(max.codesPerLogin, DAY)
  const codeIp = make(max.codesPerIp, DAY)
  /** Every limiter given is charged, also when another one refuses, so splitting an attack over keys gains nothing. */
  const all = (...takes: { ok: boolean; retryAfter: number }[]): LimitResult => {
    const worst = takes.filter((t) => !t.ok).sort((a, b) => b.retryAfter - a.retryAfter)[0]
    return worst ? { ok: false, retryAfter: worst.retryAfter } : { ok: true }
  }
  /** One group after the other: a number that many people share is charged only for a request that really sends mail. */
  const inTurn = (...steps: (() => LimitResult)[]): LimitResult => {
    for (const step of steps) {
      const r = step()
      if (!r.ok) return r
    }
    return { ok: true }
  }
  return {
    signIn: (email, from) => {
      const ip = networkOf(from)
      const here = keyOf(`${email.trim()}|${ip ?? ''}`)
      return inTurn(
        () => all(signInEmail.take(here), ...(ip ? [signInIp.take(ip)] : [])),
        () => all(signInEmailDay.take(here), ...(ip ? [signInIpDay.take(ip)] : [])),
        () => all(signInEmailAll.take(keyOf(email))),
      )
    },
    signUp: (from) => {
      const ip = networkOf(from)
      return ip ? all(signUpIp.take(ip)) : { ok: true }
    },
    signUpAllowed: (from) => {
      const ip = networkOf(from)
      return !ip || signUpIp.allows(ip)
    },
    addEmail: (login, address, from) => {
      const ip = networkOf(from)
      return inTurn(
        () => all(emailLogin.take(login.id), emailAddress.take(keyOf(address))),
        () => all(...(login.email ? [emailPerson.take(keyOf(samePersonEmail(login.email)))] : [])),
        () => all(...(ip ? [emailIp.take(ip)] : [])),
      )
    },
    scan: (userId) => all(scanLogin.take(userId)),
    redeemCode: (userId, from) => {
      const ip = networkOf(from)
      return all(codeLogin.take(userId), ...(ip ? [codeIp.take(ip)] : []))
    },
  }
}

/** "Try again" as it is: a limit per day is not over in a few minutes. */
export const whenAgain = (r: { retryAfter: number }) => (r.retryAfter > 3600 ? 'Try again tomorrow.' : 'Try again in a few minutes.')

export function tooMany(c: Context, r: { retryAfter: number }, message: string) {
  c.header('retry-after', String(r.retryAfter))
  return c.json({ error: 'rate_limited', message }, 429)
}

/** The first address in X-Forwarded-For (Caddy sets it and drops what the client sent), for code with no Hono context. */
export function forwardedIp(headers: Headers | undefined | null): string | null {
  return headers?.get('x-forwarded-for')?.split(',')[0]?.trim() || null
}

const tooLarge = (c: Context) => c.json({ error: 'payload_too_large' }, 413)
const appBody = bodyLimit({ maxSize: MAX_BODY, onError: tooLarge })
const webhookBody = bodyLimit({ maxSize: MAX_WEBHOOK_BODY, onError: tooLarge })

/** A size cap on every request body, checked before any handler reads it (webhooks get a larger one). */
export const bodyLimits: MiddlewareHandler = (c, next) => (WEBHOOK_PATHS.has(c.req.path) ? webhookBody(c, next) : appBody(c, next))
