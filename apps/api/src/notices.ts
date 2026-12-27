// Email from Sepia to the customer about their own account. Two kinds, kept apart:
//
// - Progress (a person can turn these off in Settings): "something needs you" (at most one a day, however many cards
//   appear), the first confirmed deletion, and a weekly summary when anything changed. Without a plan there is no
//   removal to sum up: a free account gets no weekly summary, and at most one "needs you" a month.
// - Security (always sent): a sign-in that is not the same browser on the same network address as a session already
//   signed in, a download of the data export, a withdrawn authorization, a changed legal name. Someone with access to the inbox or an unlocked phone cannot do these quietly.
//
// One login gets at most NOTICES_PER_MONTH of each kind, whatever happens: the email plan is shared by everybody, and
// nobody's inbox is filled through Sepia. The two are counted apart, so a busy month of progress never costs somebody
// the email about a stranger signing in. Reaching the number of security emails is itself a sign that something is
// wrong with the account, so the operator hears of it.
//
// Every email goes to the login's own sign-in address, from the notify domain, never from a customer mailbox. They
// carry counts and what to do next, not broker replies, listings or other people's names. A dependent has no login:
// what concerns them goes to the adults who manage them. Self mode sends none (the app runs on the person's own
// machine, and their mailbox is for broker letters).

import type { Task, Totals } from '@sepia/contracts'
import { removalAccess } from './billing.ts'
import { describeDevice } from './device.ts'
import { isReviewProfile } from './review-ids.ts'
import { toRow, totalsFor } from './views.ts'
import type { Deps } from './wiring.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** At most one "needs you" email in this long, whatever number of cards arrive. */
export const NEEDS_YOU_EVERY_MS = 20 * HOUR
/** The same without a plan: the audit asks its questions once, and nothing waits for the answers. */
export const FREE_NEEDS_YOU_EVERY_MS = 30 * DAY
export const DIGEST_EVERY_MS = 7 * DAY
/** Notices of one kind to one login in a calendar month. Ordinary use is a handful; this stops a loop or abuse. */
export const NOTICES_PER_MONTH = 40
const SUPPORT = 'privacy@sepiaprivacy.com'

type NoticeDeps = Pick<Deps, 'env' | 'store' | 'mail' | 'log'>
type TickDeps = NoticeDeps & Pick<Deps, 'outbound'>

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const stamp = (ms: number) => new Date(ms).toUTCString().replace(':00 GMT', ' UTC').replace(' GMT', ' UTC')

/** The logins that answer for a profile: the person themselves, or the owner and admins of a dependent's household. */
export async function loginsFor(deps: Pick<Deps, 'store'>, profileId: string): Promise<string[]> {
  if (await deps.store.getUser(profileId)) return [profileId]
  const m = await deps.store.membershipOf(profileId)
  if (!m || m.kind !== 'dependent') return []
  return (await deps.store.listMembers(m.householdId)).filter((x) => x.kind === 'adult' && x.status === 'active' && (x.role === 'owner' || x.role === 'admin')).map((x) => x.profileId)
}

async function send(deps: NoticeDeps, loginId: string, subject: string, lines: string[], kind: 'progress' | 'security', now: number): Promise<boolean> {
  if (deps.env.mode === 'self' || isReviewProfile(loginId)) return false
  const user = await deps.store.getUser(loginId)
  if (!user?.email) return false
  const state = await deps.store.getNoticeState(loginId)
  if (kind === 'progress' && state.emailOff) return false
  const month = new Date(now).toISOString().slice(0, 7)
  const same = state.sentMonth === month
  const count = { sentCount: same ? (state.sentCount ?? 0) : 0, securityCount: same ? (state.securityCount ?? 0) : 0 }
  const mine = kind === 'security' ? 'securityCount' : 'sentCount'
  if (count[mine] >= NOTICES_PER_MONTH) {
    if (kind === 'progress') deps.log.warn('notice not sent: this login had its monthly number', { kind })
    // Said once a month per login, not for every email of a loop.
    else if (count.securityCount === NOTICES_PER_MONTH) {
      deps.log.error('a login reached its monthly number of security emails', { userId: loginId })
      await deps.store.setNoticeState(loginId, { sentMonth: month, ...count, securityCount: NOTICES_PER_MONTH + 1 })
    }
    return false
  }
  const footer = kind === 'progress' ? `You can turn these emails off in Settings: ${deps.env.appUrl}/settings` : `You get this email because it is about the security of your account. Questions: ${SUPPORT}`
  try {
    await deps.mail.send({ from: `Sepia Privacy <no-reply@${deps.env.notifyDomain}>`, to: user.email, subject, text: [...lines, '', footer].join('\n') })
    await deps.store.setNoticeState(loginId, { sentMonth: month, ...count, [mine]: count[mine] + 1 })
    return true
  } catch (err) {
    // A notice that cannot be sent never fails the action that caused it.
    deps.log.warn('notice not sent', { kind, err })
    return false
  }
}

