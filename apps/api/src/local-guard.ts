// Self mode has no sign-in: whoever reaches the API is treated as the owner. A web page open in the owner's browser
// can reach http://localhost too, so in self mode the API checks three things before it trusts a request:
//
//  1. Host. The request must name this computer (localhost, 127.0.0.1, ::1, or the host in PUBLIC_URL). A page that
//     points its own domain at 127.0.0.1 (DNS rebinding) sends its own domain here and is refused.
//  2. Origin. A browser says which site a cross-site request comes from. If it says anything other than the app, the
//     request is refused, whatever else it carries.
//  3. The local token. Every request carries `Authorization: Bearer <SELF_API_TOKEN>`. Other sites cannot know it
//     and cannot send that header without the browser asking this API first (CORS preflight), which says no.
//
// Two routes skip the token, not the other checks: the health probe (scripts and Docker call it, and it says nothing
// personal) and the address-confirmation link (opened from a mail client; it carries its own one-time token).

import { timingSafeEqual } from 'node:crypto'
import type { MiddlewareHandler } from 'hono'
import type { Env } from './env.ts'
import type { Vars } from './tenancy.ts'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const NO_TOKEN = new Set(['/api/health', '/api/emails/confirm'])

/** The host part of a Host header or URL authority, lowercased, without the port ("[::1]:8787" -> "[::1]"). */
export function hostnameOf(authority: string): string {
  const a = authority.trim().toLowerCase()
  if (a.startsWith('[')) return a.slice(0, a.indexOf(']') + 1)
  const colon = a.lastIndexOf(':')
  return colon < 0 ? a : a.slice(0, colon)
}

export function localHostAllowed(env: Pick<Env, 'publicUrl'>, hostHeader: string | undefined): boolean {
  if (!hostHeader) return false
  const host = hostnameOf(hostHeader)
  if (LOCAL_HOSTS.has(host)) return true
  try {
    return host === hostnameOf(new URL(env.publicUrl).host)
  } catch {
    return false
  }
}

function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Mount on /api/* after CORS (so refusals still carry CORS headers for the app). Does nothing outside self mode. */
export function localGuard(env: Env, originAllowed: (origin: string) => boolean): MiddlewareHandler<Vars> {
  return async (c, next) => {
    if (env.mode !== 'self' || c.req.method === 'OPTIONS') return next()
    // The Host header as sent; the request URL is built from it (and is all there is in tests).
    if (!localHostAllowed(env, c.req.header('host') ?? new URL(c.req.url).host)) return c.json({ error: 'host_not_allowed', message: 'This Sepia only answers requests addressed to this computer.' }, 403)
    const origin = c.req.header('origin')
    if (origin !== undefined && !originAllowed(origin)) return c.json({ error: 'origin_not_allowed', message: 'This Sepia only answers its own app. If you moved the web app to another port, set APP_URL in .env to its address and start Sepia again.' }, 403)
    if (NO_TOKEN.has(c.req.path)) return next()
    const given = c.req.header('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? ''
    if (!env.selfApiToken || !sameToken(given, env.selfApiToken)) {
      return c.json({ error: 'local_token_required', message: 'This request did not carry the local token (SELF_API_TOKEN). Start Sepia with scripts/dev.sh --self so the web app is built with it. See docs/self-host.md.' }, 401)
    }
    return next()
  }
}
