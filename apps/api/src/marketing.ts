// Opt-in product email: consent, unsubscribes and the broadcast stream's webhooks (docs/marketing.md).
//
// - Consent belongs to a login (the Better Auth user id), never to the profile a request acts on: a guardian viewing
//   a dependent still changes only their own choice, and dependents (no login) can never be opted in.
// - Every change is a new row in marketing_consents (append-only; an UPDATE is refused by the database). The newest
//   row is the current choice; no row means opted out. Rows keep the wording version and text, the source, and the IP
//   and browser when there was a request, as proof.
// - Unsubscribing works three ways, and each ends as a consent record: Settings, our one-click link (a signed token,
//   no sign-in: GET from the email body, POST for RFC 8058 one-click), and Postmark's own link (its SubscriptionChange
//   webhook). Ours and Settings are pushed to Postmark's suppression list too, so both sides agree.
// - Bounces and spam complaints on the broadcast stream suppress the account (marketing_suppressions); a complaint
//   also withdraws consent. Transactional streams never touch any of this.

import { createHmac, timingSafeEqual } from 'node:crypto'
import { getConnInfo } from '@hono/node-server/conninfo'
import { MARKETING_CONSENT_WORDING, MarketingConsentInput, type MarketingConsent, type MarketingConsentSource } from '@sepia/contracts'
import type { ConsentRecord } from '@sepia/db'
import type { MailEvent } from '@sepia/mail'
import type { Context, Hono } from 'hono'
import type { Vars } from './tenancy.ts'
import type { Deps } from './wiring.ts'

type Input = <T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } } }) => Promise<T>

// ───────────────────────────── the one-click token ─────────────────────────────
//
// `v1.<user id>.<campaign id>.<HMAC-SHA256>`, base64url parts. It never expires: an unsubscribe link must keep working
// long after the email was sent (CAN-SPAM: at least 30 days). It can only ever turn email off.

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url')
const unb64 = (s: string) => Buffer.from(s, 'base64url').toString('utf8')

function tokenKey(secret: string): Buffer {
  return createHmac('sha256', secret).update('sepia marketing unsubscribe v1').digest()
}

export function unsubscribeToken(secret: string, userId: string, campaignId: string): string {
  const sig = createHmac('sha256', tokenKey(secret)).update(`${userId}\n${campaignId}`).digest('base64url')
  return `v1.${b64(userId)}.${b64(campaignId)}.${sig}`
}

export function verifyUnsubscribeToken(secret: string, token: string): { userId: string; campaignId: string } | null {
  const parts = token.trim().split('.')
  if (parts.length !== 4 || parts[0] !== 'v1') return null
  const userId = unb64(parts[1]!)
  const campaignId = unb64(parts[2]!)
  if (!userId || !/^[\w-]{1,100}$/.test(userId) || !/^[\w-]{0,100}$/.test(campaignId)) return null
  const want = createHmac('sha256', tokenKey(secret)).update(`${userId}\n${campaignId}`).digest()
  const got = Buffer.from(parts[3]!, 'base64url')
  return got.length === want.length && timingSafeEqual(got, want) ? { userId, campaignId } : null
}

export function unsubscribeUrl(deps: Pick<Deps, 'env'>, userId: string, campaignId: string): string {
  return `${deps.env.publicUrl}/api/marketing/unsubscribe?token=${encodeURIComponent(unsubscribeToken(deps.env.betterAuthSecret, userId, campaignId))}`
}

// ───────────────────────────── consent ─────────────────────────────

export function marketingAvailable(deps: Pick<Deps, 'env'>): boolean {
  return deps.env.mode !== 'self'
}

export async function consentView(deps: Deps, userId: string): Promise<MarketingConsent> {
  if (!marketingAvailable(deps)) return { available: false, optedIn: false, source: null, at: null, wordingVersion: null, suppressed: false }
  const [current, suppression] = await Promise.all([deps.store.currentConsent(userId), deps.store.getSuppression(userId)])
  return {
    available: true,
    optedIn: current?.optedIn ?? false,
    source: current?.source ?? null,
    at: current?.at ?? null,
    wordingVersion: current?.wordingVersion ?? null,
    suppressed: !!suppression,
  }
}

export interface ConsentChange {
  optedIn: boolean
  source: MarketingConsentSource
  wordingVersion?: string | null
  ip?: string | null
  userAgent?: string | null
  note?: string | null
  at?: number
}

/**
 * Records a consent change for a login. A change to the same state is not recorded again (except `import`, which is
 * always kept). The person's own changes are pushed to Postmark's suppression list, best effort.
 * Returns the new record, or null when nothing changed.
 */
