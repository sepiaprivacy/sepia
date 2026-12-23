// Money inside the agent: what each model run and browser run cost goes into the spend ledger, the caps stop AI work
// for one profile without stopping its letters, a turn that keeps failing backs off, and a monthly plan works at the
// monthly pace.

import { newRequest } from '@sepia/core'
import { describe, expect, it } from 'vitest'
import { FillResult, SearchResult } from '@sepia/contracts'
import { checkBudget, checkScanBudget, SPEND_CAP_EVENT } from '../src/budget.ts'
import { readConfig } from '../src/config.ts'
import { BROWSER_TOOL_NAMES, OVER_BUDGET } from '../src/tools.ts'
import { call, say } from '../src/testing/index.ts'
import { createAgentRunner } from '../src/index.ts'
import { DAY, USER, firstLetters, setup } from './fixture.ts'

const HOUR = 3_600_000

describe('the spend ledger', () => {
  it('records what a turn\'s model calls cost, and each browser run with its request and broker', async () => {
    const s = setup({ fill: () => ({ outcome: 'submitted', costUsd: 0.07, steps: 9, model: 'vision' }) })
    // First letters go out by code: no model run, so nothing in the ledger.
    await firstLetters(s, 4)
    expect(s.store.spend).toEqual([])

    // A reply asks for the web form. Reading it is a model run; the fill is a browser run, charged to the request and
    // the broker.
    const id = await s.replyFrom('acme', 'Please use our online privacy form.')
    const acme = await s.requestFor('acme')
    s.model.queue({ ...call('read_inbox'), costUsd: 0.002 }, call('record_reply', { messageId: id, kind: 'wants_form', quote: 'Please use our online privacy form.' }), call('fill_form', { ref: acme.ref }), { ...say('Done.'), costUsd: 0.001 })
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    const turns = s.store.spend.filter((x) => x.kind === 'turn')
    expect(turns).toEqual([expect.objectContaining({ userId: USER, kind: 'turn', model: 'cheap', outcome: 'done', steps: 4 })])
    expect(turns[0]!.usd).toBeCloseTo(0.003, 6)
    const form = s.store.spend.find((x) => x.kind === 'form')!
    expect(form).toMatchObject({ userId: USER, model: 'vision', usd: 0.07, estimated: false, outcome: 'submitted', steps: 9, ref: acme.ref, target: 'acme' })
  })

  it('estimates a browser run that reports no cost from its steps, and says it is an estimate', async () => {
    const s = setup({ fill: () => ({ outcome: 'failed', steps: 12, model: 'vision' }) })
    await firstLetters(s, 4)
    const id = await s.replyFrom('acme', 'Please use our online privacy form.')
    const acme = await s.requestFor('acme')
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: id, kind: 'wants_form', quote: 'Please use our online privacy form.' }), call('fill_form', { ref: acme.ref }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    const forms = s.store.spend.filter((x) => x.kind === 'form')
    // One try (a second in the same turn needs a stronger browser model), 12 steps at the assumed cent a step.
    expect(forms).toHaveLength(1)
    expect(forms[0]).toMatchObject({ estimated: true, outcome: 'failed' })
    expect(forms[0]!.usd).toBeCloseTo(0.12, 6)
  })

  it('a browser run whose cost the provider did not give (null) is accepted and stored as an estimate', async () => {
    // The browser service sends null, not nothing, when the provider reported no cost. A schema that refused it
    // would throw the whole result away, and a form that was really submitted would be recorded as failed and sent again.
    const run = { outcome: 'submitted', finalUrl: null, screenshot: null, notes: '', steps: 8, model: 'vision', seconds: 3, costUsd: null }
    expect(FillResult.safeParse(run).success).toBe(true)
    expect(SearchResult.safeParse({ ...run, outcome: 'none', candidates: [] }).success).toBe(true)

    const s = setup({ fill: () => ({ outcome: 'submitted', steps: 8, model: 'vision', costUsd: null }) })
    await firstLetters(s, 4)
    const id = await s.replyFrom('acme', 'Please use our online privacy form.')
    const acme = await s.requestFor('acme')
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: id, kind: 'wants_form', quote: 'Please use our online privacy form.' }), call('fill_form', { ref: acme.ref }), say('Done.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    const forms = s.store.spend.filter((x) => x.kind === 'form')
    expect(forms).toHaveLength(1)
    expect(forms[0]).toMatchObject({ estimated: true, outcome: 'submitted', steps: 8 })
    expect(forms[0]!.usd).toBeCloseTo(0.08, 6)
    expect(await s.requestFor('acme')).toMatchObject({ state: 'sent', channel: 'form' })
  })

  it('a ledger write that fails does not lose the browser run: the form is still recorded as submitted, once', async () => {
    const s = setup({ fill: () => ({ outcome: 'submitted', steps: 8, model: 'vision', costUsd: 0.05 }) })
    await firstLetters(s, 4)
    const id = await s.replyFrom('acme', 'Please use our online privacy form.')
    const acme = await s.requestFor('acme')
    // The ledger is down: neither the browser run's row nor the model run's row can be written.
    s.store.addBrowserSpend = async () => {
      throw new Error('ledger down')
    }
    s.store.addSpend = async () => {
      throw new Error('ledger down')
    }
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: id, kind: 'wants_form', quote: 'Please use our online privacy form.' }), call('fill_form', { ref: acme.ref }), say('Done.'))
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    expect(res.toolCalls.at(-1)).toMatchObject({ tool: 'fill_form', ok: true })
    expect(s.browser.calls).toHaveLength(1)
    expect(s.store.formRuns.filter((f) => f.ref === acme.ref).map((f) => f.result.outcome)).toEqual(['submitted'])
    expect(await s.requestFor('acme')).toMatchObject({ state: 'sent', channel: 'form' })
    // And the failure is reported, not swallowed.
    expect(s.logged.map((l) => l.msg)).toEqual(['spend not recorded', 'spend not recorded'])
  })

  it('writes no row for a browser run that never reached a model', async () => {
    const s = setup()
    s.browser.fill = async () => {
      throw new Error('browser service unreachable')
    }
    await firstLetters(s, 4)
    const id = await s.replyFrom('acme', 'Please use our online privacy form.')
    const acme = await s.requestFor('acme')
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: id, kind: 'wants_form', quote: 'Please use our online privacy form.' }), call('fill_form', { ref: acme.ref }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    expect(s.store.spend.filter((x) => x.kind === 'form')).toHaveLength(0)
  })
})

