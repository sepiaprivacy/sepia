// One real turn against OpenRouter with a cheap model. Runs only when OPENROUTER_API_KEY is set.

import { describe, expect, it } from 'vitest'
import { createAgentRunner } from '../src/index.ts'
import { call } from '../src/testing/index.ts'
import { setup, USER } from './fixture.ts'

const key = process.env.OPENROUTER_API_KEY

describe.skipIf(!key)('live OpenRouter smoke test', () => {
  it('classifies a real deletion confirmation with the real model', { timeout: 180_000 }, async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '1' } })
    // Day 1 with the scripted model: one letter out.
    s.model.queue(call('send_letters', { count: 1 }))
    await s.runner.runTurn(USER, { type: 'tick' })
    s.advance(86_400_000)
    await s.replyFrom('bigbroker', 'Hello,\n\nThank you for contacting us. We have deleted the personal information associated with your request and opted you out of any sale.\n\nBig Broker Privacy Team')

    const env = { OPENROUTER_API_KEY: key!, AGENT_MODEL: process.env.AGENT_MODEL ?? '', AGENT_MODEL_STRONG: process.env.AGENT_MODEL_STRONG ?? '', LETTERS_PER_DAY: '1', AGENT_MAX_STEPS: '8', AGENT_MAX_COST_USD: '0.05' }
    const live = createAgentRunner({ store: s.store, mail: s.mail, browser: s.browser, env, brokers: s.brokers, now: s.now })
    const res = await live.runTurn(USER, { type: 'inbound', messageId: 'm' })

    expect(res.toolCalls.some((c) => c.tool === 'record_reply' && c.ok)).toBe(true)
    expect((await s.requestFor('bigbroker')).state).toBe('deleted')
    expect(res.costUsd).toBeGreaterThan(0)
    console.log(`live turn: model ${res.model}, $${res.costUsd?.toFixed(5)}, tools ${res.toolCalls.map((c) => c.tool).join(', ')}`)
  })
})
