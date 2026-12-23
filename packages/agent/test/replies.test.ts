// Replies, deadlines and endings: the paths where a request used to get stuck. No network, no real model.

import { letter, newRequest, transition, VERIFY_DAYS } from '@sepia/core'
import { describe, expect, it } from 'vitest'
import type { BrokerRecord } from '@sepia/broker-data'
import { createBrokerDirectory } from '../src/brokers.ts'
import { createAgentRunner } from '../src/index.ts'
import { call, calls, createFakeBrowser, createFakeMail, createMemoryStore, inbound, say, scriptedModel } from '../src/testing/index.ts'
import { BROKERS, DAY, firstLetters as sendFirst, setup, T0, USER } from './fixture.ts'

const HOUR = 3_600_000

/** These tests are about one broker (Big Broker) unless they say otherwise. */
const firstLetters = (s: ReturnType<typeof setup>, count = 1) => sendFirst(s, count)

/** A second runner on the same customer, with other settings. */
const setupFrom = (s: ReturnType<typeof setup>, env: Record<string, string>) =>
  createAgentRunner({ store: s.store, mail: s.mail, browser: s.browser, env: { ...s.env, ...env }, harness: s.model.harness, brokers: s.brokers, now: s.now })

/** A closing reply as the model records it: once, then again on the second reading. Nothing closes on one. */
const twice = (messageId: string, kind: string, quote: string) => [call('read_inbox'), call('record_reply', { messageId, kind, quote }), say('Done.'), call('read_inbox'), call('record_reply', { messageId, kind, quote }), say('Done.')]

describe('a failed send is not counted as sent', () => {
  it('keeps the reminder due until it has really gone, so the final notice never claims one that was not sent', async () => {
    const s = setup()
    await firstLetters(s)
    const before = await s.requestFor('bigbroker')
    s.advance(45 * DAY)
    const send = s.mail.send
    s.mail.send = async () => {
      throw new Error('503 from the provider')
    }
    await s.runner.runTurn(USER, { type: 'deadline', ref: before.ref })
    expect(await s.requestFor('bigbroker')).toMatchObject({ escalation: 0, dueAt: before.dueAt })
    expect(s.mail.sent.filter((m) => m.subject.startsWith('Reminder'))).toEqual([])
    expect(s.store.events.some((e) => e.kind === 'letter_failed' && e.ref === before.ref)).toBe(true)
    // An hour later the provider is back: the same reminder goes out and only now does the step count.
    expect(s.store.wakes).toContainEqual({ userId: USER, at: s.now() + HOUR, trigger: { type: 'deadline', ref: before.ref } })
    s.mail.send = send
    s.advance(HOUR)
    await s.runner.runTurn(USER, { type: 'deadline', ref: before.ref })
    expect(await s.requestFor('bigbroker')).toMatchObject({ escalation: 1, dueAt: s.now() + 15 * DAY })
    expect(s.mail.sent.filter((m) => m.subject.startsWith('Reminder'))).toHaveLength(1)
  })

  it('sends an answer that failed on a later run, by code, without reading the reply again', async () => {
    const s = setup()
    await firstLetters(s)
    s.advance(DAY)
    const m = await s.replyFrom('bigbroker', 'Please send a copy of your passport so we can verify you.')
    const send = s.mail.send
    s.mail.send = async () => {
      throw new Error('503 from the provider')
    }
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'wants_id', quote: 'Please send a copy of your passport' }), say('Done.'))
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect(res.toolCalls.at(-1)).toMatchObject({ tool: 'record_reply', ok: false })
    // Not marked as answered: the refusal has not gone.
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'sent', answered: [] })
    expect(s.store.tasks).toEqual([])
    s.mail.send = send
    s.advance(HOUR)
    const asked = s.model.requests.length
    await s.runner.runTurn(USER, { type: 'tick' })
    // The classification was kept: no model is asked to read the reply again.
    expect(s.model.requests.slice(asked).some((r) => r.prompt.includes('to classify'))).toBe(false)
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'answered', answered: ['wants_id'] })
    expect(s.mail.sent.at(-1)!.text).toContain('I will not send one')
    expect(await s.store.unhandledInbound(USER)).toEqual([])
  })
})

