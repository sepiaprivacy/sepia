// What a profile's AI work may cost, and whether it is over. The rule lives here; the rows live in the spend ledger
// (packages/db/src/spend.ts). It is checked before every model run and every browser run: an agent turn, a web form,
// a scan, listing research, an opt-out. Over a cap, AI work stops for that profile only. Work that needs no model
// (letters from templates, deadlines) goes on, and the operator's report lists the profile.
//
// The people one plan covers also share one limit (`SharedLimit`), which grows with each person added to the plan: what
// the plan paid for all of them is added up. Each person keeps the caps of a plan for one inside it, and a part of the
// shared limit is kept for each of them, so one busy member cannot leave the others with nothing. A plan for one person
// and a self-hosted install have no shared limit.
//
// Scans have a share of each cap and no more (`checkScanBudget`). Removal comes first: a scan is forty searches in
// one hour, and without its own limit one scan could use the month and leave no room to read what brokers answer.

import type { Store } from '@sepia/contracts'
import { biggerInWindow, limitAfterChange, sharedLimitUsd, type PlanSize } from '@sepia/core'
import type { SpendCaps } from './config.ts'

const DAY = 86_400_000
/** The windows the per-profile caps are counted over. Rolling, so there is no reset day to wait for and spend on. */
export const CAP_MONTH_MS = 30 * DAY
export const CAP_YEAR_MS = 365 * DAY

export interface SpendReader {
  /** Dollars for one profile since a time; only rows of `kinds` when given. */
  spentSince(userId: string, since: number, kinds?: readonly string[]): Promise<number>
  spentByAllSince(since: number): Promise<number>
  /**
   * What one payer's plan has spent since a time, by profile. It includes people who have left or were deleted
   * (their work was paid from the same limit) and what the payer spent while the plan covered only them.
   */
  sharedSpend(payerId: string, since: number, kinds?: readonly string[]): Promise<{ userId: string; usd: number }[]>
}

/** The household whose plan pays for a profile's work, and the plan's size. Who that is, the API's billing check says. */
export interface SharedLimit extends PlanSize {
  /** The profile the plan belongs to. */
  payerId: string
  /** Everyone the plan covers now, the payer too. A member with a plan of their own is not one of them. */
  memberIds: readonly string[]
}

/** The part of an equal share of the household's limit that is kept for each member, whatever the others spend. */
export const HOUSEHOLD_KEPT = 0.5

/** What counts as scanning: each people-search search, and the research that tells namesakes apart. */
export const SCAN_KINDS = ['scan', 'research'] as const

/**
 * `household_…`: the limit the plan's people share has no room left for this person. `global_day` is not about the
 * profile: every profile's AI work waits for the next UTC day.
 */
export type BudgetStop = 'month' | 'year' | 'household_month' | 'household_year' | 'global_day'

export interface Budget {
  stop: BudgetStop | null
  monthUsd: number
  yearUsd: number
  /** Every profile together, since the start of the UTC day. */
  dayUsd: number
}

/** In whole millionths, as the ledger keeps them: adding up decimals can land a hair under the limit. */
const sum = (spent: readonly { usd: number }[]): number => Math.round(spent.reduce((n, r) => n + r.usd, 0) * 1e6) / 1e6

/**
 * Is there room for this member in a limit the household shares? Never once the household as a whole has reached it.
 * Before that, a member who has not used the part kept for them always has room; one who has may go on only with what
 * is not kept for the others. Everything is read from the ledger each time, so it does not matter who spent first.
 */
export function roomInShared(limitUsd: number, spent: readonly { userId: string; usd: number }[], shared: SharedLimit, userId: string): boolean {
  const total = sum(spent)
  if (total >= limitUsd) return false
  const kept = (limitUsd / Math.max(1, shared.memberIds.length)) * HOUSEHOLD_KEPT
  const by = new Map(spent.map((r) => [r.userId, r.usd]))
  if ((by.get(userId) ?? 0) < kept) return true
  const forOthers = shared.memberIds.filter((id) => id !== userId).reduce((n, id) => n + Math.max(0, kept - (by.get(id) ?? 0)), 0)
  return total + forOthers < limitUsd
}

/** The household window that has no room left for this member, if any. `part`: the share of each limit that counts (scans). */
async function sharedStop(store: Partial<SpendReader>, caps: SpendCaps, shared: SharedLimit | null, userId: string, now: number, part = 1, kinds?: readonly string[]): Promise<'household_year' | 'household_month' | null> {
  if (!shared || !store.sharedSpend) return null
  const full = async (firstUsd: number, addedUsd: number, windowMs: number) => {
    if (sharedLimitUsd(firstUsd, addedUsd, shared.people) <= 0) return false
    const spent = await store.sharedSpend!(shared.payerId, now - windowMs, kinds)
    // Made smaller a while ago: what the bigger plan paid for does not use up this one's limit.
    const since = biggerInWindow(shared, windowMs, now) === null ? spent : await store.sharedSpend!(shared.payerId, shared.beforeAt!, kinds)
    const limitUsd = limitAfterChange((people) => sharedLimitUsd(firstUsd, addedUsd, people) * part, shared, windowMs, now, sum(spent) - sum(since))
    return !roomInShared(limitUsd, spent, shared, userId)
  }
  const [year, month] = await Promise.all([full(caps.yearUsd, caps.addedYearUsd, CAP_YEAR_MS), full(caps.monthUsd, caps.addedMonthUsd, CAP_MONTH_MS)])
  return year ? 'household_year' : month ? 'household_month' : null
}