export async function recordConsent(deps: Deps, userId: string, change: ConsentChange, opts: { syncPostmark?: boolean } = {}): Promise<ConsentRecord | null> {
  if (!marketingAvailable(deps)) return null
  if (!(await deps.store.getUser(userId))) return null
  const current = await deps.store.currentConsent(userId)
  if (change.source !== 'import' && (current?.optedIn ?? false) === change.optedIn && current) return null
  // An opt-out never needs a wording; an opt-in records exactly what the person agreed to.
  const version = change.wordingVersion ?? MARKETING_CONSENT_WORDING.version
  const wording = change.optedIn ? (version === MARKETING_CONSENT_WORDING.version ? MARKETING_CONSENT_WORDING.text : null) : null
  const rec = await deps.store.addConsent(userId, {
    optedIn: change.optedIn,
    source: change.source,
    wordingVersion: change.optedIn ? version : null,
    wording,
    ip: change.ip ?? null,
    userAgent: change.userAgent ? change.userAgent.slice(0, 400) : null,
    note: change.note ?? null,
    ...(change.at !== undefined ? { at: change.at } : {}),
  })
  deps.log.info('marketing consent', { userId, optedIn: change.optedIn, source: change.source })
  // Only a real change of an earlier choice reaches Postmark (a first record has nothing to undo there).
  if (opts.syncPostmark !== false && deps.marketingMail && current && current.optedIn !== change.optedIn) {
    const u = await deps.store.getUser(userId)
    if (u?.email) {
      try {
        if (change.optedIn) await deps.marketingMail.unsuppress(u.email)
        else await deps.marketingMail.suppress(u.email)
      } catch (err) {
        // Our consent is what decides who is sent anything; Postmark's list is a second lock.
        deps.log.warn('postmark suppression sync failed', { userId, optedIn: change.optedIn, err: err instanceof Error ? err.message : String(err) })
      }
    }
  }
  return rec
}

/** What the data export holds about marketing: the current choice, every consent record, and what was sent. */
export async function marketingExport(deps: Deps, userId: string) {
  const iso = (ms: number | null | undefined) => (ms == null ? null : new Date(ms).toISOString())
  const [history, suppression, view] = await Promise.all([deps.store.consentHistory(userId), deps.store.getSuppression(userId), consentView(deps, userId)])
  const sends = await deps.store.listSendsForUser(userId)
  return {
    productUpdates: view.optedIn ? 'on' : 'off',
    suppressed: suppression ? { reason: suppression.reason, since: iso(suppression.at) } : null,
    consentHistory: history.map((h) => ({
      at: iso(h.at),
      optedIn: h.optedIn,
      source: h.source,
      wordingVersion: h.wordingVersion,
      wording: h.wording,
      ip: h.ip,
      userAgent: h.userAgent,
      note: h.note,
    })),
    emailsSent: sends.map((s) => ({ campaign: s.campaignId, at: iso(s.at), status: s.status })),
  }
}

// ───────────────────────────── Postmark webhook (broadcast stream) ─────────────────────────────

export function isMarketingStream(deps: Pick<Deps, 'env'>, stream: string | null): boolean {
  return !!stream && stream === deps.env.marketing.broadcastStream
}

export type MarketingEventOutcome =
  | { status: 'unmatched'; reason: 'unknown_recipient' | 'not_marketing' | 'ignored' }
  | { status: 'opted_out' | 'suppressed' | 'unsuppressed' | 'unchanged'; userId: string }

/**
 * One event from the broadcast stream. Matched to an account only by its sign-in email. SubscriptionChange older than
 * the account's newest consent record is stale (e.g. Postmark confirming a suppression we pushed before the person
 * opted in again) and changes nothing.
 */
export async function handleMarketingMailEvent(deps: Deps, event: MailEvent): Promise<MarketingEventOutcome> {
  if (!isMarketingStream(deps, event.stream)) return { status: 'unmatched', reason: 'not_marketing' }
  if (event.type === 'delivery' || (event.type === 'bounce' && !event.permanent)) return { status: 'unmatched', reason: 'ignored' }
  const userId = await deps.store.userIdByEmail(event.recipient)
  if (!userId) {
    deps.log.info('marketing event for an address that is not a login', { type: event.type })
    return { status: 'unmatched', reason: 'unknown_recipient' }
  }

  if (event.type === 'bounce') {
    await deps.store.setSuppression(userId, 'hard_bounce')
    deps.log.info('marketing hard bounce: suppressed', { userId })
    return { status: 'suppressed', userId }
  }
  if (event.type === 'complaint') {
    await deps.store.setSuppression(userId, 'spam_complaint')
    await recordConsent(deps, userId, { optedIn: false, source: 'postmark', note: 'spam complaint', at: event.at }, { syncPostmark: false })
    return { status: 'opted_out', userId }
  }

  // SubscriptionChange
  if (event.suppress === false) {
    const s = await deps.store.getSuppression(userId)
    if (s && s.reason !== 'spam_complaint') await deps.store.setSuppression(userId, null)
    // Reactivation never opts anyone in: only the person can, in Settings.
    return { status: s ? 'unsuppressed' : 'unchanged', userId }
  }
  const reason = event.suppressionReason
  if (reason === 'HardBounce') {
    await deps.store.setSuppression(userId, 'hard_bounce')
    return { status: 'suppressed', userId }
  }
  if (reason === 'SpamComplaint') await deps.store.setSuppression(userId, 'spam_complaint')
  const current = await deps.store.currentConsent(userId)
  if (current && event.at <= current.at) return { status: 'unchanged', userId }
  const rec = await recordConsent(deps, userId, { optedIn: false, source: 'postmark', note: [reason, event.origin].filter(Boolean).join(' by ') || null, at: event.at }, { syncPostmark: false })
  return { status: rec ? 'opted_out' : 'unchanged', userId }
}

