// "Your details" after setup: PROFILE_ROUTES (contracts). Correcting where you live, changing the legal name (which
// needs a new signature), removing an email or sending its confirmation again, reading and withdrawing the
// authorization, and the first letters as they will really go out.
//
// Rules decided here:
// - The legal name is locked once an authorization is in force: it changes only together with a new signature on the
//   text for the new name. Without one in force it can still be corrected, a few times (NAME_CHANGES_PER_90_DAYS),
//   so an account cannot be used to look up one name after another. A changed name is searched again.
// - The sign-in email goes into letters only when the person adds it. It needs no confirmation link (opening the
//   sign-in link proved it), every other address does.
// - After a move, letters not sent yet go under the law of the new place; what was sent stays as sent.

import { createBrokerDirectory, readConfig } from '@sepia/agent'
import { brokers, lettersFor } from '@sepia/broker-data'
import { AuthorizationPreviewInput, ChangeNameInput, EditProfileInput, EmailAddressInput, NotificationsInput, type FirstLetters, type Me, type ProfileInput, type SessionRow } from '@sepia/contracts'
import { LAWS, law, transition } from '@sepia/core'
import type { Context, Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { AuthorizationError, authorizationView, normName, revokeAuthorization, signAuthorization } from './authorization.ts'
import { removalAccess } from './billing.ts'
import { draftsFor, sendEmailConfirmation } from './onboarding.ts'
import { startScan } from './people-search.ts'
import type { Vars } from './tenancy.ts'
import { BROKERS, brokerSite, buildMe } from './views.ts'
import type { Deps } from './wiring.ts'

type Input = <T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } } }) => Promise<T>

export const MAX_KNOWN_EMAILS = 10
const DAY = 86_400_000
/** Confirmation emails a profile may cause in a day, over every address: nobody's inbox is flooded through Sepia. */
export const EMAIL_CONFIRMATIONS_PER_DAY = 10
const nameChangesAllowed = (deps: Deps) => {
  const n = Number(deps.env.raw.NAME_CHANGES_PER_90_DAYS)
  return Number.isInteger(n) && n >= 0 ? n : 2
}

/** A refusal with a code the app knows: `{ error: code, message }`. */
export function refuse(status: 400 | 404 | 409 | 429, error: string, message: string): never {
  throw new HTTPException(status, { res: Response.json({ error, message }, { status }) })
}

const tidy = (s: string) => s.trim().replace(/\s+/g, ' ')

/** Record a name change and make sure the account is not being used to look up many names. */
async function countNameChange(deps: Deps, profileId: string) {
  if ((await deps.store.countEvents(profileId, 'name_changed', Date.now() - 90 * DAY)) >= nameChangesAllowed(deps)) {
    refuse(429, 'name_change_limit', 'The legal name on this profile was changed several times lately. Write to us and we will help: privacy@sepiaprivacy.com.')
  }
}

/** The name on the profile changed: what was found under the old name says nothing about this person. Search again. */
async function afterNameChange(deps: Deps, profileId: string, signed: boolean) {
  await deps.store.addEvent(profileId, { actor: 'user', kind: 'name_changed', ref: null, summary: signed ? 'You changed the legal name on this profile and signed a new authorization for it.' : 'You changed the legal name on this profile.' })
  await rescan(deps, profileId)
}

/**
 * Search again under the new name, if this profile was searched before. (The first scan is started by the app as soon
 * as a name and place are saved, through POST /api/people-search/scan; setup does not wait for it.)
 */
async function rescan(deps: Deps, profileId: string) {
  const customer = await deps.store.getCustomer(profileId)
  if (!customer?.legalName || customer.status === 'paused' || customer.authorizationRevokedAt != null) return
  const last = await deps.store.latestScan(profileId)
  if (!last || last.status === 'running') return
  try {
    await startScan(deps, profileId, 'scheduled')
  } catch (err) {
    // A background job: the name is saved whether or not the scan could be queued (the daily tick retries).
    deps.log.warn('could not queue a scan after a name change', { err })
  }
}