describe('what a reply may close', () => {
  it('does not close on the faster model alone, on a short quote, or on our own letter quoted back', async () => {
    const s = setup()
    await firstLetters(s)
    s.advance(DAY)
    const m = await s.replyFrom('bigbroker', 'We received your request and opened ticket 4411.\n\nOn Mon, Jan 4, 2027 Jordan Lee wrote:\n> Delete all personal information you hold about me\n> If you hold no information about me, please say so.')
    s.model.queue(
      call('read_inbox'),
      call('record_reply', { messageId: m, kind: 'deleted', quote: 'Delete all personal information you hold about me' }),
      (view) => {
        expect(view.lastResults.join()).toContain("must be the broker's own words")
        return call('record_reply', { messageId: m, kind: 'no_record', quote: 'ticket 4411' })
      },
      (view) => {
        expect(view.lastResults.join()).toContain('needs a whole phrase')
        return call('record_reply', { messageId: m, kind: 'deleted', quote: 'We received your request and opened ticket 4411.' })
      },
      (view) => {
        // The faster model's word is not enough: nothing changed yet.
        expect(view.lastResults.join()).toContain('a stronger model reads message')
        return say('Done.')
      },
      call('read_inbox'),
      call('record_reply', { messageId: m, kind: 'acknowledged', quote: 'We received your request and opened ticket 4411.' }),
      say('Done.'),
    )
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect(res.model).toBe('cheap + strong')
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'acknowledged' })
    expect(s.store.messages.find((x) => x.id === m)).toMatchObject({ classifiedAs: 'acknowledged', handled: true })
  })

  it('reads a closing reply twice even when only one model is configured', async () => {
    const s = setup({ env: { AGENT_MODEL_STRONG: 'cheap' } })
    await firstLetters(s)
    s.advance(DAY)
    const quote = 'We have deleted the personal information associated with your request.'
    const m = await s.replyFrom('bigbroker', quote)
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'deleted', quote }), (view) => {
      expect(view.lastResults.join()).toContain('is read a second time before anything changes')
      return say('Done.')
    })
    // The first reading alone closes nothing: with no second reading scripted, the request stays open and the
    // reply stays in the inbox to be read again.
    const first = await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect(first.model).toBe('cheap + cheap')
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'sent' })
    expect((await s.store.unhandledInbound(USER)).map((x) => x.id)).toEqual([m])
    expect(s.store.tasks).toEqual([])
    s.advance(HOUR)
    s.model.queue(...twice(m, 'deleted', quote))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'deleted' })
    expect(s.store.messages.find((x) => x.id === m)).toMatchObject({ quote })
  })

  it('never leaves a reply it cannot quote: unclear needs no quote, and the customer gets one card', async () => {
    const s = setup()
    await firstLetters(s)
    s.advance(DAY)
    // The answer is in a PDF; the only text is our own letter quoted back.
    const m = await s.replyFrom('bigbroker', '> Delete all personal information you hold about me', { attachments: ['response.pdf'] })
    s.model.queue(
      call('read_inbox'),
      (view) => {
        const out = view.lastResults.join()
        expect(out).toContain('No text outside the quoted history')
        expect(out).toContain('Attachments, not opened: response.pdf')
        return call('record_reply', { messageId: m, kind: 'unclear' })
      },
      say('Done.'),
      call('read_inbox'),
      call('record_reply', { messageId: m, kind: 'unclear' }),
    )
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    const big = await s.requestFor('bigbroker')
    expect(s.store.tasks).toMatchObject([{ kind: 'unclear_reply', ref: big.ref, title: 'Big Broker sent a reply your agent could not sort' }])
    expect(await s.store.unhandledInbound(USER)).toEqual([])
    // It is not read again on the next wake.
    const asked = s.model.requests.length
    s.advance(DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.model.requests.slice(asked).some((r) => r.prompt.includes('to classify'))).toBe(false)
    // A second unclear reply does not stack a second card.
    const again = await s.replyFrom('bigbroker', '> quoted only')
    s.model.queue(call('read_inbox'), say('I cannot tell.'), call('read_inbox'), call('record_reply', { messageId: again, kind: 'unclear' }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: again })
    expect(s.store.tasks.filter((t) => t.ref === big.ref && t.status === 'open')).toHaveLength(1)
    expect(await s.store.unhandledInbound(USER)).toEqual([])
  })

  it('retries instead of bothering the customer while the model itself is failing', async () => {
    const s = setup()
    await firstLetters(s)
    s.advance(DAY)
    const m = await s.replyFrom('bigbroker', 'We need more time.')
    s.model.queue(call('read_inbox'), () => {
      throw new Error('upstream 500')
    })
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect(s.store.tasks).toEqual([])
    expect((await s.store.unhandledInbound(USER)).map((x) => x.id)).toEqual([m])
    expect(res.nextWakeAt).toBe(s.now() + HOUR)
  })

  it('does not hand the customer a reply because a reading ran out of steps or budget', async () => {
    // One model request per reading: each reading gets as far as opening the inbox and is cut off.
    for (const env of [{ AGENT_MAX_STEPS: '1' }, { AGENT_MAX_COST_USD: '0.01' }] as Record<string, string>[]) {
      const s = setup({ env })
      await firstLetters(s)
      s.advance(DAY)
      const quote = 'We have deleted the personal information associated with your request.'
      const m = await s.replyFrom('bigbroker', quote)
      s.model.always(() => ({ ...call('read_inbox'), costUsd: 0.02 }))
      const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
      // No model judged it, so it is nobody's card: it stays in the inbox and is read again in an hour.
      expect(s.store.tasks, JSON.stringify(env)).toEqual([])
      expect((await s.store.unhandledInbound(USER)).map((x) => x.id)).toEqual([m])
      expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'sent' })
      expect(res.nextWakeAt).toBe(s.now() + HOUR)
      // The next run has room to finish: the reply is read twice and the request closes. The customer never saw it.
      s.advance(HOUR)
      const roomy = setupFrom(s, { AGENT_MAX_STEPS: '30', AGENT_MAX_COST_USD: '0.25' })
      s.model.queue(...twice(m, 'deleted', quote))
      await roomy.runTurn(USER, { type: 'tick' })
      expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'deleted' })
      expect(s.store.tasks).toEqual([])
    }
  })

  it('reads an unrecorded reply again at growing gaps, and after three days the customer gets one card', async () => {
    const s = setup()
    await firstLetters(s)
    s.advance(DAY)
    const m = await s.replyFrom('bigbroker', 'Regarding your enquiry, please see our earlier note.')
    // Every reading opens the inbox and then says nothing useful.
    const idle = () => s.model.queue(call('read_inbox'), say('Not sure.'), call('read_inbox'), say('Not sure.'))
    idle()
    const first = await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect(first.nextWakeAt).toBe(s.now() + HOUR)
    s.advance(10 * HOUR)
    idle()
    // Ten hours old: read again in ten hours, not every hour.
    expect((await s.runner.runTurn(USER, { type: 'tick' })).nextWakeAt).toBe(s.now() + 10 * HOUR)
    s.advance(2 * DAY)
    idle()
    // Older than a day: read again within a day at most (here tomorrow's letter run comes first), never hourly.
    const third = (await s.runner.runTurn(USER, { type: 'tick' })).nextWakeAt!
    expect(third).toBeGreaterThan(s.now() + 10 * HOUR)
    expect(third).toBeLessThanOrEqual(s.now() + DAY)
    expect(s.store.tasks).toEqual([])
    s.advance(DAY)
    idle()
    await s.runner.runTurn(USER, { type: 'tick' })
    const big = await s.requestFor('bigbroker')
    expect(s.store.tasks).toMatchObject([{ kind: 'unclear_reply', ref: big.ref, status: 'open' }])
    expect(await s.store.unhandledInbound(USER)).toEqual([])
  })
})

