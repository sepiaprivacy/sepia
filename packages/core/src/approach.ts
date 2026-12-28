// How we go about one company, and whether a change of that made it better (docs/playbook.md "The strategist"). A model may
// propose an approach. What an approach can say at all, when it may be used, for whom, and whether it stays is decided here,
// by plain rules.
//
// What it cannot touch: the first letter (the person approved its words), what a letter claims, the time the law gives a
// company, who is written to, and how often.

import type { SayLine } from './letters.ts'
import { LAWS } from './laws.ts'
import { DAY, NOTICE_GRACE_DAYS, REMINDER_GRACE_DAYS } from './machine.ts'
import { median, type PlaybookKind, type PlaybookResult } from './playbook.ts'
import type { Channel } from './types.ts'

export interface ApproachPlan {
  /** Which way the first request takes. Null: as code chooses (`usualChannel`). */
  first: Channel | null
  /** One more sentence in the reminder and the final notice, from the fixed list in letters.ts. */
  sayWhenStalled: SayLine | null
  /** Days the first reminder waits beyond the time the company has anyway. */
  waitDays: number
}
export const USUAL_PLAN: ApproachPlan = { first: null, sayWhenStalled: null, waitDays: 0 }
export const MAX_WAIT_DAYS = 30

export type ApproachStatus =
  | 'trial' // used for a small share of new requests, beside what we did before
  | 'in_use' // did better: used for nearly all, and watched
  | 'returned' // did worse or no better: we went back by ourselves
  | 'replaced' // a better one took its place
  | 'declined' // by the owner
export type ApproachEnd = 'worse' | 'no_better' | 'too_long' | 'not_possible' | 'replaced' | 'declined'

/** What is known about the ways to one company, from trusted facts and from how requests ended. */
export interface Route {
  /** Where letters go. Null: no trusted address that takes mail. */
  email: string | null
  /** The register's address is known to be dead. */
  emailDead: boolean
  /** Its form, as far as an address that still works is known. */
  formUrl: string | null
  /** The company says, or its answers show, that a request by email gets nowhere (or somewhere). Null: nothing shows either. */
  emailWorks: boolean | null
  formWorks: boolean | null
  /** Requests by email ended badly far more often than well. It opens the way for a trial of the form, and changes nothing by itself. */
  emailPoor: boolean
  /** The same for its form. It opens the way for a trial of the letter, also where letters were turned away once. */
  formPoor: boolean
}

interface RouteFact {
  kind: PlaybookKind
  value: Record<string, unknown>
}

/** Fewer ended requests than this say nothing about a way. */
export const POOR_AFTER = 5
export const POOR_BELOW = 0.3

/** From trusted facts, best first within a kind (`PlaybookStore.read`). */
export function routeOf(facts: readonly RouteFact[], byEmail: readonly PlaybookResult[] = [], byForm: readonly PlaybookResult[] = []): Route {
  const values = (kind: PlaybookKind) => facts.filter((f) => f.kind === kind).map((f) => f.value)
  const dead = new Set(values('dead_address').map((v) => String(v.address)))
  const mailboxes = values('contact_email').map((v) => String(v.email))
  const works = (channel: Channel) => {
    const v = values('channel').find((x) => x.channel === channel)
    return v ? v.works === true : null
  }
  const poor = (results: readonly PlaybookResult[]) => {
    const arm = armOf(results.map((result) => ({ result, days: null })))
    return arm.n >= POOR_AFTER && arm.points / arm.n < POOR_BELOW
  }
  return {
    email: mailboxes.find((m) => !dead.has(m)) ?? null,
    emailDead: mailboxes.length > 0 && mailboxes.every((m) => dead.has(m)),
    formUrl: values('form_address').map((v) => String(v.url)).find((u) => !dead.has(u)) ?? null,
    emailWorks: works('email'),
    formWorks: works('form'),
    emailPoor: poor(byEmail),
    formPoor: poor(byForm),
  }
}

/**
 * The way a first request takes when nothing better is on trial: by letter wherever an address takes mail and nothing shows
 * that letters get nowhere there. `form`: a form or a page that leads to one is known.
 */
export function usualChannel(r: Route, has: { email: boolean; form: boolean }): Channel | null {
  const email = has.email && !r.emailDead
  const form = has.form && r.formWorks !== false
  if (email && r.emailWorks !== false) return 'email'
  return form ? 'form' : email ? 'email' : has.form ? 'form' : null
}

export type PlanProblem = 'bad_plan' | 'as_usual' | 'no_address' | 'no_form' | 'email_works'
export const PLAN_SAY: Record<PlanProblem, string> = {
  bad_plan: `Use only the listed choices, and 0 to ${MAX_WAIT_DAYS} days.`,
  as_usual: 'That is what we do already.',
  no_address: 'No trusted address that takes mail is known, or letters are known to get nowhere there and its form does not mostly fail.',
  no_form: 'No form is known, or it is known not to work for us.',
  email_works: 'Letters come first wherever email works. The form comes first only where letters mostly fail.',
}