/** POST /api/onboarding/profile: the first save in setup, and any later save of the same name. */
export async function saveProfile(deps: Deps, profileId: string, p: ProfileInput): Promise<void> {
  const { store } = deps
  if (!(p.jurisdiction in LAWS)) throw new HTTPException(400, { res: Response.json({ error: 'invalid_input', issues: [{ path: ['jurisdiction'], message: 'Unknown jurisdiction' }] }, { status: 400 }) })
  const customer = await store.ensureCustomer(profileId)
  const legalName = tidy(p.legalName)
  const renamed = !!customer.legalName && normName(customer.legalName) !== normName(legalName)
  if (renamed) {
    if (customer.authorization) refuse(409, 'name_locked', 'The legal name is locked once the authorization is signed. Change it in Settings: it needs a new signature.')
    await countNameChange(deps, profileId)
  }
  const moved = !!customer.jurisdiction && customer.jurisdiction !== p.jurisdiction
  // Once signed, the name stays spelled exactly as in the signed text, even for a change of capitals or spacing.
  const keep = customer.authorization && customer.legalName ? customer.legalName : legalName
  await store.updateCustomer(profileId, { legalName: keep, jurisdiction: p.jurisdiction, city: p.city?.trim() || null, region: p.region ?? null, country: p.country ?? null, phone: p.phone ?? null })
  await store.addEvent(profileId, { actor: 'user', kind: 'profile_saved', ref: null, summary: 'You saved your profile.' })
  if (moved) await repointUnsent(deps, profileId)
  if (renamed) await afterNameChange(deps, profileId, false)
}

/**
 * After a move: requests not sent yet follow the person. Their law becomes the new place's, brokers that only hold
 * data on people elsewhere are skipped, and brokers that now apply are queued. Sent requests keep the law they were
 * sent under.
 */
async function repointUnsent(deps: Deps, profileId: string): Promise<void> {
  const { store } = deps
  const customer = await store.getCustomer(profileId)
  if (!customer?.jurisdiction) return
  const requests = await store.listRequests(profileId)
  if (!requests.length) return // nothing queued yet: the mailbox step queues for the place on file
  const applies = new Set(lettersFor(brokers, customer.jurisdiction).map((b) => b.id))
  const now = Date.now()
  let skipped = 0
  for (const r of requests) {
    if (r.state !== 'draft' || applies.has(r.brokerId)) continue
    const t = transition(r, { type: 'skip', at: now })
    if (t.request === r) continue
    await store.saveRequest(profileId, t.request)
    skipped++
  }
  const repointed = await store.redraftRequests(profileId, customer.jurisdiction)
  const added = await store.seedRequests(profileId, draftsFor(customer))
  await store.addEvent(profileId, {
    actor: 'system',
    kind: 'requests_repointed',
    ref: null,
    summary: `You changed where you live. Letters not sent yet now go under ${law(customer.jurisdiction).binding ? `the ${law(customer.jurisdiction).name}` : 'the rules for your new place'}; letters already sent stay as they were.`,
    data: { repointed, added, skipped },
  })
}

/** Add an address brokers may know. The sign-in email is already proven; any other gets a confirmation link. */
export async function addEmail(deps: Deps, userId: string, profileId: string, address: string): Promise<void> {
  const { store } = deps
  const lower = address.trim().toLowerCase()
  const customer = await store.ensureCustomer(profileId)
  const existing = customer.knownEmails.find((e) => e.address.toLowerCase() === lower)
  if (existing?.verifiedAt != null) return
  if (!existing && customer.knownEmails.length >= MAX_KNOWN_EMAILS) refuse(400, 'too_many_emails', `At most ${MAX_KNOWN_EMAILS} addresses`)
  const login = deps.env.mode === 'self' || profileId !== userId ? null : await store.getUser(userId)
  if (login?.email && login.email.toLowerCase() === lower) {
    await store.addVerifiedEmail(profileId, lower)
    await store.addEvent(profileId, { actor: 'user', kind: 'email_confirmed', ref: null, summary: 'You added your sign-in email to your letters.' })
    return
  }
  if ((await store.countEvents(profileId, 'email_confirmation_sent', Date.now() - DAY)) >= EMAIL_CONFIRMATIONS_PER_DAY) {
    refuse(429, 'email_rate_limited', 'That is a lot of confirmation emails for one day. Try again tomorrow.')
  }
  await sendEmailConfirmation(deps, profileId, lower)
}

