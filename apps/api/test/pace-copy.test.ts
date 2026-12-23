// The pace the app tells people (packages/brand PACE) must be the pace the agent works at by default.

import { expect, it } from 'vitest'
import { readConfig } from '@sepia/agent'
import { PACE } from '../../../packages/brand/src/plans.ts'

it('the published pace is the agent\'s default pace', () => {
  const config = readConfig({})
  expect(PACE).toEqual({ lettersPerDay: config.lettersPerDay, formsPerDay: config.formsPerDay })
})
