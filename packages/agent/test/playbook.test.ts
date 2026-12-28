// The playbook in the hands of an agent turn and of the lead: which way a request takes, what the models are shown and may
// write. The real runner and model loop with a scripted model; the playbook itself is a stand-in that keeps to its contract.

import { describe, expect, it } from 'vitest'
import type { PlaybookEntry, PlaybookFact, PlaybookNote, PlaybookRoute } from '@sepia/contracts'
import { approachFor, routeOf, USUAL_PLAN, type ApproachPlan, type PlaybookKind } from '@sepia/core'
import { createAgentRunner, createRemovalWork, runLead, siteFormUrl, withPlaybook, type AgentPlaybook, type CaseView, type LeadPlaybook } from '../src/index.ts'
import { createBrokerDirectory } from '../src/brokers.ts'
import { getSite, optOutTarget } from '@sepia/broker-data/people-search'
import { call, calls, say, scriptedModel } from '../src/testing/index.ts'
import { BROKERS, DAY, firstLetters, setup, USER } from './fixture.ts'

type Facts = [PlaybookKind, Record<string, unknown>][]
const entryOf = (subject: string, facts: Facts): PlaybookEntry => ({
  subject: subject as never, name: subject, weRefuse: [],
  facts: facts.map(([kind, value], i) => ({ id: `pbf_${i}`, subject, kind, value, standing: 'trusted', sources: ['reply'], page: null, readAt: null, confirmed: 2, contradicted: 0, customers: 2, firstSeenAt: 0, lastSeenAt: 0, stale: false }) as unknown as PlaybookFact),
  outcomes: { total: 0, results: {}, proven: 0, daysToAnswer: null, daysToEnd: null, byChannel: {}, byLetter: {}, byLaw: {} },
})

/** A playbook that knows these facts, by subject. */
function book(known: Record<string, Facts>, active: Record<string, PlaybookRoute['active']> = {}) {
  const notes: PlaybookNote[] = []
  const began = new Map<string, string | null>()
  const store: AgentPlaybook = {
    read: async (s) => entryOf(s, known[s] ?? []),
    note: async (_who, n) => (notes.push(n), { ok: true, factId: 'pbf_n', standing: 'proposed' }),
    routes: async () => new Map([...new Set([...Object.keys(known).filter((s) => s.startsWith('broker:')).map((s) => s.slice(7)), ...Object.keys(active)])].map((id) => [id, { ...routeOf((known[`broker:${id}`] ?? []).map(([kind, value]) => ({ kind, value }))), active: active[id] ?? [] }])),
    began: async (ref, _s, approach) => void (began.has(ref) || began.set(ref, approach)),
    planOf: async (ref) => Object.values(active).flat().find((a) => a.id === began.get(ref))?.plan ?? null,
  }
  return { store, notes, began, known }
}
function withBook(s: ReturnType<typeof setup>, b: ReturnType<typeof book>) {
  const runner = createAgentRunner({ store: s.store, mail: s.mail, browser: s.browser, env: s.env, harness: s.model.harness, brokers: s.brokers, now: s.now, playbook: b.store })
  return { ...s, runner, b }
}
const NO_LETTERS: Facts = [['channel', { channel: 'email', works: false }], ['form_address', { url: 'https://acme-data.com/opt-out' }]]
const trial = (plan: Partial<ApproachPlan>, status: 'trial' | 'in_use' = 'in_use') => ({ id: 'pba_t', status, plan: { ...USUAL_PLAN, ...plan } })