/** A new card in "Needs you". One email covers every card that appears in the next day. */
export async function noticeTaskCreated(deps: TickDeps, profileId: string, task: Pick<Task, 'kind'>, now = Date.now()): Promise<number> {
  // Asked while the person is in the app setting things up: no email.
  if (task.kind === 'approve_first_letters') return 0
  let sent = 0
  const { removal } = await removalAccess(deps, profileId, now)
  const auditOnly = !removal && !(await hasSentRequests(deps, profileId))
  // Said only when it is so: nothing new goes out after a plan ended, while the agent is paused or while letters are held.
  const running = removal && (await deps.store.getCustomer(profileId))?.status !== 'paused' && !(await deps.outbound.paused())
  for (const loginId of await loginsFor(deps, profileId)) {
    const state = await deps.store.getNoticeState(loginId)
    if (state.emailOff || (state.needsYouAt ?? 0) > now - (auditOnly ? FREE_NEEDS_YOU_EVERY_MS : NEEDS_YOU_EVERY_MS)) continue
    // Marked first, so cards arriving together cause one email, not one each.
    await deps.store.setNoticeState(loginId, { needsYouAt: now })
    if (auditOnly) {
      if (await send(deps, loginId, 'Your Sepia Privacy audit has a question for you', ['Your free audit has a question only you can answer.', '', `Open Sepia: ${deps.env.appUrl}/home`, '', 'You get this email at most once in 30 days.'], 'progress', now)) sent++
      continue
    }
    const whose = loginId === profileId ? 'your Sepia Privacy account' : 'the Sepia Privacy profile of someone you manage'
    if (await send(deps, loginId, 'Sepia Privacy needs you for a moment', [`Something in ${whose} needs a decision only you can make.`, '', `Open Sepia: ${deps.env.appUrl}/home`, ...(running ? ['', 'Everything else keeps running while you decide.'] : [])], 'progress', now)) sent++
  }
  return sent
}

/**
 * Was anything ever sent for this person? Then brokers still answer it and its deadlines still run after the plan has
 * ended, so they are told like somebody with a plan. Without a plan and with nothing sent there is only the audit.
 */
const hasSentRequests = async (deps: Pick<Deps, 'store'>, profileId: string) => (await deps.store.listRequests(profileId)).some((r) => r.sentAt != null)

interface Progress {
  profileId: string
  who: string
  totals: Totals
  needsYou: number
  listings: { found: number; sent: number; gone: number }
}

async function progressOf(deps: NoticeDeps, profileId: string, own: boolean, now: number): Promise<Progress | null> {
  const customer = await deps.store.getCustomer(profileId)
  if (!customer?.legalName) return null
  const [requests, tasks, listings] = await Promise.all([deps.store.listRequests(profileId), deps.store.listTasks(profileId, 'open'), deps.store.listListings(profileId)])
  if (!requests.length && !listings.length) return null
  const mine = listings.filter((l) => l.status !== 'rejected' && (l.verdict === 'match' || l.approved))
  return {
    profileId,
    // Nobody else's name goes into an email. Several dependents are numbered in the summary below.
    who: own ? 'you' : 'someone you manage',
    totals: totalsFor(requests.map((r) => toRow(r, now))),
    needsYou: tasks.length,
    listings: { found: mine.length, sent: mine.filter((l) => ['submitted', 'awaiting_email', 'opted_out'].includes(l.status)).length, gone: mine.filter((l) => l.status === 'removed').length },
  }
}

