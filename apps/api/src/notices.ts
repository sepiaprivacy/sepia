// Email from Sepia to the customer about their own account, and the alerts on their phone that go with it.
// docs/customer-updates.md is the plan; this file decides what is due, for whom and when, and sends it once.
//
// Three kinds, kept apart:
// - Updates (a person chooses how often, or none): what was done, what came of it, what is due next. Written from the
//   record alone (notice-facts.ts, notice-words.ts), in the morning where the person lives, one a day. Four things do
//   not wait for the morning: the first answer, the first deletion, the first and the last page gone.
// - Account email (always sent): signing in, security, the plan. Counted apart, so a busy month of updates never costs
//   somebody the email about a stranger signing in.
// - Marketing (opt-in, marketing.ts) is another consent, another domain and another unsubscribe. Neither touches the other.
//
// Never twice: every message takes its keys in the database before it is sent (packages/db updates.ts), so a restart or
// a second run at the same moment finds them taken. What it told is kept with it, so the next one starts where it ended.
// A send the provider refused gives its keys back and is written again from what is true then. Where nobody can know
// whether it went out (the line broke, the provider answered with an error of its own, the process died), the message
// stays claimed: it is not sent again, and what it would have said is said in the next one.
//
// Every email goes to the login's own sign-in address, from the notify domain, never from a customer mailbox. A
// dependent has no login: what concerns them goes to the adults who manage them, without a name. Another adult in the
// household is never mentioned to anybody. Self mode sends none (the app runs on the person's own machine); its
// messages are kept for the app, like those of somebody who chose not to be emailed.

import { createHmac, timingSafeEqual } from 'node:crypto'
import { PUSH_CHANNEL, PUSH_RESULTS_CHANNEL, type Task, type UpdateMessage, type UpdatePace } from '@sepia/contracts'
import type { Customer, LedgerRow, NoticeState, ToldOfProfile, UpdateLogin, UpdateTold } from '@sepia/db'
import { readConfig } from '@sepia/agent'
import { entitlementOf, isEntitled, removalAccess } from './billing.ts'
import { describeDevice } from './device.ts'
import { updatesOnFor } from './env.ts'
import { mailRefused, mailRoom, mayHaveLeft, refusalOf } from './mail-watch.ts'
import { changedMail, downloadedMail, endsMail, newSignInMail, renewsMail, type AccountChange } from './account-words.ts'
import { accountMail, discreetText, DISCREET, renderUpdate, senderOf, type AccountMail } from './notice-email.ts'
import { answerDates, cardCounts, factsOf, isBigNews, isNews, newsOf, sitesSeen, toldAll, type Facts, type News } from './notice-facts.ts'
import { drawingsFor } from './notice-picture.ts'
import * as words from './notice-words.ts'
import { OUTBOUND_PAUSED_KEY } from './ops.ts'
import { nextFullScanAt } from './people-search.ts'
import { PUSH_TEXT } from './push.ts'
import { isReviewProfile } from './review-ids.ts'
import { addDays, clockTime, dayName, daysBetween, localTime, weekdayOf, zoneOf, type LocalTime } from './time-zone.ts'
import { onboardingStep, STATES } from './views.ts'
import type { Deps } from './wiring.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** Nothing but account email goes out before or after these hours, where the person lives. */
export const WAKING = { from: 8, to: 21 } as const
/** The morning message goes in these hours: an outage of an hour or two loses nothing. */
export const MORNING = { from: 8, to: 11 } as const
/** Alerts on the phone. */
export const ALERTS = { from: 9, to: 20 } as const
/** Without a plan the audit asks its questions once, and nothing waits for the answers. */
export const FREE_NEEDS_YOU_EVERY_MS = 30 * DAY
/** A reminder about a card nobody answered, and the last one. */
export const REMIND_AFTER_DAYS = [3, 10] as const
/** Cards that appear together are one alert. */
export const ALERT_AFTER_MS = 10 * MINUTE
/**
 * Updates to one login in a calendar month, by pace: more than each can come to by itself, so only a loop gets there.
 * Past it a message is kept in the app and not emailed. What the person waits for (`ALWAYS_EMAILED`) goes out all the same.
 */
export const UPDATES_PER_MONTH: Record<UpdatePace, number> = { right: 25, everything: 93, daily: 31, weekly: 20, needs_me: 31 }
const ALWAYS_EMAILED: ReadonlySet<UpdateMessage['kind']> = new Set(['needs_you', 'audit_ready', 'day_one', 'first_answer', 'first_deletion', 'first_gone', 'last_gone', 'ninety_days', 'year'])
/** Account email to one login in a calendar month. */
export const NOTICES_PER_MONTH = 40
/** A "first" older than this is not news any more: it stands in the next ordinary message. */
const FRESH_MS = 3 * DAY
/** A message is counted up to a minute ago, so a row being written at this moment is in the next one, not lost. */
const SETTLED_MS = MINUTE
/** A claim older than this was left behind by a process that died. Until then nothing else is written to that login. */
const CLAIM_MS = 10 * MINUTE

type MailDeps = Pick<Deps, 'env' | 'store' | 'mail' | 'log'>
export type UpdateDeps = MailDeps & Pick<Deps, 'outbound' | 'push'>

/** The logins that answer for a profile: the person themselves, or the owner and admins of a dependent's household. */
export async function loginsFor(deps: Pick<Deps, 'store'>, profileId: string): Promise<string[]> {
  if (await deps.store.getUser(profileId)) return [profileId]
  const m = await deps.store.membershipOf(profileId)
  if (!m || m.kind !== 'dependent') return []
  return (await deps.store.listMembers(m.householdId)).filter((x) => x.kind === 'adult' && x.status === 'active' && (x.role === 'owner' || x.role === 'admin')).map((x) => x.profileId)
}

// ───────────── the link that stops updates ─────────────

const stopKey = (secret: string) => createHmac('sha256', secret).update('sepia updates stop v1').digest()

/** Names the login and proves we made it. It never runs out, and all it can ever do is turn updates off. */
export function stopToken(secret: string, userId: string): string {
  return `v1.${Buffer.from(userId, 'utf8').toString('base64url')}.${createHmac('sha256', stopKey(secret)).update(userId).digest('base64url')}`
}

export function verifyStopToken(secret: string, token: string): string | null {
  const [version, id, sig, more] = token.trim().split('.')
  if (version !== 'v1' || !id || !sig || more !== undefined) return null
  const userId = Buffer.from(id, 'base64url').toString('utf8')
  if (!/^[\w-]{1,100}$/.test(userId)) return null
  const [want, got] = [createHmac('sha256', stopKey(secret)).update(userId).digest(), Buffer.from(sig, 'base64url')]
  return got.length === want.length && timingSafeEqual(got, want) ? userId : null
}

export const stopUrl = (deps: Pick<Deps, 'env'>, userId: string): string => `${deps.env.publicUrl}/api/updates/stop?token=${encodeURIComponent(stopToken(deps.env.betterAuthSecret, userId))}`

/** From the link or the mail program's own button. The progress email and nothing else; also when it was off already. */
export async function stopUpdates(deps: Pick<Deps, 'store'>, userId: string): Promise<void> {
  const customer = await deps.store.getCustomer(userId)
  if (!customer || customer.status === 'deleting' || (await deps.store.getNoticeState(userId)).emailOff) return
  await deps.store.setNoticeState(userId, { emailOff: true })
  await deps.store.addEvent(userId, { actor: 'user', kind: 'notifications_changed', ref: null, summary: 'You turned off email about your progress, from a link in an email.' })
}

// ───────────── one login, read from the database ─────────────

