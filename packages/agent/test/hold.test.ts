// The operator's hold switch and a turn that is already running: it stops before its next step, nothing it was about
// to send is counted as sent or as failed, and the same work is done once the hold is cleared.

import { brokers as registry } from '@sepia/broker-data'
import { newRequest } from '@sepia/core'
import { describe, expect, it } from 'vitest'
import { createBrokerDirectory } from '../src/brokers.ts'
import { createAgentRunner, TurnHalted } from '../src/index.ts'
import { call, say } from '../src/testing/index.ts'
import { BROKERS, DAY, firstLetters, setup, USER } from './fixture.ts'

/** What the API's mail driver and browser client throw while the hold is on (apps/api/src/ops.ts). */
const onHold = () => Object.assign(new Error('Outgoing letters are on hold (operator switch).'), { held: true })

/** A customer with four letters out, and a switch the test can throw. `refuse` is the hold as the mail driver sees it. */
async function sentFour() {
  const hold = { on: false, refuse: false }
  const s = setup({ held: () => hold.on })
  await firstLetters(s, 4)
  const send = s.mail.send
  s.mail.send = async (m) => {
    if (hold.on || hold.refuse) throw onHold()
    return send(m)
  }
  const fill = s.browser.fill
  s.browser.fill = async (req) => {
    if (hold.on || hold.refuse) throw onHold()
    return fill(req)
  }
  return { s, hold }
}

const halted = (reason: 'held' | 'aborted') => expect.objectContaining({ name: 'TurnHalted', reason })