describe('replies from an address nobody has seen for that broker', () => {
  const helpdesk = (s: ReturnType<typeof setup>, text: string) =>
    s.replyFrom('bigbroker', text, { from: 'support@bigbroker.helpdesk.example' })

  it('reads them, holds what would close the request, and pauses the chase for a while', async () => {
    const s = setup()
    await firstLetters(s)
    const before = await s.requestFor('bigbroker')
    s.advance(40 * DAY)
    const m = await helpdesk(s, 'We have deleted all personal information associated with your request.')
    s.model.queue(...twice(m, 'deleted', 'We have deleted all personal information associated with your request.'))
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect(res.toolCalls.map((c) => c.ok)).toEqual([true, true, true, true])
    expect(res.toolCalls[3]!.summary).toContain('the request stays open until Sepia has checked that address')
    const held = await s.requestFor('bigbroker')
    expect(held).toMatchObject({ state: 'sent', heldAt: s.now(), dueAt: s.now() + 14 * DAY })
    expect(held.dueAt).toBeGreaterThan(before.dueAt!)
    expect(s.store.messages.find((x) => x.id === m)).toMatchObject({ held: true, handled: true, classifiedAs: 'deleted' })
    expect(s.store.senderDomains).toContainEqual({ brokerId: 'bigbroker', domain: 'bigbroker.helpdesk.example', seen: 'mail' })
    expect(s.store.tasks).toEqual([])
    // Day 45 passes with no reminder: the broker may well have complied.
    s.advance(5 * DAY)
    await s.runner.runTurn(USER, { type: 'deadline', ref: before.ref })
    expect(s.mail.sent.filter((x) => x.subject.startsWith('Reminder'))).toEqual([])
  })

  it('while a reply is held for the operator its broker gets no reminder, no final notice and no complaint, however long', async () => {
    const s = setup()
    await firstLetters(s)
    s.advance(40 * DAY)
    const m = await helpdesk(s, 'We confirm your data has been deleted.')
    s.model.queue(...twice(m, 'deleted', 'We confirm your data has been deleted.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    const held = await s.requestFor('bigbroker')
    expect(held).toMatchObject({ state: 'sent', escalation: 0 })
    const letters = s.mail.sent.length

    // The extended deadline passes, and what would have been the reminder's and the final notice's, too. The
    // operator has not decided about the sender yet. Nothing is sent, nothing escalates, and no model is asked.
    const asked = s.model.requests.length
    for (const days of [20, 20, 20, 60]) {
      s.advance(days * DAY)
      await s.runner.runTurn(USER, { type: 'tick' })
    }
    expect(s.mail.sent).toHaveLength(letters)
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'sent', escalation: 0, dueAt: held.dueAt })
    expect(s.store.events.filter((e) => e.kind === 'deadline' || e.kind === 'complaint_ready')).toEqual([])
    expect(s.model.requests.length).toBe(asked)

    // The operator rejects the sender (the API releases the held reply): the reminder that was due goes out.
    s.store.messages.find((x) => x.id === m)!.held = false
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent.slice(letters).map((x) => x.subject.split(':')[0])).toEqual(['Reminder'])
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'sent', escalation: 1 })
  })

  it('answers an ID demand from a helpdesk, but only at an address accepted for the broker', async () => {
    const s = setup()
    await firstLetters(s)
    s.advance(DAY)
    const m = await helpdesk(s, 'Please reply with a copy of your driver license.')
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'wants_id', quote: 'Please reply with a copy of your driver license.' }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    const r = await s.requestFor('bigbroker')
    expect(r.state).toBe('answered')
    expect(r.replyTo).toBeUndefined()
    expect(s.mail.sent.at(-1)).toMatchObject({ to: 'privacy@bigbroker.com' })
  })

  it('treats the domain as the broker’s own once the operator approved it', async () => {
    const s = setup()
    s.store.approved.set('bigbroker', ['bigbroker.helpdesk.example'])
    await firstLetters(s)
    s.advance(DAY)
    const m = await helpdesk(s, 'We have deleted all personal information associated with your request.')
    s.model.queue(...twice(m, 'deleted', 'We have deleted all personal information associated with your request.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect((await s.requestFor('bigbroker')).state).toBe('deleted')
  })
})

