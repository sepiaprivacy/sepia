// A send refused because the broker's address is dead (Postmark 406 / invalid address) is handled like a hard
// bounce: core moves the request to the web form, and the other letters still go out.

import { describe, expect, it } from 'vitest'
import { isDeadRecipient } from '../src/effects.ts'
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
