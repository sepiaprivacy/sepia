// The one plan's numbers: what it costs, how many people it can cover, and how much AI work it carries. Every price,
// size and limit in the code comes from here.
//
// PROPOSED, NOT APPROVED: the owner has not signed off on these numbers. The site and the app print them, so nothing built
// from them is deployed before that. Nothing is on sale yet, so changing one here (and the tables in docs/PRICING.md and
// docs/costs.md, which apps/site/test/plan-numbers.test.ts holds to this file) is all it takes.
//
// One plan, sold by the year. It covers one person, and people are added to it. No charge per removal, and the same
// price at each renewal.

export const PLAN_NUMBERS = {
  /** US dollars a year for the first person. */
  firstUsd: 69,
  /** US dollars a year for each person added. */
  addedUsd: 40,
  /** The most people one plan covers, the first one included. */
  maxPeople: 5,
  /** Model dollars the first person's part of the plan may use in 12 months, and in any 30 days (SPEND_CAP_*_USD). */
  aiFirstYearUsd: 25,
  aiFirstMonthUsd: 3,
  /** What each added person adds to the limit everybody on the plan shares (SPEND_CAP_ADDED_*_USD): the same 12 percent a month. */
  aiAddedYearUsd: 15,
  aiAddedMonthUsd: 1.8,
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