interface Work {
  profileId: string
  facts: Facts
  news: News
  told: ToldOfProfile[]
  /** A plan covers it and the person has not paused it: work is being done. */
  active: boolean
  dates: { day: string; count: number }[]
}
interface Managed extends Work {
  added: string
}
interface Card {
  id: string
  kind: Task['kind']
  createdAt: number
  own: boolean
}

export interface Situation {
  now: number
  /** The moment messages count up to. */
  to: number
  local: LocalTime
  tz: string
  loginId: string
  email: string | null
  /** An email with a question would reach them: an address that takes mail, and email not turned off. */
  mailable: boolean
  state: NoticeState
  customer: Customer
  /** Messages that were really sent or kept, newest first. */
  told: LedgerRow[]
  keys: ReadonlySet<string>
  own: Work & { removal: boolean; paused: boolean }
  others: Managed[]
  cards: Card[]
  held: boolean
  heldSince: number | null
  plan: { endsAt: number; renews: boolean } | null
  perDay: number
  nextSearchAt: number | null
  trouble: { limitDays: number; outages: number }
  /** The app was open at this time or later: what was there then needs no email. */
  seenAt: number | null
}

export async function situationOf(deps: UpdateDeps, login: UpdateLogin, now: number): Promise<Situation | null> {
  const { store, env } = deps
  const { userId } = login
  const customer = await store.getCustomer(userId)
  if (!customer || customer.status === 'deleting') return null
  const tz = zoneOf(login).name
  const to = now - SETTLED_MS
  const [user, state, ledger, keys, held, hold, access, plan, membership, seenAt] = await Promise.all([
    store.getUser(userId),
    store.getNoticeState(userId),
    store.updateLedger(userId),
    store.updateKeys(userId),
    deps.outbound.lettersWait(),
    store.getOpsState(OUTBOUND_PAUSED_KEY),
    removalAccess(deps, userId, now),
    env.mode === 'self' ? null : entitlementOf(deps, userId, now),
    env.mode === 'self' ? null : store.membershipOf(userId),
    env.mode === 'self' ? null : store.lastSessionAt(userId),
  ])
  const told = ledger.filter((r) => r.status === 'sent' || r.status === 'kept')
  // What the summaries before this ledger said is not said again.
  const floor = state.digestAt ?? 0

  const work = async (profileId: string, removal: boolean, paused: boolean): Promise<Work> => {
    const [record, listings] = await Promise.all([store.progressRecord(profileId), store.listListings(profileId)])
    const facts = factsOf(record, listings, now)
    const mine = told.flatMap((r) => (r.told.profiles?.[profileId] ? [r.told.profiles[profileId]] : []))
    return { profileId, facts, told: mine, news: newsOf(facts, mine, floor, to), active: removal && !paused, dates: answerDates(facts, now, tz) }
  }
  const paused = customer.status === 'paused'
  const own = { ...(await work(userId, access.removal, paused)), removal: access.removal, paused }

  const others: Managed[] = []
  const cards: Card[] = []
  const cardsOf = async (profileId: string, mine: boolean) => {
    for (const t of await store.listTasks(profileId, 'open')) if (t.kind !== 'approve_first_letters') cards.push({ id: t.id, kind: t.kind, createdAt: t.createdAt, own: mine })
  }
  if (!paused) await cardsOf(userId, true)
  if (membership?.status === 'active' && (membership.role === 'owner' || membership.role === 'admin')) {
    const days = new Map<string, number>()
    for (const d of (await store.listMembers(membership.householdId)).filter((x) => x.kind === 'dependent' && x.status === 'active').sort((a, b) => a.createdAt - b.createdAt)) {
      const p = await store.getCustomer(d.profileId)
      const day = localTime(d.createdAt, tz).day
      const nth = (days.get(day) ?? 0) + 1
      days.set(day, nth)
      if (!p || p.status === 'paused' || p.status === 'deleting') continue
      await cardsOf(d.profileId, false)
      const w = await work(d.profileId, (await removalAccess(deps, d.profileId, now)).removal, false)
      others.push({ ...w, added: day }) // named below, once it is known whether two came on one day
    }
    const seen = new Map<string, number>()
    for (const o of others) {
      const day = o.added
      const nth = (seen.get(day) ?? 0) + 1
      seen.set(day, nth)
      const when = `added ${dayName(day, localTime(now, tz).day)}`
      o.added = (days.get(day) ?? 1) > 1 ? `the ${['first', 'second', 'third', 'fourth', 'fifth'][nth - 1] ?? `${nth}th`} ${when}` : when
    }
  }

  const config = readConfig(env.raw)
  const { limit, browser } = own.facts.record.trouble
  return {
    now,
    to,
    local: localTime(now, tz),
    tz,
    loginId: userId,
    email: user?.email ?? null,
    mailable: env.mode !== 'self' && !!user?.email && !state.emailOff && !state.trouble,
    state,
    customer,
    told,
    keys,
    own,
    others,
    cards,
    held,
    heldSince: held && typeof hold?.value.at === 'number' && hold.value.on === true ? hold.value.at : null,
    plan: plan && isEntitled(plan, now) && plan.expiresAt != null ? { endsAt: plan.expiresAt, renews: plan.willRenew && plan.status === 'active' } : null,
    seenAt,
    perDay: access.period === 'monthly' ? config.lettersPerDayMonthly : config.lettersPerDay,
    nextSearchAt: own.active ? await nextFullScanAt(deps, userId) : null,
    trouble: {
      limitDays: limit != null && limit > now - 26 * HOUR ? await store.countEvents(userId, 'spend_cap', now - 4 * DAY) : 0,
      outages: browser != null && browser > now - 30 * DAY ? (await store.browserOutages(userId)).outages : 0,
    },
  }
}

// ───────────── what is due ─────────────

export interface Due {
  message: UpdateMessage
  keys: string[]
  told: UpdateTold
}

const paceOf = (s: Situation): UpdatePace => s.state.pace ?? 'right'
const workday = (weekday: number) => weekday >= 1 && weekday <= 5
/** Everybody whose work belongs in a regular message. */
const working = (s: Situation) => [s.own, ...s.others].filter((w) => w.active && w.facts.firstAt != null)

/** Messages that counted everything up to a moment: the rhythm is measured from the last of these. */
const regular = (s: Situation) => s.told.filter((r) => Object.values(r.told.profiles ?? {}).some((p) => p.upTo != null))

type Regular = 'note' | 'week' | 'month' | 'ninety_days'

/**
 * Which regular message the day calls for, from the dates alone. `n` counts days from the first letter (0 that day).
 * Weekly messages keep the weekday of the first letters, or Monday when that was a weekend, and the monthly one is on
 * the first such weekday of the month. A slot missed by an outage is caught up within three days.
 * In the first week, letters alone are worth two mornings: the first one after they began, and the last one. An answer
 * or a result is worth any.
 */
