// The one plan's numbers and the sums made from them. What it costs and who it covers is said in packages/brand and
// enforced in apps/api; here only that the pieces fit together.

import { describe, expect, it } from 'vitest'
import { FAMILY_PEOPLE, MAX_PEOPLE, peopleOf, PLAN_NUMBERS, PLAN_SIZES, planPriceUsd, sharedLimitUsd, biggerInWindow, limitAfterChange } from '../src/index.ts'

describe('the plan', () => {
  it('is sold for one to five people, each added person at the same price', () => {
    expect(PLAN_SIZES).toEqual([1, 2, 3, 4, 5])
    expect(PLAN_SIZES.at(-1)).toBe(MAX_PEOPLE)
    expect(PLAN_SIZES.map(planPriceUsd)).toEqual([69, 118, 167, 216, 265])
  })

  it('carries more AI work with each person, the same part of the year in a month, and never costs what it earns', () => {
    const n = PLAN_NUMBERS
    expect(n.aiAddedMonthUsd / n.aiAddedYearUsd).toBeCloseTo(n.aiFirstMonthUsd / n.aiFirstYearUsd, 10)
    for (const people of PLAN_SIZES) expect(sharedLimitUsd(n.aiFirstYearUsd, n.aiAddedYearUsd, people)).toBeGreaterThan(0)
  })

  it('reads a plan from before sizes: Family was four people, Sepia Privacy one', () => {
    expect([peopleOf('free'), peopleOf('sepia'), peopleOf('family'), peopleOf('sepia', 3), peopleOf('family', null)]).toEqual([0, 1, FAMILY_PEOPLE, 3, 4])
    expect(FAMILY_PEOPLE).toBeLessThanOrEqual(MAX_PEOPLE)
  })

  it('a smaller plan has its own limit, and only what the bigger one paid for comes on top', () => {
    const smaller = { people: 2, peopleBefore: 5, beforeAt: 1000 }
    expect(biggerInWindow(smaller, 100, 1050)).toBe(5)
    expect(biggerInWindow(smaller, 100, 1100)).toBeNull()
    expect(biggerInWindow({ people: 3 }, 100, 1050)).toBeNull()
    expect(biggerInWindow({ people: 4, peopleBefore: 3, beforeAt: 1000 }, 100, 1050)).toBeNull() // grew again
    const year = (people: number) => sharedLimitUsd(25, 15, people)
    const at = (spentBefore: number, now = 1050) => limitAfterChange(year, smaller, 100, now, spentBefore)
    expect([at(0), at(10), at(45), at(80)]).toEqual([40, 50, 85, 85]) // never more than the plan for five had
    expect(at(80, 1100)).toBe(40)
    expect(limitAfterChange(year, { people: 3 }, 100, 1050, 80)).toBe(55)
  })
})