/** What stands against using the plan now. */
export function planPossible(p: ApproachPlan, r: Route, has: { email: boolean; form: boolean }): PlanProblem | null {
  if (!Number.isInteger(p.waitDays) || p.waitDays < 0 || p.waitDays > MAX_WAIT_DAYS) return 'bad_plan'
  if (p.first === 'email' && (!has.email || r.emailDead || (r.emailWorks === false && !r.formPoor))) return 'no_address'
  if (p.first === 'form' && (!has.form || r.formWorks === false)) return 'no_form'
  return null
}

/** What stands against trying it at all. `now`: the plan in use, if one is. */
export function planProblem(p: ApproachPlan, r: Route, has: { email: boolean; form: boolean }, now: ApproachPlan = USUAL_PLAN): PlanProblem | null {
  const no = planPossible(p, r, has)
  if (no) return no
  const usual = usualChannel(r, has)
  const way = (x: ApproachPlan) => x.first ?? usual
  if (way(p) === way(now) && p.sayWhenStalled === now.sayWhenStalled && p.waitDays === now.waitDays) return 'as_usual'
  if (p.first === 'form' && usual === 'email' && !r.emailPoor) return 'email_works'
  return null
}

// ───────────── who gets which ─────────────

export const TRIAL_SHARE = 0.2
/** One in ten goes on as before, so that a company that changes is noticed. */
export const IN_USE_SHARE = 0.9