describe('a reply stored before its sender was approved', () => {
  it('is applied like any other reply once the domain has been approved since, and not held again', async () => {
    const s = setup()
    await firstLetters(s)
    s.advance(DAY)
    const quote = 'We have deleted all personal information associated with your request.'
    const m = await s.replyFrom('bigbroker', quote, { from: 'support@bigbroker.helpdesk.example' })
    expect(await s.store.unhandledInbound(USER)).toMatchObject([{ id: m, provisional: true }])
    // The operator approves the helpdesk's domain before any agent turn has read the reply.
    s.store.approved.set('bigbroker', ['bigbroker.helpdesk.example'])
    s.model.queue(...twice(m, 'deleted', quote))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'deleted' })
    expect(s.store.messages.find((x) => x.id === m)).toMatchObject({ handled: true, classifiedAs: 'deleted' })
    expect(s.store.messages.find((x) => x.id === m)!.held).toBeFalsy()
    expect(s.store.events.some((e) => e.kind === 'reply_held')).toBe(false)
  })
})

describe('mail that fails the sender check', () => {
  it('does not take a broker’s newsletter for a reply: no model reads it and nobody is asked', async () => {
    const s = setup()
    await firstLetters(s)
    s.advance(DAY)
    const asked = s.model.requests.length
    const to = (await s.profile()).replyTo
    // Signed, from the broker's own domain, to the address it now holds. Not about the request.
    const m = await s.store.deliver(USER, inbound({ from: 'news@bigbroker.com', to, subject: 'Our March newsletter: new audience segments', text: 'Save 20% this week.', at: s.now() }))
    expect(await s.store.unhandledInbound(USER)).toMatchObject([{ id: m, authentic: false, ref: null }])
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    // Whatever else the turn did (letters are still due), no model was shown the mail or asked to classify anything.
    expect(s.model.requests.slice(asked).flatMap((r) => [r.prompt, ...r.lastResults]).join('\n')).not.toMatch(/newsletter|Save 20%|to classify/)
    expect(s.store.tasks).toEqual([])
    expect(await s.store.unhandledInbound(USER)).toEqual([])
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'sent' })
  })

  it('makes no card and no notification for junk, and one line a week in the feed', async () => {
    const s = setup()
    await firstLetters(s)
    const to = (await s.profile()).replyTo
    for (let i = 0; i < 6; i++) await s.store.deliver(USER, inbound({ from: `deals${i}@ads.example`, to, subject: 'Save 20% today', text: 'Buy now', at: s.now() }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: 'x' })
    expect(s.store.tasks).toEqual([])
    expect(await s.store.unhandledInbound(USER)).toEqual([])
    expect(s.store.events.filter((e) => e.kind === 'mail_digest')).toHaveLength(1)
    // Nothing of it reached a model.
    expect(s.model.requests.flatMap((r) => [r.prompt, ...r.lastResults]).join('\n')).not.toMatch(/Buy now|Save 20%|to classify/)
    s.advance(DAY)
    await s.store.deliver(USER, inbound({ from: 'again@ads.example', to, subject: 'Last chance', text: 'Buy now', at: s.now() }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: 'x' })
    expect(s.store.events.filter((e) => e.kind === 'mail_digest')).toHaveLength(1)
    s.advance(7 * DAY)
    await s.store.deliver(USER, inbound({ from: 'more@ads.example', to, subject: 'Hello', text: 'Buy now', at: s.now() }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: 'x' })
    expect(s.store.events.filter((e) => e.kind === 'mail_digest')).toHaveLength(2)
    expect(s.store.tasks).toEqual([])
  })

  it('asks once per request about mail that names it, with nothing from the stranger in the card', async () => {
    const s = setup()
    await firstLetters(s)
    const big = await s.requestFor('bigbroker')
    const to = (await s.profile()).replyTo
    for (const n of [1, 2]) await s.store.deliver(USER, inbound({ from: 'privacy@bigbroker.com', to, subject: `Jordan Lee case ${n} [${big.ref}]`, text: 'SECRET TEXT', spf: 'none', dkim: 'none', at: s.now() }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: 'x' })
    expect(s.store.tasks).toHaveLength(1)
    expect(s.store.tasks[0]).toMatchObject({ ref: big.ref, title: 'A message that may be from Big Broker', options: ['It is genuine', 'Ignore it'] })
    expect(s.store.tasks[0]!.title + s.store.tasks[0]!.body).not.toMatch(/SECRET|Jordan|case 1/)
  })

  it('accepts signed mail from the broker’s own domain with no reference, for its one open request', async () => {
    const s = setup()
    await firstLetters(s)
    s.advance(DAY)
    const to = (await s.profile()).replyTo
    const m = await s.store.deliver(USER, inbound({ from: 'tickets@bigbroker.com', to, subject: 'Ticket 99 received', text: 'We have received your request and will respond within 45 days.', at: s.now() }))
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'acknowledged', quote: 'We have received your request' }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect((await s.requestFor('bigbroker')).state).toBe('acknowledged')
  })
})

