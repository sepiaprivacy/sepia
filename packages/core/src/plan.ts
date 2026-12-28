// The one plan's numbers: its price, how many people it can cover, how much AI work it carries, and how that work is
// shared out between removing and searching. Every price, size and limit in the code comes from here.
//
// A STARTING PRICE, on sale on the web since 2026-12-28. Changing a number here is all the code needs; docs/PRICING.md, docs/billing.md and
// docs/spend-limits.md name the prices and the limits too, and apps/site/test/plan-numbers.test.ts holds them to this file.
//
// One plan, sold by the year. It covers one person, and people are added to it. No charge per removal, and the same
// price at each renewal.

export const PLAN_NUMBERS = {
  /** US dollars a year for the first person. */
  firstUsd: 69,
  /** US dollars a year for each person added. */
  addedUsd: 49,
  /** The most people one plan covers, the first one included. */
  maxPeople: 10,
  /**
   * The limits on AI work below are DEFAULTS for anybody who runs Sepia with their own AI key. They are settings, not what a
   * hosted service gives a plan: a host sets its own in its environment (docs/spend-limits.md "Caps").
   *
   * Model dollars one person may use in any 12 months (SPEND_CAP_YEAR_USD).
   */
  aiFirstYearUsd: 60,
  /** What each added person adds to the limit everybody on the plan shares (SPEND_CAP_ADDED_YEAR_USD). */
  aiAddedYearUsd: 50,
  /**
   * The same in any 30 days, for the first person and for each added one (SPEND_CAP_MONTH_USD, SPEND_CAP_ADDED_MONTH_USD).
   *
   * More than an even twelfth of the year, because most of the work comes at the beginning, for an added person too. It is
   * still a brake: the year holds more than three such windows, so a loop or a bad run cannot empty it in under 90 days, and
   * each run has a ceiling of its own (AGENT_MAX_COST_USD, BROWSER_MAX_COST_USD).
   */
  aiFirstMonthUsd: 15,
  aiAddedMonthUsd: 15,
  /**
   * The most of each limit that searching people-search sites may use (SPEND_CAP_SCAN_SHARE). The rest is only ever for
   * removal.
   */
  aiScanShare: 0.3,
} as const

/**
 * Removal first. A site that was searched before is searched again only with money that removal does not need: what the
 * removal work waiting right now may need is set aside (`REMOVAL_WORK_USD`), and never less than this part of each limit,
 * so that a reply that comes tomorrow can still be read.
 */
export const REMOVAL_KEPT = 0.05

/** What is set aside for each piece of removal work that waits, in model dollars. A reserve that decides the order, not a price. */
export const REMOVAL_WORK_USD = { form: 0.2, reply: 0.02, link: 0.05, optOut: 0.2 } as const

/** How long after its last search a people-search site is searched again, in days. */
export const SEARCH_AGAIN_DAYS = {
  /** Any site: about every three months. */
  usual: 90,
  /** A site where an opt-out was sent or a listing was just removed (to see that it is gone), or where one came back before. */
  soon: 30,
  /** Scheduled scans of one person start at least this far apart, so that sites due in one week are searched together. */
  apart: 7,
} as const

export const MAX_PEOPLE = PLAN_NUMBERS.maxPeople

/** Every size the plan is sold in: 1 to `MAX_PEOPLE` people. */
export const PLAN_SIZES: readonly number[] = Array.from({ length: MAX_PEOPLE }, (_, i) => i + 1)

/** What the plan costs a year for this many people, in US dollars. */
export const planPriceUsd = (people: number): number => PLAN_NUMBERS.firstUsd + PLAN_NUMBERS.addedUsd * (people - 1)

/**
 * How many people the plan once called Family covers. It is not sold any more. Access codes and accounts made with it
 * keep this many places for as long as they run.
 */
export const FAMILY_PEOPLE = 4

/** The size a stored or bought plan has. Rows from before sizes existed have none: Family was four people, Sepia Privacy one. */
export const peopleOf = (plan: string, people?: number | null): number => (plan === 'free' ? 0 : (people ?? (plan === 'family' ? FAMILY_PEOPLE : 1)))

/** The limit on AI work that everybody on a plan shares, in dollars: the first person's and one part for each added. 0 (off) stays off. */
export const sharedLimitUsd = (firstUsd: number, addedUsd: number, people: number): number => (firstUsd > 0 ? Math.round((firstUsd + addedUsd * Math.max(0, people - 1)) * 1e6) / 1e6 : 0)

/** A plan's size now, and the bigger one it had until `beforeAt`, if it was made smaller. */
export interface PlanSize {
  people: number
  peopleBefore?: number | null
  beforeAt?: number | null
}

/** The bigger size a plan had at some time in the last `windowMs`, or null. */
export const biggerInWindow = (s: PlanSize, windowMs: number, now: number): number | null => (s.peopleBefore && s.beforeAt && s.peopleBefore > s.people && now - s.beforeAt < windowMs ? s.peopleBefore : null)

/**
 * The shared limit of a plan that was made smaller. The limit looks back over a window, and what was spent in it before the
 * change was paid for by the bigger plan, so it does not use up the smaller one's limit. It adds only itself: new work has the
 * smaller plan's limit, the extra shrinks as the old work leaves the window, and the bigger plan's limit is never passed.
 * `spentBeforeUsd`: what was spent in the window before `beforeAt`.
 */
export function limitAfterChange(limitFor: (people: number) => number, s: PlanSize, windowMs: number, now: number, spentBeforeUsd: number): number {
  const [limit, bigger] = [limitFor(s.people), biggerInWindow(s, windowMs, now)]
  return bigger === null ? limit : Math.round(Math.min(limitFor(bigger), limit + spentBeforeUsd) * 1e6) / 1e6
}
