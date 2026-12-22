// On hold: the plan ended. Requests keep their state, what brokers answer is still filed (cheap model only, no
// browser), nothing is sent. Paused by the person is a full stop: no model reads their mail at all. When work resumes,
// a broker that answered gets its answer, never a reminder saying it did not respond.

import { describe, expect, it } from 'vitest'
import { call, inbound, say } from '../src/testing/index.ts'
import { DAY, setup, USER } from './fixture.ts'

async function started(opts: Parameters<typeof setup>[0] = {}) {
  const s = setup(opts)
  s.model.queue(call('send_letters', { count: 4 }), say('Sent.'))
  await s.runner.runTurn(USER, { type: 'tick' })
  expect(s.mail.sent).toHaveLength(4)
  return s
}

describe('on hold', () => {
  it('without a plan, a reply that closes the request is recorded and nothing is sent', async () => {
    let paid = true
    const s = await started({ removal: () => paid })
    paid = false
    const id = await s.replyFrom('bigbroker', 'We have deleted the personal information associated with your request.')
    const asked = s.model.requests.length
    const reading = [call('read_inbox'), call('record_reply', { messageId: id, kind: 'deleted', quote: 'We have deleted the personal information' }), say('Filed.')]
    // A reply that closes a request is read twice before it closes anything, on hold as at any other time.
    s.model.queue(...reading, ...reading)
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    expect(res.toolCalls.map((c) => [c.tool, c.ok])).toEqual([['read_inbox', true], ['record_reply', true], ['read_inbox', true], ['record_reply', true]])
    expect((await s.requestFor('bigbroker')).state).toBe('deleted')
    expect(s.mail.sent).toHaveLength(4)
    const runs = s.model.requests.slice(asked)
    expect([...new Set(runs.map((r) => r.model))]).toEqual(['cheap', 'strong'])
    // Only the two filing tools were offered, both times: nothing that sends.
    for (const r of runs) expect([...r.tools].sort()).toEqual(['read_inbox', 'record_reply'])
    // The model runs are in the ledger even though nobody is paying: they are what the cap counts.
    expect(s.store.spend.filter((x) => x.kind === 'turn')).toHaveLength(3)
    expect(res.nextWakeAt).toBeNull()
  })

  it('on hold, a reply from a sender not approved for the broker closes nothing: it is held for the operator', async () => {
    let paid = true
    const s = await started({ removal: () => paid })
    paid = false
    const quote = 'We have deleted the personal information associated with your request.'
    const id = await s.replyFrom('bigbroker', quote, { from: 'support@bigbroker.helpdesk.example' })
    expect(await s.store.unhandledInbound(USER)).toMatchObject([{ id, provisional: true }])
    const reading = [call('read_inbox'), call('record_reply', { messageId: id, kind: 'deleted', quote }), say('Filed.')]
    s.model.queue(...reading, ...reading)
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    // Filing without a plan is not a way round the sender check: the request stays open.
    expect((await s.requestFor('bigbroker')).state).toBe('sent')
    expect(s.store.messages.find((m) => m.id === id)).toMatchObject({ held: true, classifiedAs: 'deleted', handled: true })
    expect(s.store.events.some((e) => e.kind === 'reply_held')).toBe(true)
    expect(s.mail.sent).toHaveLength(4)
  })

  it('a reply that needs an answer is filed and waits; resuming answers it by code before any deadline', async () => {
    let paid = true
    const s = await started({ removal: () => paid })
    const before = await s.requestFor('peoplefind')
    paid = false
    const id = await s.replyFrom('peoplefind', 'Please reply with a copy of your driver\'s license.')
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: id, kind: 'wants_id', quote: 'copy of your driver\'s license' }), say('Filed.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    // Filed: classified and kept, the request untouched, no refusal letter sent.
    expect(s.mail.sent).toHaveLength(4)
    expect(await s.requestFor('peoplefind')).toEqual(before)
    const kept = s.store.messages.find((m) => m.id === id)!
    expect(kept).toMatchObject({ classifiedAs: 'wants_id', handled: false })
    expect(s.store.events.at(-1)!.summary).toContain('acts on it when it is working again')

    // More mail while on hold does not make the model read the filed reply again.
    const asked = s.model.requests.length
    const other = await s.replyFrom('acme', 'We received your request.')
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: other, kind: 'acknowledged', quote: 'We received your request.' }), say('Filed.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: other })
    expect(s.model.requests.slice(asked).flatMap((r) => r.lastResults).join('\n')).not.toContain('driver')
    expect((await s.requestFor('acme')).state).toBe('acknowledged')
    await s.runner.runTurn(USER, { type: 'inbound', messageId: other })
    expect(s.model.requests.length).toBe(asked + 3) // nothing new to read: the model was not asked again

    // The plan is back long after the legal deadline. PeopleFind answered, so it gets the refusal, not a reminder.
    paid = true
    s.advance(before.dueAt! - s.now() + 2 * DAY)
    s.model.queue(say('Nothing to do.'))
    await s.runner.runTurn(USER, { type: 'tick' })
    const since = s.mail.sent.slice(4)
    const toPeopleFind = since.filter((m) => m.to === 'privacy@peoplefind.com')
    expect(toPeopleFind).toHaveLength(1)
    expect(toPeopleFind[0]!.subject).toMatch(/^Re: /) // the answer to its ID demand, not "Reminder: "
    expect(since.some((m) => m.subject.startsWith('Reminder: ') && m.to === 'privacy@peoplefind.com')).toBe(false)
    const after = await s.requestFor('peoplefind')
    expect(after).toMatchObject({ state: 'answered', escalation: 0, answered: ['wants_id'] })
    expect(s.store.messages.find((m) => m.id === id)!.handled).toBe(true)
    // Brokers that never answered do get their reminder.
    expect((await s.requestFor('datacorp')).escalation).toBe(1)
    expect(since.some((m) => m.to === 'privacy@datacorp.io')).toBe(true)
  })

  it('paused by the person: nothing runs and no model reads new mail; resuming reads what is unread before reminding anyone', async () => {
    const s = await started()
    const big = await s.requestFor('bigbroker')
    s.store.setProfile({ ...(await s.profile()), paused: true })
    // Paused, a deadline wake does nothing at all.
    s.advance(big.dueAt! - s.now() + DAY)
    const before = s.model.requests.length
    const idle = await s.runner.runTurn(USER, { type: 'deadline', ref: big.ref })
    expect(idle.toolCalls).toEqual([])
    expect(s.model.requests.length).toBe(before)
    expect(s.mail.sent).toHaveLength(4)
    expect((await s.requestFor('bigbroker')).escalation).toBe(0)

    // A reply arrives after the deadline, still paused. Pause is a full stop: the model is not asked, the reply is
    // not read, filed or shown to anyone, and nothing is written to the ledger, the feed or the task list.
    const id = await s.replyFrom('bigbroker', 'We have deleted your data.')
    const unverified = await s.store.deliver(USER, inbound({ from: 'someone@elsewhere.example', to: (await s.profile()).replyTo, subject: 'hello', text: 'hello', at: s.now() }))
    const [asked, events, tasks, spent] = [s.model.requests.length, s.store.events.length, s.store.tasks.length, s.store.spend.length]
    const paused = await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    expect(paused).toMatchObject({ toolCalls: [], model: '', costUsd: null, nextWakeAt: null })
    expect(s.model.requests.length).toBe(asked)
    expect([s.store.events.length, s.store.tasks.length, s.store.spend.length]).toEqual([events, tasks, spent])
    expect(s.store.messages.find((m) => m.id === id)!.handled).toBe(false)
    expect(s.store.messages.find((m) => m.id === unverified)!.handled).toBe(false)
    expect((await s.requestFor('bigbroker')).state).toBe('sent')

    // Resumed: the unread reply is read in the same turn, and Big Broker is never told it did not respond.
    s.store.setProfile({ ...(await s.profile()), paused: false })
    const reading = [call('read_inbox'), call('record_reply', { messageId: id, kind: 'deleted', quote: 'We have deleted your data.' }), say('Done.')]
    s.model.queue(...reading, ...reading) // a closing reply is read twice
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent.slice(4).some((m) => m.to === 'privacy@bigbroker.com')).toBe(false)
    expect((await s.requestFor('bigbroker')).state).toBe('deleted')
    expect((await s.requestFor('peoplefind')).escalation).toBe(1)
  })

  it('a filed reply that is unclear is read again by the working agent, with the stronger model behind it', async () => {
    let paid = true
    const s = await started({ removal: () => paid })
    paid = false
    const id = await s.replyFrom('acme', 'Kindly advise on the matter referenced above.')
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: id, kind: 'unclear', quote: 'Kindly advise on the matter' }), say('Filed.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    expect(s.store.tasks).toHaveLength(0) // nobody is asked while on hold
    // One reading called it unclear and no second reading settled it: it is not filed as anything, and stays unread.
    const waiting = s.store.messages.find((m) => m.id === id)!
    expect(waiting.handled).toBe(false)
    expect(waiting.classifiedAs).toBeUndefined()

    paid = true
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: id, kind: 'unclear', quote: 'Kindly advise on the matter' }), say('Done.'), call('read_inbox'), call('record_reply', { messageId: id, kind: 'acknowledged', quote: 'Kindly advise on the matter' }), say('Done.'))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.model.requests.some((r) => r.model === 'strong')).toBe(true)
    expect(s.store.messages.find((m) => m.id === id)).toMatchObject({ classifiedAs: 'acknowledged', handled: true })
  })

  it('a confirmation link that arrived on hold is opened when work resumes', async () => {
    let paid = true
    const s = await started({ removal: () => paid })
    paid = false
    const link = 'https://acme-data.com/confirm?t=abc'
    const id = await s.replyFrom('acme', `Please click the link below to confirm your request.\n${link}`)
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: id, kind: 'verify_link', quote: 'Please click the link below to confirm your request.' }), say('Filed.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    expect(s.browser.calls).toHaveLength(0) // nothing is opened on hold
    expect((await s.requestFor('acme')).state).toBe('sent')

    paid = true
    // Work resumes: code acts on the filed reply and opens the link it kept. No model has to read the mail again.
    const res = await s.runner.runTurn(USER, { type: 'tick' })
    expect(res.toolCalls.map((c) => c.tool)).not.toContain('record_reply')
    expect(s.browser.calls.map((c) => c.url)).toEqual([link])
    expect((await s.requestFor('acme')).state).toBe('sent')
    expect(s.store.messages.find((m) => m.id === id)!.handled).toBe(true)
  })

  it('on hold and over the spend cap, mail waits and no model runs', async () => {
    let paid = true
    const s = await started({ removal: () => paid })
    paid = false
    await s.store.addSpend!(USER, { kind: 'form', model: 'vision', usd: 3 })
    const id = await s.replyFrom('bigbroker', 'We have deleted your data.')
    const asked = s.model.requests.length
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    expect(s.model.requests.length).toBe(asked)
    expect(s.store.messages.find((m) => m.id === id)!.handled).toBe(false)
    // The feed line promises no letters: nothing is sent for a profile without a plan.
    const told = s.store.events.filter((e) => e.kind === 'spend_cap')
    expect(told).toHaveLength(1)
    expect(told[0]!.summary).not.toContain('Letters and deadlines continue')
    expect(told[0]!.summary).toContain('Nothing is sent without a plan')
  })
})

describe('a reply with nothing to read', () => {
  it('goes to the customer by code: no model is asked, now or on later wakes', async () => {
    const s = await started()
    const id = await s.replyFrom('acme', '> On Jan 4 you wrote:\n> Delete my data\n')
    const asked = s.model.requests.length
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    expect(s.model.requests.length).toBe(asked)
    expect(s.store.messages.find((m) => m.id === id)).toMatchObject({ handled: true, classifiedAs: 'unclear' })
    expect(s.store.tasks.filter((t) => t.kind === 'unclear_reply')).toHaveLength(1)
    expect(s.store.events.at(-1)!.summary).toContain('no text to read')
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.model.requests.length).toBe(asked)
  })

  it('on hold it is filed without asking anyone, and handed over when work resumes', async () => {
    let paid = true
    const s = await started({ removal: () => paid })
    paid = false
    const id = await s.replyFrom('acme', '')
    const asked = s.model.requests.length
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    expect(s.model.requests.length).toBe(asked)
    expect(s.store.tasks).toHaveLength(0)
    paid = true
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.store.tasks.filter((t) => t.kind === 'unclear_reply')).toHaveLength(1)
    expect(s.store.messages.find((m) => m.id === id)!.handled).toBe(true)
  })
})