/** The first letters in the order they will really go out, and what each one lists. */
export async function firstLetters(deps: Deps, profileId: string): Promise<FirstLetters> {
  const { store } = deps
  const customer = await store.ensureCustomer(profileId)
  const stored = await store.listRequests(profileId)
  // Before the mailbox step nothing is queued yet: show what will be.
  const queue = (stored.length ? stored : draftsFor(customer)).filter((r) => r.state === 'draft')
  const byEmail = createBrokerDirectory().inLetterOrder(queue.filter((r) => r.channel === 'email'))
  const perDay = readConfig(deps.env.raw).lettersPerDay
  return {
    first: byEmail.slice(0, perDay).map((r) => {
      const b = BROKERS.get(r.brokerId)
      return { brokerId: r.brokerId, name: b?.name ?? r.brokerId, site: brokerSite(b) }
    }),
    perDay,
    total: queue.length,
    byEmail: byEmail.length,
    byForm: queue.length - byEmail.length,
    emails: customer.knownEmails.filter((e) => e.verifiedAt != null).map((e) => e.address),
    unconfirmed: customer.knownEmails.filter((e) => e.verifiedAt == null).map((e) => e.address),
    removal: (await removalAccess(deps, profileId)).removal,
  }
}

/** "Safari on iPhone", from a user agent. Never the raw string: it goes to the screen, not to a log. */
export function describeDevice(userAgent: string | null): string {
  const ua = userAgent ?? ''
  if (!ua) return 'Unknown device'
  if (/okhttp|Expo|CFNetwork|Darwin\//i.test(ua) && !/Mozilla/i.test(ua)) return /Darwin|CFNetwork/i.test(ua) ? 'Sepia app on iPhone' : 'Sepia app on Android'
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'A browser'
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : null
  return os ? `${browser} on ${os}` : browser
}

/** "203.0.113.x": enough to recognise your own network, not a full address on screen. */
export function ipHint(ip: string | null): string | null {
  if (!ip) return null
  if (ip.includes(':')) return ip.split(':').slice(0, 3).join(':') + ':…'
  const parts = ip.split('.')
  return parts.length === 4 ? `${parts.slice(0, 3).join('.')}.x` : null
}

/** The session token of this request (cookie or bearer), to tell "this device" from the others. */
async function currentSessionToken(deps: Deps, c: Context): Promise<string | null> {
  if (!deps.auth) return null
  const s = await deps.auth.api.getSession({ headers: c.req.raw.headers })
  return s?.session.token ?? null
}

export function profileRoutes(app: Hono<Vars>, deps: Deps, input: Input, opts: { clientIp(c: Context): string | null }) {
  const { store, env } = deps
  const me = (c: Context<Vars>): Promise<Me> => buildMe(deps, c.get('userId'), c.get('profileId'))
  const asRefusal = (err: unknown): never => {
    if (err instanceof AuthorizationError) refuse(err.status, err.code, err.message)
    throw err
  }

  app.post('/api/profile', async (c) => {
    const profileId = c.get('profileId')
    const p = await input(c, EditProfileInput)
    if (!(p.jurisdiction in LAWS)) refuse(400, 'invalid_input', 'Unknown place')
    const customer = await store.ensureCustomer(profileId)
    if (!customer.legalName) refuse(409, 'profile_incomplete', 'Add your legal name first.')
    const moved = customer.jurisdiction !== p.jurisdiction
    await store.updateCustomer(profileId, {
      jurisdiction: p.jurisdiction,
      ...(p.city !== undefined ? { city: p.city?.trim() || null } : {}),
      ...(p.region !== undefined ? { region: p.region?.trim() || null } : {}),
      ...(p.country !== undefined ? { country: p.country?.trim() || null } : {}),
    })
    await store.addEvent(profileId, { actor: 'user', kind: 'profile_saved', ref: null, summary: 'You updated where you live.' })
    if (moved) await repointUnsent(deps, profileId)
    return c.json(await me(c))
  })

  app.post('/api/profile/name', async (c) => {
    const userId = c.get('userId')
    const profileId = c.get('profileId')
    const p = await input(c, ChangeNameInput)
    const legalName = tidy(p.legalName)
    const customer = await store.ensureCustomer(profileId)
    if (customer.legalName && normName(customer.legalName) === normName(legalName) && customer.legalName === legalName) return c.json(await me(c))
    await countNameChange(deps, profileId)
    const mustSign = env.mode !== 'self' && !!customer.authorization
    if (mustSign && (!p.signedName || p.agree !== true)) refuse(409, 'name_locked', 'A new legal name needs a new signature: sign the authorization for the new name.')
    if (env.mode !== 'self' && p.signedName && p.agree === true) {
      // One step: the new name is saved with the signature on the text that names it, never before.
      await signAuthorization(deps, { userId, profileId, signedName: p.signedName, textHash: p.textHash, legalName, ip: opts.clientIp(c), userAgent: c.req.header('user-agent') ?? null }).catch(asRefusal)
      await afterNameChange(deps, profileId, true)
    } else {
      await store.updateCustomer(profileId, { legalName })
      await afterNameChange(deps, profileId, false)
    }
    return c.json(await me(c))
  })

  app.post('/api/emails/remove', async (c) => {
    const profileId = c.get('profileId')
    const { address } = await input(c, EmailAddressInput)
    if (!(await store.removeKnownEmail(profileId, address))) refuse(404, 'not_found', 'That address is not on this profile.')
    await store.addEvent(profileId, { actor: 'user', kind: 'email_removed', ref: null, summary: 'You removed an email address. Letters sent from now on do not list it.' })
    return c.json(await me(c))
  })

  app.post('/api/emails/resend', async (c) => {
    const profileId = c.get('profileId')
    const { address } = await input(c, EmailAddressInput)
    const customer = await store.ensureCustomer(profileId)
    const found = customer.knownEmails.find((e) => e.address.toLowerCase() === address.toLowerCase())
    if (!found) refuse(404, 'not_found', 'That address is not on this profile.')
    if (found!.verifiedAt == null) await addEmail(deps, c.get('userId'), profileId, address)
    return c.json(await me(c))
  })

  app.get('/api/authorization', async (c) => c.json(await authorizationView(deps, c.get('userId'), c.get('profileId'))))

  // The text for a name not saved yet (a name change is signed before it is saved). POST: a name never goes in a URL.
  app.post('/api/authorization/preview', async (c) => {
    const { legalName } = await input(c, AuthorizationPreviewInput)
    return c.json(await authorizationView(deps, c.get('userId'), c.get('profileId'), { legalName: tidy(legalName) }))
  })

  app.post('/api/authorization/revoke', async (c) => {
    await revokeAuthorization(deps, c.get('userId'), c.get('profileId'))
    return c.json(await me(c))
  })

  app.get('/api/onboarding/first-letters', async (c) => c.json(await firstLetters(deps, c.get('profileId'))))

  // The login's own choice, whatever profile is open.
  app.post('/api/notifications', async (c) => {
    const { email } = await input(c, NotificationsInput)
    const userId = c.get('userId')
    await store.ensureCustomer(userId)
    await store.setNoticeState(userId, { emailOff: !email })
    await store.addEvent(userId, { actor: 'user', kind: 'notifications_changed', ref: null, summary: email ? 'You turned on email about your progress.' : 'You turned off email about your progress.' })
    return c.json(await me(c))
  })

  app.get('/api/account/sessions', async (c) => {
    if (env.mode === 'self') return c.json([])
    const token = await currentSessionToken(deps, c)
    const rows: SessionRow[] = (await store.listSessions(c.get('userId'))).map((s) => ({ id: s.id, current: s.token === token, createdAt: s.createdAt, device: describeDevice(s.userAgent), ipHint: ipHint(s.ip) }))
    return c.json(rows)
  })

  app.post('/api/account/sessions/revoke', async (c) => {
    const token = env.mode === 'self' ? null : await currentSessionToken(deps, c)
    if (!token) return c.json({ ok: true, ended: 0 })
    const ended = await store.deleteOtherSessions(c.get('userId'), token)
    await store.addEvent(c.get('userId'), { actor: 'user', kind: 'sessions_revoked', ref: null, summary: 'You signed out every other device.' })
    return c.json({ ok: true, ended })
  })
}

/** Routes that start work in a person's name: refused while their authorization is withdrawn (hosted and dev). */
const STARTS_WORK = [/^\/api\/people-search\/scan$/, /^\/api\/people-search\/listings\/[^/]+\/confirm$/, /^\/api\/onboarding\/approve$/, /^\/api\/agent\/(resume|run)$/]

export function requireAuthorization(deps: Deps) {
  return async (c: Context<Vars>, next: () => Promise<void>) => {
    if (deps.env.mode === 'self' || c.req.method !== 'POST' || !STARTS_WORK.some((r) => r.test(c.req.path))) return next()
    const customer = await deps.store.getCustomer(c.get('profileId'))
    if (customer?.authorizationRevokedAt != null && !customer.authorization) {
      return c.json({ error: 'authorization_required', message: 'The authorization was withdrawn, so nothing is sent or searched. Sign a new one in Settings to start again.' }, 409)
    }
    return next()
  }
}