describe('the hold switch and a running turn', () => {
  it('a reminder that comes due while the hold is on stays due, and goes out once when it is cleared', async () => {
    const { s, hold } = await sentFour()
    s.advance(46 * DAY)
    const before = structuredClone(await s.store.listRequests(USER))
    const events = s.store.events.length

    hold.on = true
    await expect(s.runner.runTurn(USER, { type: 'tick' })).rejects.toEqual(halted('held'))
    expect(await s.store.listRequests(USER)).toEqual(before)
    expect(s.mail.sent).toHaveLength(4)
    expect(s.store.events.slice(events).map((e) => e.kind)).toEqual([])

    hold.on = false
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent).toHaveLength(8)
    expect(s.mail.sent.slice(4).every((m) => /reminder/i.test(m.subject + m.text))).toBe(true)
    for (const r of (await s.store.listRequests(USER)).filter((x) => x.state !== 'skipped')) expect(r.escalation).toBe(1)
    expect(s.store.events.some((e) => e.kind === 'letter_failed')).toBe(false)
  })

  it('a reminder refused by the mail driver at the last moment is not recorded as failed: the request goes back', async () => {
    const { s, hold } = await sentFour()
    s.advance(46 * DAY)
    const before = structuredClone(await s.store.listRequests(USER))

    // The switch is thrown after the turn asked "is there a hold?" and before the letter reaches the mail driver.
    hold.refuse = true
    await expect(s.runner.runTurn(USER, { type: 'tick' })).rejects.toBeInstanceOf(TurnHalted)
    expect(await s.store.listRequests(USER)).toEqual(before)
    expect(s.store.events.some((e) => e.kind === 'letter_failed')).toBe(false)
    expect(s.mail.sent).toHaveLength(4)

    hold.refuse = false
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.mail.sent).toHaveLength(8)
  })

  it('a broker reply whose answer is a letter stays unhandled and is answered after the hold', async () => {
    const { s, hold } = await sentFour()
    s.advance(DAY)
    const id = await s.replyFrom('peoplefind', "To process your request, please reply with a copy of your driver's license.")
    const before = structuredClone(await s.requestFor('peoplefind'))
    const record = () => s.model.queue(call('read_inbox'), call('record_reply', { messageId: id, kind: 'wants_id', quote: "please reply with a copy of your driver's license" }), say('Done.'))

    hold.refuse = true
    record()
    await expect(s.runner.runTurn(USER, { type: 'inbound', messageId: id })).rejects.toEqual(halted('held'))
    expect(await s.requestFor('peoplefind')).toEqual(before)
    expect((await s.store.unhandledInbound(USER)).map((m) => m.id)).toEqual([id])
    expect(s.store.events.some((e) => e.kind === 'letter_failed')).toBe(false)
    expect(s.mail.sent).toHaveLength(4)

    hold.refuse = false
    record()
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: id })
    expect(res.toolCalls.map((c) => [c.tool, c.ok])).toEqual([['read_inbox', true], ['record_reply', true]])
    expect(s.mail.sent).toHaveLength(5)
    expect(s.mail.sent[4]!.to).toBe('privacy@peoplefind.com')
    expect(await s.store.unhandledInbound(USER)).toEqual([])
  })

  it('when the hold comes on while the model is working, the next tool is not run: no form is started', async () => {
    const { s, hold } = await sentFour()
    await s.store.saveRequest(USER, newRequest('req-formonly1', 'formonly', 'us-ca', 'form'))
    s.model.queue(call('next_steps'), () => {
      hold.on = true // thrown while the model was deciding what to do next
      return call('fill_form', { ref: 'req-formonly1' })
    }, call('fill_form', { ref: 'req-formonly1' }))
    await expect(s.runner.runTurn(USER, { type: 'tick' })).rejects.toEqual(halted('held'))
    expect(s.browser.calls).toHaveLength(0)
    expect(s.store.formRuns).toHaveLength(0)
    expect(await s.requestFor('formonly')).toMatchObject({ state: 'draft' })
    // Stopped, not left to run on: the model was not asked again.
    expect(s.model.pending()).toBe(1)
    // Not a refusal or a failure in the customer's activity feed.
    expect(s.store.events.filter((e) => /rejected|fill_form|agent_error|agent_budget/.test(e.kind))).toEqual([])
  })

  it('a form the browser client refuses because of the hold is not a failed form: nothing is recorded or backed off', async () => {
    const { s, hold } = await sentFour()
    await s.store.saveRequest(USER, newRequest('req-formonly1', 'formonly', 'us-ca', 'form'))
    const wakes = s.store.wakes.length
    hold.refuse = true
    s.model.queue(call('fill_form', { ref: 'req-formonly1' }), say('Done.'))
    await expect(s.runner.runTurn(USER, { type: 'tick' })).rejects.toEqual(halted('held'))
    expect(s.store.formRuns).toHaveLength(0)
    expect(s.store.wakes).toHaveLength(wakes)

    hold.refuse = false
    s.model.queue(call('fill_form', { ref: 'req-formonly1' }), say('Done.'))
    const res = await s.runner.runTurn(USER, { type: 'tick' })
    expect(res.toolCalls.map((c) => [c.tool, c.ok])).toEqual([['fill_form', true]])
    expect(await s.requestFor('formonly')).toMatchObject({ state: 'sent' })
  })

  it('a confirmation link the hold refuses is not opened and not used up: it is opened once the hold is cleared', async () => {
    const { s, hold } = await sentFour()
    s.advance(DAY)
    const link = 'https://bigbroker.com/confirm?t=abc123'
    const m = await s.replyFrom('bigbroker', `Please confirm your request: ${link}`)
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'verify_link', quote: 'confirm your request' }), say('Done.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'verify_needed', links: [link] })

    s.advance(2 * 60_000)
    hold.refuse = true
    await expect(s.runner.runTurn(USER, { type: 'tick' })).rejects.toEqual(halted('held'))
    expect(s.browser.calls).toHaveLength(0)
    expect(s.store.formRuns).toHaveLength(0)
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'verify_needed', links: [link] })

    hold.refuse = false
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls.map((c) => c.url)).toEqual([link])
  })

  it('a people-search opt-out the hold refuses goes back to where it was, and is sent once the hold is cleared', async () => {
    const { s, hold } = await sentFour()
    s.store.modes.set(USER, 'auto')
    const id = s.store.addListing(USER, { siteId: 'spokeo', listingUrl: 'https://www.spokeo.com/Jordan-Lee/California/Oakland/p1234', name: 'Jordan Lee', status: 'confirmed', approved: true })
    hold.refuse = true
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    await expect(s.runner.runTurn(USER, { type: 'tick' })).rejects.toEqual(halted('held'))
    expect(s.browser.calls).toHaveLength(0)
    expect(s.store.listings[0]).toMatchObject({ status: 'confirmed', approved: true })

    hold.refuse = false
    s.model.queue(call('people_search_opt_out', { listingId: id }), say('Done.'))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(1)
    expect(s.store.listings[0]!.status).not.toBe('confirmed')
  })

  it('a written refusal of an ID demand that the hold refuses is done again later: the listing and the request go back', async () => {
    const spokeo = registry.find((b) => b.domains.includes('spokeo.com'))!
    const s = setup({ fill: () => ({ outcome: 'needs_id' }) })
    const brokers = createBrokerDirectory([...BROKERS, spokeo])
    const runner = createAgentRunner({ store: s.store, mail: s.mail, browser: s.browser, env: s.env, harness: s.model.harness, brokers, now: s.now })
    s.store.modes.set(USER, 'auto')
    const id = s.store.addListing(USER, { siteId: 'spokeo', listingUrl: 'https://www.spokeo.com/Jordan-Lee/California/Oakland/p1234', name: 'Jordan Lee', status: 'confirmed', approved: true })
    // The deletion request leaves; then the switch is thrown, and the refusal to send ID is turned away.
    const send = s.mail.send
    let refuse = false
    s.mail.send = async (m) => {
      if (refuse) throw onHold()
      refuse = true
      return send(m)
    }
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    await expect(runner.runTurn(USER, { type: 'tick' })).rejects.toEqual(halted('held'))
    expect(s.store.listings[0]).toMatchObject({ status: 'confirmed', approved: true })
    const request = (await s.store.listRequests(USER)).find((r) => r.brokerId === spokeo.id)!
    expect(request).toMatchObject({ state: 'sent', answered: [] })
    expect(s.store.events.some((e) => e.kind === 'letter_failed' || e.kind === 'ps_id_refused')).toBe(false)

    s.mail.send = send
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    await runner.runTurn(USER, { type: 'tick' })
    expect(s.store.listings[0]).toMatchObject({ status: 'id_refused' })
    // One deletion request and one refusal: nothing was sent twice.
    expect(s.mail.sent.filter((m) => m.to === spokeo.email)).toHaveLength(2)
  })

  it('a turn its caller aborts (the lock on the customer was lost) stops before the next step', async () => {
    const { s } = await sentFour()
    await s.store.saveRequest(USER, newRequest('req-formonly1', 'formonly', 'us-ca', 'form'))
    const stop = new AbortController()
    s.model.queue(call('next_steps'), () => {
      stop.abort()
      return call('fill_form', { ref: 'req-formonly1' })
    })
    await expect(s.runner.runTurn(USER, { type: 'tick' }, { signal: stop.signal })).rejects.toEqual(halted('aborted'))
    expect(s.browser.calls).toHaveLength(0)

    // Aborted before it began: nothing at all happens.
    const events = s.store.events.length
    await expect(s.runner.runTurn(USER, { type: 'tick' }, { signal: stop.signal })).rejects.toEqual(halted('aborted'))
    expect(s.store.events).toHaveLength(events)
  })
})