describe('spend caps', () => {
  it('defaults: $3 in 30 days and $25 in 12 months per profile, and a stop for the whole service per day', () => {
    expect(readConfig({}).caps).toEqual({ monthUsd: 3, yearUsd: 25, globalDayUsd: 20, scanShare: 0.5 })
    expect(readConfig({ SPEND_CAP_MONTH_USD: '5', SPEND_CAP_YEAR_USD: '40', SPEND_CAP_GLOBAL_DAY_USD: '100', SPEND_CAP_SCAN_SHARE: '0.25' }).caps).toEqual({ monthUsd: 5, yearUsd: 40, globalDayUsd: 100, scanShare: 0.25 })
    expect(readConfig({ SPEND_CAP_SCAN_SHARE: '7' }).caps.scanShare).toBe(1)
  })

  it('scans have their own share of each cap: at the share scanning stops and everything else has room', async () => {
    const s = setup()
    const caps = readConfig({}).caps
    // Forms and turns do not count against the scans' share.
    await s.store.addSpend!(USER, { kind: 'form', model: 'vision', usd: 1.4 })
    await s.store.addSpend!(USER, { kind: 'scan', model: 'vision', usd: 1.44 })
    expect(await checkScanBudget(s.store, caps, USER, s.now())).toMatchObject({ stop: null, share: null })
    // Half of $3: one more search, or the research that follows a scan, reaches it.
    await s.store.addSpend!(USER, { kind: 'research', model: 'cheap', usd: 0.06 })
    expect(await checkScanBudget(s.store, caps, USER, s.now())).toMatchObject({ stop: null, share: 'month' })
    expect((await checkBudget(s.store, caps, USER, s.now())).stop).toBeNull()
    expect((await checkScanBudget(s.store, { ...caps, scanShare: 1 }, USER, s.now())).share).toBeNull()
    // The year: twelve months of scanning at the monthly share would be $18, more than half of $25.
    s.advance(31 * DAY)
    expect((await checkScanBudget(s.store, caps, USER, s.now())).share).toBeNull()
    await s.store.addSpend!(USER, { kind: 'scan', model: 'vision', usd: 11 })
    s.advance(31 * DAY)
    expect(await checkScanBudget(s.store, caps, USER, s.now())).toMatchObject({ stop: null, share: 'year' })
    // Over the whole cap it is the profile's stop that is named, as for all AI work.
    await s.store.addSpend!(USER, { kind: 'form', model: 'vision', usd: 3 })
    expect(await checkScanBudget(s.store, caps, USER, s.now())).toMatchObject({ stop: 'month', share: null })
  })

  it('after a scan used the scans\' whole share, a broker\'s reply is still read and a due form is still filled', async () => {
    const s = setup({ fill: () => ({ outcome: 'submitted', steps: 9, model: 'vision', costUsd: 0.07 }) })
    await firstLetters(s, 4)
    // A full scan at the measured price would be 43 searches of 6 cents. It stops at its share: 25 of them.
    const caps = readConfig(s.env).caps
    let searches = 0
    while (!(await checkScanBudget(s.store, caps, USER, s.now())).share) {
      await s.store.addSpend!(USER, { kind: 'scan', model: 'vision', usd: 0.06 })
      searches++
    }
    expect(searches).toBe(25)

    const deleted = await s.replyFrom('bigbroker', 'We have deleted your data.')
    const form = await s.replyFrom('acme', 'Please use our online privacy form.')
    const acme = await s.requestFor('acme')
    s.model.queue(
      call('read_inbox'),
      call('record_reply', { messageId: deleted, kind: 'deleted', quote: 'We have deleted your data.' }),
      call('record_reply', { messageId: form, kind: 'wants_form', quote: 'Please use our online privacy form.' }),
      call('fill_form', { ref: acme.ref }),
      say('Done.'),
      // A reply that closes a request is read a second time before anything changes.
      call('read_inbox'),
      call('record_reply', { messageId: deleted, kind: 'deleted', quote: 'We have deleted your data.' }),
      say('Done.'),
    )
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: deleted })
    expect(res.toolCalls.map((c) => [c.tool, c.ok])).toEqual([['read_inbox', true], ['record_reply', true], ['record_reply', true], ['fill_form', true], ['read_inbox', true], ['record_reply', true]])
    expect((await s.requestFor('bigbroker')).state).toBe('deleted')
    expect(await s.requestFor('acme')).toMatchObject({ state: 'sent', channel: 'form' })
    expect(s.store.events.filter((e) => e.kind === SPEND_CAP_EVENT)).toHaveLength(0)
  })

  it('counts each window and names the cap that stopped the work', async () => {
    const s = setup()
    const caps = { monthUsd: 3, yearUsd: 25, globalDayUsd: 20, scanShare: 0.5 }
    await s.store.addSpend!(USER, { kind: 'form', model: 'vision', usd: 2.5 })
    expect((await checkBudget(s.store, caps, USER, s.now())).stop).toBeNull()
    await s.store.addSpend!(USER, { kind: 'form', model: 'vision', usd: 0.5 })
    expect(await checkBudget(s.store, caps, USER, s.now())).toMatchObject({ stop: 'month', monthUsd: 3 })
    // 31 days later the month has room again; the year remembers.
    s.advance(31 * DAY)
    expect(await checkBudget(s.store, caps, USER, s.now())).toMatchObject({ stop: null, monthUsd: 0, yearUsd: 3 })
    await s.store.addSpend!(USER, { kind: 'scan', model: 'vision', usd: 22 })
    expect((await checkBudget(s.store, caps, USER, s.now())).stop).toBe('year')
    // Someone else is over nothing of their own, but the service's day is spent: everyone waits.
    expect((await checkBudget(s.store, caps, 'u2', s.now())).stop).toBe('global_day')
    expect((await checkBudget(s.store, { ...caps, globalDayUsd: 0 }, 'u2', s.now())).stop).toBeNull()
  })

  it('over the cap: no model and no browser for that profile, but first letters still go out and the person is told once', async () => {
    const s = setup()
    await s.store.addSpend!(USER, { kind: 'form', model: 'vision', usd: 3 })
    const id = await s.store.deliver(USER, { ...(await anyMail(s)), text: 'x' }) // unverified mail is still set aside by code
    const res = await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.model.requests).toHaveLength(0)
    expect(s.browser.calls).toHaveLength(0)
    // The day's letters went out by code, logged like any tool call.
    expect(s.mail.sent).toHaveLength(4)
    expect(res.toolCalls.map((c) => [c.tool, c.ok])).toEqual([['send_letters', true]])
    expect(res.costUsd).toBeNull()
    expect(s.store.messages.find((m) => m.id === id)!.handled).toBe(true)
    const told = s.store.events.filter((e) => e.kind === SPEND_CAP_EVENT)
    expect(told).toHaveLength(1)
    expect(told[0]!.summary).toContain('Letters and deadlines continue')

    // The same day again: nothing more is spent and the person is not told twice.
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.model.requests).toHaveLength(0)
    expect(s.store.events.filter((e) => e.kind === SPEND_CAP_EVENT)).toHaveLength(1)
    // It still wakes tomorrow for the next letters.
    expect(s.store.wakes.some((w) => w.trigger.type === 'tick' && w.at > s.now())).toBe(true)
  })

  it('over the cap, a reply waits unread and its broker is not sent a reminder', async () => {
    const s = setup()
    await firstLetters(s, 4)
    const big = await s.requestFor('bigbroker')
    await s.replyFrom('bigbroker', 'We have deleted your data.')
    await s.store.addSpend!(USER, { kind: 'form', model: 'vision', usd: 3 })
    s.advance(big.dueAt! - s.now() + DAY)
    await s.store.addSpend!(USER, { kind: 'form', model: 'vision', usd: 3 })
    const before = s.mail.sent.length
    await s.runner.runTurn(USER, { type: 'tick' })
    const reminders = s.mail.sent.slice(before).filter((m) => m.subject.startsWith('Reminder: '))
    // The three that never answered get their reminder; Big Broker, whose answer is waiting, does not.
    expect(reminders.some((m) => m.to === 'privacy@bigbroker.com')).toBe(false)
    expect(reminders.some((m) => m.to === 'privacy@peoplefind.com')).toBe(true)
    expect((await s.requestFor('bigbroker')).escalation).toBe(0)
  })

  it('a cap reached in the middle of a turn stops the next browser run before anything is recorded', async () => {
    const s = setup({ fill: () => ({ outcome: 'failed', steps: 10, model: 'vision', costUsd: 4 }) })
    await firstLetters(s, 4)
    const a = await s.replyFrom('acme', 'Please use our online privacy form.')
    const b = await s.replyFrom('datacorp', 'Please use our online privacy form.')
    const [acme, datacorp] = [await s.requestFor('acme'), await s.requestFor('datacorp')]
    s.model.queue(
      call('read_inbox'),
      call('record_reply', { messageId: a, kind: 'wants_form', quote: 'Please use our online privacy form.' }),
      call('record_reply', { messageId: b, kind: 'wants_form', quote: 'Please use our online privacy form.' }),
      call('fill_form', { ref: acme.ref }), // one try at $4: over the $3 cap
      call('fill_form', { ref: datacorp.ref }),
    )
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: a })
    expect(s.browser.calls).toHaveLength(1)
    expect(res.toolCalls.at(-1)).toMatchObject({ tool: 'fill_form', ok: false })
    expect(s.store.events.at(-1)!.summary).toContain('spend cap')
    // The form that was never tried has no failed run against it, so it is not pushed back by the retry schedule.
    expect(s.store.formRuns.filter((f) => f.ref === datacorp.ref)).toHaveLength(0)
  })

  it('every tool that runs the browser checks the cap first', async () => {
    const s = setup()
    const { ALL_TOOLS } = await import('../src/tools.ts')
    const turn = { userId: USER, store: s.store, mail: s.mail, browser: s.browser, brokers: s.brokers, config: readConfig(s.env), profile: await s.profile(), now: s.now(), seen: new Map(), handled: new Set<string>(), deferred: new Set<string>(), setAside: {}, escalate: null, only: null, wakes: [], asked: 0, removal: true, overBudget: async () => true }
    const args: Record<(typeof BROWSER_TOOL_NAMES)[number], Record<string, unknown>> = {
      fill_form: { ref: 'req-1' },
      open_verification_link: { ref: 'req-1', url: 'https://acme-data.com/verify?t=1' },
      people_search_opt_out: { listingId: 'lst_1' },
      open_people_search_link: { messageId: 'm1', url: 'https://www.spokeo.com/optout/confirm?t=1' },
    }
    for (const name of BROWSER_TOOL_NAMES) {
      const t = ALL_TOOLS.find((x) => x.name === name)!
      expect(await t.run(t.schema.parse(args[name]), turn), name).toMatchObject({ ok: false, result: OVER_BUDGET })
    }
    expect(s.browser.calls).toHaveLength(0)
  })
})

