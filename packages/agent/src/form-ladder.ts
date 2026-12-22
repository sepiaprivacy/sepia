// The retry ladder for a broker's web form and for its confirmation link: how often each is tried, how long to wait
// between tries, and when to stop and hand the request to the operator. Pure: decided from the recorded runs alone.

import type { FormMissing, FormOutcome } from '@sepia/contracts'
import { DAY, type StuckReason } from '@sepia/core'

export interface FormAttempt {
  ref: string
  outcome: FormOutcome
  at: number
  /** Missing on runs recorded before confirmation links had their own kind: those were forms. */
  kind?: 'form' | 'confirm'
  /** The address the run started from. */
  startUrl?: string | null
  finalUrl?: string | null
  submitPressed?: boolean
  missing?: readonly string[]
}

const HOUR = 3_600_000

/** Days until a failed form is tried again, by failed rounds so far. After the last wait fails too, it stops. */
export const FORM_RETRY_DAYS = [1, 3, 7] as const
/** Failed rounds before a form goes to the operator: the first try and one after each wait. */
export const FORM_MAX_ROUNDS = FORM_RETRY_DAYS.length + 1
/**
 * "No form here" and "the form wants something we do not give" are answers, not bad luck: waiting changes nothing.
 * One more round (from the next address we have, for "no form here"), then stop.
 */
export const FORM_MAX_ANSWERED_ROUNDS = 2
/**
 * A submit the page did not confirm may still have gone through. The broker's email gets this long to arrive before
 * the form is sent again, and it is sent again at most once: a third copy helps nobody.
 */
export const UNCONFIRMED_WAIT_DAYS = 5
export const FORM_MAX_UNCONFIRMED = 2
/** Our own outage (browser, model, queue): tried again this soon, and never counted against the broker. */
export const OUTAGE_RETRY_MS = 15 * 60_000
const OUTAGE_SPREAD_MS = 15 * 60_000

/**
 * When to wake for another try after an outage: the wait, plus up to as much again that differs per request. When the
 * browser was simply busy, everyone turned away at the same minute must not come back at the same minute.
 */
export function outageWakeAt(now: number, key: string): number {
  let h = 0
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0
  return now + OUTAGE_RETRY_MS + (h % OUTAGE_SPREAD_MS)
}
/** Tries this close together are one round (a second try on the stronger model follows the first at once). */
const ROUND_GAP_MS = 6 * HOUR

/** A confirmation link is opened once. Only a run that never reached the page gets one more try, a day later. */
export const LINK_MAX_TRIES = 2
export const LINK_RETRY_MS = DAY

const ANSWERS: readonly FormOutcome[] = ['not_found', 'blocked']
const DETAILS: readonly FormMissing[] = ['birth_date', 'birth_year', 'phone', 'street_address', 'postal_code']

export interface FormLadder {
  /** Failed rounds since the form last worked (or since the operator re-queued it). Outages are not rounds. */
  rounds: number
  /** The last run that counts: not an outage. */
  last: FormAttempt | null
  /** When the form may be tried next. Null: now. */
  retryAt: number | null
  /** Set when the ladder is used up: the reason the request goes to the operator. */
  stop: StuckReason | null
}

const isForm = (a: FormAttempt) => (a.kind ?? 'form') === 'form'

/** Why a form that keeps ending like `last` is stuck. */
export function stuckReasonFor(last: Pick<FormAttempt, 'outcome' | 'missing'>): StuckReason {
  if (last.outcome === 'not_found') return 'form_not_found'
  if (last.outcome === 'unconfirmed') return 'form_unconfirmed'
  if (last.outcome === 'needs_id') return 'id_demanded'
  if (last.outcome === 'blocked') return (last.missing ?? []).some((m) => (DETAILS as readonly string[]).includes(m)) ? 'form_needs_detail' : 'form_blocked'
  return 'form_failing'
}

/**
 * Where one request's form stands. `since` is when the operator last re-queued it (or the broker gave a new address):
 * runs before that are spent and do not count.
 */
export function formLadder(attempts: readonly FormAttempt[], ref: string, since = 0): FormLadder {
  let rounds = 0
  let unconfirmed = 0
  let last: FormAttempt | null = null
  let lastAt = 0
  let outageAt = 0
  for (const a of attempts) {
    if (a.ref !== ref || !isForm(a) || a.at < since) continue
    if (a.outcome === 'unavailable') {
      outageAt = a.at
      continue
    }
    if (a.outcome === 'submitted' || a.outcome === 'needs_id') {
      // Sent, or answered by a demand that has its own path: whatever follows starts a fresh ladder.
      rounds = 0
      unconfirmed = 0
      last = null
    } else {
      if (rounds === 0 || a.at - lastAt > ROUND_GAP_MS) {
        rounds++
        if (a.outcome === 'unconfirmed') unconfirmed++
      }
      last = a
    }
    lastAt = a.at
  }
  const outageRetry = outageAt > lastAt ? outageAt + OUTAGE_RETRY_MS : 0
  if (!last || rounds === 0) return { rounds: 0, last: null, retryAt: outageRetry || null, stop: null }
  const limit = ANSWERS.includes(last.outcome) ? FORM_MAX_ANSWERED_ROUNDS : FORM_MAX_ROUNDS
  if (rounds >= limit || unconfirmed >= FORM_MAX_UNCONFIRMED) return { rounds, last, retryAt: null, stop: stuckReasonFor(last) }
  const wait = last.outcome === 'unconfirmed' ? UNCONFIRMED_WAIT_DAYS : FORM_RETRY_DAYS[Math.min(rounds, FORM_RETRY_DAYS.length) - 1]!
  return { rounds, last, retryAt: Math.max(last.at + wait * DAY, outageRetry), stop: null }
}

/** Form addresses that already answered "no form here" since `since`: the next try starts somewhere else. */
export function addressesWithoutForm(attempts: readonly FormAttempt[], ref: string, since = 0): Set<string> {
  return new Set(attempts.filter((a) => a.ref === ref && isForm(a) && a.at >= since && a.outcome === 'not_found' && a.startUrl).map((a) => a.startUrl!))
}

export interface LinkLadder {
  /** The link to open now, if any. */
  next: string | null
  /** When to look again (an outage, or a link that never loaded). Null with no `next`: nothing left to try. */
  retryAt: number | null
  /** Every link is spent: the request goes to the operator. */
  stop: boolean
}

/**
 * Which of the broker's confirmation links to open next. A link whose page was reached is never opened again (many
 * work once); a run that never reached the page gets one more try a day later; an outage of ours is not a try.
 */
export function linkLadder(attempts: readonly FormAttempt[], ref: string, links: readonly string[], now: number, since = 0): LinkLadder {
  let retryAt: number | null = null
  for (const url of links) {
    const runs = attempts.filter((a) => a.ref === ref && a.kind === 'confirm' && a.at >= since && a.startUrl === url)
    const counted = runs.filter((a) => a.outcome !== 'unavailable')
    const lastRun = runs[runs.length - 1]
    const reached = counted.some((a) => /^https?:/i.test(a.finalUrl ?? '') && a.outcome !== 'captcha_failed')
    if (reached || counted.length >= LINK_MAX_TRIES) continue
    const waitUntil = lastRun ? lastRun.at + (lastRun.outcome === 'unavailable' ? OUTAGE_RETRY_MS : LINK_RETRY_MS) : 0
    if (waitUntil <= now) return { next: url, retryAt: null, stop: false }
    retryAt = retryAt === null ? waitUntil : Math.min(retryAt, waitUntil)
  }
  return { next: null, retryAt, stop: retryAt === null }
}