// ───────────────────────────── routes ─────────────────────────────

function clientIp(c: Context): string | null {
  const xff = c.req.header('x-forwarded-for')
  if (xff) return xff.split(',')[0]!.trim() || null
  try {
    return getConnInfo(c).remote.address ?? null
  } catch {
    return null
  }
}

const page = (title: string, body: string, status: 200 | 400 = 200) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>` +
      `<body style="margin:0;background:#F1EEE7;color:#1F1B18;font-family:'Geist',ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;">` +
      `<main style="max-width:480px;margin:0 auto;padding:64px 16px;line-height:1.6;"><p style="font-family:'Geist Mono',ui-monospace,Menlo,monospace;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#5F5852;margin:0 0 12px;">Sepia Privacy</p>` +
      `<h1 style="font-weight:500;font-size:26px;line-height:1.25;margin:0 0 16px;">${title}</h1>${body}</main></body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' } },
  )

/** Our one-click unsubscribe. Applies the token's account; an unknown or deleted account gets the same answer. */
async function unsubscribeByToken(deps: Deps, c: Context, token: string): Promise<'ok' | 'invalid'> {
  const t = verifyUnsubscribeToken(deps.env.betterAuthSecret, token)
  if (!t) return 'invalid'
  await recordConsent(deps, t.userId, { optedIn: false, source: 'unsubscribe_link', ip: clientIp(c), userAgent: c.req.header('user-agent') ?? null, note: t.campaignId || null })
  return 'ok'
}

/** No sign-in: registered before the auth middleware. */
export function marketingPublicRoutes(app: Hono<Vars>, deps: Deps) {
  app.get('/api/marketing/unsubscribe', async (c) => {
    if (!marketingAvailable(deps)) return c.json({ error: 'not_found' }, 404)
    const r = await unsubscribeByToken(deps, c, c.req.query('token') ?? '')
    const settings = `<a href="${deps.env.appUrl}/settings" style="color:#1F1B18;">Settings</a>`
    if (r === 'invalid') return page('This link didn’t work', `<p>It may have been cut short by your mail program. You can turn off Product updates in ${settings} instead.</p>`, 400)
    return page('You’re unsubscribed', `<p>Sepia won’t send you product updates any more. Email about your account and your requests still arrives.</p><p>Changed your mind? Turn Product updates back on in ${settings}.</p>`)
  })
  // RFC 8058 one-click: the mail program POSTs `List-Unsubscribe=One-Click` to the URL; the token is in the query.
  app.post('/api/marketing/unsubscribe', async (c) => {
    if (!marketingAvailable(deps)) return c.json({ error: 'not_found' }, 404)
    const r = await unsubscribeByToken(deps, c, c.req.query('token') ?? '')
    return r === 'ok' ? c.json({ ok: true }) : c.json({ error: 'invalid_token' }, 400)
  })
}

/** Signed in. Always the login's own choice (c.get('userId')), whatever profile the request acts on. */
export function marketingRoutes(app: Hono<Vars>, deps: Deps, input: Input) {
  app.get('/api/marketing/consent', async (c) => c.json(await consentView(deps, c.get('userId'))))
  app.post('/api/marketing/consent', async (c) => {
    if (!marketingAvailable(deps)) return c.json({ error: 'not_found' }, 404)
    const userId = c.get('userId')
    const body = await input(c, MarketingConsentInput)
    // The sign-up box is recorded once, as the first record: later it never overrides a choice made in Settings.
    if (body.source === 'signup' && (await deps.store.currentConsent(userId))) return c.json(await consentView(deps, userId))
    if (body.optedIn && body.wordingVersion && body.wordingVersion !== MARKETING_CONSENT_WORDING.version) return c.json({ error: 'invalid_input', message: 'The wording you agreed to has changed. Reload and try again.' }, 409)
    // An unticked box at sign-up is recorded too (the first record): proof that the default was off.
    await recordConsent(deps, userId, {
      optedIn: body.optedIn,
      source: body.source,
      wordingVersion: body.wordingVersion ?? null,
      ip: clientIp(c),
      userAgent: c.req.header('user-agent') ?? null,
      note: body.source === 'signup' && !body.optedIn ? 'box left unticked' : null,
    })
    return c.json(await consentView(deps, userId))
  })
}