describe('a turn that keeps being cut short', () => {
  it('is retried after 1, 2 and 4 hours, then not until the daily check', async () => {
    // A turn the model runs in: the person wrote a note. (Nothing else is due: the first letters are not approved yet.)
    const s = setup({ approved: false, env: { AGENT_MAX_STEPS: '1' } })
    const retries: number[] = []
    for (let i = 0; i < 5; i++) {
      // The model never finishes within its one step.
      s.model.always(() => call('next_steps'))
      const before = s.store.wakes.length
      await s.runner.runTurn(USER, { type: 'user', note: 'Please check my requests.' })
      const wake = s.store.wakes.slice(before).find((w) => w.trigger.type === 'tick')
      if (!wake) break
      retries.push(wake.at - s.now())
      s.advance(wake.at - s.now())
    }
    expect(retries).toEqual([HOUR, 2 * HOUR, 4 * HOUR])
    expect(s.store.events.filter((e) => e.kind === 'agent_budget')).toHaveLength(4)
  })
})

describe('pacing by how the plan is paid', () => {
  const run = async (period: 'monthly' | 'yearly' | null) => {
    const s = setup({ env: { LETTERS_PER_DAY: '4', LETTERS_PER_DAY_MONTHLY: '2' } })
    const runner = createAgentRunner({ store: s.store, mail: s.mail, browser: s.browser, env: s.env, harness: s.model.harness, brokers: s.brokers, now: s.now, plan: async () => ({ removal: true, period }) })
    // The day's letters go out by code, at the pace of the plan. No model is asked how many.
    await runner.runTurn(USER, { type: 'tick' })
    expect(s.model.requests).toHaveLength(0)
    return s.mail.sent.length
  }

  it('a monthly plan sends its smaller share each day; a yearly plan, or no bought plan, the full day', async () => {
    expect(await run('monthly')).toBe(2)
    expect(await run('yearly')).toBe(4)
    expect(await run(null)).toBe(4)
  })

  it('whatever the pace, the most-requested brokers hear first, also when drafts were written at onboarding', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '2' } })
    // As onboarding seeds them: one draft per broker, which the store hands back in id order (acme first).
    for (const [n, id] of ['acme', 'bigbroker', 'datacorp', 'peoplefind', 'smallfry'].entries()) await s.store.saveRequest(USER, newRequest(`req-0000000${n}`, id, 'us-ca', 'email'))
    await firstLetters(s, 2)
    expect(s.mail.sent.map((m) => m.to)).toEqual(['privacy@bigbroker.com', 'privacy@peoplefind.com'])
  })

  it('the monthly pace defaults to 3 letters and 1 form a day and is never faster than the yearly pace', () => {
    expect(readConfig({})).toMatchObject({ lettersPerDay: 20, formsPerDay: 5, lettersPerDayMonthly: 3, formsPerDayMonthly: 1 })
    expect(readConfig({ LETTERS_PER_DAY: '2', LETTERS_PER_DAY_MONTHLY: '50', FORMS_PER_DAY: '0' })).toMatchObject({ lettersPerDayMonthly: 2, formsPerDayMonthly: 0 })
  })
})

describe('a profile deleted while its turn runs', () => {
  it('stops at the next tool call: nothing more is sent or recorded', async () => {
    const s = setup()
    await firstLetters(s, 4)
    const id = await s.replyFrom('peoplefind', 'Please reply with a copy of your driver\'s license.')
    const before = { sent: s.mail.sent.length, events: s.store.events.filter((e) => e.kind.startsWith('agent.')).length }
    s.model.queue(
      () => {
        s.store.profiles.delete(USER) // the person deletes their account while the model is thinking
        return call('read_inbox')
      },
      call('record_reply', { messageId: id, kind: 'wants_id', quote: 'a copy of your driver\'s license' }),
    )
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    // No tool ran: nothing was read, recorded or answered, and nothing was written under the id that is gone.
    expect(s.mail.sent).toHaveLength(before.sent)
    expect(res.toolCalls).toEqual([])
    expect(s.store.events.filter((e) => e.kind.startsWith('agent.'))).toHaveLength(before.events)
  })
})

async function anyMail(s: ReturnType<typeof setup>) {
  const { inbound } = await import('../src/testing/index.ts')
  return inbound({ from: 'someone@evil.example', to: (await s.profile()).replyTo, subject: 'hello', text: 'hi', at: s.now() })
}
