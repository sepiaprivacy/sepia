// The month's email plan is nearly used up: letters wait, and nothing else does. The same turn that an operator's hold
// would stop (hold.test.ts) goes on here: replies are read, forms are sent, and what was due stays due.

import { newRequest } from '@sepia/core'
import { describe, expect, it } from 'vitest'
import { call, say } from '../src/testing/index.ts'
import { DAY, firstLetters, setup, USER } from './fixture.ts'

/** What the API's mail driver throws while letters wait (apps/api/src/ops.ts). */
const wait = () => Object.assign(new Error('Letters wait: the email plan is nearly used up.'), { lettersWait: true })

/** Four letters out, and a plan the test can fill. `late`: it fills up only when a letter is on its way. */
async function sentFour() {
  const plan = { full: false, late: false }
  const s = setup({ lettersWait: () => plan.full })
  await firstLetters(s, 4)
  const send = s.mail.send
  s.mail.send = async (m) => {
    if (plan.full || plan.late) throw wait()
    return send(m)
  }
  return { s, plan }
}

describe('letters wait for room in the email plan', () => {
  it('a reply is read and closes its request, and a web form goes out', async () => {
    const { s, plan } = await sentFour()
    await s.store.saveRequest(USER, newRequest('req-formonly1', 'formonly', 'us-ca', 'form'))
    const id = await s.replyFrom('bigbroker', 'We have deleted all personal information we held about you.')
    plan.full = true
    const record = { messageId: id, kind: 'deleted', quote: 'We have deleted all personal information' }
    // A deletion is believed after a second reading (the last three steps).
    s.model.queue(call('read_inbox'), call('record_reply', record), call('fill_form', { ref: 'req-formonly1' }), say('Done.'), call('read_inbox'), call('record_reply', record), say('Done.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'deleted' })
    expect(s.browser.calls.length).toBeGreaterThan(0)
    expect(s.mail.sent).toHaveLength(4)
    expect(s.store.events.some((e) => e.kind === 'letter_failed')).toBe(false)
  })

  it('reminders stay due, are no failure, start no hourly retry, and go out once there is room', async () => {
    for (const how of ['full', 'late'] as const) {
      const { s, plan } = await sentFour()
      s.advance(46 * DAY)
      const before = structuredClone(await s.store.listRequests(USER))
      plan[how] = true
      const events = s.store.events.length
      const turn = await s.runner.runTurn(USER, { type: 'tick' })
      expect(await s.store.listRequests(USER)).toEqual(before)
      expect(s.store.events.slice(events).filter((e) => /letter|deadline/.test(e.kind))).toEqual([])
      expect(turn.nextWakeAt === null || turn.nextWakeAt >= s.now() + 6 * 3_600_000).toBe(true)
      plan[how] = false
      await s.runner.runTurn(USER, { type: 'tick' })
      expect(s.mail.sent.slice(4).filter((m) => /reminder/i.test(m.subject + m.text)).length, how).toBe(4)
    }
  })

  it('first letters wait without a model being paid to send them, and go out by themselves', async () => {
    const plan = { full: true }
    const s = setup({ lettersWait: () => plan.full })
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent).toHaveLength(0)
    expect(s.model.requests).toHaveLength(0)
    plan.full = false
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent).toHaveLength(4)
  })

  it('an answer that needs a letter is recorded once, and the letter follows without a second reading', async () => {
    const { s, plan } = await sentFour()
    const id = await s.replyFrom('bigbroker', 'Please send us a copy of your driver license to proceed.')
    plan.full = true
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: id, kind: 'wants_id', quote: 'a copy of your driver license' }), say('Done.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    expect(s.store.messages.find((m) => m.id === id)).toMatchObject({ classifiedAs: 'wants_id', handled: false })
    const runs = s.model.requests.length
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.model.requests.length).toBe(runs)
    plan.full = false
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.store.messages.find((m) => m.id === id)).toMatchObject({ handled: true })
    expect(s.mail.sent.some((m) => m.subject.includes('req-') && /identity document|ID/i.test(m.text) && m.inReplyTo)).toBe(true)
  })
})