describe('where answers go', () => {
  it('answers at the address and in the thread the broker replied from, when it is the broker’s', async () => {
    const s = setup()
    await firstLetters(s)
    s.advance(DAY)
    const m = await s.replyFrom('bigbroker', 'Please attach a copy of your ID to continue.', { from: 'noreply@bigbroker.com', replyTo: 'case-771@tickets.bigbroker.com' })
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'wants_id', quote: 'Please attach a copy of your ID' }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    const stored = s.store.messages.find((x) => x.id === m)!
    const answer = s.mail.sent.at(-1)!
    expect(answer).toMatchObject({ to: 'case-771@tickets.bigbroker.com', inReplyTo: stored.messageId })
    expect(await s.requestFor('bigbroker')).toMatchObject({ replyTo: 'case-771@tickets.bigbroker.com', replyMessageId: stored.messageId })
    // The reminder goes there too.
    s.advance(44 * DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent.at(-1)).toMatchObject({ to: 'case-771@tickets.bigbroker.com', subject: expect.stringMatching(/^Reminder: /) })
  })

  it('never answers at a no-reply address or at one outside the broker’s domains', async () => {
    const s = setup()
    await firstLetters(s, 2)
    s.advance(DAY)
    const a = await s.replyFrom('bigbroker', 'Send your ID please, thank you.', { from: 'no-reply@bigbroker.com' })
    const b = await s.replyFrom('peoplefind', 'Send your ID please, thank you.', { replyTo: 'someone@elsewhere.example' })
    s.model.queue(call('read_inbox'), calls(['record_reply', { messageId: a, kind: 'wants_id', quote: 'Send your ID please' }], ['record_reply', { messageId: b, kind: 'wants_id', quote: 'Send your ID please' }]))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: a })
    expect((await s.requestFor('bigbroker')).replyTo).toBeUndefined()
    expect((await s.requestFor('peoplefind')).replyTo).toBeUndefined()
    expect(s.mail.sent.slice(-2).map((x) => x.to).sort()).toEqual(['privacy@bigbroker.com', 'privacy@peoplefind.com'])
  })

  it('falls back to the listed address when the reply address stops taking mail', async () => {
    const s = setup()
    await firstLetters(s)
    const r = await s.requestFor('bigbroker')
    await s.store.saveRequest(USER, { ...r, replyTo: 'case-1@tickets.bigbroker.com', replyMessageId: '<t1@tickets.bigbroker.com>' })
    const send = s.mail.send
    s.mail.send = async (m) => {
      if (m.to.startsWith('case-1@')) throw Object.assign(new Error('inactive recipient'), { deadRecipient: true })
      return send(m)
    }
    s.advance(45 * DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent.at(-1)).toMatchObject({ to: 'privacy@bigbroker.com', subject: expect.stringMatching(/^Reminder: /) })
    const after = await s.requestFor('bigbroker')
    expect(after).toMatchObject({ escalation: 1, state: 'sent' })
    expect(after.replyTo).toBeUndefined()
  })
})

