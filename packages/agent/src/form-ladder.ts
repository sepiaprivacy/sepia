// The retry ladder for a broker's web form and for its confirmation link: how often each is tried, how long to wait
// between tries, and when to stop and hand the request to the operator. Pure: decided from the recorded runs alone.

import type { FormMissing, FormOutcome } from '@sepia/contracts'
import { DAY, type Request, type StuckReason } from '@sepia/core'

export interface FormAttempt {
  /** The run's row. */
  id?: string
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
  /** The short fixed word the run ended with (`abandoned`, `model_error`, ...). */
  reason?: string | null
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
/**
 * Our own outage (browser, model, queue) is never counted against the broker. It is tried again after these waits, by
 * outages in a row: soon at first, then once a day for as long as it lasts. Each try wakes an agent turn, so an outage
 * that lasts a week costs seven tries per customer, not seven hundred.
 */
export const OUTAGE_BACKOFF_MS = [15 * 60_000, HOUR, 4 * HOUR, DAY] as const
export const OUTAGE_RETRY_MS = OUTAGE_BACKOFF_MS[0]
const OUTAGE_SPREAD_MS = 15 * 60_000
/** This many outages in a row and the operator is told once (an event, counted in the removals report). */
export const OUTAGE_ALERT_AFTER = 8
/**
 * Outages that say nothing about our service as a whole: this one job hung (cut off at the hard cap, or out of time
 * before the model took a step). Once may be bad luck. Twice in a row for one request, it is that page: a failed round.
 */
export const HUNG_REASONS: readonly string[] = ['abandoned', 'timeout_before_start']

/**
 * The browser service turned the job away because every browser was taken. That is a busy hour, not a breakdown: it
 * is waited out for an hour at most, never a day, or a morning rush would push customers back by days.
 */
export const BUSY_REASON = 'queue_full'
const BUSY_MAX_STEPS = 2

/** The wait after `outages` outages in a row. `busy`: the latest one was the service being full, not down. */
export function outageBackoff(outages: number, busy = false): number {
  const steps = busy ? Math.min(outages, BUSY_MAX_STEPS) : outages
  return OUTAGE_BACKOFF_MS[Math.min(Math.max(1, steps), OUTAGE_BACKOFF_MS.length) - 1]!
}

/**
 * When to wake for another try after an outage: the wait, plus up to fifteen minutes that differ per request. When
 * the browser was simply busy, everyone turned away at the same minute must not come back at the same minute.
 */
export function outageWakeAt(now: number, key: string, outages = 1, busy = false): number {
  let h = 0
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0
  return now + outageBackoff(outages, busy) + (h % OUTAGE_SPREAD_MS)
}

export interface BrowserOutages {
  /** The customer's latest browser runs in a row that our own side could not run (hung jobs aside). */
  outages: number
  /** When the last of them ended. 0 with none. */
  lastAt: number
  /** The latest of them was the service being full (`queue_full`), not down. */
  busy?: boolean
}

/** While this is in the future no browser job is started for the customer: the service was down a moment ago. */
export function holdUntil(o: BrowserOutages): number {
  return o.outages > 0 ? o.lastAt + outageBackoff(o.outages, o.busy) : 0
}

/** The same count from a list of runs, oldest first (the memory store and tests; the database counts in SQL). */
export function trailingOutages(runs: readonly { outcome: FormOutcome; at: number; reason?: string | null }[]): BrowserOutages {
  let outages = 0
  let lastAt = 0
  let busy = false
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i]!
    if (r.outcome !== 'unavailable') break
    if (HUNG_REASONS.includes(r.reason ?? '')) continue
    if (outages === 0) busy = r.reason === BUSY_REASON
    outages++
    lastAt = Math.max(lastAt, r.at)
  }
  return { outages, lastAt, ...(busy ? { busy } : {}) }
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
  /** Outages of ours in a row since the last run that counts. */
  outages: number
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
  if (last.outcome === 'blocked') {
    const missing = last.missing ?? []
    if (missing.some((m) => (DETAILS as readonly string[]).includes(m))) return 'form_needs_detail'
    // Counted apart: this is what speaking as an authorized agent costs, since Sepia uploads no document.
    return missing.includes('authorization_document') ? 'form_wants_authorization' : 'form_blocked'
  }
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
  let outages = 0
  let hung = 0
  let busy = false
  for (const run of attempts) {
    if (run.ref !== ref || !isForm(run) || run.at < since) continue
    let a = run
    if (a.outcome === 'unavailable') {
      hung = HUNG_REASONS.includes(a.reason ?? '') ? hung + 1 : 0
      if (hung < 2) {
        outageAt = a.at
        outages++
        busy = a.reason === BUSY_REASON
        continue
      }
      // The same job hung twice running: that is this form, not our service. It counts like any failed try.
      a = { ...a, outcome: 'failed' }
    } else hung = 0
    outages = 0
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
  const outageRetry = outages > 0 ? outageAt + outageBackoff(outages, busy) : 0
  if (!last || rounds === 0) return { rounds: 0, outages, last: null, retryAt: outageRetry || null, stop: null }
  const limit = ANSWERS.includes(last.outcome) ? FORM_MAX_ANSWERED_ROUNDS : FORM_MAX_ROUNDS
  if (rounds >= limit || unconfirmed >= FORM_MAX_UNCONFIRMED) return { rounds, outages, last, retryAt: null, stop: stuckReasonFor(last) }
  const wait = last.outcome === 'unconfirmed' ? UNCONFIRMED_WAIT_DAYS : FORM_RETRY_DAYS[Math.min(rounds, FORM_RETRY_DAYS.length) - 1]!
  return { rounds, outages, last, retryAt: Math.max(last.at + wait * DAY, outageRetry), stop: null }
}

