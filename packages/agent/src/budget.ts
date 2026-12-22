// What a profile's AI work may cost, and whether it is over. The rule lives here; the rows live in the spend ledger
// (packages/db/src/spend.ts). It is checked before every model run and every browser run: an agent turn, a web form,
// a scan, listing research, an opt-out. Over a cap, AI work stops for that profile only. Work that needs no model
// (letters from templates, deadlines) goes on, and the operator's report lists the profile.
//
// Scans have a share of each cap and no more (`checkScanBudget`). Removal comes first: a scan is forty searches in
// one hour, and without its own limit one scan could use the month and leave no room to read what brokers answer.

import type { Store } from '@sepia/contracts'
import type { SpendCaps } from './config.ts'

const DAY = 86_400_000
/** The windows the per-profile caps are counted over. Rolling, so there is no reset day to wait for and spend on. */
export const CAP_MONTH_MS = 30 * DAY
export const CAP_YEAR_MS = 365 * DAY

export interface SpendReader {
  /** Dollars for one profile since a time; only rows of `kinds` when given. */
  spentSince(userId: string, since: number, kinds?: readonly string[]): Promise<number>
  spentByAllSince(since: number): Promise<number>
}

/** What counts as scanning: each people-search search, and the research that tells namesakes apart. */
export const SCAN_KINDS = ['scan', 'research'] as const

/** `global_day` is not about the profile: every profile's AI work waits for the next UTC day. */
export type BudgetStop = 'month' | 'year' | 'global_day'

export interface Budget {
  stop: BudgetStop | null
  monthUsd: number
  yearUsd: number
  /** Every profile together, since the start of the UTC day. */
  dayUsd: number
}

/** A store without a ledger (tests, older stubs) has no caps to hold anyone to. */
export async function checkBudget(store: Partial<SpendReader>, caps: SpendCaps, userId: string, now: number): Promise<Budget> {
  if (!store.spentSince || !store.spentByAllSince) return { stop: null, monthUsd: 0, yearUsd: 0, dayUsd: 0 }
  const [monthUsd, yearUsd, dayUsd] = await Promise.all([
    caps.monthUsd > 0 ? store.spentSince(userId, now - CAP_MONTH_MS) : 0,
    caps.yearUsd > 0 ? store.spentSince(userId, now - CAP_YEAR_MS) : 0,
    caps.globalDayUsd > 0 ? store.spentByAllSince(now - (now % DAY)) : 0,
  ])
  // The profile's own caps are named first: that is what the person is told and what the operator's list shows.
  const stop: BudgetStop | null =
    caps.yearUsd > 0 && yearUsd >= caps.yearUsd ? 'year' : caps.monthUsd > 0 && monthUsd >= caps.monthUsd ? 'month' : caps.globalDayUsd > 0 && dayUsd >= caps.globalDayUsd ? 'global_day' : null
  return { stop, monthUsd, yearUsd, dayUsd }
}

export interface ScanBudget extends Budget {
  /**
   * Set when scans alone have used their share of the month's or year's cap (SPEND_CAP_SCAN_SHARE) while the profile
   * as a whole still has room: no more model searches for now, and everything else goes on.
   */
  share: 'month' | 'year' | null
}

/**
 * May a scan spend more for this profile? Not when the profile is over a cap (as for all AI work), and not when
 * scanning has used its share of one. A share of 1 gives scans the whole cap; 0 gives them none.
 */
export async function checkScanBudget(store: Partial<SpendReader>, caps: SpendCaps, userId: string, now: number): Promise<ScanBudget> {
  const budget = await checkBudget(store, caps, userId, now)
  if (budget.stop || !store.spentSince || caps.scanShare >= 1) return { ...budget, share: null }
  const [month, year] = await Promise.all([
    caps.monthUsd > 0 ? store.spentSince(userId, now - CAP_MONTH_MS, SCAN_KINDS) : 0,
    caps.yearUsd > 0 ? store.spentSince(userId, now - CAP_YEAR_MS, SCAN_KINDS) : 0,
  ])
  const share = caps.yearUsd > 0 && year >= caps.yearUsd * caps.scanShare ? 'year' : caps.monthUsd > 0 && month >= caps.monthUsd * caps.scanShare ? 'month' : null
  return { ...budget, share }
}

const WHY: Record<BudgetStop, string> = {
  month: 'It reached its limit for the last 30 days.',
  year: 'It reached its limit for the last 12 months.',
  global_day: 'The whole service reached its limit for today.',
}

/** The event kind the operator's report counts: profiles whose AI work a cap stopped. */
export const SPEND_CAP_EVENT = 'spend_cap'

/** The event kind for scans that reached their share of a cap, counted apart: nothing but scanning waits. */
export const SCAN_CAP_EVENT = 'scan_cap'

type Feed = Pick<Store, 'addEvent'> & { countEvents?(userId: string, kind: string, since: number): Promise<number> }

/**
 * Tell the person, once a day at most, that the AI part of the work is waiting. Says what still happens, promises no
 * date. The service-wide stop is the operator's to see (the report and the log), not something to tell each person.
 * `sending` is false for a profile on hold (no plan covers removal): no letter goes out for it, so none is promised.
 */
export async function noteBudgetStop(store: Feed, userId: string, budget: Budget, now: number, opts: { sending?: boolean } = {}): Promise<void> {
  if (!budget.stop || budget.stop === 'global_day') return
  if (store.countEvents && (await store.countEvents(userId, SPEND_CAP_EVENT, now - DAY)) > 0) return
  const summary =
    opts.sending === false
      ? `Your agent paused reading replies, the part of its work that uses AI. ${WHY[budget.stop]} Replies are read when there is room again. Nothing is sent without a plan that includes removal.`
      : `Your agent paused the work that uses AI: reading replies, web forms and scans. ${WHY[budget.stop]} Letters and deadlines continue.`
  await store.addEvent(userId, { actor: 'system', kind: SPEND_CAP_EVENT, ref: null, summary, data: { stop: budget.stop, monthUsd: Number(budget.monthUsd.toFixed(4)), yearUsd: Number(budget.yearUsd.toFixed(4)) } })
}

/** The same for scans that used their share: only scanning waits, and the sites left out go first next time. */
export async function noteScanShare(store: Feed, userId: string, budget: ScanBudget, now: number): Promise<void> {
  if (!budget.share) return
  if (store.countEvents && (await store.countEvents(userId, SCAN_CAP_EVENT, now - DAY)) > 0) return
  const window = budget.share === 'year' ? 'the last 12 months' : 'the last 30 days'
  await store.addEvent(userId, {
    actor: 'system',
    kind: SCAN_CAP_EVENT,
    ref: null,
    summary: `People-search scans reached their share of the AI limit for ${window}, so some sites were not searched this time. They go first when there is room again. Reading replies, web forms and opt-outs are not affected.`,
    data: { share: budget.share },
  })
}

export function describeStop(stop: BudgetStop): string {
  return WHY[stop]
}
