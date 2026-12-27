// Money inside the agent: what each model run and browser run cost goes into the spend ledger, the caps stop AI work
// for one profile without stopping its letters, a turn that keeps failing backs off, and a monthly plan works at the
// monthly pace.

import { newRequest, PLAN_NUMBERS, PLAN_SIZES, REMOVAL_WORK_USD, sharedLimitUsd } from '@sepia/core'
import { describe, expect, it } from 'vitest'
import { FillResult, SearchResult } from '@sepia/contracts'
import { checkBudget, checkScanBudget, HOUSEHOLD_KEPT, noteScanShare, roomInShared, SCAN_CAP_EVENT, SPEND_CAP_EVENT, type SharedLimit } from '../src/budget.ts'
import { readConfig } from '../src/config.ts'
import { BROWSER_TOOL_NAMES, OVER_BUDGET } from '../src/tools.ts'
import { call, say } from '../src/testing/index.ts'
import { createAgentRunner, removalWaitingUsd } from '../src/index.ts'
import { DAY, TEST_CAPS, USER, firstLetters, setup } from './fixture.ts'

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
    // One try (a second in the same turn needs a stronger browser model), 12 steps at the default of a cent a step.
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
  it('defaults: the plan\'s own numbers, and a stop for the whole service per day', () => {
    expect(readConfig({}).caps).toEqual({ monthUsd: 11, yearUsd: 40, addedMonthUsd: 11, addedYearUsd: 35, globalDayUsd: 20, scanShare: 0.3 })
    expect(readConfig({}).caps).toMatchObject({ monthUsd: PLAN_NUMBERS.aiFirstMonthUsd, yearUsd: PLAN_NUMBERS.aiFirstYearUsd, addedMonthUsd: PLAN_NUMBERS.aiAddedMonthUsd, addedYearUsd: PLAN_NUMBERS.aiAddedYearUsd, scanShare: PLAN_NUMBERS.aiScanShare })
    expect(readConfig({ SPEND_CAP_MONTH_USD: '5', SPEND_CAP_YEAR_USD: '30', SPEND_CAP_GLOBAL_DAY_USD: '100', SPEND_CAP_SCAN_SHARE: '0.25' }).caps).toMatchObject({ monthUsd: 5, yearUsd: 30, globalDayUsd: 100, scanShare: 0.25 })
    expect(readConfig({ SPEND_CAP_ADDED_MONTH_USD: '2', SPEND_CAP_ADDED_YEAR_USD: '20' }).caps).toMatchObject({ addedMonthUsd: 2, addedYearUsd: 20 })
    expect(readConfig({ SPEND_CAP_SCAN_SHARE: '7' }).caps.scanShare).toBe(1)
  })

  it('a loop that spends all it may every day still needs more than 90 days to empty the year, for one person and for five', async () => {
    const { globalDayUsd: _, ...rest } = readConfig({}).caps
    const caps = { ...rest, globalDayUsd: 0 }
    for (const people of PLAN_SIZES) {
      const s = setup()
      const ids = PLAN_SIZES.slice(0, people).map((n) => `u${n}`)
      const home: SharedLimit | null = people > 1 ? { payerId: 'u1', memberIds: ids, people } : null
      if (home) ids.forEach((id) => s.store.payers.set(id, 'u1'))
      let days = 0
      const stops = async () => (await Promise.all(ids.map((id) => checkBudget(s.store, caps, id, s.now(), home)))).map((b) => b.stop)
      while (!(await stops()).every((x) => x === 'year' || x === 'household_year')) {
        for (const id of ids) while ((await checkBudget(s.store, caps, id, s.now(), home)).stop === null) await s.store.addSpend!(id, { kind: 'form', model: 'vision', usd: 0.5 })
        s.advance(DAY)
        days++
      }
      expect(days, `${people} people`).toBeGreaterThanOrEqual(90)
    }
  })

  it('removal comes first: a site is searched again only with money that waiting removal does not need', async () => {
    const s = setup()
    const caps = readConfig({}).caps // $11 in 30 days, $40 in a year
    const again = (ownUsd: number) => checkScanBudget(s.store, caps, USER, s.now(), null, { ownUsd, planUsd: ownUsd })
    expect(await again(0)).toMatchObject({ share: null, forRemoval: false })
    // Forty-five web forms are due. With $1 spent there is room for them and for a search, with $2 there is not.
    const forms = 45 * REMOVAL_WORK_USD.form
    await s.store.addSpend!(USER, { kind: 'form', model: 'vision', usd: 1 })
    expect((await again(forms)).share).toBeNull()
    await s.store.addSpend!(USER, { kind: 'form', model: 'vision', usd: 1 })
    expect(await again(forms)).toMatchObject({ stop: null, share: 'month', forRemoval: true })
    // A site that was never searched is part of the cleanup: nothing can be removed before it is found.
    expect(await checkScanBudget(s.store, caps, USER, s.now())).toMatchObject({ share: null })
    // Nothing is waiting, and the last part of the limit is still kept for what comes tomorrow.
    await s.store.addSpend!(USER, { kind: 'form', model: 'vision', usd: 8.4 })
    expect((await again(0)).share).toBeNull()
    await s.store.addSpend!(USER, { kind: 'form', model: 'vision', usd: 0.1 })
    expect(await again(0)).toMatchObject({ stop: null, share: 'month', forRemoval: true })
    expect((await checkBudget(s.store, caps, USER, s.now())).stop).toBeNull()
    // The person is told what goes first, and once in 30 days at most.
    await noteScanShare(s.store, USER, await again(0), s.now())
    s.advance(20 * DAY)
    await noteScanShare(s.store, USER, { ...(await again(0)), share: 'month', forRemoval: true }, s.now())
    const told = s.store.events.filter((e) => e.kind === SCAN_CAP_EVENT)
    expect(told).toHaveLength(1)
    expect(told[0]!.summary).toBe('Searching people-search sites again waits, because removal comes first: what is left of the AI limit for the last 30 days is kept for reading replies, web forms and opt-outs. The sites are searched when there is room again.')
  })

  it('one person\'s searching again also gives way to removal that waits for the others on the plan', async () => {
    const s = setup()
    const caps = readConfig(TEST_CAPS).caps
    const two: SharedLimit = { payerId: USER, memberIds: [USER, 'u2'], people: 2 } // $4.80 together in 30 days
    s.store.payers.set(USER, USER).set('u2', USER)
    await s.store.addSpend!('u2', { kind: 'form', model: 'vision', usd: 2 })
    const again = (planUsd: number) => checkScanBudget(s.store, caps, USER, s.now(), two, { ownUsd: 0, planUsd })
    expect((await again(1)).share).toBeNull()
    expect(await again(3)).toMatchObject({ stop: null, share: 'household_month', forRemoval: true })
  })

  it('scans of everybody together may use their part of the service\'s day, and removal has the rest', async () => {
    const s = setup()
    const caps = readConfig({}).caps // $20 a day, 30 percent of it for scans
    for (const id of ['a', 'b']) await s.store.addSpend!(id, { kind: 'scan', model: 'vision', usd: 3 })
    const b = await checkScanBudget(s.store, caps, USER, s.now())
    expect(b).toMatchObject({ stop: null, share: 'global_day' })
    // Not something to tell a person: it is the operator's limit, and gone tomorrow.
    await noteScanShare(s.store, USER, b, s.now())
    expect(s.store.events).toHaveLength(0)
    s.advance(DAY)
    expect((await checkScanBudget(s.store, caps, USER, s.now())).share).toBeNull()
  })

  it('counts what the removal work waiting now will cost, also what waits for another day, and not what is due later', async () => {
    const s = setup({ env: { FORMS_PER_DAY: '1' } })
    const deps = { store: s.store, env: s.env, brokers: s.brokers }
    const waiting = () => removalWaitingUsd(deps, USER, s.now())
    await firstLetters(s, 4)
    expect(await waiting()).toBe(0) // letters are out, and nobody has answered
    await s.replyFrom('bigbroker', 'We have deleted your data.')
    expect(await waiting()).toBeCloseTo(REMOVAL_WORK_USD.reply, 10)
    // Three brokers want their form. One may be tried today; the money for all three is set aside.
    for (const id of ['acme', 'datacorp', 'peoplefind']) await s.store.saveRequest(USER, { ...(await s.requestFor(id)), state: 'form_needed', channel: 'form' })
    expect(await waiting()).toBeCloseTo(REMOVAL_WORK_USD.reply + 3 * REMOVAL_WORK_USD.form, 10)
    // A form that failed is tried again in days, not now.
    const acme = await s.requestFor('acme')
    await s.store.addFormRun(USER, acme.ref, { outcome: 'failed', finalUrl: null, screenshot: null, notes: '', steps: 1, model: 'vision', seconds: 1 })
    expect(await waiting()).toBeCloseTo(REMOVAL_WORK_USD.reply + 2 * REMOVAL_WORK_USD.form, 10)
    s.store.setProfile({ ...(await s.profile()), paused: true })
    expect(await waiting()).toBe(0)
  })

  it('scans have their own share of each cap: at the share scanning stops and everything else has room', async () => {
    const s = setup()
    const caps = readConfig(TEST_CAPS).caps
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
    // Scans of made-up searches stop at their share of the cap.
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
    const caps = readConfig(TEST_CAPS).caps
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

// One plan for four people: u1 pays, u2 to u4 were added to it. $25 and three times $15 a year, $8.40 a month.
describe('the limit a household shares', () => {
  const HOME = [USER, 'u2', 'u3', 'u4'] as const
  const shared: SharedLimit = { payerId: USER, memberIds: HOME, people: 4 }
  const caps = readConfig(TEST_CAPS).caps
  type S = ReturnType<typeof setup>
  /** Everyone's work is paid by u1's plan from now on. */
  const home = (s: S, ids: readonly string[] = HOME) => ids.forEach((id) => s.store.payers.set(id, USER))
  const spend = (s: S, id: string, usd: number, kind: 'form' | 'scan' = 'form') => s.store.addSpend!(id, { kind, model: 'vision', usd })
  const stopOf = async (s: S, id: string, who: SharedLimit | null = shared) => (await checkBudget(s.store, caps, id, s.now(), who)).stop

  it('grows with each person', () => {
    expect([1, 2, 3, 4, 5].map((n) => sharedLimitUsd(caps.yearUsd, caps.addedYearUsd, n))).toEqual([25, 40, 55, 70, 85])
    expect([1, 2, 3, 4, 5].map((n) => sharedLimitUsd(caps.monthUsd, caps.addedMonthUsd, n))).toEqual([3, 4.8, 6.6, 8.4, 10.2])
    // A limit switched off for one person is off for everybody.
    expect(sharedLimitUsd(0, 15, 4)).toBe(0)
    // People with their own caps full pass it, from two on: that is what the shared limit is for.
    for (const n of [2, 3, 4, 5]) expect(n * caps.yearUsd).toBeGreaterThan(sharedLimitUsd(caps.yearUsd, caps.addedYearUsd, n))
  })

  it('a plan made smaller: what the bigger one paid for does not count against it, and new work has the smaller limit', async () => {
    const s = setup()
    const five = ['u1', 'u2', 'u3', 'u4', 'u5']
    five.forEach((id) => s.store.payers.set(id, USER))
    // A year of work for five people, paid by a plan for five.
    for (const id of five) await spend(s, id, 12)
    s.advance(31 * DAY)
    const two = { payerId: USER, memberIds: [USER, 'u2'], people: 2 }
    // $60 of the last 12 months is over the $40 of a plan for two, but not over what was paid for.
    expect(await stopOf(s, USER, two)).toBe('household_year')
    const changed = { ...two, peopleBefore: 5, beforeAt: s.now() }
    expect(await stopOf(s, USER, changed)).toBeNull()
    // New work has the limit of a plan for two, $4.80 in 30 days, and not the $10.20 of one for five.
    s.advance(DAY)
    await spend(s, USER, 2.4)
    await spend(s, 'u2', 2.3)
    expect(await stopOf(s, USER, changed)).toBeNull()
    await spend(s, 'u2', 0.1)
    expect(await stopOf(s, USER, changed)).toBe('household_month')
    // The same for scans, with their half.
    expect((await checkScanBudget(s.store, caps, USER, s.now(), changed)).stop).toBe('household_month')
    // The year: $60 from before does not count, and never makes more room than the plan for five had.
    s.advance(31 * DAY)
    expect(await stopOf(s, USER, changed)).toBeNull()
    for (const id of [USER, 'u2']) await spend(s, id, 10.1) // $25 on the plan for two, and $85 in the window
    s.advance(31 * DAY)
    expect(await stopOf(s, USER, changed)).toBe('household_year')
  })

  it('adds up what the plan paid for everyone, and stops everyone at the limit', async () => {
    const s = setup()
    home(s)
    for (const id of HOME) await spend(s, id, 2.09)
    for (const id of HOME) expect(await stopOf(s, id), id).toBeNull()
    for (const id of HOME) await spend(s, id, 0.01)
    // $8.40 together, and nobody near their own $3.
    for (const id of HOME) expect(await stopOf(s, id), id).toBe('household_month')
    // A profile on a plan of its own spent the same and goes on: a plan for one has no shared limit.
    await spend(s, 'single', 2.1)
    expect(await stopOf(s, 'single', null)).toBeNull()
    // The window rolls: a month later there is room, and the year still has it all.
    s.advance(31 * DAY)
    expect(await stopOf(s, USER)).toBeNull()
    expect((await s.store.sharedSpend!(USER, 0)).reduce((n, r) => n + r.usd, 0)).toBeCloseTo(8.4, 6)
  })

  it('reaches the year\'s limit at $70, and names the year', async () => {
    const s = setup()
    home(s)
    for (const id of HOME) await spend(s, id, 17.5)
    s.advance(31 * DAY)
    for (const id of HOME) expect(await stopOf(s, id), id).toBe('household_year')
  })

  it('one person, or three, cannot use up what is kept for the fourth', async () => {
    const s = setup()
    home(s)
    // Each person's own cap holds inside the household, so one person alone never gets past $3 of the $8.40.
    await spend(s, 'u2', 3)
    expect(await stopOf(s, 'u2')).toBe('month')
    // Three busy people: the third is stopped while the part kept for the fourth is still there.
    await spend(s, 'u3', 2.4)
    const kept = (8.4 / 4) * HOUSEHOLD_KEPT
    expect(kept).toBeCloseTo(1.05, 10)
    while ((await stopOf(s, USER)) === null) await spend(s, USER, 0.1)
    const total = (await s.store.sharedSpend!(USER, 0)).reduce((n, r) => n + r.usd, 0)
    expect(total).toBeLessThan(8.4)
    expect(await stopOf(s, USER)).toBe('household_month')
    // The fourth has done nothing yet and can use what was kept.
    for (let spent = 0; spent < kept - 0.15; spent += 0.1) {
      expect(await stopOf(s, 'u4')).toBeNull()
      await spend(s, 'u4', 0.1)
    }
  })

  it('the rule itself: a hard stop at the limit, a kept part per member, and no room made by people who left', () => {
    const rows = (o: Record<string, number>) => Object.entries(o).map(([userId, usd]) => ({ userId, usd }))
    const room = (o: Record<string, number>, id: string, ids: readonly string[] = HOME) => roomInShared(60, rows(o), { payerId: USER, memberIds: ids, people: 4 }, id)
    // $60 for four: $7.50 is kept for each.
    expect(room({ u1: 25, u2: 12.4 }, 'u2')).toBe(true) // 37.40 spent + 15 kept for u3 and u4
    expect(room({ u1: 25, u2: 20.1 }, 'u2')).toBe(false) // 45.10 + 15
    expect(room({ u1: 25, u2: 20.1 }, 'u3')).toBe(true)
    // Somebody who left or was deleted spent from the same limit: it is not handed back.
    expect(room({ gone: 25, deleted: 25, u1: 10 }, 'u1')).toBe(false)
    expect(room({ gone: 25, deleted: 25, u1: 5 }, 'u3')).toBe(true)
    // Used up is used up, also for a new person who has spent nothing.
    expect(room({ u1: 20, u2: 20, gone: 20 }, 'u5', [USER, 'u2', 'u5'])).toBe(false)
  })

  it('counts by who paid: joining brings no debt in, leaving takes no money out, and the payer\'s earlier spending counts', async () => {
    const s = setup()
    // Before the household: u1 on a plan of their own, u2 on another.
    await spend(s, USER, 1)
    await spend(s, 'u2', 2.5)
    home(s)
    const byId = async () => Object.fromEntries((await s.store.sharedSpend!(USER, 0)).map((r) => [r.userId, r.usd]))
    expect(await byId()).toEqual({ [USER]: 1 })
    await spend(s, 'u2', 0.4)
    expect(await byId()).toEqual({ [USER]: 1, u2: 0.4 })
    // u2's own cap still knows all of it: joining a household does not start them again from nothing.
    await spend(s, 'u2', 0.1)
    expect(await stopOf(s, 'u2')).toBe('month')
    // u2 leaves and buys a plan. What the household's plan paid stays with the household; the new work does not go there.
    s.store.payers.delete('u2')
    await spend(s, 'u2', 1)
    expect((await byId()).u2).toBeCloseTo(0.5, 10)
    expect(await stopOf(s, 'u2', null)).toBe('month')
  })

  it('scans may use half of the shared limit, and the rest is kept for removal', async () => {
    const s = setup()
    home(s)
    for (const id of HOME) await spend(s, id, 1.05, 'scan') // $4.20 of $8.40
    const b = await checkScanBudget(s.store, caps, 'u4', s.now(), shared)
    expect(b).toMatchObject({ stop: null, share: 'household_month' })
    expect(await stopOf(s, 'u4')).toBeNull()
    await noteScanShare(s.store, 'u4', b, s.now())
    const [line] = s.store.events.filter((e) => e.userId === 'u4' && e.kind === SCAN_CAP_EVENT)
    expect(line!.summary).toBe('People-search scans reached their share of the AI limit your household shares for the last 30 days, so some sites were not searched this time. They go first when there is room again. Reading replies, web forms and opt-outs are not affected.')
    // One person's scans stop at that person's own share first.
    const t = setup()
    home(t)
    await spend(t, 'u2', 1.5, 'scan')
    expect(await checkScanBudget(t.store, caps, 'u2', t.now(), shared)).toMatchObject({ share: 'month' })
    expect(await checkScanBudget(t.store, caps, 'u3', t.now(), shared)).toMatchObject({ share: null })
  })

  it('an added person\'s part as big as a cap of their own switches the shared limit off, and those caps still hold', async () => {
    const s = setup()
    home(s)
    for (const id of HOME) await spend(s, id, 2.2) // $8.80, over the $8.40
    expect(await stopOf(s, USER)).toBe('household_month')
    const off = { ...caps, addedMonthUsd: caps.monthUsd, addedYearUsd: caps.yearUsd }
    expect((await checkBudget(s.store, off, USER, s.now(), shared)).stop).toBeNull()
    await spend(s, USER, 1)
    expect((await checkBudget(s.store, off, USER, s.now(), shared)).stop).toBe('month')
  })

  it('at the limit the turn asks no model, sends the letters, and tells the person in plain words and no figures of others', async () => {
    const s = setup({ shared: () => shared })
    home(s)
    for (const id of ['u2', 'u3', 'u4']) await spend(s, id, 2.8)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.model.requests).toHaveLength(0)
    expect(s.mail.sent).toHaveLength(4)
    const told = s.store.events.filter((e) => e.kind === SPEND_CAP_EVENT)
    expect(told).toHaveLength(1)
    expect(told[0]!.summary).toBe('Your agent paused the work that uses AI: reading replies, web forms and scans. Your household shares one limit on AI work, and the part open to you for the last 30 days is used up. Letters and deadlines continue.')
    // The event is in this person's export: only their own spending is in it.
    expect(told[0]!.data).toEqual({ stop: 'household_month', monthUsd: 0, yearUsd: 0 })
  })

  it('two members working at the same moment: each run that had started counts, and no other one starts', async () => {
    const s = setup({ shared: () => shared, fill: () => ({ outcome: 'failed', steps: 10, model: 'vision', costUsd: 0.5 }) })
    home(s)
    await firstLetters(s, 4)
    for (const [id, usd] of [['u3', 2.9], ['u4', 2.9]] as const) await spend(s, id, usd)
    // $5.80 of $8.40. Both look, both have room, both run: what each cost is added to the ledger, never written over.
    expect(await Promise.all([stopOf(s, USER), stopOf(s, 'u2')])).toEqual([null, null])
    await Promise.all([spend(s, USER, 1.4), spend(s, 'u2', 1.4)])
    expect((await s.store.sharedSpend!(USER, 0)).reduce((n, r) => n + r.usd, 0)).toBeCloseTo(8.6, 6)
    // Past the limit by what was already running, and that is all: a form asked for in the next turn is not started.
    const id = await s.replyFrom('acme', 'Please use our online privacy form.')
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    expect(s.browser.calls).toHaveLength(0)
    expect(s.model.requests).toHaveLength(0)
    expect(await stopOf(s, 'u2')).toBe('household_month')
  })

  it('a member who spends while another\'s turn runs stops that turn at its next browser run', async () => {
    const s = setup({ shared: () => shared, fill: () => ({ outcome: 'failed', steps: 1, model: 'vision', costUsd: 0.1 }) })
    home(s)
    await firstLetters(s, 4)
    const id = await s.replyFrom('acme', 'Please use our online privacy form.')
    const acme = await s.requestFor('acme')
    const spendLate = s.store.addEvent
    s.store.addEvent = async (userId, e) => {
      if (e.kind === 'agent.record_reply') for (const other of ['u2', 'u3', 'u4']) await spend(s, other, 2.8)
      return spendLate(userId, e)
    }
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: id, kind: 'wants_form', quote: 'Please use our online privacy form.' }), call('fill_form', { ref: acme.ref }), say('Done.'))
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    expect(res.toolCalls.at(-1)).toMatchObject({ tool: 'fill_form', ok: false })
    expect(s.browser.calls).toHaveLength(0)
  })
})
