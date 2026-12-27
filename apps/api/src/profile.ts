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
import { CLOSED, LAWS, law } from '@sepia/core'
import type { Context, Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { AuthorizationError, authorizationView, normName, revokeAuthorization, signAuthorization, startRefusal, withdrawn } from './authorization.ts'
import { removalAccess } from './billing.ts'
import { noticeAccountChange } from './notices.ts'
import { isTimeZone } from './time-zone.ts'
import { describeDevice, ipHint } from './device.ts'
import { draftsFor, letterPreview, sendEmailConfirmation } from './onboarding.ts'
import { forgetOldName, optOutsAwaitingApproval, startScan } from './people-search.ts'
import type { Vars } from './tenancy.ts'
import { BROKERS, brokerSite, buildMe } from './views.ts'
import type { Deps } from './wiring.ts'

type Input = <T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } } }) => Promise<T>

export const MAX_KNOWN_EMAILS = 10
const DAY = 86_400_000
/** Confirmation emails a profile may cause in a day, over every address: nobody's inbox is flooded through Sepia. */
export const EMAIL_CONFIRMATIONS_PER_DAY = 10
/** The same in 30 days. A profile holds ten addresses, so this is each of them three times. */
export const EMAIL_CONFIRMATIONS_PER_MONTH = 30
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
  // One person on their own machine: no limit.
  if (deps.env.mode === 'self') return
  if ((await deps.store.countEvents(profileId, 'name_changed', Date.now() - 90 * DAY)) >= nameChangesAllowed(deps)) {
    refuse(429, 'name_change_limit', 'The legal name on this profile was changed several times lately. Write to us and we will help: privacy@sepiaprivacy.com.')
  }
}

/**
 * The name on the profile changed: what was found under the old name says nothing about this person. Listings not
 * yet submitted go back to unconfirmed (people-search.ts `forgetOldName`), then the search runs again.
 */
async function afterNameChange(deps: Deps, profileId: string, signed: boolean) {
  // Letters already with a broker named the old name. They are not withdrawn or rewritten: they stay open, and
  // whatever is sent from now on carries the new name. The person is told so, not left to find out.
  const out = (await deps.store.listRequests(profileId)).filter((r) => r.state !== 'draft' && !CLOSED.has(r.state)).length
  const letters = out ? ` ${out} request${out === 1 ? '' : 's'} already sent to brokers under the old name stay${out === 1 ? 's' : ''} open. Letters sent from now on carry the new name.` : ''
  await deps.store.addEvent(profileId, { actor: 'user', kind: 'name_changed', ref: null, summary: `${signed ? 'You changed the legal name on this profile and signed a new authorization for it.' : 'You changed the legal name on this profile.'}${letters}`, data: { openRequests: out } })
  // Letters go out under this name from now on: whoever owns the account hears about it, whoever made the change.
  await noticeAccountChange(deps, profileId, 'name_changed')
  await forgetOldName(deps, profileId)
  await rescan(deps, profileId)
}

/**
 * Search again under the new name, if this profile was searched before. (The first scan is started by the app as soon
 * as a name and place are saved, through POST /api/people-search/scan; setup does not wait for it.) A scan still
 * running was started for the old name: it is ended (runScan stops at its next site and keeps nothing) and a new one
 * is queued behind it. This does not count against the person's one manual scan a day.
 */
async function rescan(deps: Deps, profileId: string) {
  const last = await deps.store.latestScan(profileId)
  if (!last) return
  if (last.status === 'running' || last.status === 'queued') await deps.store.updateScan(profileId, last.id, { status: 'failed', finishedAt: Date.now() })
  const customer = await deps.store.getCustomer(profileId)
  if (!customer?.legalName || customer.status === 'paused' || withdrawn(deps, customer)) return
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
  await store.updateCustomer(profileId, { legalName: keep, jurisdiction: p.jurisdiction, city: p.city?.trim() || null, region: p.region ?? null, country: p.country ?? null })
  await store.addEvent(profileId, { actor: 'user', kind: 'profile_saved', ref: null, summary: 'You saved your profile.' })
  if (moved) await repointUnsent(deps, profileId)
  if (renamed) await afterNameChange(deps, profileId, false)
}

/**
 * After a move: requests not sent yet follow the person. Their law becomes the new place's, never-sent drafts for
 * brokers that only hold data on people elsewhere are taken off the queue, and brokers that now apply are queued.
 * The drafts are deleted, not closed as "skipped": a closed request is final and would read as the person's own
 * choice, and after a move back the broker must be queued again. Sent requests keep the law they were sent under.
 */
