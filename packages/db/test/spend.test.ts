// What one browser run cost, as the ledger records it. Pure: no database.

import { describe, expect, it } from 'vitest'
import { browserRunCost } from '../src/spend.ts'

const run = (over: Partial<Parameters<typeof browserRunCost>[0]>) => ({ outcome: 'submitted', model: 'vision', steps: 10, ...over })

describe('browserRunCost', () => {
  it('takes the cost the browser service reports', () => {
    expect(browserRunCost(run({ costUsd: 0.07 }), 0.01)).toEqual({ usd: 0.07, estimated: false })
  })

  it('estimates from the model steps when no cost came: absent or null, the provider gave no figure', () => {
    expect(browserRunCost(run({}), 0.01)).toEqual({ usd: 0.1, estimated: true })
    expect(browserRunCost(run({ costUsd: null }), 0.02)).toEqual({ usd: 0.2, estimated: true })
  })

  it('does not believe a reported zero for a run that took model steps: stored as $0 it would hide from the caps', () => {
    expect(browserRunCost(run({ costUsd: 0 }), 0.01)).toEqual({ usd: 0.1, estimated: true })
  })

  it('writes nothing for a run that never reached a model', () => {
    expect(browserRunCost(run({ model: '', steps: 0 }), 0.01)).toBeNull()
    expect(browserRunCost(run({ model: '', steps: 0, costUsd: null }), 0.01)).toBeNull()
    expect(browserRunCost(run({ model: '', steps: 0, costUsd: 0 }), 0.01)).toBeNull()
    expect(browserRunCost(run({ steps: 0 }), 0.01)).toBeNull()
    expect(browserRunCost(run({ costUsd: -1, steps: 0 }), 0.01)).toBeNull()
  })
})
