// The pace the site and the app tell people (packages/brand PACE) must be the pace the agent works at by default.

import { expect, it } from 'vitest'
import { readConfig } from '@sepia/agent'
import { PACE, PACE_NOTE } from '../../../packages/brand/src/plans.ts'

it('the published pace is the agent\'s default pace', () => {
  const config = readConfig({})
  expect(PACE.yearly).toEqual({ lettersPerDay: config.lettersPerDay, formsPerDay: config.formsPerDay })
  expect(PACE.monthly).toEqual({ lettersPerDay: config.lettersPerDayMonthly, formsPerDay: config.formsPerDayMonthly })
  expect(PACE_NOTE).toContain(`sends ${config.lettersPerDay} first letters a day`)
  expect(PACE_NOTE).toContain(`sends ${config.lettersPerDayMonthly} a day`)
})