export function rhythm(i: { pace: UpdatePace; first: string; today: string; last: string | null; news: boolean; bigNews: boolean; result: boolean; back: boolean; newRound: boolean; ninetyDone: boolean }): Regular | null {
  const n = daysBetween(i.first, i.today)
  if (n < 1 || i.last === i.today) return null
  const weekday = weekdayOf(i.today)
  const anchor = workday(weekdayOf(i.first)) ? weekdayOf(i.first) : 1
  const weekSlot = addDays(i.today, -((weekday - anchor + 7) % 7))
  const open = (slot: string) => (i.last === null || i.last < slot) && daysBetween(slot, i.today) <= 3
  const monthStart = `${i.today.slice(0, 7)}-01`
  const monthSlot = addDays(monthStart, (anchor - weekdayOf(monthStart) + 7) % 7)
  const monthDue = monthSlot <= i.today && open(monthSlot) && (i.last === null || daysBetween(i.last, i.today) >= 14)
  if (n >= 90 && n <= 100 && !i.ninetyDone) return 'ninety_days'
  switch (i.pace) {
    case 'weekly':
      return open(weekSlot) ? 'week' : null
    case 'daily':
    case 'everything':
      if (workday(weekday) && i.news) return 'note'
      return daysBetween(i.last ?? i.first, i.today) >= 28 && monthDue ? 'month' : null
    default:
      if (n <= 6) {
        const mornings = [1, 2, 3, 4, 5, 6].filter((d) => workday(weekdayOf(addDays(i.first, d))))
        return workday(weekday) && (i.bigNews || (i.news && (n === mornings[0] || n === mornings.at(-1)))) ? 'note' : null
      }
      if (n <= 13) return workday(weekday) && i.bigNews ? 'note' : null
      if (n < 90 || i.newRound) return open(weekSlot) ? 'week' : workday(weekday) && i.back ? 'note' : null
      return monthDue ? 'month' : workday(weekday) && (i.back || i.result) ? 'note' : null
  }
}

const noNews = (n: News): News => ({ ...n, gone: [], deleted: [], deletedAgain: 0, optedOut: [], noRecord: [], back: [], backAsked: 0, backAskedAt: null, answered: [], answeredCompanies: 0, kinds: {}, idRefused: 0, pushedBack: 0, forms: 0, letters: 0, firstContacts: 0, reminders: [], finalNotices: [], remindersAnswered: 0, noticesAnswered: 0, filed: [], oldest: null, newest: null })

/** The scene a message is written from. `fold`: with everything since the last regular one; without it, one thing only. */
function sceneOf(s: Situation, fold: boolean, over: Partial<words.Scene> = {}): words.Scene {
  return {
    now: s.now,
    today: s.local.day,
    tz: s.tz,
    facts: s.own.facts,
    news: fold && s.own.active ? s.own.news : noNews(s.own.news),
    dates: s.own.paused ? [] : s.own.dates,
    others: fold ? s.others.filter((o) => o.active && o.facts.firstAt != null).map((o) => ({ profileId: o.profileId, added: o.added, facts: o.facts, news: o.news, dates: o.dates })) : [],
    cards: s.cards.length ? cardCounts(s.cards) : null,
    held: s.held,
    removal: s.own.removal,
    nextSearchAt: s.nextSearchAt,
    before: regular(s).length > 0,
    resumed: fold ? (resumedLine(s)?.text ?? null) : null,
    milestones: new Set([...s.keys].flatMap((k) => (k.startsWith('milestone:') ? [Number(k.slice(10))] : []))),
    ...over,
  }
}
const toldFold = (s: Situation): UpdateTold => {
  const again = resumedLine(s)
  return { profiles: Object.fromEntries(working(s).map((w) => [w.profileId, toldAll(w.news, s.to)])), ...(again ? { ours: { [`${again.cause}:again`]: s.now } } : {}) }
}

/** Something we said was waiting on our side, and that has really started again. Said once. */
function resumedLine(s: Situation): { cause: words.OurCause; text: string } | null {
  for (const cause of ['hold', 'limit', 'browser'] as const) {
    const said = s.told.find((r) => r.told.ours?.[cause] != null)
    if (!said || s.told.some((r) => r.told.ours?.[`${cause}:again`] != null && r.at > said.at)) continue
    const { record } = s.own.facts
    const since = (xs: readonly { at: number }[]) => xs.some((x) => x.at > said.at)
    const runs = cause === 'hold' ? !s.held && since(record.letters) : cause === 'limit' ? s.trouble.limitDays === 0 && since(record.replies) : s.trouble.outages === 0 && since(record.forms)
    if (runs) return { cause, text: words.OURS_AGAIN[cause] }
  }
  return null
}

/** Cards that call for an email now: not seen in the app since they appeared, and not named at this stage before. */
export function cardsDue(s: Situation): { ids: Record<string, number>; stage: number } | null {
  if (s.state.emailOff || !s.cards.length) return null
  // A card is named by an email that reached them. A message only kept in the app names none, unless no email could.
  const told = s.told.filter((r) => r.status === 'sent' || !s.mailable)
  // The free audit: nothing was ever sent and nobody works on it. Its questions are asked once, at most monthly.
  const auditOnly = !s.own.removal && s.own.facts.firstAt == null
  if (auditOnly) {
    const last = Math.max(s.state.needsYouAt ?? 0, ...told.filter((r) => r.kind === 'needs_you' || r.kind === 'audit_ready').map((r) => r.at))
    if (last > s.now - FREE_NEEDS_YOU_EVERY_MS) return null
  }
  const named = (id: string, createdAt: number) => Math.max(createdAt <= (s.state.needsYouAt ?? 0) ? 0 : -1, ...told.map((r) => r.told.cards?.[id] ?? -1))
  const due = s.cards
    .filter((c) => c.createdAt <= s.now && (s.seenAt ?? 0) <= c.createdAt)
    .map((c) => ({ id: c.id, stage: REMIND_AFTER_DAYS.filter((d) => s.now - c.createdAt >= d * DAY).length, was: named(c.id, c.createdAt) }))
    .filter((c) => (auditOnly ? c.was < 0 : c.stage > c.was))
  if (!due.length) return null
  return { ids: Object.fromEntries(due.map((c) => [c.id, c.stage])), stage: due.every((c) => c.was >= 0) ? Math.max(...due.map((c) => c.stage)) : 0 }
}

function needsYouMessage(s: Situation, stage: number): UpdateMessage {
  const auditOnly = !s.own.removal && s.own.facts.firstAt == null
  const mine = s.cards.filter((c) => c.own).length
  return words.needsYou(sceneOf(s, false), stage, { running: s.own.active && !s.held && s.own.facts.firstAt != null, auditOnly, whose: !mine ? 'other' : mine < s.cards.length ? 'both' : 'own' })
}

const firstAudit = (s: Situation) => s.own.facts.record.scans.find((x) => x.status === 'done' && x.finishedAt != null)

/**
 * It happened hours ago and the app was open since: they have seen it, so "is ready" is no news. This is what somebody meets
 * for whom updates are switched on later. Within half a day it is said all the same: there the app was open because of it.
 */
const seenLater = (s: Situation, at: number): boolean => at < s.now - 12 * HOUR && (s.seenAt ?? 0) > at