/**
 * The last try of the form for a request that has not gone out. `waits`: it may have been sent, and the form may be tried once more.
 * `until`: no letter goes beside it before then, whoever would write one, also when it was the last try: nobody is asked twice for one thing.
 */
export function firstForm(attempts: readonly FormAttempt[], r: Pick<Request, 'ref' | 'retryFrom'>): { last: FormAttempt | null; waits: boolean; until: number } {
  const ladder = formLadder(attempts, r.ref, r.retryFrom ?? 0)
  // The ladder forgets a demand for an ID, because that has its own answer. A first request has none.
  const last = ladder.last ?? attempts.filter((a) => a.ref === r.ref && isForm(a) && a.at >= (r.retryFrom ?? 0) && a.outcome !== 'unavailable').at(-1) ?? null
  // A demand for an ID is an answer, whatever was pressed on the way to it: nothing is waited for, and the form is not sent again.
  const maybe = last !== null && last.outcome !== 'needs_id' && (last.outcome === 'unconfirmed' || last.submitPressed === true)
  return { last, waits: maybe && !ladder.stop, until: !maybe ? 0 : ladder.stop ? last.at + UNCONFIRMED_WAIT_DAYS * DAY : (ladder.retryAt ?? 0) }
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
    // A job that hung twice on this link is this link's failure; any other outage of ours is not a try.
    const counted = runs.filter((a, i) => a.outcome !== 'unavailable' || (HUNG_REASONS.includes(a.reason ?? '') && runs.slice(0, i).some((b) => b.outcome === 'unavailable' && HUNG_REASONS.includes(b.reason ?? ''))))
    const lastRun = runs[runs.length - 1]
    const reached = counted.some((a) => /^https?:/i.test(a.finalUrl ?? '') && a.outcome !== 'captcha_failed')
    if (reached || counted.length >= LINK_MAX_TRIES) continue
    let outages = 0
    for (let i = runs.length - 1; i >= 0 && runs[i]!.outcome === 'unavailable'; i--) outages++
    const waitUntil = lastRun ? lastRun.at + (outages > 0 ? outageBackoff(outages, lastRun.reason === BUSY_REASON) : LINK_RETRY_MS) : 0
    if (waitUntil <= now) return { next: url, retryAt: null, stop: false }
    retryAt = retryAt === null ? waitUntil : Math.min(retryAt, waitUntil)
  }
  return { next: null, retryAt, stop: retryAt === null }
}