/** A number from 0 to 1 that is always the same for one request and one approach (FNV-1a, mixed once more). */
function draw(approachId: string, ref: string): number {
  let h = 0x811c9dc5
  for (const c of `${approachId}|${ref}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193)
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b)
  return ((h ^ (h >>> 15)) >>> 0) / 2 ** 32
}

export interface ActiveApproach {
  id: string
  plan: ApproachPlan
  status: 'trial' | 'in_use'
}

/** The approach one new request gets, or null for the usual way. A trial is drawn first; the rest go to the one in use. */
export function approachFor(active: readonly ActiveApproach[], ref: string, r: Route, has: { email: boolean; form: boolean }): ActiveApproach | null {
  const usable = active.filter((a) => !planPossible(a.plan, r, has))
  const trial = usable.find((a) => a.status === 'trial')
  if (trial && draw(trial.id, ref) < TRIAL_SHARE) return trial
  const used = usable.find((a) => a.status === 'in_use')
  return used && draw(used.id, ref) < IN_USE_SHARE ? used : null
}

// ───────────── did it help? ─────────────

export interface Ended {
  result: PlaybookResult
  /** Days from the request to its end. */
  days: number | null
}
export interface Arm {
  n: number
  points: number
  days: number | null
}

/** An opt-out is half of what we ask for. "Not a broker" says nothing about how we asked. */
const POINTS: Partial<Record<PlaybookResult, number>> = { deleted: 1, no_record: 1, opted_out: 0.5, refused: 0, silent: 0, bounced: 0, stuck: 0 }

export function armOf(rows: readonly Ended[]): Arm {
  const counted = rows.filter((r) => r.result in POINTS)
  return { n: counted.length, points: counted.reduce((s, r) => s + POINTS[r.result]!, 0), days: median(counted.flatMap((r) => (r.days !== null && POINTS[r.result]! > 0 ? [r.days] : []))) }
}

/** A request of one side of a comparison. `result` null: still open. */
export interface Began extends Omit<Ended, 'result'> {
  result: PlaybookResult | null
  /** The day it went out. */
  day: number
  /** The household it is for. Null once the account is gone: then it stands for itself. */
  who: string | null
  /** Any fixed name of the request, to put those of one day in an order that never changes. */
  key: string
}
type Counted = Omit<Began, 'result'> & { result: PlaybookResult }

/** Days a request needs at most from its first day to its last deadline, with a few for our own daily runs. */
const COURSE = Math.max(...Object.values(LAWS).map((l) => l.responseDays)) + REMINDER_GRACE_DAYS + NOTICE_GRACE_DAYS + 5
/** How old requests are before they are compared: the slower of the two plans has then run its full course. */
export const courseDays = (...plans: readonly ApproachPlan[]): number => COURSE + Math.max(0, ...plans.map((p) => p.waitDays))

/**
 * A trial is looked at when this many households that tried it are old enough, and at no other time. Each look asks for a
 * clear difference, in units of what chance does. Looking after every ended request instead would sooner or later find one.
 */
export const LOOKS = [{ n: 10, better: 2.6, worse: 2.1 }, { n: 20, better: 2.4, worse: 1.9 }, { n: 40, better: 2.1, worse: 1.7 }] as const
export const LAST_LOOK = LOOKS.at(-1)!.n
/** One in use is watched in blocks of so many. */
const WATCHED = 20
const WATCHED_BESIDE = 8
const LONGEST_TRIAL = 365 * DAY
const WORTH = 0.05

/** One result per household: that of its first request on this side. */
export function onePerHousehold<T extends Pick<Began, 'day' | 'who' | 'key'>>(rows: readonly T[]): T[] {
  const seen = new Set<string>()
  return [...rows].sort((a, b) => a.day - b.day || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).filter((r) => r.who === null || (!seen.has(r.who) && seen.add(r.who)))
}

/** Those old enough, as they stood at that age. What was open then, or ended later, had not succeeded. */
const grown = (rows: readonly Began[], now: number, course: number): Counted[] =>
  onePerHousehold(rows.filter((r) => r.day <= now - course * DAY)).map((r) => ({ ...r, ...(r.result !== null && (r.days === null || r.days <= course) ? { result: r.result } : { result: 'silent' as const, days: null }) }))

/** How far apart the two are, in units of what chance alone does with so few. */
function apart(a: Arm, b: Arm): number {
  const rate = (x: Arm) => (x.points + 1) / (x.n + 2)
  const spread = (x: Arm) => (rate(x) * (1 - rate(x))) / x.n
  return (rate(a) - rate(b)) / Math.sqrt(spread(a) + spread(b))
}
const gainOf = (a: Arm, b: Arm) => a.points / Math.max(1, a.n) - b.points / Math.max(1, b.n)

/** Whether good ends came clearly sooner: by rank, so that a few quick ones do not decide it, and by a quarter of the time. */
function faster(tried: readonly Counted[], before: readonly Counted[]): boolean {
  const days = (rows: readonly Counted[]) => rows.flatMap((r) => (r.days !== null && (POINTS[r.result] ?? 0) > 0 ? [r.days] : []))
  const [a, b] = [days(tried), days(before)]
  if (a.length < 8 || b.length < 8 || median(a)! > median(b)! * 0.75) return false
  const wins = a.reduce((n, x) => n + b.reduce((m, y) => m + (x < y ? 1 : x === y ? 0.5 : 0), 0), 0)
  return (wins - (a.length * b.length) / 2) / Math.sqrt((a.length * b.length * (a.length + b.length + 1)) / 12) >= 2.6
}

/**
 * What becomes of an approach. `tried`: requests that went by it (for one in use, only those since it was taken into use).
 * `before`: requests that went the old way since its trial began. Both with those still open. The same requests always give the
 * same answer, however often it is asked.
 */
export function judge(status: 'trial' | 'in_use', tried: readonly Began[], before: readonly Began[], o: { now: number; age: number; course: number }): { to: 'in_use' | 'returned'; why: ApproachEnd | 'better' | 'faster' } | null {
  // "Not a broker" says nothing about how we asked.
  const [mine, theirs] = [grown(tried, o.now, o.course), grown(before, o.now, o.course)].map((rows) => rows.filter((r) => r.result in POINTS)) as [Counted[], Counted[]]
  if (status === 'in_use') {
    const blocks = Math.floor(mine.length / WATCHED)
    if (!blocks) return null
    const block = mine.slice((blocks - 1) * WATCHED, blocks * WATCHED)
    const same = theirs.filter((r) => r.day >= block[0]!.day && r.day <= block.at(-1)!.day)
    // Beside those of the same time, where there are enough: then a company that got worse for all is not held against it.
    const beside = same.length >= WATCHED_BESIDE ? same : theirs
    const [a, b] = [armOf(block), armOf(beside)]
    return b.n >= WATCHED_BESIDE && gainOf(a, b) < -WORTH && apart(a, b) <= -2 ? { to: 'returned', why: 'worse' } : null
  }
  for (const look of LOOKS) {
    if (mine.length < look.n) break
    const block = mine.slice(0, look.n)
    const beside = theirs.filter((r) => r.day <= block.at(-1)!.day)
    if (beside.length < look.n) continue
    const [a, b] = [armOf(block), armOf(beside)]
    const [gain, far] = [gainOf(a, b), apart(a, b)]
    if (gain < -WORTH && far <= -look.worse) return { to: 'returned', why: 'worse' }
    if (gain > WORTH && far >= look.better) return { to: 'in_use', why: 'better' }
    if (look.n === LAST_LOOK) return gain >= -WORTH && faster(block, beside) ? { to: 'in_use', why: 'faster' } : { to: 'returned', why: 'no_better' }
  }
  return o.age > LONGEST_TRIAL ? { to: 'returned', why: 'too_long' } : null
}

/** How long one that was given up is not proposed again. `tried`: households that tried it. One that became impossible may come back as soon as it is possible. */
export const restDays = (ended: ApproachEnd | null, tried: number): number => (ended === 'not_possible' ? 0 : tried < LAST_LOOK && ended !== 'replaced' ? 120 : 365)

/** The strategist looks at a company again after this many newly ended requests, and not sooner than this. */
export const STUDY_AFTER = 5
export const STUDY_REST = 7 * DAY