/** What the person's own first steps call for, at once in waking hours: the search, the first letters, or that they wait. */
function beginning(s: Situation): Due | null {
  const { facts } = s.own
  if (s.own.paused) return null
  const scan = firstAudit(s)
  if (!scan) {
    const running = facts.record.scans.find((x) => x.status === 'queued' || x.status === 'running')
    if (running && !s.keys.has('welcome') && facts.record.scans.length === 1 && running.startedAt <= s.now - 15 * MINUTE && running.startedAt > s.now - DAY) return { message: words.welcome(running.sitesTotal), keys: ['welcome'], told: {} }
  } else if (!s.keys.has('audit-ready') && scan.finishedAt! > s.now - FRESH_MS && !seenLater(s, scan.finishedAt!)) {
    const seen = sitesSeen(facts, (r) => r.scanId === scan.id)
    const pages = facts.pages.filter((l) => l.status !== 'removed')
    const all = [...pages, ...facts.possible]
    const message = words.auditReady({ ...seen, pages: pages.length, possible: facts.possible.length, pictures: all.length > 0 && all.every((l) => l.screenshotKey != null), nothingSent: facts.firstAt == null && !facts.record.optOuts.length, again: s.nextSearchAt != null && s.nextSearchAt > s.now ? dayName(localTime(s.nextSearchAt, s.tz).day, s.local.day) : null })
    const asked = s.cards.filter((c) => c.own && c.kind === 'confirm_listing')
    // Its questions are part of it: they are not asked again the next morning.
    return { message: asked.length ? { ...message, asks: true } : message, keys: ['audit-ready'], told: { cards: Object.fromEntries(asked.map((c) => [c.id, 0])), before: { sites: seen.searched, pages: pages.length, possible: facts.possible.length } } }
  }
  if (facts.firstAt != null && facts.record.letters.length && !s.keys.has('day-one')) {
    // The batch is out when no letter has gone for five minutes.
    if (facts.firstAt > s.now - FRESH_MS && facts.record.letters.at(-1)!.at <= s.now - 5 * MINUTE && s.own.removal && !seenLater(s, facts.firstAt)) {
      const sent = new Set(facts.record.letters.filter((l) => l.letter === 'request').map((l) => l.ref))
      const accepted = new Set(facts.record.delivered.filter((d) => sent.has(d.ref)).map((d) => d.ref)).size
      const byLetter = facts.record.requests.filter((r) => STATES[r.state]?.standing === 'queued' && r.channel === 'email').length
      if (sent.size) return { message: words.dayOne(sceneOf(s, false), { sent: sent.size, accepted, perDay: s.perDay, byLetter: s.held ? 0 : byLetter, signedAt: s.customer.authorization?.signedAt ?? null }), keys: ['day-one'], told: { profiles: { [s.loginId]: toldAll(s.own.news, s.to) } } }
    }
  } else if (facts.firstAt == null && s.held && s.own.removal && facts.standing.toWrite && !s.keys.has('not-yet') && s.customer.firstLettersApprovedAt != null && s.customer.firstLettersApprovedAt <= s.now - 2 * HOUR) {
    return { message: words.notYet(facts.standing.toWrite), keys: ['not-yet'], told: {} }
  }
  return null
}

/** What we did about a reply, from the record: a letter to them after it, or what its kind led to. */
function whatWeDid(s: Situation, r: Facts['record']['replies'][number]): string {
  const wrote = s.own.facts.record.letters.find((l) => l.ref === r.ref && l.at >= r.receivedAt && l.letter !== 'reminder' && l.letter !== 'final_notice')
  if (wrote) return localTime(wrote.at, s.tz).day === localTime(r.receivedAt, s.tz).day ? 'answered the same day' : 'answered'
  if (r.kind === 'acknowledged') return 'filed it. They say they have the request'
  if (r.kind === 'no_record') return 'closed that one: they say they hold no record of you'
  const until = s.own.facts.record.requests.find((x) => x.ref === r.ref)?.dueAt
  if (r.kind === 'extension' && until) return `noted their new date, ${dayName(localTime(until, s.tz).day, s.local.day)}`
  return 'filed it'
}

const refOf = (token: string) => token.slice(0, token.lastIndexOf('@'))
const timeOf = (token: string) => Number(token.slice(token.lastIndexOf('@') + 1))

/** The first answer, the first deletion, the first and last page gone. At most one of these a day. */
function single(s: Situation, morning: Regular | null): Due | null {
  if (!s.own.active || (paceOf(s) !== 'right' && paceOf(s) !== 'everything' && paceOf(s) !== 'needs_me') || s.keys.has(`single:${s.local.day}`)) return null
  const { news, facts, told } = s.own
  const fresh = (token: string) => timeOf(token) > s.now - FRESH_MS
  const saidBefore = (key: 'deleted' | 'gone') => told.some((t) => t[key]?.length)
  const rest = morning !== null
  /** One thing told on its own. In the morning slot the day's regular message is folded into it. */
  const due = (key: string, item: ToldOfProfile, make: (scene: words.Scene) => UpdateMessage): Due => {
    const drop = (from: string[], gone: string[] | undefined) => from.filter((x) => !gone?.includes(x))
    const replies = drop(news.answered, item.answered)
    const kinds = { ...news.kinds }
    for (const r of news.answered) if (!replies.includes(r)) {
      const kind = facts.record.replies.find((x) => `${x.ref}@${x.at}` === r)?.kind
      if (kind && kinds[kind]) kinds[kind]!--
    }
    const left: News = { ...news, deleted: drop(news.deleted, item.deleted), gone: drop(news.gone, item.gone), answered: replies, answeredCompanies: new Set(replies.map(refOf)).size, kinds }
    const all = toldFold(s)
    return {
      message: make(sceneOf(s, rest, rest ? { news: left } : {})),
      keys: [key, `single:${s.local.day}`, ...(rest ? [`regular:${s.local.day}`] : [])],
      told: rest ? all : { profiles: { [s.loginId]: item } },
    }
  }

  const lastPage = facts.standing.pages > 1 && facts.standing.pagesUp === 0
  const gone = news.gone.filter(fresh)
  if (gone.length && ((lastPage && !s.keys.has('last-gone')) || (!s.keys.has('first-gone') && !saidBefore('gone')))) {
    const token = lastPage ? gone.at(-1)! : gone[0]!
    const page = facts.pages.find((l) => l.id === refOf(token))
    const message = (scene: words.Scene) => words.pageGone(scene, { checkedAt: timeOf(token), last: lastPage, picture: page?.screenshotKey != null, seenAt: page?.firstSeenAt, asked: facts.record.optOuts.some((o) => o.listingId === refOf(token) && o.at <= timeOf(token)) })
    // More than one went at once: that is a number, and the regular message says it.
    if (gone.length === 1) return due(lastPage ? 'last-gone' : 'first-gone', { gone: [token] }, message)
  }
  const written = news.deleted.filter((t) => fresh(t) && facts.inWriting.has(refOf(t)))
  if (written.length && !s.keys.has('first-deletion') && !s.state.firstDeletionAt && !saidBefore('deleted')) {
    const token = written[0]!
    // The reply that says so is this message's subject too: it is not counted as one more answer the next morning.
    const answered = news.answered.filter((a) => refOf(a) === refOf(token))
    const d = due('first-deletion', { deleted: [token], answered }, (scene) => words.firstDeletion(scene, refOf(token)))
    return { ...d, keys: [...d.keys, ...(s.keys.has('first-answer') ? [] : ['first-answer'])] }
  }
  const first = facts.record.replies.find((r) => r.kind !== 'auto_reply')
  if (first && first.kind !== 'deleted' && !s.keys.has('first-answer') && first.at > s.now - FRESH_MS && news.answered.includes(`${first.ref}@${first.at}`)) {
    return due('first-answer', { answered: [`${first.ref}@${first.at}`] }, (scene) => words.firstAnswer(scene, whatWeDid(s, first), first.ref))
  }
  return null
}

const weekForm = (s: Situation, news: News): words.WeekForm => {
  const had = (v: string) => s.told.some((r) => r.told.variant === v)
  if (news.finalNotices.length && !had('notices')) return 'notices'
  if (news.reminders.length && !had('dates')) return 'dates'
  return 'news'
}

/**
 * From when a weekly or monthly message counts: the whole week or month, also when a note went out in between, since its
 * words are "this week". From where the last one of its kind ended, when that was a week or a month ago, so that nothing is
 * counted twice or left out. Further back when nothing at all was written since.
 */