describe('confirmation links', () => {
  const linkMail = (s: ReturnType<typeof setup>) => s.replyFrom('bigbroker', 'Please confirm your request here: https://bigbroker.com/confirm?t=abc123\nOr unsubscribe: https://tracker.example/u/1')

  it('keeps the link so a later turn can open it', async () => {
    const s = setup()
    await firstLetters(s)
    s.advance(DAY)
    const m = await linkMail(s)
    // This turn ends right after classifying: the link is not opened.
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'verify_link', quote: 'Please confirm your request here' }), say('Done.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    const big = await s.requestFor('bigbroker')
    // Only the link on the broker's own domain is kept, with the time it has to be opened in.
    expect(big).toMatchObject({ state: 'verify_needed', links: ['https://bigbroker.com/confirm?t=abc123'], verify: { until: s.now() + VERIFY_DAYS * DAY } })
    // At the next wake code opens it by itself, whatever the model does, and the tracker link is never touched.
    s.advance(HOUR)
    const res = await s.runner.runTurn(USER, { type: 'tick' })
    expect(res.toolCalls.map((c) => c.tool)).not.toContain('open_verification_link')
    expect(s.browser.calls.map((c) => c.url)).toEqual(['https://bigbroker.com/confirm?t=abc123'])
    const after = await s.requestFor('bigbroker')
    expect(after).toMatchObject({ state: 'sent' })
    expect(after.verify).toBeUndefined()
    expect(after.links).toBeUndefined()
  })

  it('retries a link whose page never loaded, then confirms by letter, and never hands it to the customer', async () => {
    const s = setup({ fill: () => ({ outcome: 'failed', notes: 'page did not load', finalUrl: null }) })
    await firstLetters(s)
    s.advance(DAY)
    const m = await linkMail(s)
    const url = 'https://bigbroker.com/confirm?t=abc123'
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'verify_link', quote: 'Please confirm your request here' }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    const big = await s.requestFor('bigbroker')
    // The model asks for the link: it is opened, the page never loads, and the request keeps waiting.
    s.model.queue(call('open_verification_link', { ref: big.ref, url }))
    const first = await s.runner.runTurn(USER, { type: 'user', note: 'check' })
    expect(first.toolCalls).toMatchObject([{ tool: 'open_verification_link', ok: false }])
    expect(s.browser.calls).toHaveLength(1)
    expect((await s.requestFor('bigbroker')).state).toBe('verify_needed')
    // Not before the wait is over: an hour later nothing is opened and no model is asked about it.
    s.advance(HOUR)
    const asked = s.model.requests.length
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(1)
    expect(s.model.requests.slice(asked).some((r) => r.prompt.includes('Confirmation links to open'))).toBe(false)
    // A day later code tries it once more by itself. That is the last try: the letter confirms instead.
    s.advance(DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(2)
    const after = await s.requestFor('bigbroker')
    expect(after).toMatchObject({ state: 'answered', dueAt: big.dueAt })
    expect(s.mail.sent.at(-1)!.text).toContain('Please treat this email as my confirmation')
    expect(s.store.tasks).toEqual([])
  })

  it('confirms by letter when the link is never opened, and puts an unlisted link domain on the operator’s list', async () => {
    const s = setup()
    await firstLetters(s)
    s.advance(DAY)
    const m = await linkMail(s)
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'verify_link', quote: 'Please confirm your request here' }), say('Done.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect(s.store.wakes).toContainEqual({ userId: USER, at: s.now() + VERIFY_DAYS * DAY, trigger: { type: 'deadline', ref: (await s.requestFor('bigbroker')).ref } })
    s.advance(VERIFY_DAYS * DAY)
    await s.runner.runTurn(USER, { type: 'deadline', ref: (await s.requestFor('bigbroker')).ref })
    expect((await s.requestFor('bigbroker')).state).toBe('answered')
    expect(s.mail.sent.at(-1)!.text).toContain('Please treat this email as my confirmation')

    // A link only on a domain not listed for the broker is never opened: straight to the letter, and the operator sees the domain.
    const t = setup()
    await firstLetters(t)
    t.advance(DAY)
    const off = await t.replyFrom('bigbroker', 'Confirm here: https://bigbroker.confirm-portal.example/c/9')
    t.model.queue(call('read_inbox'), call('record_reply', { messageId: off, kind: 'verify_link', quote: 'Confirm here' }))
    await t.runner.runTurn(USER, { type: 'inbound', messageId: off })
    expect((await t.requestFor('bigbroker')).state).toBe('answered')
    expect(t.browser.calls).toEqual([])
    expect(t.store.senderDomains).toEqual([{ brokerId: 'bigbroker', domain: 'bigbroker.confirm-portal.example', seen: 'link' }])
  })
})