/** What a progress summary says for one person. "No data held" is listed apart from deletions. */
export function progressLines(p: Progress): string[] {
  const t = p.totals
  const lines = [
    `For ${p.who}:`,
    `  Say they deleted your data: ${t.confirmedDeleted}`,
    `  Said they found no record (not counted as a removal): ${t.noRecord}`,
    `  Opted out: ${t.optedOut}`,
    `  Waiting for an answer: ${t.waiting}`,
    `  With Sepia (forms and confirmations in progress): ${t.withSepia ?? 0}`,
    `  Could not be reached, or refused or ignored every letter: ${(t.unreachable ?? 0) + (t.escalated ?? 0)}`,
    `  Not sent yet: ${t.queued}`,
  ]
  // Ended without a removal: no answer or a refusal where no law requires more, or a complaint the person filed.
  if (t.ended) lines.push(`  Ended without a removal: ${t.ended}`)
  if (p.listings.found) lines.push(`  People-search listings: ${p.listings.found} found, ${p.listings.sent} opt-out${p.listings.sent === 1 ? '' : 's'} sent, ${p.listings.gone} checked gone`)
  if (p.needsYou) lines.push(`  Needs you: ${plural(p.needsYou, 'thing')}`)
  return lines
}

/** The people a login sees in the app: themselves, then the dependents they manage. */
async function profilesOf(deps: NoticeDeps, loginId: string): Promise<{ id: string; own: boolean }[]> {
  const out = [{ id: loginId, own: true }]
  const m = await deps.store.membershipOf(loginId)
  if (m?.status === 'active' && (m.role === 'owner' || m.role === 'admin')) {
    for (const d of await deps.store.listMembers(m.householdId)) if (d.kind === 'dependent' && d.status === 'active') out.push({ id: d.profileId, own: false })
  }
  return out
}

/**
 * The daily pass over every login: the first-deletion milestone (once), and the weekly summary when something
 * changed since the last one or something is waiting for the person. Returns how many emails went out.
 */
export async function sendProgressNotices(deps: TickDeps, now = Date.now()): Promise<{ milestones: number; digests: number }> {
  const out = { milestones: 0, digests: 0 }
  if (deps.env.mode === 'self') return out
  const logins = new Set<string>()
  for (const p of await deps.store.listActiveProfiles()) for (const l of await loginsFor(deps, p.userId)) logins.add(l)
  for (const loginId of logins) {
    try {
      const state = await deps.store.getNoticeState(loginId)
      if (state.emailOff) continue
      const progress: Progress[] = []
      for (const p of await profilesOf(deps, loginId)) {
        // Without a plan nothing is removed, so there is nothing to sum up. A plan that ended keeps the summary for
        // as long as requests that were sent are still being answered.
        if (!(await removalAccess(deps, p.id, now)).removal && !(await hasSentRequests(deps, p.id))) continue
        const one = await progressOf(deps, p.id, p.own, now)
        if (one) progress.push(one)
      }
      if (!progress.length) continue
      const others = progress.filter((p) => p.who !== 'you')
      if (others.length > 1) others.forEach((p, i) => (p.who = `person ${i + 1} you manage`))
      const deleted = progress.reduce((n, p) => n + p.totals.confirmedDeleted, 0)
      if (deleted > 0 && !state.firstDeletionAt) {
        await deps.store.setNoticeState(loginId, { firstDeletionAt: now })
        if (await send(deps, loginId, 'A data broker confirmed it deleted your data', ['The first data broker has confirmed in writing that it deleted the data it held.', '', `See which one, and its reply: ${deps.env.appUrl}/requests`, '', 'The other requests are still running. You do not need to do anything.'], 'progress', now)) out.milestones++
      }
      if ((state.digestAt ?? 0) > now - DIGEST_EVERY_MS) continue
      const key = JSON.stringify(progress.map((p) => [p.profileId, p.totals.confirmedDeleted, p.totals.noRecord, p.totals.optedOut, p.totals.waiting, p.totals.stuck, p.totals.queued, p.listings]))
      const needsYou = progress.reduce((n, p) => n + p.needsYou, 0)
      if (key === state.digestKey && !needsYou) continue
      await deps.store.setNoticeState(loginId, { digestAt: now, digestKey: key })
      const lines = ['Where your removal requests stand today.', '', ...((await deps.outbound.paused()) ? ['Letters are on hold for everyone right now. Yours are queued and go out by themselves.', ''] : []), ...progress.flatMap((p) => [...progressLines(p), '']), needsYou ? `${plural(needsYou, 'thing')} need${needsYou === 1 ? 's' : ''} you: ${deps.env.appUrl}/home` : `Nothing needs you. Details: ${deps.env.appUrl}/home`]
      if (await send(deps, loginId, 'Your progress with Sepia Privacy this week', lines, 'progress', now)) out.digests++
    } catch (err) {
      deps.log.warn('progress notice failed', { err })
    }
  }
  return out
}