export function spanStart(s: Pick<Situation, 'to' | 'told'>, which: 'week' | 'month'): number {
  const upTo = (r: LedgerRow | undefined) => Math.max(0, ...Object.values(r?.told.profiles ?? {}).map((p) => p.upTo ?? 0))
  const [whole, slack] = which === 'week' ? [s.to - 7 * DAY, 12 * HOUR] : [s.to - 30 * DAY, 8 * DAY]
  const same = upTo(s.told.find((r) => r.kind === which && upTo(r)))
  if (same && Math.abs(same - whole) <= slack) return same
  const last = Math.max(0, ...s.told.map(upTo))
  return last ? Math.min(whole, last) : whole
}

/** The scene of a weekly or monthly message: "this week" is seven days, whatever a note said in between. What is new since then is in it. */
function wholeScene(s: Situation, which: 'week' | 'month'): { scene: words.Scene; from: number } {
  const from = spanStart(s, which)
  // Results from before the week that were told on their own then are not of this week. `digestAt`: nor is what the summaries before this ledger said.
  const before = (tokens: readonly string[] | undefined) => (tokens ?? []).filter((t) => timeOf(t) <= s.to - (which === 'week' ? 7 : 30) * DAY)
  const whole = (w: Work): News => {
    const told = w.told.map((t) => ({ deleted: before(t.deleted), gone: before(t.gone), back: before(t.back), optedOut: before(t.optedOut), noRecord: before(t.noRecord), answered: before(t.answered) }))
    return newsOf(w.facts, [{ upTo: from }, ...told], Math.max(from, s.state.digestAt ?? 0), s.to)
  }
  const scene = sceneOf(s, true)
  if (s.own.active) scene.news = whole(s.own)
  scene.others = scene.others.map((o) => ({ ...o, news: whole(s.others.find((x) => x.profileId === o.profileId)!) }))
  return { scene, from }
}

/** The day's regular message, with the open cards at its head when they are due. */
function regularMessage(s: Situation, which: Regular, cards: ReturnType<typeof cardsDue>, key = `regular:${s.local.day}`): Due | null {
  const first = Math.min(...working(s).map((w) => w.facts.firstAt!))
  const { scene, from } = which === 'week' || which === 'month' ? wholeScene(s, which) : { scene: sceneOf(s, true), from: 0 }
  const since = Math.max(first, from)
  const form = weekForm(s, scene.news)
  let message = which === 'note' ? words.note(scene) : which === 'week' ? words.week(scene, form) : which === 'month' ? words.month(scene, since, first) : words.ninetyDays(scene, paceOf(s) === 'right')
  if (!message) return null
  const told: UpdateTold = { ...toldFold(s), ...(which === 'week' && form !== 'news' ? { variant: form } : {}) }
  // "50 down" is said once, whatever the numbers do afterwards.
  const reached = words.milestoneOf(scene, message)
  if (cards) {
    // Something only they can answer leads the morning, in place of a second email.
    const ask = needsYouMessage(s, cards.stage)
    if (message.kind !== 'ninety_days') message = { ...message, subject: ask.subject, headline: ask.headline, intro: ask.intro, sections: [...ask.sections, ...message.sections.filter((x) => x.title !== ask.sections[0]?.title)], paragraphs: [...ask.paragraphs, ...message.paragraphs], button: ask.button }
    message = { ...message, asks: true }
    told.cards = cards.ids
  }
  return { message, keys: [key, ...(which === 'ninety_days' ? ['ninety-days'] : []), ...(reached && !cards ? [`milestone:${reached}`] : [])], told }
}

/** Has the plan a year behind it, and when does its report go? Four weeks before it ends or renews, two days after the plan email. */
const yearAt = (s: Situation): number | null => (s.plan && s.own.facts.firstAt != null && s.plan.endsAt - s.own.facts.firstAt >= 330 * DAY ? s.plan.endsAt - 28 * DAY : null)

/** The one message this login should get now, or null. Pure: the same situation gives the same answer. */
export function dueNow(s: Situation): Due | null {
  if (s.local.hour < WAKING.from || s.local.hour >= WAKING.to) return null
  const start = beginning(s)
  if (start) return start

  const morning = s.local.hour < MORNING.to
  const cards = morning ? cardsDue(s) : null
  // Somebody who wants only what needs them gets that by itself: the day's other message is only kept, and must not
  // take the question with it.
  if (cards && paceOf(s) === 'needs_me' && s.mailable) return { message: needsYouMessage(s, cards.stage), keys: [`needs:${s.local.day}`], told: { cards: cards.ids } }
  const active = working(s)
  const done = regular(s)
  const last = done[0]
  let which: Regular | null = null
  if (active.length) {
    const news = active.map((w) => w.news)
    const pace = paceOf(s)
    // The reader's own rhythm. Somebody they manage sets it only when they have no work of their own.
    const mine = s.own.active && s.own.facts.firstAt != null
    const first = localTime(mine ? s.own.facts.firstAt! : Math.min(...active.map((w) => w.facts.firstAt!)), s.tz).day
    const today = s.local.day
    const early = last && s.now - last.at < 12 * HOUR
    if (morning && !early)
      which = rhythm({
        pace,
        first,
        today,
        last: last?.day ?? null,
        news: news.some(isNews),
        bigNews: news.some(isBigNews),
        result: news.some((n) => n.deleted.length + n.gone.length > 0),
        back: news.some((n) => n.back.length > 0),
        newRound: active.some((w) => w.facts.record.letters.some((l) => l.letter === 'rerequest' && l.at > s.now - 45 * DAY)),
        ninetyDone: !mine || s.keys.has('ninety-days'),
      })
    const report = yearAt(s)
    if (which === 'month' && report != null && Math.abs(report - s.now) < 14 * DAY && !s.keys.has(`year:${s.plan!.endsAt}`)) which = null
    const alone = single(s, which)
    if (alone) return alone
    if (morning && report != null && s.now >= report && s.now < s.plan!.endsAt && !s.keys.has(`year:${s.plan!.endsAt}`) && last?.day !== today) {
      return { message: words.year(sceneOf(s, true), s.plan!, Math.max(s.own.facts.firstAt!, s.plan!.endsAt - 365 * DAY)), keys: [`year:${s.plan!.endsAt}`, `regular:${today}`], told: toldFold(s) }
    }
    if (which) {
      const d = regularMessage(s, which, cards)
      if (d) return d
    }
    if (pace === 'everything' && daysBetween(first, today) >= 1) {
      const count = done.filter((r) => r.day === today).length
      const oldest = Math.min(...news.map((n) => n.oldest ?? Infinity))
      // Things within the same hour come together.
      if (count < 3 && news.some(isNews) && oldest <= s.now - HOUR && (!last || s.now - last.at >= HOUR)) {
        const d = regularMessage(s, 'note', null, count ? `regular:${today}:${count + 1}` : `regular:${today}`)
        if (d) return d
      }
    }
  }
  if (!morning) return null

  if (cards) return { message: needsYouMessage(s, cards.stage), keys: [`regular:${s.local.day}`], told: { cards: cards.ids } }
  if (s.own.paused) return null

  const slow = oursDue(s)
  if (slow) return slow
  // Letters sent before the plan ended are still answered. A result among them is told, at most once a week.
  if (!s.own.removal && s.own.facts.firstAt != null && s.own.news.deleted.length + s.own.news.gone.length > 0 && !s.told.some((r) => r.kind === 'late_answer' && r.at > s.now - 7 * DAY)) {
    const { deleted, gone } = s.own.news
    return { message: words.lateAnswer(sceneOf(s, false, { news: s.own.news })), keys: [`regular:${s.local.day}`], told: { profiles: { [s.loginId]: { deleted, gone } } } }
  }
  const step = onboardingStep(s.customer, 'cloud')
  if (step !== 'done' && step !== 'emails' && !s.keys.has('half-way') && s.customer.status === 'onboarding' && s.customer.authorizationRevokedAt == null && s.customer.stoppedByPersonAt == null && workday(s.local.weekday) && s.customer.createdAt > s.now - 14 * DAY && localTime(s.customer.createdAt, s.tz).day < s.local.day && (s.own.removal || step === 'profile')) {
    return { message: words.halfWay(step), keys: ['half-way'], told: {} }
  }
  return null
}

