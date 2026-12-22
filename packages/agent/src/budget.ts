// What a profile's AI work may cost, and whether it is over. The rule lives here; the rows live in the spend ledger
// (packages/db/src/spend.ts). It is checked before every model run and every browser run: an agent turn, a web form,
// a scan, listing research, an opt-out. Over a cap, AI work stops for that profile only. Work that needs no model
// (letters from templates, deadlines) goes on, and the operator's report lists the profile.

import type { Store } from '@sepia/contracts'
import type { SpendCaps } from './config.ts'

const DAY = 86_400_000
/** The windows the per-profile caps are counted over. Rolling, so there is no reset day to wait for and spend on. */
export const CAP_MONTH_MS = 30 * DAY
export const CAP_YEAR_MS = 365 * DAY

export interface SpendReader {
  spentSince(userId: string, since: number): Promise<number>
  spentByAllSince(since: number): Promise<number>
}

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

const WHY: Record<BudgetStop, string> = {
  month: 'It reached its limit for the last 30 days.',
  year: 'It reached its limit for the last 12 months.',
  global_day: 'The whole service reached its limit for today.',
}

/** The event kind the operator's report counts: profiles whose AI work a cap stopped. */
export const SPEND_CAP_EVENT = 'spend_cap'

/**
 * Tell the person, once a day at most, that the AI part of the work is waiting. Says what still happens, promises no
 * date. The service-wide stop is the operator's to see (the report and the log), not something to tell each person.
 */
export async function noteBudgetStop(store: Pick<Store, 'addEvent'> & { countEvents?(userId: string, kind: string, since: number): Promise<number> }, userId: string, budget: Budget, now: number): Promise<void> {
  if (!budget.stop || budget.stop === 'global_day') return
  if (store.countEvents && (await store.countEvents(userId, SPEND_CAP_EVENT, now - DAY)) > 0) return
  await store.addEvent(userId, {
    actor: 'system',
    kind: SPEND_CAP_EVENT,
    ref: null,
    summary: `Your agent paused the work that uses AI: reading replies, web forms and scans. ${WHY[budget.stop]} Letters and deadlines continue.`,
    data: { stop: budget.stop, monthUsd: Number(budget.monthUsd.toFixed(4)), yearUsd: Number(budget.yearUsd.toFixed(4)) },
  })
}

export function describeStop(stop: BudgetStop): string {
  return WHY[stop]
}