async function repointUnsent(deps: Deps, profileId: string): Promise<void> {
  const { store } = deps
  const customer = await store.getCustomer(profileId)
  if (!customer?.jurisdiction) return
  const requests = await store.listRequests(profileId)
  if (!requests.length) return // nothing queued yet: the mailbox step queues for the place on file
  const applies = new Set(lettersFor(brokers, customer.jurisdiction).map((b) => b.id))
  const removed = await store.deleteDrafts(profileId, requests.filter((r) => r.state === 'draft' && r.sentAt == null && !applies.has(r.brokerId)).map((r) => r.brokerId))
  const repointed = await store.redraftRequests(profileId, customer.jurisdiction)
  const added = await store.seedRequests(profileId, draftsFor(customer))
  await store.addEvent(profileId, {
    actor: 'system',
    kind: 'requests_repointed',
    ref: null,
    summary: `You changed where you live. Letters not sent yet now go under ${law(customer.jurisdiction).binding ? `the ${law(customer.jurisdiction).name}` : 'the rules for your new place'}; letters already sent stay as they were.`,
    data: { repointed, added, removed },
  })
}

/** Add an address brokers may know. The sign-in email is already proven; any other gets a confirmation link. */
export async function addEmail(deps: Deps, userId: string, profileId: string, address: string, opts: { letters?: boolean; ip: string | null }): Promise<void> {
  const letters = opts.letters ?? true
  const { store } = deps
  const lower = address.trim().toLowerCase()
  const customer = await store.ensureCustomer(profileId)
  const existing = customer.knownEmails.find((e) => e.address.toLowerCase() === lower)
  if (existing?.verifiedAt != null) return
  if (!existing && customer.knownEmails.length >= MAX_KNOWN_EMAILS) refuse(400, 'too_many_emails', `At most ${MAX_KNOWN_EMAILS} addresses`)
  const login = deps.env.mode === 'self' ? null : ((await store.getUser(userId))?.email ?? null)
  if (profileId === userId && login?.toLowerCase() === lower) {
    await store.addVerifiedEmail(profileId, lower)
    if (!letters) await store.setEmailLetters(profileId, lower, false)
    await store.addEvent(profileId, { actor: 'user', kind: 'email_confirmed', ref: null, summary: letters ? 'You added your sign-in email to your letters.' : 'You added your sign-in email. It is not listed in letters.' })
    return
  }
  if ((await store.countEvents(profileId, 'email_confirmation_sent', Date.now() - DAY)) >= EMAIL_CONFIRMATIONS_PER_DAY) {
    refuse(429, 'email_rate_limited', 'That is a lot of confirmation emails for one day. Try again tomorrow.')
  }
  if (deps.env.mode !== 'self' && (await store.countEvents(profileId, 'email_confirmation_sent', Date.now() - 30 * DAY)) >= EMAIL_CONFIRMATIONS_PER_MONTH) {
    refuse(429, 'email_rate_limited', 'That is a lot of confirmation emails for one month. Try again later.')
  }
  // Counted by login, target address, person and network too (limits.ts), in memory: a second account or a new one after
  // a deletion has no events of its own yet.
  const rate = deps.limits.addEmail({ id: userId, email: login }, lower, opts.ip)
  if (!rate.ok) throw new HTTPException(429, { res: Response.json({ error: 'rate_limited', message: 'Too many confirmation emails were asked for. Try again later.' }, { status: 429, headers: { 'retry-after': String(rate.retryAfter) } }) })
  await sendEmailConfirmation(deps, profileId, lower, { letters })
}

/**
 * The first letters in the order they will really go out, and what each one lists. Who goes first, and how many a
 * day, is `letterPreview`'s answer (onboarding.ts): the agent's own queue at the pace of the plan in effect. So this
 * list, the letter on the screen before it and what is sent can never differ.
 */