/** Something on our side has stood still for three days. Once for each time it happens. */
function oursDue(s: Situation): Due | null {
  if (!s.own.active || s.own.facts.firstAt == null) return null
  const st = s.own.facts.standing
  const say = (cause: words.OurCause, since: number, waiting: number, key: string): Due | null => (s.keys.has(key) ? null : { message: words.ours(sceneOf(s, false), cause, waiting, since), keys: [key], told: { ours: { [cause]: since } } })
  if (s.held && s.heldSince != null && s.heldSince <= s.now - 3 * DAY && st.toWrite) return say('hold', s.heldSince, st.toWrite, `ours:hold:${s.heldSince}`)
  const { limit, browser } = s.own.facts.record.trouble
  if (s.trouble.limitDays >= 3 && limit != null) return say('limit', limit, 0, `ours:limit:${s.local.day.slice(0, 7)}`)
  const forms = s.own.facts.record.requests.filter((r) => r.state === 'form_needed' || (r.state === 'draft' && r.channel === 'form')).length
  if (s.trouble.outages >= 8 && browser != null && browser <= s.now - 3 * DAY && forms) return say('browser', browser, forms, `ours:browser:${browser}`)
  return null
}

// ───────────── sending ─────────────

/** `unknown`: it may have gone out, so it is not sent again. `refused`: the provider takes nothing from us now, for anybody. */
export type Outcome = 'sent' | 'kept' | 'failed' | 'refused' | 'unknown' | 'taken'

const monthOf = (now: number) => new Date(now).toISOString().slice(0, 7)
async function countNotice(deps: Pick<Deps, 'store'>, loginId: string, kind: 'sentCount' | 'securityCount', now: number): Promise<void> {
  const state = await deps.store.getNoticeState(loginId)
  const month = monthOf(now)
  const same = state.sentMonth === month
  const count = { sentCount: same ? (state.sentCount ?? 0) : 0, securityCount: same ? (state.securityCount ?? 0) : 0 }
  await deps.store.setNoticeState(loginId, { sentMonth: month, ...count, [kind]: count[kind] + 1 })
}

/** By email, or for the app only: their choice, no email in self mode, and an address that takes none. */
function byEmail(deps: Pick<Deps, 'env'>, s: Situation, kind: UpdateMessage['kind']): boolean {
  if (deps.env.mode === 'self' || !s.email || s.state.emailOff || s.state.trouble) return false
  return kind === 'needs_you' || paceOf(s) !== 'needs_me'
}

/** Did the last tries fail? Then wait: ten minutes, twenty, up to four hours. */
function waitAfterFailures(ledger: readonly LedgerRow[], now: number): boolean {
  const failed = ledger.filter((r) => r.status === 'failed' && r.at > now - DAY)
  return failed.length > 0 && now - failed[0]!.at < Math.min(10 * MINUTE * 2 ** (failed.length - 1), 4 * HOUR)
}

/** The email of one update, as it would leave. Also what the preview command prints. */
export async function emailOf(deps: Pick<Deps, 'env'> & Partial<Pick<Deps, 'log'>>, s: Pick<Situation, 'loginId' | 'state'>, message: UpdateMessage) {
  const stop = stopUrl(deps, s.loginId)
  if (s.state.discreet) {
    const kind = message.asks ? 'needs' : 'update'
    return { from: senderOf(deps, DISCREET.sender), subject: DISCREET[kind].subject, text: discreetText(kind), unsubscribeUrl: stop, stream: 'updates' as const }
  }
  const drawings = await drawingsFor(message, (err) => deps.log?.warn('the drawing in an update could not be made; it goes without', { err }))
  return { from: senderOf(deps), ...renderUpdate(message, { appUrl: deps.env.appUrl, stopUrl: stop, drawings, pace: s.state.pace ?? 'right' }), unsubscribeUrl: stop, stream: 'updates' as const }
}

const RESULTS: ReadonlySet<UpdateMessage['kind']> = new Set(['audit_ready', 'first_deletion', 'first_gone', 'last_gone'])

/** `emailed: false`: past the month's number. It is kept in the app, like everything not emailed. */
export async function deliver(deps: UpdateDeps, s: Situation, due: Due, emailed = true): Promise<Outcome> {
  const { store, log } = deps
  const email = emailed && byEmail(deps, s, due.message.kind)
  const id = await store.claimUpdate({ userId: s.loginId, kind: due.message.kind, keys: due.keys, day: s.local.day, told: due.told, message: due.message, discreet: email && !!s.state.discreet, at: s.now })
  if (!id) return 'taken'
  const alert = async () => {
    if (RESULTS.has(due.message.kind)) await pushResult(deps, s).catch((err) => log.warn('result alert failed', { err }))
  }
  if (!email) {
    await store.finishUpdate(id, 'kept')
    await alert()
    return 'kept'
  }
  let leaving = false
  try {
    const mail = await emailOf(deps, s, due.message)
    // Read once more, right before it leaves: they may have paused, switched this off or begun to delete the account.
    const [customer, state] = await Promise.all([store.getCustomer(s.loginId), store.getNoticeState(s.loginId)])
    if (!customer || customer.status === 'deleting' || (customer.status === 'paused') !== s.own.paused || state.emailOff || state.pace !== s.state.pace || !!state.discreet !== !!s.state.discreet) {
      await store.finishUpdate(id, 'failed')
      return 'taken'
    }
    leaving = true
    await deps.mail.send({ to: s.email!, ...mail })
  } catch (err) {
    if ((err as { deadRecipient?: boolean }).deadRecipient) {
      // Nothing we send there arrives. The app says so, and the messages go on being kept there.
      await store.setNoticeState(s.loginId, { trouble: { at: s.now, why: 'bounced' } })
      await store.finishUpdate(id, 'kept')
      return 'kept'
    }
    const why = (err as { code?: string }).code ?? (err as Error).name
    if (leaving && mayHaveLeft(err)) {
      // It stays claimed, so it is never sent again. Nothing it held counts as told: the next message says it.
      log.warn('update may have gone out; it is not sent again', { kind: due.message.kind, why })
      return 'unknown'
    }
    log.warn('update not sent; it is tried again', { kind: due.message.kind, why })
    await store.finishUpdate(id, 'failed')
    return refusalOf(err) ? 'refused' : 'failed'
  }
  await store.finishUpdate(id, 'sent')
  await countNotice(deps, s.loginId, 'sentCount', s.now)
  await alert()
  return 'sent'
}

export interface UpdatesReport {
  sent: number
  kept: number
  failed: number
  /** May have gone out: not sent again. */
  unknown: number
  /** Not written now because the mail plan is nearly used up. They go out when there is room. */
  waiting: number
  alerts: number
}

/**
 * The pass over every login, every ten minutes (jobs.ts `updates-tick`): one message each at most. Any number of these
 * can run at once. Updates stop well before the mail plan is used up, so that a sign-in link always has room.
 */