describe('endings', () => {
  it('writes a polite request where no law binds the broker, and closes quietly after one reminder', async () => {
    const s = setup()
    s.store.setProfile({ ...(await s.profile()), jurisdiction: 'us-other', region: 'OH', city: 'Canton' })
    await firstLetters(s)
    const first = s.mail.sent[0]!
    expect(first.text).not.toMatch(/you must|deadline|complaint/i)
    s.advance(45 * DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    const reminder = s.mail.sent.at(-1)!
    expect(reminder.subject).toMatch(/^Following up: /)
    expect(reminder.text).not.toMatch(/time to respond has passed|complaint|Federal Trade Commission/i)
    s.advance(15 * DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'no_answer' })
    expect(s.mail.sent.filter((m) => m.subject.startsWith('Final notice'))).toEqual([])
    expect(s.store.tasks).toEqual([])
    expect(s.store.events.filter((e) => e.kind === 'complaint_ready')).toEqual([])
  })

  it('respects a lawful extension: no reminder at the first deadline', async () => {
    const s = setup()
    await firstLetters(s)
    s.advance(30 * DAY)
    const m = await s.replyFrom('bigbroker', 'Due to volume we need an additional 45 days to respond to your request.')
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'extension', quote: 'we need an additional 45 days to respond' }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'acknowledged', extendedUntil: T0 + 90 * DAY, dueAt: T0 + 90 * DAY })
    s.advance(15 * DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent.filter((x) => x.subject.startsWith('Reminder'))).toEqual([])
    s.advance(45 * DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent.at(-1)!.text).toContain('The extra time you told me you needed has passed')
  })

  it('answers a request for proof of authority with the signed authorization', async () => {
    const s = setup()
    const text = 'AUTHORIZATION OF AN AUTHORIZED AGENT\n\nI, Jordan Lee, authorize Sepia Privacy to act as my authorized agent.'
    s.store.setProfile({ ...(await s.profile()), agent: { signedAt: T0 - 2 * DAY, signedBy: 'Jordan Lee', text } })
    await firstLetters(s)
    expect(s.mail.sent[0]!.text).toContain('sent for me by Sepia Privacy, my authorized agent')
    s.advance(DAY)
    const m = await s.replyFrom('bigbroker', 'Please provide signed permission showing you are authorized to act for this consumer.')
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'wants_authorization', quote: 'Please provide signed permission' }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    const proof = s.mail.sent.at(-1)!
    expect(proof.text).toBe(letter({ kind: 'authorization', profile: await s.profile(), broker: s.brokers.get('bigbroker')!, request: await s.requestFor('bigbroker'), now: s.now() }).body)
    expect(proof.text).toContain(text)
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'answered', answered: ['wants_authorization'] })
  })

  it('puts a broker that ignored everything into the complaint packet, with no card of its own, and clears stale cards when a request closes', async () => {
    const s = setup()
    await firstLetters(s)
    const big = await s.requestFor('bigbroker')
    for (const days of [45, 15, 10]) {
      s.advance(days * DAY)
      await s.runner.runTurn(USER, { type: 'tick' })
    }
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'complaint_ready' })
    expect(s.mail.sent.at(-1)!.text).toContain('I may file a complaint with the California Privacy Protection Agency')
    expect(s.store.tasks).toEqual([])
    expect(s.store.events.filter((e) => e.kind === 'complaint_ready')).toMatchObject([{ ref: big.ref }])
    // A card about this request is open when the broker finally deletes: the card goes with it.
    await s.store.addTask(USER, { ref: big.ref, kind: 'unclear_reply', title: 'x', body: 'y', options: [] })
    const m = await s.replyFrom('bigbroker', 'We have now deleted all of your personal information.')
    s.model.queue(...twice(m, 'deleted', 'We have now deleted all of your personal information.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect((await s.requestFor('bigbroker')).state).toBe('deleted')
    expect(s.store.tasks).toMatchObject([{ status: 'dismissed' }])
  })
})

describe('a regulator that is described, not named', () => {
  it('is never written "the your ...": letters say "my", the activity feed says "your"', async () => {
    const s = setup()
    s.store.setProfile({ ...(await s.profile()), jurisdiction: 'eu', region: 'Bavaria', country: 'DE', city: 'Munich' })
    await firstLetters(s)
    // For an EU resident the first letter goes to the broker listed for the EU only.
    const first = await s.requestFor('euonly')
    for (const days of [30, 15, 10]) {
      s.advance(days * DAY)
      await s.runner.runTurn(USER, { type: 'deadline', ref: first.ref })
    }
    expect(await s.requestFor('euonly')).toMatchObject({ state: 'complaint_ready' })
    expect(s.mail.sent.at(-1)!.text).toContain('I may file a complaint with my national data protection authority')
    const ready = s.store.events.find((e) => e.kind === 'complaint_ready')!
    expect(ready.summary).toContain('It goes into your complaint packet for your national data protection authority.')
    const everything = [...s.mail.sent.map((m) => m.text), ...s.store.events.map((e) => e.summary)].join('\n')
    expect(everything).not.toMatch(/\bthe (the|your|my)\b/i)
  })
})