export async function firstLetters(deps: Deps, profileId: string): Promise<FirstLetters> {
  const { store } = deps
  const customer = await store.ensureCustomer(profileId)
  const [preview, stored, held] = await Promise.all([letterPreview(deps, profileId), store.listRequests(profileId), deps.outbound.lettersWait()])
  // Before the mailbox step nothing is queued yet: count what will be.
  const byForm = (stored.length ? stored : draftsFor(customer)).filter((r) => r.state === 'draft' && r.channel !== 'email').length
  return {
    first: preview.first.map((b) => ({ brokerId: b.id, name: b.name, site: b.site, email: BROKERS.get(b.id)?.email ?? null })),
    perDay: preview.perDay,
    total: preview.total + byForm,
    byEmail: preview.total,
    byForm,
    // The rule the store applies when it builds the profile letters are written from: confirmed, and not kept out.
    emails: customer.knownEmails.filter((e) => e.verifiedAt != null && e.letters !== false).map((e) => e.address),
    unconfirmed: customer.knownEmails.filter((e) => e.verifiedAt == null && e.letters !== false).map((e) => e.address),
    removal: (await removalAccess(deps, profileId)).removal,
    held,
    optOuts: await optOutsAwaitingApproval(deps, profileId),
  }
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
    if (found!.verifiedAt == null) await addEmail(deps, c.get('userId'), profileId, address, { ip: opts.clientIp(c) })
    return c.json(await me(c))
  })

  app.get('/api/authorization', async (c) => c.json(await authorizationView(deps, c.get('userId'), c.get('profileId'))))

  // The text for a name not saved yet (a name change is signed before it is saved). POST: a name never goes in a URL.
  app.post('/api/authorization/preview', async (c) => {
    const { legalName } = await input(c, AuthorizationPreviewInput)
    return c.json(await authorizationView(deps, c.get('userId'), c.get('profileId'), { legalName: tidy(legalName) }))
  })

  app.post('/api/authorization/revoke', async (c) => {
    if (await revokeAuthorization(deps, c.get('userId'), c.get('profileId'))) await noticeAccountChange(deps, c.get('profileId'), 'authorization_revoked')
    return c.json(await me(c))
  })

  app.get('/api/onboarding/first-letters', async (c) => c.json(await firstLetters(deps, c.get('profileId'))))

  // The login's own choice, whatever profile is open.
  app.post('/api/notifications', async (c) => {
    const { email, pace, discreet, push, timeZone } = await input(c, NotificationsInput)
    const userId = c.get('userId')
    if (timeZone !== undefined && !isTimeZone(timeZone)) return c.json({ error: 'invalid_input', message: 'That is not a time zone.' }, 400)
    await store.ensureCustomer(userId)
    const before = await store.getNoticeState(userId)
    // Choosing how often is also choosing to get them. A change here tries the address again after a bounce.
    const on = email ?? (pace !== undefined ? true : undefined)
    const patch = {
      ...(on !== undefined ? { emailOff: !on } : {}),
      ...(pace !== undefined ? { pace } : {}),
      ...(discreet !== undefined ? { discreet } : {}),
      ...(push?.needsYou !== undefined ? { pushNeedsYou: push.needsYou } : {}),
      ...(push?.results !== undefined ? { pushResults: push.results } : {}),
      ...(on !== undefined && before.trouble ? { trouble: null } : {}),
    }
    if (Object.keys(patch).length) await store.setNoticeState(userId, patch)
    if (timeZone !== undefined) await store.setTimeZone(userId, timeZone)
    const said = [
      ...(on !== undefined && !on !== !!before.emailOff ? [on ? 'You turned on email about your progress.' : 'You turned off email about your progress.'] : []),
      ...(pace !== undefined && pace !== (before.pace ?? 'right') ? ['You changed how often Sepia writes to you.'] : []),
      ...(discreet !== undefined && discreet !== !!before.discreet ? [discreet ? 'You turned on discreet emails.' : 'You turned off discreet emails.'] : []),
    ]
    for (const summary of said) await store.addEvent(userId, { actor: 'user', kind: 'notifications_changed', ref: null, summary })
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

/**
 * Routes that start work in a person's name: refused while their authorization is withdrawn (hosted and dev). Two
 * more check inside their handler, because only some of their inputs start work: "Yes, that's me" on a listing
 * (people-search.ts) and a card answer that makes Sepia write to a broker (app.ts, answers.ts `workRefusal`).
 */
const STARTS_WORK = [/^\/api\/people-search\/scan$/, /^\/api\/onboarding\/approve$/, /^\/api\/agent\/(resume|run)$/]

export function requireAuthorization(deps: Deps) {
  return async (c: Context<Vars>, next: () => Promise<void>) => {
    if (deps.env.mode === 'self' || c.req.method !== 'POST' || !STARTS_WORK.some((r) => r.test(c.req.path))) return next()
    const refusal = startRefusal(deps, await deps.store.getCustomer(c.get('profileId')))
    if (refusal) return c.json(refusal, 409)
    return next()
  }
}