export async function sendUpdates(deps: UpdateDeps, at = Date.now(), only?: string): Promise<UpdatesReport> {
  const report: UpdatesReport = { sent: 0, kept: 0, failed: 0, unknown: 0, waiting: 0, alerts: 0 }
  const began = Date.now()
  let refused = false
  /** Asked before every email: a morning can bring more of them than the plan has left, and the last tenth is for signing in. */
  const room = async () => !refused && (await mailRoom(deps)).updates && !(await mailRefused(deps.store))
  for (const login of await deps.store.updateLogins()) {
    if (isReviewProfile(login.userId) || (only && login.userId !== only)) continue
    try {
      // The time of this login's turn: with many of them a run takes a while, and nothing goes out after nine.
      const now = at + (Date.now() - began)
      const { hour } = localTime(now, zoneOf(login).name)
      if (hour < WAKING.from || hour >= WAKING.to) continue
      const s = await situationOf(deps, login, now)
      if (!s) continue
      report.alerts += await pushNeedsYou(deps, s)
      await noticePlanDate(deps, s)
      const ledger = await deps.store.updateLedger(login.userId)
      if (ledger.some((r) => r.status === 'claimed' && r.at > now - CLAIM_MS) || waitAfterFailures(ledger, now)) continue
      const due = updatesOnFor(deps.env, s.email) ? dueNow(s) : questionsOnly(s)
      if (!due) continue
      let emailed = true
      if (byEmail(deps, s, due.message.kind)) {
        if (!(await room())) {
          report.waiting++
          continue
        }
        if (!due.message.asks && !ALWAYS_EMAILED.has(due.message.kind) && s.state.sentMonth === monthOf(now) && (s.state.sentCount ?? 0) >= UPDATES_PER_MONTH[paceOf(s)]) {
          emailed = false
          if (await deps.store.claimKeys(login.userId, [`cap:${monthOf(now)}`])) deps.log.warn('a login had its monthly number of updates; the rest of the month is kept in the app', { kind: due.message.kind })
        }
      }
      const out = await deliver(deps, s, due, emailed)
      if (out === 'refused') {
        // Nothing goes out for anybody now. The rest of this run writes nothing by email.
        refused = true
        report.failed++
      } else if (out !== 'taken') report[out]++
    } catch (err) {
      deps.log.warn('update failed', { err })
    }
  }
  if (report.waiting) deps.log.warn('updates wait: the mail plan is nearly used up or the provider refuses, and sign-in links go first', { waiting: report.waiting })
  return report
}

/** While updates are switched off, only what needs the person is written: the site and the app promise that much. */
export function questionsOnly(s: Situation): Due | null {
  if (s.local.hour < MORNING.from || s.local.hour >= MORNING.to) return null
  const cards = cardsDue(s)
  return cards && { message: needsYouMessage(s, cards.stage), keys: [`regular:${s.local.day}`], told: { cards: cards.ids } }
}

// ───────────── alerts on the phone ─────────────

const alertHours = (s: Situation) => s.local.hour >= ALERTS.from && s.local.hour < ALERTS.to

/** Cards nobody has seen, once ten minutes old, as one alert. At most one a day. */
export async function pushNeedsYou(deps: UpdateDeps, s: Situation): Promise<number> {
  if (!alertHours(s) || s.state.pushNeedsYou === false || (s.state.discreet && s.state.pushNeedsYou !== true)) return 0
  const cards = s.cards.filter((c) => c.createdAt <= s.now - ALERT_AFTER_MS && c.createdAt > s.now - FRESH_MS && (s.seenAt ?? 0) < c.createdAt && !s.keys.has(`push:card:${c.id}`))
  if (!cards.length || !(await deps.store.listPushTokens(s.loginId)).length) return 0
  if (!(await deps.store.claimKeys(s.loginId, [`push:needs:${s.local.day}`, ...cards.map((c) => `push:card:${c.id}`)]))) return 0
  const body = s.state.discreet ? PUSH_TEXT.discreet : cards.some((c) => c.own) ? PUSH_TEXT.own : PUSH_TEXT.other
  // One card opens itself. Several open the page that lists them.
  return (await deps.push.notify(s.loginId, { body, channel: PUSH_CHANNEL, ...(cards.length === 1 ? { taskId: cards[0]!.id } : {}) })).sent
}

/** A result, for people who asked for these. The words say that there is one, never which. */
async function pushResult(deps: UpdateDeps, s: Situation): Promise<void> {
  if (!alertHours(s) || !s.state.pushResults) return
  if (!(await deps.store.listPushTokens(s.loginId)).length || !(await deps.store.claimKeys(s.loginId, [`push:result:${s.local.day}`]))) return
  await deps.push.notify(s.loginId, { body: s.state.discreet ? PUSH_TEXT.discreet : PUSH_TEXT.result, channel: PUSH_RESULTS_CHANNEL })
}

// ───────────── account email: always sent ─────────────

/**
 * The end of a plan, or the day it renews and is charged again: once for each such day, whatever else is true of the
 * person. Thirty days before a renewal, fourteen before an end. It depends on no report, no pace, no finished setup, no
 * switch, and is sent while the work is paused too: nobody may learn of a charge from their card statement.
 */
async function noticePlanDate(deps: UpdateDeps, s: Situation): Promise<boolean> {
  if (deps.env.mode === 'self' || !s.plan || !s.email || s.local.hour >= MORNING.to) return false
  const { endsAt, renews } = s.plan
  if (s.now >= endsAt || s.now < endsAt - (renews ? 30 : 14) * DAY) return false
  const key = `plan:${renews ? 'renews' : 'ends'}:${endsAt}`
  // At most one try a day where nobody can know whether the last one went out.
  const today = `${key}:${s.local.day}`
  if (s.keys.has(key) || s.keys.has(today) || !(await deps.store.claimKeys(s.loginId, [key, today]))) return false
  const day = dayName(localTime(endsAt, s.tz).day, s.local.day)
  const waiting = s.own.facts.standing.waiting
  const url = `${deps.env.appUrl}/plan`
  const mail = renews ? renewsMail({ day, url }) : endsMail({ day, waiting, url })
  try {
    await deps.mail.send({ to: s.email, ...accountMail(deps, mail, !!s.state.discreet) })
    return true
  } catch (err) {
    // Said twice is better than never, for a charge: a try that may have failed is repeated tomorrow.
    await deps.store.releaseKeys(s.loginId, mayHaveLeft(err) ? [key] : [key, today])
    deps.log.warn('plan notice not sent; it is tried again', { err })
    return false
  }
}

async function sendSecurity(deps: MailDeps, loginId: string, now: number, make: (tz: string | null) => AccountMail): Promise<boolean> {
  if (deps.env.mode === 'self' || isReviewProfile(loginId)) return false
  const user = await deps.store.getUser(loginId)
  if (!user?.email) return false
  const [state, customer] = await Promise.all([deps.store.getNoticeState(loginId), deps.store.getCustomer(loginId)])
  const count = state.sentMonth === monthOf(now) ? (state.securityCount ?? 0) : 0
  if (count >= NOTICES_PER_MONTH) {
    // Said once a month per login, not for every email of a loop.
    if (count === NOTICES_PER_MONTH) {
      deps.log.error('a login reached its monthly number of security emails', { userId: loginId })
      await countNotice(deps, loginId, 'securityCount', now)
    }
    return false
  }
  try {
    await deps.mail.send({ to: user.email, ...accountMail(deps, make(customer?.timeZone ?? null), !!state.discreet) })
    await countNotice(deps, loginId, 'securityCount', now)
    return true
  } catch (err) {
    // A notice that cannot be sent never fails the action that caused it.
    deps.log.warn('security notice not sent', { err })
    return false
  }
}

/**
 * A session was created. Mails the account unless this is plainly the person's own device signing in again: a live
 * session with the same browser string from the same network address. The browser string alone proves nothing
 * (millions of people share each one), so the same browser from another address is mailed, and so is every sign-in
 * whose address is not known.
 */