// ───────────── security notices: always sent ─────────────

/**
 * A session was created. Mails the account unless this is plainly the person's own device signing in again: a live
 * session with the same browser string from the same network address. The browser string alone proves nothing
 * (millions of people share each one), so the same browser from another address is mailed, and so is every sign-in
 * whose address is not known.
 */
export async function noticeSignIn(deps: NoticeDeps, s: { id: string; userId: string; userAgent?: string | null | undefined; ipAddress?: string | null | undefined }, now = Date.now()): Promise<boolean> {
  if (deps.env.mode === 'self') return false
  const others = (await deps.store.listSessions(s.userId)).filter((x) => x.id !== s.id)
  // The very first sign-in is the person creating the account.
  if (!others.length && !(await deps.store.countEvents(s.userId, 'signed_in', 0))) {
    await deps.store.addEvent(s.userId, { actor: 'user', kind: 'signed_in', ref: null, summary: 'You signed in for the first time.' })
    return false
  }
  const device = describeDevice(s.userAgent ?? null)
  await deps.store.addEvent(s.userId, { actor: 'user', kind: 'signed_in', ref: null, summary: `New sign-in: ${device}.` })
  if (s.ipAddress && others.some((x) => (x.userAgent ?? '') === (s.userAgent ?? '') && x.ip === s.ipAddress)) return false
  return send(
    deps,
    s.userId,
    'New sign-in to your Sepia Privacy account',
    [`Your Sepia Privacy account was signed in to: ${device}, ${stamp(now)}.`, '', 'If this was you, there is nothing to do.', '', `If it was not: open Sepia, go to Settings, and choose "Sign out everywhere else" (${deps.env.appUrl}/settings). Then write to ${SUPPORT}.`],
    'security',
    now,
  )
}

export async function noticeExport(deps: NoticeDeps, loginId: string, dependent: boolean, now = Date.now()): Promise<boolean> {
  return send(
    deps,
    loginId,
    'Your data was downloaded from Sepia Privacy',
    [`A copy of ${dependent ? 'the data Sepia holds for someone you manage' : 'everything Sepia holds for you'} was downloaded from your account on ${stamp(now)}.`, '', 'If this was you, there is nothing to do.', '', `If it was not: open Sepia, go to Settings, and choose "Sign out everywhere else" (${deps.env.appUrl}/settings). Then write to ${SUPPORT}.`],
    'security',
    now,
  )
}

export async function noticeAccountChange(deps: NoticeDeps, profileId: string, what: 'authorization_revoked' | 'name_changed' | 'stopped_by_person' | 'allowed_by_person', now = Date.now()): Promise<void> {
  const text = {
    authorization_revoked: ['The authorization that lets Sepia Privacy act was withdrawn', 'Nothing more is sent or submitted until a new one is signed in Settings.'],
    name_changed: ['The legal name on a Sepia Privacy profile was changed', 'Letters sent from now on use the new name.'],
    stopped_by_person: ['A person you manage asked Sepia Privacy to stop', 'They used their private link to stop everything done in their name. The authorization signed for them is withdrawn and nothing more is sent. It cannot be signed again or resumed until they allow it themselves, from their own link.'],
    allowed_by_person: ['A person you manage allowed Sepia Privacy to work for them again', 'They used their private link. Nothing is sent until the authorization is signed for them again in Settings.'],
  }[what]
  for (const loginId of await loginsFor(deps, profileId)) {
    await send(deps, loginId, text[0]!, [`${text[0]} on ${stamp(now)}${loginId === profileId ? '' : ', for someone you manage'}.`, '', text[1]!, '', `If this was not you: open Sepia, go to Settings, and choose "Sign out everywhere else" (${deps.env.appUrl}/settings). Then write to ${SUPPORT}.`], 'security', now)
  }
}
