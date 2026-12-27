// The one plan's numbers and the sums made from them. What it costs and who it covers is said in packages/brand and
// enforced in apps/api; here only that the pieces fit together.

import { describe, expect, it } from 'vitest'
import { FAMILY_PEOPLE, MAX_PEOPLE, peopleOf, PLAN_NUMBERS, PLAN_SIZES, planPriceUsd, sharedLimitUsd, sizeInWindow } from '../src/index.ts'

describe('the plan', () => {
  it('is sold for one to five people, each added person at the same price', () => {
    expect(PLAN_SIZES).toEqual([1, 2, 3, 4, 5])
    expect(PLAN_SIZES.at(-1)).toBe(MAX_PEOPLE)
    expect(PLAN_SIZES.map(planPriceUsd)).toEqual([69, 109, 149, 189, 229])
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

  it('looks at the bigger size for as long as work from then is in the window', () => {
    const smaller = { people: 2, peopleBefore: 5, beforeAt: 1000 }
    expect(sizeInWindow(smaller, 100, 1050)).toBe(5)
    expect(sizeInWindow(smaller, 100, 1100)).toBe(2)
    expect(sizeInWindow({ people: 3 }, 100, 1050)).toBe(3)
  })
})
