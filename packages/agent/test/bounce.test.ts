// A send refused because the broker's address is dead (Postmark 406 / invalid address) is handled like a hard
// bounce: core moves the request to the web form, and the other letters still go out.

import { describe, expect, it } from 'vitest'
import { bounceRequest, isDeadRecipient } from '../src/effects.ts'
import { call, say } from '../src/testing/index.ts'
import { setup, USER } from './fixture.ts'

class DeadAddress extends Error {
  readonly deadRecipient = true
}

describe('dead broker addresses', () => {
  it('recognises dead-recipient errors structurally', () => {
    expect(isDeadRecipient(new DeadAddress('406'))).toBe(true)
    expect(isDeadRecipient(Object.assign(new Error('429'), { deadRecipient: false, retryable: true }))).toBe(false)
    expect(isDeadRecipient('nope')).toBe(false)
  })

  it('send_letters: a dead address moves that request to its web form and the rest are sent', async () => {
    const s = setup()
    const send = s.mail.send.bind(s.mail)
    s.mail.send = async (m) => {
      if (m.to === 'privacy@peoplefind.com') throw new DeadAddress('mail: privacy@peoplefind.com is inactive at Postmark')
      return send(m)
    }
    s.model.queue(call('send_letters', { count: 3 }), say('Done.'))
    const res = await s.runner.runTurn(USER, { type: 'tick' })
    expect(res.toolCalls.map((c) => [c.tool, c.ok])).toEqual([['send_letters', true]])
    // Three tried in order (most-requested first): the dead one does not stop the loop.
    expect(s.mail.sent.map((m) => m.to)).toEqual(['privacy@bigbroker.com', 'privacy@acme-data.com'])
    expect(res.toolCalls[0]!.summary).toMatch(/Sent 2 deletion requests/)
    expect((await s.requestFor('peoplefind')).state).toBe('form_needed')
    expect((await s.requestFor('bigbroker')).state).toBe('sent')
  })

  it('a bounce of the address the broker answered from only forgets that address', async () => {
    const s = setup()
    s.model.queue(call('send_letters', { count: 1 }), say('Sent.'))
    await s.runner.runTurn(USER, { type: 'tick' })
    const sent = await s.requestFor('bigbroker')
    const request = { ...sent, replyTo: 'case-9@tickets.bigbroker.com', replyMessageId: '<t9@tickets.bigbroker.com>' }
    await s.store.saveRequest(USER, request)
    const ctx = { userId: USER, store: s.store, mail: s.mail, profile: await s.profile(), broker: s.brokers.get('bigbroker')!, request, now: s.now() }
    // The listed address bounces late, while the broker answers from its ticket address: nothing to change.
    expect(await bounceRequest(ctx, 'HardBounce', 'privacy@bigbroker.com')).toBeNull()
    expect(await s.requestFor('bigbroker')).toEqual(request)
    // The ticket address bounces: back to the listed address, the request itself untouched.
    expect(await bounceRequest(ctx, 'HardBounce', 'Case-9@tickets.bigbroker.com')).toEqual([])
    expect(await s.requestFor('bigbroker')).toEqual(sent)
    // With no reply address, a bounce of the listed address is the real thing: the web form is next, and the address is not written to again.
    expect(await bounceRequest({ ...ctx, request: sent }, 'HardBounce', 'privacy@bigbroker.com')).not.toBeNull()
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'form_needed', emailDead: true })
  })

  it('a repeated or late bounce of a reply address never marks the listed address dead', async () => {
    const s = setup()
    s.model.queue(call('send_letters', { count: 1 }), say('Sent.'))
    await s.runner.runTurn(USER, { type: 'tick' })
    const sent = await s.requestFor('bigbroker')
    await s.store.saveRequest(USER, { ...sent, replyTo: 'case-1@tickets.bigbroker.com', replyMessageId: '<t1@tickets.bigbroker.com>' })
    const ctx = async () => ({ userId: USER, store: s.store, mail: s.mail, profile: await s.profile(), broker: s.brokers.get('bigbroker')!, request: await s.requestFor('bigbroker'), now: s.now() })
    // The first report forgets the reply address. The provider reports it again (a webhook retry, or a second
    // letter sent to it before the first report came): the listed address never bounced, so nothing changes.
    expect(await bounceRequest(await ctx(), 'HardBounce', 'case-1@tickets.bigbroker.com')).toEqual([])
    expect(await bounceRequest(await ctx(), 'HardBounce', 'case-1@tickets.bigbroker.com')).toBeNull()
    expect(await bounceRequest(await ctx(), 'HardBounce', 'someone@elsewhere.example')).toBeNull()
    const after = await s.requestFor('bigbroker')
    expect(after).toEqual(sent)
    expect(after.emailDead).toBeUndefined()
    expect(after.state).toBe('sent')
  })

  it('a reminder refused for a dead address bounces the request', async () => {
    const s = setup()
    s.model.queue(call('send_letters', { count: 1 }), say('Sent.'))
    await s.runner.runTurn(USER, { type: 'tick' })
    const r = await s.requestFor('bigbroker')
    expect(r.state).toBe('sent')
    s.mail.send = async () => {
      throw new DeadAddress('mail: privacy@bigbroker.com is inactive at Postmark')
    }
    s.advance(r.dueAt! - s.now() + 1)
    s.model.queue(say('Nothing else.'))
    await s.runner.runTurn(USER, { type: 'deadline', ref: r.ref })
    expect((await s.requestFor('bigbroker')).state).toBe('form_needed')
  })
})