/**
 * A store without a ledger (tests, older stubs) has no caps to hold anyone to. `shared`: the household whose plan
 * for several people covers the profile; null for everybody else. The figures returned are the person's own, never the household's:
 * what the others cost is not theirs to see.
 */
export async function checkBudget(store: Partial<SpendReader>, caps: SpendCaps, userId: string, now: number, shared: SharedLimit | null = null): Promise<Budget> {
  if (!store.spentSince || !store.spentByAllSince) return { stop: null, monthUsd: 0, yearUsd: 0, dayUsd: 0 }
  const [monthUsd, yearUsd, dayUsd] = await Promise.all([
    caps.monthUsd > 0 ? store.spentSince(userId, now - CAP_MONTH_MS) : 0,
    caps.yearUsd > 0 ? store.spentSince(userId, now - CAP_YEAR_MS) : 0,
    caps.globalDayUsd > 0 ? store.spentByAllSince(now - (now % DAY)) : 0,
  ])
  // The profile's own caps are named first, then the household's: that is what the person is told and what the
  // operator's list shows.
  const own = caps.yearUsd > 0 && yearUsd >= caps.yearUsd ? 'year' : caps.monthUsd > 0 && monthUsd >= caps.monthUsd ? 'month' : null
  const stop: BudgetStop | null = own ?? (await sharedStop(store, caps, shared, userId, now)) ?? (caps.globalDayUsd > 0 && dayUsd >= caps.globalDayUsd ? 'global_day' : null)
  return { stop, monthUsd, yearUsd, dayUsd }
}

export interface ScanBudget extends Budget {
  /**
   * Set when scans alone have used their share of the month's or year's cap (SPEND_CAP_SCAN_SHARE) while the profile
   * as a whole still has room: no more model searches for now, and everything else goes on. The same for the
   * household's limit, of which its scans together may use the same share.
   */
  share: 'month' | 'year' | 'household_month' | 'household_year' | null
}

/**
 * May a scan spend more for this profile? Not when the profile is over a cap (as for all AI work), and not when
 * scanning has used its share of one. A share of 1 gives scans the whole cap; 0 gives them none.
 */
export async function checkScanBudget(store: Partial<SpendReader>, caps: SpendCaps, userId: string, now: number, shared: SharedLimit | null = null): Promise<ScanBudget> {
  const budget = await checkBudget(store, caps, userId, now, shared)
  if (budget.stop || !store.spentSince || caps.scanShare >= 1) return { ...budget, share: null }
  const [month, year] = await Promise.all([
    caps.monthUsd > 0 ? store.spentSince(userId, now - CAP_MONTH_MS, SCAN_KINDS) : 0,
    caps.yearUsd > 0 ? store.spentSince(userId, now - CAP_YEAR_MS, SCAN_KINDS) : 0,
  ])
  const own = caps.yearUsd > 0 && year >= caps.yearUsd * caps.scanShare ? 'year' : caps.monthUsd > 0 && month >= caps.monthUsd * caps.scanShare ? 'month' : null
  return { ...budget, share: own ?? (await sharedStop(store, caps, shared, userId, now, caps.scanShare, SCAN_KINDS)) }
}

const WHY: Record<BudgetStop, string> = {
  month: 'It reached its limit for the last 30 days.',
  year: 'It reached its limit for the last 12 months.',
  // True both when the household used all of it and when what is left is kept for the others.
  household_month: 'Your household shares one limit on AI work, and the part open to you for the last 30 days is used up.',
  household_year: 'Your household shares one limit on AI work, and the part open to you for the last 12 months is used up.',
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
  const window = budget.share.endsWith('year') ? 'the last 12 months' : 'the last 30 days'
  const limit = budget.share.startsWith('household') ? 'the AI limit your household shares' : 'the AI limit'
  await store.addEvent(userId, {
    actor: 'system',
    kind: SCAN_CAP_EVENT,
    ref: null,
    summary: `People-search scans reached their share of ${limit} for ${window}, so some sites were not searched this time. They go first when there is room again. Reading replies, web forms and opt-outs are not affected.`,
    data: { share: budget.share },
  })
}

export function describeStop(stop: BudgetStop): string {
  return WHY[stop]
}
