// Billing inside the agent: without a plan that includes removal, nothing is sent, submitted or opted out, whatever
// the model asks for. The API decides the plan (apps/api/src/billing.ts) and hands the answer in as `removal`.

import { describe, expect, it } from 'vitest'
import { readConfig } from '../src/config.ts'
import { ALL_TOOLS, NO_PLAN, REMOVAL_TOOL_NAMES, STOPPED } from '../src/tools.ts'
import type { Turn } from '../src/turn.ts'
import { call } from '../src/testing/index.ts'
import { DAY, setup, USER } from './fixture.ts'

const ARGS: Record<(typeof REMOVAL_TOOL_NAMES)[number], Record<string, unknown>> = {
  send_letters: { count: 3 },
  record_reply: { messageId: 'm1', kind: 'deleted', quote: 'We deleted it.' },
  fill_form: { ref: 'req-1' },
  open_verification_link: { ref: 'req-1', url: 'https://acme-data.com/verify?t=1' },
  people_search_opt_out: { listingId: 'lst_1' },
  open_people_search_link: { messageId: 'm1', url: 'https://www.spokeo.com/optout/confirm?t=1' },
}

describe('billing in the agent', () => {
  it('every removal tool refuses without a plan, before touching mail, the browser or the store', async () => {
    const s = setup()
    const turn: Turn = {
      userId: USER,
      store: s.store,
      mail: s.mail,
      browser: s.browser,
      brokers: s.brokers,
      config: readConfig(s.env),
      profile: await s.profile(),
      now: s.now(),
      seen: new Map(),
      handled: new Set(),
      setAside: {},
      escalate: null,
      only: null,
      wakes: [],
      asked: 0,
      removal: false,
    }
    for (const name of REMOVAL_TOOL_NAMES) {
      const t = ALL_TOOLS.find((x) => x.name === name)!
      expect(t, name).toBeDefined()
      const out = await t.run(t.schema.parse(ARGS[name]), turn)
      expect(out, name).toMatchObject({ ok: false, result: NO_PLAN })
    }
    expect(s.mail.sent).toHaveLength(0)
    expect(s.browser.calls).toHaveLength(0)
    expect(await s.store.listRequests(USER)).toHaveLength(0)
    // The rest of the toolbox (what is due, questions, wake-ups) is not removal and still works.
    expect((await ALL_TOOLS.find((x) => x.name === 'next_steps')!.run({}, turn)).ok).toBe(true)
  })

  it('a person who stops Sepia while a turn is running: every later sending tool refuses, at once', async () => {
    const s = setup()
    let stopped = false
    const turn: Turn = {
      userId: USER,
      store: s.store,
      mail: s.mail,
      browser: s.browser,
      brokers: s.brokers,
      config: readConfig(s.env),
      profile: await s.profile(),
      now: s.now(),
      seen: new Map(),
      handled: new Set(),
      setAside: {},
      escalate: null,
      only: null,
      wakes: [],
      asked: 0,
      removal: true,
      // What the API passes: the profile exists, is not paused and has an authorization in force.
      stillAllowed: async () => !stopped,
    }
    const send = ALL_TOOLS.find((x) => x.name === 'send_letters')!
    expect((await send.run(send.schema.parse({ count: 1 }), turn)).ok).toBe(true)
    expect(s.mail.sent).toHaveLength(1)
    // Paused, authorization withdrawn or account deleted, mid-turn.
    stopped = true
    for (const name of REMOVAL_TOOL_NAMES) {
      const t = ALL_TOOLS.find((x) => x.name === name)!
      expect(await t.run(t.schema.parse(ARGS[name]), turn), name).toMatchObject({ ok: false, result: STOPPED })
    }
    expect(s.mail.sent).toHaveLength(1)
    expect(s.browser.calls).toHaveLength(0)
  })

  it('stopping in the middle of a batch of letters: the letter being sent is the last one', async () => {
    const s = setup()
    const turn: Turn = {
      userId: USER,
      store: s.store,
      mail: s.mail,
      browser: s.browser,
      brokers: s.brokers,
      config: readConfig(s.env),
      profile: await s.profile(),
      now: s.now(),
      seen: new Map(),
      handled: new Set(),
      setAside: {},
      escalate: null,
      only: null,
      wakes: [],
      asked: 0,
      removal: true,
      // The person pauses, withdraws or deletes right after the first letter of the batch left.
      stillAllowed: async () => s.mail.sent.length < 1,
    }
    const send = ALL_TOOLS.find((x) => x.name === 'send_letters')!
    const out = await send.run(send.schema.parse({ count: 3 }), turn)
    expect(s.mail.sent).toHaveLength(1)
    expect(out.ok).toBe(false)
    expect(out.result).toContain(STOPPED)
    // Nothing was written for the letters that did not go: no draft rows under an id that may be gone.
    expect((await s.store.listRequests(USER)).map((r) => r.state)).toEqual(['sent'])
  })

  it('stopping while overdue reminders go out: the rest are not sent and no model run follows', async () => {
    let allowed = () => true
    const s = setup({ active: () => allowed() })
    s.model.queue(call('send_letters', { count: 4 }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent).toHaveLength(4)
    const due = Math.max(...(await s.store.listRequests(USER)).map((r) => r.dueAt!))
    s.advance(due - s.now() + DAY)

    // Four reminders are due. The person stops Sepia as the first one leaves.
    allowed = () => s.mail.sent.length < 5
    const asked = s.model.requests.length
    s.model.queue(call('send_letters', { count: 4 }))
    const res = await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent).toHaveLength(5)
    expect((await s.store.listRequests(USER)).filter((r) => r.escalation === 1)).toHaveLength(1)
    expect(s.model.requests.length).toBe(asked)
    expect(res).toMatchObject({ toolCalls: [], nextWakeAt: null })
  })

  it('a turn without a plan sends nothing, runs no model and holds deadlines until a plan starts', async () => {
    let paid = true
    const s = setup({ removal: () => paid })
    s.model.queue(call('send_letters', { count: 1 }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent).toHaveLength(1)
    const big = await s.requestFor('bigbroker')

    // The plan ends; the legal deadline passes.
    paid = false
    s.advance(big.dueAt! - s.now() + DAY)
    const asked = s.model.requests.length
    s.model.queue(call('send_letters', { count: 4 }))
    const res = await s.runner.runTurn(USER, { type: 'tick' })
    expect(res.toolCalls).toEqual([])
    expect(s.model.requests.length).toBe(asked)
    expect(s.mail.sent).toHaveLength(1) // no reminder, no new letters
    expect((await s.requestFor('bigbroker')).state).toBe(big.state)
    expect(s.store.events.some((e) => e.kind === 'agent_no_plan')).toBe(true)

    // Paid again: the reminder that was held goes out.
    paid = true
    s.model.queue()
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent.length).toBeGreaterThan(1)
    expect(s.mail.sent.slice(1).some((m) => m.subject.includes(big.ref))).toBe(true)
    expect((await s.requestFor('bigbroker')).escalation).toBeGreaterThan(big.escalation)
  })

  it('no removal callback (self-hosted, tests): removal is on', async () => {
    const s = setup()
    s.model.queue(call('send_letters', { count: 1 }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent).toHaveLength(1)
  })
})