describe('the yearly renewed request', () => {
  /** Two letters out a year ago. `others`: the brokers after those two were skipped, or are still to be written to. */
  const closedYearAgo = async (s: ReturnType<typeof setup>, others: 'skipped' | 'waiting' = 'skipped') => {
    if (others === 'skipped') await firstLetters(s, 2)
    else await s.runner.runTurn(USER, { type: 'tick' })
    const big = await s.requestFor('bigbroker')
    const pf = await s.requestFor('peoplefind')
    await s.store.saveRequest(USER, transition(big, { type: 'reply', at: T0 + 5 * DAY, kind: 'deleted' }).request)
    await s.store.saveRequest(USER, transition(pf, { type: 'skip', at: T0 + 5 * DAY }).request)
    s.advance(372 * DAY)
  }

  it('is off unless REREQUEST_AFTER_DAYS is set', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '2' } })
    await closedYearAgo(s)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent).toHaveLength(2)
    expect((await s.requestFor('bigbroker')).state).toBe('deleted')
  })

  it('asks again, by code, from the fixed letter, and only brokers that deleted or never answered', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '2', REREQUEST_AFTER_DAYS: '365' } })
    await closedYearAgo(s, 'waiting')
    const closed = await s.requestFor('bigbroker')
    await s.runner.runTurn(USER, { type: 'tick' })
    const renewed = s.mail.sent.filter((m) => m.subject.startsWith('Renewed: '))
    expect(renewed).toHaveLength(1)
    expect(renewed[0]).toMatchObject({ to: 'privacy@bigbroker.com', text: letter({ kind: 'rerequest', profile: await s.profile(), broker: s.brokers.get('bigbroker')!, request: closed, now: s.now() }).body })
    expect(renewed[0]!.text).toContain('you told me you had deleted my personal information')
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'sent', sentAt: s.now(), dueAt: s.now() + 45 * DAY, escalation: 0 })
    expect((await s.requestFor('peoplefind')).state).toBe('skipped')
    // It counted against today's two letters: one renewed request leaves one first letter, and that one went out.
    const firsts = s.mail.sent.slice(2).filter((m) => !m.subject.startsWith('Renewed: '))
    expect(firsts.map((m) => m.to)).toEqual(['privacy@acme-data.com'])
    expect((await s.store.listRequests(USER)).some((r) => r.brokerId === 'datacorp')).toBe(false)
  })
})

describe('order and answers', () => {
  it('sends drafts biggest first: people-search sites before everything else, whatever order they were written in', async () => {
    const list: BrokerRecord[] = [
      ...BROKERS,
      { id: 'aaa-adtech', name: 'AAA Adtech', email: 'privacy@aaa-adtech.com', domains: ['aaa-adtech.com'], sources: ['test'], stats: { deleteRequests: 1 } },
      { id: 'zzz-people', name: 'ZZZ People Search', email: 'privacy@zzz-people.com', domains: ['zzz-people.com'], sources: ['test'], stats: { deleteRequests: 0 }, kind: 'people_search' },
    ]
    const brokers = createBrokerDirectory(list)
    const store = createMemoryStore({ brokerFor: (id) => brokers.get(id), clock: () => T0 })
    const mail = createFakeMail()
    const model = scriptedModel()
    store.setProfile({ userId: USER, legalName: 'Jordan Lee', replyTo: 'jordan.k7x2@mail.test', knownEmails: [], jurisdiction: 'us-ca', firstLettersApprovedAt: T0 - DAY, paused: false })
    // Sign-up wrote a draft for every broker, in id order.
    for (const b of [...list].sort((a, z) => (a.id < z.id ? -1 : 1))) if (b.email && !b.only && b.kind !== 'platform') await store.saveRequest(USER, newRequest(`req-${b.id}`, b.id, 'us-ca'))
    const runner = createAgentRunner({ store, mail, browser: createFakeBrowser(), env: { AGENT_MODEL: 'cheap', LETTERS_PER_DAY: '3' }, harness: model.harness, brokers, now: () => T0 })
    model.queue(call('send_letters', { count: 3 }))
    await runner.runTurn(USER, { type: 'tick' })
    expect(mail.sent.map((m) => m.to)).toEqual(['privacy@zzz-people.com', 'privacy@bigbroker.com', 'privacy@peoplefind.com'])
    // No confirmed address chosen for letters: none is listed.
    expect(mail.sent[0]!.text).not.toContain('Email address')
  })

  it('shows the agent the customer’s answer to its own question', async () => {
    const s = setup()
    s.model.queue(call('ask_customer', { title: 'Keep going with Acme?', body: 'They want a fee.', options: ['Yes', 'No'] }))
    await s.runner.runTurn(USER, { type: 'user', note: 'ask' })
    const task = s.store.tasks[0]!
    await s.store.resolveTask!(USER, task.id, 'No')
    s.model.queue(say('Understood.'))
    await s.runner.runTurn(USER, { type: 'task_resolved', taskId: task.id })
    expect(s.model.requests.at(-1)!.prompt).toContain('The customer answered your question "Keep going with Acme?" with: "No".')
  })
})