export async function noticeSignIn(deps: MailDeps, s: { id: string; userId: string; userAgent?: string | null | undefined; ipAddress?: string | null | undefined }, now = Date.now()): Promise<boolean> {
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
  return sendSecurity(deps, s.userId, now, (tz) => newSignInMail({ device, when: clockTime(now, tz), appUrl: deps.env.appUrl }))
}

export async function noticeExport(deps: MailDeps, loginId: string, dependent: boolean, now = Date.now()): Promise<boolean> {
  return sendSecurity(deps, loginId, now, (tz) => downloadedMail({ dependent, when: clockTime(now, tz), appUrl: deps.env.appUrl }))
}

export async function noticeAccountChange(deps: MailDeps, profileId: string, what: AccountChange, now = Date.now()): Promise<void> {
  for (const loginId of await loginsFor(deps, profileId)) await sendSecurity(deps, loginId, now, (tz) => changedMail({ what, own: loginId === profileId, when: clockTime(now, tz), appUrl: deps.env.appUrl }))
}

/**
 * A bounce or complaint about our own email to a customer. The address stops getting updates and the app says why;
 * account email is still tried. A complaint also counts as "stop these updates".
 */
export async function noticeMailEvent(deps: Pick<Deps, 'env' | 'store' | 'log'>, event: { type: string; permanent: boolean; from?: string | null; recipient: string; at: number }): Promise<boolean> {
  // Only what went out from our own address: a bounce of a letter is about the broker, whoever shares its address.
  if (event.from?.toLowerCase() !== `no-reply@${deps.env.notifyDomain.toLowerCase()}`) return false
  if (event.type !== 'complaint' && !(event.type === 'bounce' && event.permanent)) return false
  const userId = await deps.store.loginByEmail(event.recipient)
  if (!userId) return false
  const why = event.type === 'complaint' ? ('complaint' as const) : ('bounced' as const)
  await deps.store.setNoticeState(userId, { trouble: { at: event.at, why }, ...(why === 'complaint' ? { emailOff: true } : {}) })
  deps.log.info('updates stopped for an address that does not take them', { userId, why })
  return true
}

// ───────────── the dry run (updates-cli.ts) ─────────────

export interface Preview {
  situation: Situation
  /** What would go out at that moment. */
  due: Due | null
  /** By email, or kept in the app only. */
  emailed: boolean
  switchedOn: boolean
  room: boolean
  waitingAfterFailure: boolean
  /** Every message this account's own numbers can fill now, due or not. */
  possible: { name: string; message: UpdateMessage }[]
}

/** What the job would do for one login at a moment. It reads, and writes nothing. */
export async function preview(deps: UpdateDeps, loginId: string, now = Date.now()): Promise<Preview | null> {
  const login = (await deps.store.updateLogins()).find((l) => l.userId === loginId)
  const s = login && (await situationOf(deps, login, now))
  if (!s) return null
  const on = updatesOnFor(deps.env, s.email)
  const due = isReviewProfile(loginId) ? null : on ? dueNow(s) : questionsOnly(s)
  const scene = sceneOf(s, true)
  const { facts } = s.own
  const scan = firstAudit(s)
  const answer = facts.record.replies.find((r) => r.kind !== 'auto_reply')
  const page = facts.pages.find((l) => l.status === 'removed')
  const first = facts.firstAt
  const seen = scan && sitesSeen(facts, (r) => r.scanId === scan.id)
  const pages = facts.pages.filter((l) => l.status !== 'removed').length
  const sent = new Set(facts.record.letters.filter((l) => l.letter === 'request').map((l) => l.ref)).size
  const week = first != null ? wholeScene(s, 'week').scene : null
  const month = first != null ? wholeScene(s, 'month') : null
  const all: [string, UpdateMessage | null | undefined][] = [
    ['audit-ready', seen && words.auditReady({ ...seen, pages, possible: facts.possible.length, pictures: false, nothingSent: first == null })],
    ['day-one', sent ? words.dayOne(scene, { sent, accepted: new Set(facts.record.delivered.map((d) => d.ref)).size, perDay: s.perDay, byLetter: facts.record.requests.filter((r) => r.state === 'draft' && r.channel === 'email').length, signedAt: s.customer.authorization?.signedAt ?? null }) : null],
    ['note', first != null ? words.note(scene) : null],
    ['first-answer', answer && words.firstAnswer(scene, whatWeDid(s, answer), answer.ref)],
    ['first-deletion', facts.inWriting.size ? words.firstDeletion(scene, [...facts.inWriting][0]) : null],
    ['page-gone', page && words.pageGone(scene, { checkedAt: page.removedAt!, last: facts.standing.pagesUp === 0, picture: page.screenshotKey != null, seenAt: page.firstSeenAt, asked: facts.record.optOuts.some((o) => o.listingId === page.id && o.at <= page.removedAt!) })],
    ['needs-you', s.cards.length ? needsYouMessage(s, 0) : null],
    ['week', week && words.week(week, weekForm(s, week.news))],
    ['month', month && words.month(month.scene, Math.max(first!, month.from), first!)],
    ['ninety-days', first != null ? words.ninetyDays(scene) : null],
    ['year', first != null && s.plan ? words.year(scene, s.plan, first) : null],
  ]
  const room = await mailRoom(deps)
  return {
    situation: s,
    due,
    emailed: !!due && byEmail(deps, s, due.message.kind),
    switchedOn: on,
    room: room.updates,
    waitingAfterFailure: waitAfterFailures(await deps.store.updateLedger(loginId), now),
    possible: all.flatMap(([name, message]) => (message ? [{ name, message }] : [])),
  }
}

/** The same in words, for the operator: numbers and choices, nothing about who the person is. */
export function explain(p: Preview): string[] {
  const s = p.situation
  const st = s.own.facts.standing
  const last = s.told[0]
  const out = [
    `There it is ${s.local.day}, ${s.local.hour}:00 or later (${s.tz}${s.customer.timeZone ? '' : ', worked out from where they live'}).`,
    `They chose: ${s.state.emailOff ? 'no updates' : paceOf(s)}${s.state.discreet ? ', discreet' : ''}.${s.state.trouble ? ` Their address does not take our mail (${s.state.trouble.why}).` : ''}`,
    `Work: ${s.own.paused ? 'paused' : s.own.removal ? 'covered by a plan' : 'no plan'}. ${st.written} of ${st.list} written to, ${st.answered} answered, ${st.deleted} say deleted, ${st.pagesGone} of ${st.pages} pages gone.${s.others.length ? ` They manage ${s.others.length} more.` : ''}`,
    `Last message: ${last ? `${last.kind} for ${last.day} (${last.status})` : 'none yet'}. First letter: ${s.own.facts.firstAt ? localTime(s.own.facts.firstAt, s.tz).day : 'not yet'}.`,
  ]
  if (!p.switchedOn) out.push('Updates are switched off for them (CUSTOMER_UPDATES): only what needs them is written.')
  if (!p.room) out.push('The mail plan is nearly used up: nothing would be emailed now.')
  if (p.waitingAfterFailure) out.push('The last try failed, so the next one waits.')
  out.push(p.due ? `Due now: ${p.due.message.kind}${p.emailed ? '' : ', kept in the app and not emailed'}. It uses up: ${p.due.keys.join(', ')}.` : s.local.hour < WAKING.from || s.local.hour >= WAKING.to ? 'Nothing now: updates go out between 8:00 and 21:00 where they live.' : 'Nothing is due now.')
  return out
}
