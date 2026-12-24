// The waitlist while sign-ups are closed (WAITLIST_MODE=on; docs/deploy.md "Waitlist"). contracts WAITLIST_ROUTES.
//
//   GET  /api/waitlist/status   { open, plans } for the site and the app: open = sign-ups are open (WAITLIST_MODE=off)
//   POST /api/waitlist          { email, plan?, source?, website? } -> { ok: true }
//
// Both are public. POST answers exactly the same for a new address, one already on the list and a bot that filled the
// `website` honeypot, so nobody can learn whether an address is on the list. It takes JSON from the site's script and
// the app, or a plain form post from the site without JavaScript (answered with a 303 back to the site's /waitlist
// page). The address is stored encrypted, deduped by a keyed digest (packages/db/src/waitlist.ts).
//
// Abuse: CORS and a server-side Origin check (SITE_ORIGIN and the app), a small body cap, and a per-IP limit kept in
// memory (one API instance in production; a restart resets it, which is fine for a waitlist).

import { WaitlistInput, type WaitlistJoined, type WaitlistStatus } from '@sepia/contracts'
import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { plansForSale } from './billing.ts'
import type { Vars } from './tenancy.ts'
import type { Deps } from './wiring.ts'

/** Sign-ups per IP address per hour. A household or an office behind one address still fits. */
export const WAITLIST_PER_IP = 10
const WINDOW_MS = 3_600_000
/** Bytes. A real request is about 150. */
export const WAITLIST_MAX_BODY = 4 * 1024

export interface RateLimiter {
  /** Count one hit for `key`. `retryAfter` is in seconds, set when the hit is over the limit. */
  take(key: string): { ok: boolean; retryAfter: number }
  /** Would one more hit for `key` be within the limit? Counts nothing. */
  allows(key: string): boolean
}

/** Fixed window per key, in memory. Expired keys are swept when the map grows, so it cannot grow without bound. */
export function createRateLimiter(limit: number, windowMs: number, now: () => number = Date.now, maxKeys = 50_000): RateLimiter {
  const hits = new Map<string, { n: number; reset: number }>()
  return {
    take(key) {
      const t = now()
      if (hits.size >= maxKeys) {
        for (const [k, v] of hits) if (v.reset <= t) hits.delete(k)
        if (hits.size >= maxKeys) hits.clear()
      }
      const h = hits.get(key)
      if (!h || h.reset <= t) {
        hits.set(key, { n: 1, reset: t + windowMs })
        return { ok: true, retryAfter: 0 }
      }
      h.n++
      return h.n <= limit ? { ok: true, retryAfter: 0 } : { ok: false, retryAfter: Math.max(1, Math.ceil((h.reset - t) / 1000)) }
    },
    allows(key) {
      const h = hits.get(key)
      return !h || h.reset <= now() || h.n < limit
    },
  }
}

/** True when the request comes from a page we may answer: the marketing site (SITE_ORIGIN) or the app. */
export type OriginCheck = (origin: string) => boolean

export function waitlistRoutes(app: Hono<Vars>, deps: Deps, opts: { originAllowed: OriginCheck; clientIp: (c: Context) => string | null; limiter?: RateLimiter }) {
  const { env, store, log } = deps
  const limiter = opts.limiter ?? createRateLimiter(WAITLIST_PER_IP, WINDOW_MS)

  app.get('/api/waitlist/status', (c) => {
    const out: WaitlistStatus = { open: env.waitlistMode === 'off', plans: env.billingMode === 'beta' ? 'beta' : plansForSale(env) ? 'sale' : 'code' }
    c.header('cache-control', 'public, max-age=60')
    return c.json(out)
  })

  app.post(
    '/api/waitlist',
    bodyLimit({ maxSize: WAITLIST_MAX_BODY, onError: (c) => c.json({ error: 'payload_too_large' }, 413) }),
    async (c) => {
      const origin = c.req.header('origin') ?? ''
      // Native apps send no Origin. A browser always does on a POST: answer only our own pages.
      if (origin && !opts.originAllowed(origin)) return c.json({ error: 'forbidden_origin' }, 403)

      const type = (c.req.header('content-type') ?? '').toLowerCase()
      const isForm = type.startsWith('application/x-www-form-urlencoded') || type.startsWith('multipart/form-data')
      // A form post comes back to the site's /waitlist page, whose #joined / #invalid / #busy block shows by :target.
      const siteBase = env.siteOrigins.includes(origin) ? origin : (env.siteOrigins[0] ?? env.appUrl)
      const back = (hash: 'joined' | 'invalid' | 'busy') => c.redirect(`${siteBase}/waitlist#${hash}`, 303)

      const ip = opts.clientIp(c) ?? 'unknown'
      const rate = limiter.take(ip)
      if (!rate.ok) {
        log.warn('waitlist rate limited')
        if (isForm) return back('busy')
        c.header('retry-after', String(rate.retryAfter))
        return c.json({ error: 'rate_limited', message: 'Too many sign-ups from this network. Try again in a little while.' }, 429)
      }

      // Sign-ups are open: nobody waits, so no address is collected any more. A page from before that is still open in
      // somebody's browser is told so (outside the hosted service the route keeps working, for development).
      if (env.mode === 'cloud' && env.waitlistMode === 'off') {
        if (isForm) return c.redirect(siteBase, 303)
        return c.json({ error: 'signups_open', message: 'Sepia Privacy is open. You can create your account now.' }, 409)
      }

      let body: unknown = {}
      if (isForm) {
        const form = await c.req.parseBody()
        // Empty fields of a form post mean "not given".
        body = Object.fromEntries(Object.entries(form).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].trim() !== ''))
      } else {
        const text = await c.req.text()
        try {
          body = text.trim() ? JSON.parse(text) : {}
        } catch {
          return c.json({ error: 'invalid_json' }, 400)
        }
      }
      const parsed = WaitlistInput.safeParse(body)
      if (!parsed.success) {
        if (isForm) return back('invalid')
        return c.json({ error: 'invalid_input', message: 'Enter a valid email address.', issues: parsed.error.issues.map((i) => ({ path: i.path, message: i.message })) }, 400)
      }
      const { email, plan, source, website } = parsed.data
      const ok: WaitlistJoined = { ok: true }

      if (website?.trim()) {
        // Honeypot filled: a bot. Same answer as a real sign-up, nothing stored.
        log.info('waitlist honeypot', { source: source ?? null })
        return isForm ? back('joined') : c.json(ok)
      }

      const { created } = await store.joinWaitlist({ email, plan: plan ?? null, source: source ?? null })
      // No address in logs: only whether a row was added, and where from.
      log.info('waitlist joined', { created, source: source ?? null, plan: plan ?? null })

      // ── HOOK: "You're on the list" email ──────────────────────────────────────────────────────────────────────
      // Not sent yet: outbound email is in test mode. When it goes live, send it here through deps.mail from
      // no-reply@${env.notifyDomain}, ONLY when `created` is true (a repeat sign-up must not mail again, or the inbox
      // would reveal what the response hides), then set the row's notified_at. Keep it to one short, plain email.
      // ─────────────────────────────────────────────────────────────────────────────────────────────────────────

      return isForm ? back('joined') : c.json(ok)
    },
  )
}