describe('which way a first request takes', () => {
  it('by letter, except where letters are known to get nowhere: there the known form is filled in at once', async () => {
    const s = withBook(setup(), book({ 'broker:acme': NO_LETTERS, 'broker:datacorp': [['preferred_channel', { channel: 'form' }]] }))
    s.model.always((v) => {
      const due = /Web forms to fill[^:]*: (req-[0-9a-f]+)/.exec(v.prompt)
      return due && !v.lastResults.length ? call('fill_form', { ref: due[1]! }) : say('Done.')
    })
    await firstLetters(s as never)
    expect(s.mail.sent.map((m) => m.to)).not.toContain('privacy@acme-data.com')
    expect(s.mail.sent.map((m) => m.to), 'liking its form better is no reason').toContain('privacy@datacorp.io')
    expect(s.browser.calls.map((c) => c.url)).toEqual(['https://acme-data.com/opt-out'])
    expect(await s.requestFor('acme')).toMatchObject({ channel: 'form', state: 'sent' })
    const [acme, datacorp] = [await s.requestFor('acme'), await s.requestFor('datacorp')]
    expect([s.b.began.get(acme.ref), s.b.began.get(datacorp.ref)]).toEqual([null, null])
  })

  it('a form that does not go through never keeps the letter back', async () => {
    for (const outcome of ['captcha_failed', 'needs_id', 'not_found', 'failed'] as const) {
      const s = withBook(setup({ fill: () => ({ outcome }) }), book({ 'broker:acme': NO_LETTERS }))
      s.model.always((v) => {
        const due = /Web forms to fill[^:]*: (req-[0-9a-f]+)/.exec(v.prompt)
        return due && !v.lastResults.length ? call('fill_form', { ref: due[1]! }) : say('Done.')
      })
      await firstLetters(s as never)
      expect((await s.requestFor('acme')).sentAt, outcome).toBeUndefined()
      s.advance(DAY)
      await s.runner.runTurn(USER, { type: 'tick' })
      const sent = s.mail.sent.filter((m) => m.to === 'privacy@acme-data.com')
      expect(sent.map((m) => /^(?:CCPA )?deletion|CCPA/.test(m.subject)), outcome).toEqual([true])
      expect(await s.requestFor('acme')).toMatchObject({ channel: 'email', state: 'sent' })
    }
  })

  it('one that may have been sent is waited for, and no letter goes beside it', async () => {
    const s = withBook(setup({ fill: () => ({ outcome: 'unconfirmed', submitPressed: true }) }), book({ 'broker:acme': NO_LETTERS }))
    s.model.always((v) => {
      const due = /Web forms to fill[^:]*: (req-[0-9a-f]+)/.exec(v.prompt)
      return due && !v.lastResults.length ? call('fill_form', { ref: due[1]! }) : say('Done.')
    })
    await firstLetters(s as never)
    s.advance(DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent.some((m) => m.to === 'privacy@acme-data.com')).toBe(false)
    expect(s.browser.calls).toHaveLength(1)
  })

  it('whatever becomes known about the ways meanwhile, no letter goes beside a form that may have arrived, from a turn or from a case', async () => {
    const known: Record<string, Facts> = { 'broker:acme': NO_LETTERS }
    const s = withBook(setup({ fill: () => ({ outcome: 'unconfirmed', submitPressed: true }) }), book(known))
    s.model.always((v) => {
      const due = /Web forms to fill[^:]*: (req-[0-9a-f]+)/.exec(v.prompt)
      return due && !v.lastResults.length ? call('fill_form', { ref: due[1]! }) : say('Done.')
    })
    await firstLetters(s as never)
    const toAcme = () => s.mail.sent.filter((m) => m.to === 'privacy@acme-data.com')
    // Two other customers found that the form does not work and that letters do.
    known['broker:acme'] = [['channel', { channel: 'email', works: true }], ['channel', { channel: 'form', works: false }]]
    s.advance(DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(toAcme()).toEqual([])
    const work = createRemovalWork({ store: s.store, mail: s.mail, browser: s.browser, env: { ...s.env, LETTERS_PER_DAY: '50' }, harness: s.model.harness, brokers: s.brokers, now: s.now, playbook: s.b.store })
    let keys = 0
    const letter = () => work.firstLetter({ userId: USER, brokerId: 'acme', begin: async () => (keys++, { ok: true, key: 'k' }) })
    const r = await letter()
    expect(r).toMatchObject({ status: 'retry', outcome: 'form_on_its_way' })
    expect([r.retryAt! > s.now(), keys, toAcme().length]).toEqual([true, 0, 0])
    // The wait is over and no mail came: now it goes the way that works, once.
    s.advance(r.retryAt! - s.now())
    await s.runner.runTurn(USER, { type: 'tick' })
    expect([toAcme().length, s.browser.calls.length]).toEqual([1, 1])
    expect(await letter()).toMatchObject({ outcome: 'already_written' })
  })

  it('the last try of a form that may have arrived is waited for too, and then one letter goes', async () => {
    const s = withBook(setup({ fill: () => ({ outcome: 'unconfirmed', submitPressed: true }) }), book({ 'broker:acme': NO_LETTERS }))
    s.model.always((v) => {
      const due = /Web forms to fill[^:]*: (req-[0-9a-f]+)/.exec(v.prompt)
      return v.lastResults.length ? say('Done.') : due ? call('fill_form', { ref: due[1]! }) : call('send_letters', { count: 5 })
    })
    await firstLetters(s as never)
    const toAcme = () => s.mail.sent.filter((m) => m.to === 'privacy@acme-data.com').length
    s.advance(5 * DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect([s.browser.calls.length, toAcme()]).toEqual([2, 0])
    // Our tries are used up, and the second may have arrived a moment ago.
    await s.runner.runTurn(USER, { type: 'tick' })
    const work = createRemovalWork({ store: s.store, mail: s.mail, browser: s.browser, env: { ...s.env, LETTERS_PER_DAY: '50' }, harness: s.model.harness, brokers: s.brokers, now: s.now, playbook: s.b.store })
    expect(await work.firstLetter({ userId: USER, brokerId: 'acme', begin: async () => ({ ok: true, key: 'k' }) })).toMatchObject({ outcome: 'form_on_its_way' })
    s.advance(4 * DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect([s.browser.calls.length, toAcme()]).toEqual([2, 0])
    s.advance(DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect([s.browser.calls.length, toAcme()]).toEqual([2, 1])
  })

  it('a form that asked for an ID after a button was pressed is not sent again and again: the letter goes', async () => {
    const s = withBook(setup({ fill: () => ({ outcome: 'needs_id', submitPressed: true }) }), book({ 'broker:acme': NO_LETTERS }))
    s.model.always((v) => {
      const due = /Web forms to fill[^:]*: (req-[0-9a-f]+)/.exec(v.prompt)
      return v.lastResults.length ? say('Done.') : due ? call('fill_form', { ref: due[1]! }) : call('send_letters', { count: 5 })
    })
    await firstLetters(s as never)
    for (let i = 0; i < 3; i++) {
      s.advance(DAY)
      await s.runner.runTurn(USER, { type: 'tick' })
    }
    expect([s.browser.calls.length, s.mail.sent.filter((m) => m.to === 'privacy@acme-data.com').length]).toEqual([1, 1])
  })

  it('stopped while the turn began, no way is set and no request is written', async () => {
    let active = true
    const s = setup({ active: () => active })
    const b = book({ 'broker:acme': NO_LETTERS })
    const routes = b.store.routes
    b.store.routes = async () => ((active = false), routes())
    const runner = createAgentRunner({ store: s.store, mail: s.mail, browser: s.browser, env: s.env, harness: s.model.harness, brokers: s.brokers, now: s.now, playbook: b.store, active: async () => active })
    await runner.runTurn(USER, { type: 'tick' })
    expect([(await s.store.listRequests(USER)).length, s.mail.sent.length, s.browser.calls.length]).toEqual([0, 0, 0])
  })

  it('a trusted address opens a company we had none for, and only where the law of the person lets us write', async () => {
    const dir = createBrokerDirectory([...BROKERS, { ...BROKERS[0]!, id: 'closed', excluded: 'It asked for letters to stop.' }])
    const known = book({ 'broker:formonly': [['contact_email', { email: 'privacy@formonly.com' }]], 'broker:euonly': [], 'broker:closed': [['contact_email', { email: 'x@acme-data.com' }]], 'broker:acme': [['contact_email', { email: 'privacy@acme-data.com' }], ['dead_address', { address: 'privacy@acme-data.com' }]] })
    const w = withPlaybook(dir, await known.store.routes())
    expect(w.emailable('us-ca').map((b) => b.id)).toEqual(['formonly', 'bigbroker', 'peoplefind', 'datacorp', 'smallfry'])
    expect(w.get('acme')!.email, 'a mailbox known to be dead is not written to again').toBeUndefined()
    expect(w.formFirst!('us-ca').map((b) => b.id)).toEqual(['acme'])
    expect(w.get('closed')).toEqual(dir.get('closed'))
  })

  it('without a playbook, or with an empty one, everything is as it was', async () => {
    const [a, b] = [setup(), withBook(setup(), book({}))]
    for (const s of [a, b]) await firstLetters(s as never)
    expect(b.mail.sent.map((m) => m.to)).toEqual(a.mail.sent.map((m) => m.to))
    a.model.queue(say('x'))
    await a.replyFrom('acme', 'We received your request.')
    await a.runner.runTurn(USER, { type: 'tick' })
    expect(a.model.requests[0]!.tools).not.toContain('read_playbook')
    expect(a.model.requests[0]!.prompt).not.toContain('Playbook')
  })
})

describe('an approach of the strategist', () => {
  it('waits longer before the first reminder and adds its sentence, for the requests it was drawn for and no others', async () => {
    const approach = trial({ waitDays: 10, sayWhenStalled: 'name_what_is_missing' })
    const s = withBook(setup(), book({}, { acme: [approach] }))
    await firstLetters(s as never)
    const r = await s.requestFor('acme')
    const drawn = approachFor([approach], r.ref, routeOf([]), { email: true, form: true }) !== null
    expect(s.b.began.get(r.ref)).toBe(drawn ? 'pba_t' : null)
    // Whichever way the draw fell, both sides are checked: this one is set, the other is DataCorp, which has no approach.
    s.b.began.set(r.ref, 'pba_t')
    s.advance(46 * DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    const reminders = () => s.mail.sent.filter((m) => m.subject.startsWith('Reminder')).map((m) => [m.to, m.text.includes('please tell me exactly what')])
    expect(reminders()).not.toContainEqual(['privacy@acme-data.com', true])
    expect(reminders()).toContainEqual(['privacy@datacorp.io', false])
    s.advance(10 * DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(reminders()).toContainEqual(['privacy@acme-data.com', true])
    // The first letter is the one the person approved.
    expect(s.mail.sent.find((m) => m.to === 'privacy@acme-data.com')!.text).not.toContain('please tell me exactly what')
  })
})

describe('what the model sees and may write', () => {
  it('reads the entries of the companies it has to decide about, and any other by a request of its own customer', async () => {
    const s = withBook(setup(), book({ 'broker:acme': [['identity_demanded', { demanded: true }]], 'broker:datacorp': [['form_provider', { provider: 'onetrust' }]] }))
    await firstLetters(s as never)
    const other = (await s.requestFor('datacorp')).ref
    const mid = await s.replyFrom('acme', 'We received your request and are working on it.')
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: mid, kind: 'acknowledged', quote: 'We received your request' }), call('read_playbook', { ref: other }), call('read_playbook', { ref: 'req-somebodyelses' }), say('Done.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: mid })
    expect(s.model.requests[0]!.prompt).toContain('It demands proof of identity.')
    expect(s.model.requests[0]!.prompt).not.toContain('onetrust')
    expect(s.model.requests[3]!.lastResults[0]).toContain('The form is run by onetrust.')
    expect(s.model.requests[4]!.lastResults[0]).toContain('Nothing is known')
  })

  it('notes only what a message it was shown or a form run of that request stands behind', async () => {
    const s = withBook(setup(), book({}))
    await firstLetters(s as never)
    const [acme, datacorp] = [await s.requestFor('acme'), await s.requestFor('datacorp')]
    const mid = await s.replyFrom('acme', 'Requests are handled in batches on Mondays.')
    const nuance = { kind: 'nuance', value: { about: 'timing', text: 'Replies come in batches once a week.' } }
    s.model.queue(
      call('note_playbook', { ref: acme.ref, from: 'reply', messageId: mid, ...nuance }),
      call('read_inbox'),
      calls(['note_playbook', { ref: acme.ref, from: 'reply', messageId: mid, ...nuance }], ['note_playbook', { ref: datacorp.ref, from: 'reply', messageId: mid, ...nuance }], ['note_playbook', { ref: acme.ref, from: 'form', ...nuance }], ['note_playbook', { ref: acme.ref, from: 'reply', messageId: mid, kind: 'covers', value: { subject: 'broker:datacorp' } }]),
      say('Done.'),
    )
    await s.runner.runTurn(USER, { type: 'inbound', messageId: mid })
    expect(s.b.notes).toEqual([{ subject: 'broker:acme', ...nuance, evidence: { from: 'reply', id: mid } }])
  })

  it('a removal form is opened where the catalog says, unless that address is known to be dead', async () => {
    const site = getSite('spokeo')!
    const url = (facts: Facts) => siteFormUrl({ playbook: book({ 'ps:spokeo': facts }).store }, site)
    const listed = optOutTarget(site)
    expect(await url([])).toBe(listed)
    expect(await url([['form_address', { url: 'https://www.spokeo.com/other' }], ['form_address', { url: listed }]])).toBe(listed)
    expect(await url([['form_address', { url: listed }], ['dead_address', { address: listed }], ['form_address', { url: 'https://www.spokeo.com/other' }]])).toBe('https://www.spokeo.com/other')
    expect(await siteFormUrl({ playbook: { ...book({}).store, read: async () => { throw new Error('down') } } }, site), 'it works without').toBe(listed)
  })
})

describe('the lead and the playbook', () => {
  const view = { name: 'common', facts: [], sites: [{ id: 'spokeo', state: 'ready', takes: 'name', answers: 'often', searches: [] }], listings: [{ id: 'L1', siteId: 'spokeo', state: 'theirs', agrees: [], conflicts: [], missing: [], seen: 'on_the_site', opened: 0, removal: 'to do' }], open: [], running: [], recent: [], web: { state: 'off', left: 0, engines: [] }, left: { jobs: 9, questions: 3 }, removal: 'yes' } as CaseView
  it('is shown the entries first, reads and notes without spending a job, and is stopped when it only reads', async () => {
    const m = scriptedModel()
    const noted: unknown[] = []
    const playbook: LeadPlaybook = { read: async (x) => (x === 'radaris' ? 'Playbook of Radaris' : null), known: async () => 'Playbook of Spokeo: opt-outs end well', note: async (n) => (noted.push(n), { ok: true, factId: 'f', standing: 'proposed' }) }
    m.queue(call('read_playbook', { site: 'Radaris' }), call('note_playbook', { listing: 'L1', from: 'form', kind: 'human_check', value: { present: true } }), call('opt_out', { listing: 'L1', why: 'Opt-outs end well on L1.' }), say('Done.'))
    const acts: unknown[] = []
    const r = await runLead({ harness: m.harness, model: 'x/y', maxCostUsd: 1, desk: { view: async () => view, act: async (a) => (acts.push(a), { ok: true, said: 'Handed out.' }), playbook } })
    expect(m.requests[0]!.prompt).toContain('Playbook of Spokeo: opt-outs end well')
    expect(m.requests[1]!.lastResults).toEqual(['Playbook of Radaris'])
    expect(noted).toEqual([{ listing: 'L1', from: 'form', kind: 'human_check', value: { present: true } }])
    expect([r.sent, r.refused, acts.length]).toEqual([1, 0, 1])
    m.always(() => call('read_playbook', { site: 'radaris' }))
    const loop = await runLead({ harness: m.harness, model: 'x/y', maxCostUsd: 1, desk: { view: async () => view, act: async () => ({ ok: true, said: '' }), playbook } })
    expect(['max_steps', 'max_tool_calls']).toContain(loop.stop)
  })
})
