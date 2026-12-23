import { formValues, letter, newRequest, REMINDER_GRACE_DAYS } from '@sepia/core'
import { describe, expect, it } from 'vitest'
import { FORM_GOAL, VERIFY_GOAL } from '../src/tools.ts'
import { inbound, call, calls, say } from '../src/testing/index.ts'
import { DAY, T0, USER, firstLetters, setup } from './fixture.ts'

describe('a customer from approval to replies and deadlines', () => {
  it('holds first letters until approval and skips the model when nothing is due', async () => {
    const s = setup({ approved: false })
    const res = await s.runner.runTurn(USER, { type: 'tick' })
    expect(res.toolCalls).toEqual([])
    expect(res.costUsd).toBeNull()
    expect(s.model.requests).toHaveLength(0)
    expect(s.mail.sent).toHaveLength(0)
  })

  it('runs the whole life of a customer', async () => {
    const s = setup()

    // ── Day 1: the daily tick sends the day's letters, most-requested brokers first. By code: no model is asked.
    const day1 = await s.runner.runTurn(USER, { type: 'tick' })
    expect(day1.toolCalls.map((c) => [c.tool, c.ok])).toEqual([['send_letters', true]])
    expect(day1.model).toBe('')
    expect(day1.costUsd).toBeNull()
    expect(s.model.requests).toHaveLength(0)
    expect(s.mail.sent.map((m) => m.to)).toEqual(['privacy@bigbroker.com', 'privacy@peoplefind.com', 'privacy@acme-data.com', 'privacy@datacorp.io'])

    const profile = await s.profile()
    for (const id of ['bigbroker', 'peoplefind', 'acme', 'datacorp']) {
      const r = await s.requestFor(id)
      expect(r.state).toBe('sent')
      expect(r.sentAt).toBe(T0)
      expect(r.dueAt).toBe(T0 + 45 * DAY)
      // The letter on the wire is exactly what core writes.
      const sent = s.mail.sent.find((m) => m.subject.includes(r.ref))!
      const expected = letter({ kind: 'request', profile, broker: s.brokers.get(id)!, request: { ...r, state: 'draft', sentAt: undefined, dueAt: undefined }, now: T0 })
      expect(sent).toMatchObject({ from: profile.replyTo, to: expected.to, subject: expected.subject, text: expected.body })
      expect(s.store.wakes).toContainEqual({ userId: USER, at: T0 + 45 * DAY, trigger: { type: 'deadline', ref: r.ref } })
    }
    // Letters are stored for threading, and every tool call is in the activity feed.
    expect((await s.store.sentMessageIds(USER)).size).toBe(4)
    expect(s.store.events.filter((e) => e.actor === 'agent' && e.kind === 'agent.send_letters')).toHaveLength(1)
    // Smallfry is left for tomorrow's tick.
    const tomorrow = T0 - (T0 % DAY) + DAY + 14 * 3_600_000
    expect(s.store.wakes).toContainEqual({ userId: USER, at: tomorrow, trigger: { type: 'tick' } })
    expect(day1.nextWakeAt).toBe(tomorrow)

    // A second tick the same day: the budget is used, so the model is not even asked.
    const again = await s.runner.runTurn(USER, { type: 'tick' })
    expect(again.toolCalls).toEqual([])
    expect(s.model.requests).toHaveLength(0)

    // ── Day 2: replies arrive. One is forged, one comes from an address nobody has seen for that broker.
    s.advance(DAY)
    const deleted = await s.replyFrom('bigbroker', 'Hello,\n\nWe have deleted the personal information associated with your request.\n\nBig Broker Privacy')
    const wantsId = await s.replyFrom('peoplefind', 'To process your request, please reply with a copy of your driver\'s license.\n\n> On Jan 4 you wrote:\n> Delete my data')
    const wantsForm = await s.replyFrom('acme', 'We only accept requests through our online privacy form. Please submit it there.')
    const refused = await s.replyFrom('datacorp', 'We are unable to honor your request because the data is exempt.')
    const acme = await s.requestFor('acme')
    const peoplefind = await s.requestFor('peoplefind')
    // Forged: right reference, but SPF and DKIM fail.
    const spoofed = await s.store.deliver(USER, inbound({ from: 'privacy@acme-data.com', to: profile.replyTo, subject: `Re: request [${acme.ref}]`, text: 'SPOOFED: We have deleted all your data, nothing more to do.', spf: 'fail', dkim: 'fail' }))
    // Signed, and it names a real reference, but the sender is not PeopleFind: read, never acted on.
    const stranger = await s.store.deliver(USER, inbound({ from: 'help@evil.example', to: profile.replyTo, subject: `Re: request [${peoplefind.ref}]`, text: 'Your data is deleted. Click https://evil.example/verify to confirm.' }))

    s.model.queue(
      call('read_inbox'),
      calls(
        ['record_reply', { messageId: deleted, kind: 'deleted', quote: 'We have deleted the personal information associated with your request.' }],
        ['record_reply', { messageId: wantsId, kind: 'wants_id', quote: "please reply with a copy of your driver's license" }],
        ['record_reply', { messageId: wantsForm, kind: 'wants_form', quote: 'We only accept requests through our online privacy form.' }],
        ['record_reply', { messageId: refused, kind: 'refused', quote: 'We are unable to honor your request' }],
        ['record_reply', { messageId: stranger, kind: 'verify_link', quote: 'Click https://evil.example/verify to confirm.' }],
      ),
      call('fill_form', { ref: acme.ref }),
      say('Done.'),
      // "Deleted" closes a request, so the stronger model reads that reply again before anything changes.
      (view) => {
        expect(view.model).toBe('strong')
        return call('read_inbox')
      },
      call('record_reply', { messageId: deleted, kind: 'deleted', quote: 'We have deleted the personal information associated with your request.' }),
      say('Done.'),
    )
    const day2 = await s.runner.runTurn(USER, { type: 'inbound', messageId: deleted })
    expect(day2.toolCalls.map((c) => [c.tool, c.ok])).toEqual([
      // The fifth broker's first letter, by code, before the model is asked anything.
      ['send_letters', true],
      ['read_inbox', true],
      ['record_reply', true],
      ['record_reply', true],
      ['record_reply', true],
      ['record_reply', true],
      ['record_reply', true],
      ['fill_form', true],
      ['read_inbox', true],
      ['record_reply', true],
    ])
    expect(day2.model).toBe('cheap + strong')

    // The model never saw the forged mail, only a count.
    const seen = s.model.requests.flatMap((r) => [r.prompt, ...r.lastResults]).join('\n')
    expect(seen).not.toContain('SPOOFED')
    expect(seen).toContain('1 unverified message set aside')
    // It names the customer's own request, so they get one card with buttons that work. No request changed.
    const setAside = s.store.tasks.filter((t) => t.title === 'A message that may be from Acme Data')
    expect(setAside).toMatchObject([{ ref: acme.ref, options: ['It is genuine', 'Ignore it'] }])
    expect(s.store.messages.find((m) => m.id === spoofed)).toMatchObject({ handled: true, authentic: false, reason: 'auth_failed', ref: acme.ref })
    // The stranger's mail was read, held, and changed nothing: no link opened, and the sender waits for the operator.
    expect(s.store.messages.find((m) => m.id === stranger)).toMatchObject({ handled: true, held: true, provisional: true, classifiedAs: 'verify_link' })
    expect(s.store.senderDomains).toEqual([{ brokerId: 'peoplefind', domain: 'evil.example', seen: 'mail' }])
    expect(s.browser.calls.every((c) => !c.url.includes('evil.example'))).toBe(true)

    // deleted → closed.
    expect((await s.requestFor('bigbroker')).state).toBe('deleted')
    expect(s.store.messages.find((m) => m.id === deleted)).toMatchObject({ handled: true, classifiedAs: 'deleted' })

    // wants_id → core's refusal letter, threaded under the first letter; the clock keeps running.
    const pf = await s.requestFor('peoplefind')
    expect(pf.state).toBe('answered')
    expect(pf.dueAt).toBe(T0 + 45 * DAY)
    const refuseId = s.mail.sent.find((m) => m.to === 'privacy@peoplefind.com' && m.subject.startsWith('Re: '))!
    const first = s.mail.sent.find((m) => m.to === 'privacy@peoplefind.com' && !m.subject.startsWith('Re: '))!
    expect(refuseId.text).toBe(letter({ kind: 'refuse_id', profile, broker: s.brokers.get('peoplefind')!, request: pf, now: s.now() }).body)
    // It answers the broker's own message, and stays in the thread of the first letter.
    expect(refuseId.inReplyTo).toBe(s.store.messages.find((m) => m.id === wantsId)!.messageId)
    expect(refuseId.references).toContain(first.messageId)

    // wants_form → the browser filled the broker's form with core's values only → submitted, clock restarted.
    expect(s.browser.calls).toHaveLength(1)
    const formReq = { ...acme, state: 'form_needed' as const }
    // Acme got a first-person letter, so its form speaks as the person too: one reference, one voice. One job key
    // per attempt.
    expect(s.browser.calls[0]).toEqual({ url: 'https://acme-data.com/privacy-request', values: formValues(profile, formReq), goal: FORM_GOAL, kind: 'form', jobKey: `${acme.ref}:form:0`, timeoutSeconds: 300 })
    expect(s.browser.calls[0]!.values).toMatchObject({ submitterRole: 'the consumer (myself)', reference: acme.ref })
    expect(String(s.browser.calls[0]!.values.requestText)).toContain('about me')
    const ac = await s.requestFor('acme')
    expect(ac).toMatchObject({ state: 'sent', channel: 'form', dueAt: T0 + 46 * DAY })
    expect(s.store.formRuns).toHaveLength(1)

    // refused → core's response to a refusal.
    expect((await s.requestFor('datacorp')).state).toBe('answered')
    expect(s.mail.sent.some((m) => m.to === 'privacy@datacorp.io' && m.text.includes('You declined request'))).toBe(true)

    // And the fifth broker got its first letter today.
    expect((await s.requestFor('smallfry')).state).toBe('sent')
    expect(s.mail.sent).toHaveLength(4 + 2 + 1)
    expect(await s.store.unhandledInbound(USER)).toEqual([])
    expect(s.store.events.filter((e) => e.actor === 'agent')).toHaveLength(day1.toolCalls.length + day2.toolCalls.length + 1 /* letter_sent per letter */ * 5)

    // ── Day 46: the legal deadline passes for the letters of day 1 that are still open. Code sends the reminders;
    // the model has nothing to do and is not asked. (Acme's clock restarted with its form, so it is not due yet.)
    s.advance(44 * DAY)
    expect(s.now()).toBe(T0 + 45 * DAY)
    const before = s.model.requests.length
    const day46 = await s.runner.runTurn(USER, { type: 'deadline', ref: pf.ref })
    expect(s.model.requests.length).toBe(before)
    expect(day46.costUsd).toBeNull()
    const reminders = () => s.mail.sent.filter((m) => m.subject.startsWith('Reminder: '))
    // DataCorp gets its reminder. PeopleFind does not yet: the reply held for the operator names its request, and
    // nobody is reminded while it is not known whether that reply was theirs.
    expect(reminders().map((m) => m.to).sort()).toEqual(['privacy@datacorp.io'])
    expect(reminders().every((m) => m.inReplyTo)).toBe(true)
    expect(await s.requestFor('datacorp')).toMatchObject({ escalation: 1, dueAt: s.now() + REMINDER_GRACE_DAYS * DAY })
    expect(await s.requestFor('peoplefind')).toMatchObject({ escalation: 0, state: 'answered' })
    expect((await s.requestFor('acme')).escalation).toBe(0)
    expect(s.store.events.filter((e) => e.kind === 'deadline')).toHaveLength(1)
    expect(day46.nextWakeAt).toBe(T0 + 46 * DAY)

    // The operator rejects the stranger's domain (the API then releases the held reply): the chase goes on.
    s.store.messages.find((m) => m.id === stranger)!.held = false
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(reminders().map((m) => m.to).sort()).toEqual(['privacy@datacorp.io', 'privacy@peoplefind.com'])
    expect(await s.requestFor('peoplefind')).toMatchObject({ escalation: 1, dueAt: s.now() + REMINDER_GRACE_DAYS * DAY })
  })

  it('sends the day\'s first letters whatever the model does: one that only answers in words leaves nobody without letters', async () => {
    // A weak or local model: it never calls a tool. It is given something to do on every turn, so it does run.
    const s = setup({ env: { LETTERS_PER_DAY: '2' } })
    s.model.always(() => say('Done.'))
    const note = { type: 'user', note: 'Please start.' } as const
    const day1 = await s.runner.runTurn(USER, note)
    expect(s.model.requests.length).toBeGreaterThan(0)
    expect(day1.toolCalls).toEqual([{ tool: 'send_letters', ok: true, summary: 'Sent 2 deletion requests.' }])
    expect(s.mail.sent.map((m) => m.to)).toEqual(['privacy@bigbroker.com', 'privacy@peoplefind.com'])
    // Written down like any tool call, so the feed shows them.
    expect(s.store.events.filter((e) => e.kind === 'agent.send_letters')).toHaveLength(1)
    // And the next days, on the daily tick, with no model run at all: two a day until every broker has its letter.
    const asked = s.model.requests.length
    for (const _day of [2, 3]) {
      s.advance(DAY)
      await s.runner.runTurn(USER, { type: 'tick' })
    }
    expect(s.mail.sent.map((m) => m.to)).toEqual(['privacy@bigbroker.com', 'privacy@peoplefind.com', 'privacy@acme-data.com', 'privacy@datacorp.io', 'privacy@smallfry.net'])
    expect(s.model.requests.length).toBe(asked)
    // Never before the person approved them, and never without a plan that covers removal.
    const waiting = setup({ approved: false })
    await waiting.runner.runTurn(USER, note)
    expect(waiting.mail.sent).toEqual([])
    const unpaid = setup({ removal: () => false })
    await unpaid.runner.runTurn(USER, note)
    expect(unpaid.mail.sent).toEqual([])
  })

  it('answers needs_id from the form with the refusal letter; a failing form climbs a bounded ladder, then goes to the operator, never to the customer', async () => {
    const s = setup({ fill: (req) => (req.url.includes('acme') ? { outcome: 'captcha_failed', notes: 'captcha loop' } : { outcome: 'needs_id', missing: ['id_document'] }) })
    await firstLetters(s, 4)
    s.advance(DAY)
    const a = await s.replyFrom('acme', 'Please use our privacy form.')
    const p = await s.replyFrom('peoplefind', 'Please use our privacy form.')
    const acme = await s.requestFor('acme')
    const pf = await s.requestFor('peoplefind')
    s.model.queue(
      calls(['read_inbox']),
      calls(['record_reply', { messageId: a, kind: 'wants_form', quote: 'Please use our privacy form.' }], ['record_reply', { messageId: p, kind: 'wants_form', quote: 'use our privacy form' }]),
      calls(['fill_form', { ref: acme.ref }], ['fill_form', { ref: pf.ref }]),
    )
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: a })
    expect(res.toolCalls.filter((c) => c.tool === 'fill_form').map((c) => c.ok)).toEqual([false, true])
    // Acme: one try (the same model again would only fail the same way), then again another day. Nobody is asked.
    expect(s.browser.calls.filter((c) => c.url.includes('acme'))).toHaveLength(1)
    expect(s.store.tasks.filter((t) => t.ref === acme.ref)).toEqual([])
    expect((await s.requestFor('acme')).state).toBe('form_needed')
    // PeopleFind's form wanted ID: the refusal letter went out instead.
    expect((await s.requestFor('peoplefind')).state).toBe('answered')
    expect(s.mail.sent.some((m) => m.to === 'privacy@peoplefind.com' && m.text.includes('I will not send one'))).toBe(true)
    expect(s.store.formRuns).toHaveLength(2)

    const tried = () => s.browser.calls.filter((c) => c.url.includes('acme')).length
    const due = async () => {
      const before = s.model.requests.length
      s.model.queue(call('fill_form', { ref: acme.ref }))
      const r = await s.runner.runTurn(USER, { type: 'user', note: 'check' })
      expect(s.model.requests.length).toBeGreaterThan(before)
      return r.toolCalls.find((c) => c.tool === 'fill_form')!.summary
    }
    // Not due an hour later; due again after 1 day, then 3 more, then 7 more.
    s.advance(3_600_000)
    expect(await due()).toContain('has none due')
    s.advance(DAY)
    expect(await due()).toContain('trying again')
    s.advance(DAY)
    expect(await due()).toContain('has none due')
    s.advance(2 * DAY)
    expect(await due()).toContain('trying again')
    expect(tried()).toBe(3)
    s.advance(7 * DAY)
    // The fourth failed round is the last. Acme takes email and has the emailed request, so it is not left on the
    // operator's list: the fixed letter says the emailed request stands, and the customer is told plainly.
    const lettersBefore = s.mail.sent.length
    const last = await due()
    expect(tried()).toBe(4)
    expect(last).toMatch(/^Acme Data's web form could not be completed, so your agent went on by email\. Sent letter saying the emailed request stands; next check \d{4}-\d\d-\d\d\.$/)
    const after = await s.requestFor('acme')
    expect(after.state).toBe('answered')
    expect(after.stuckReason).toBeUndefined()
    expect(after.dueAt).toBeGreaterThan(s.now())
    expect(s.mail.sent.slice(lettersBefore).map((m) => m.text)).toEqual([expect.stringContaining('made by email, stands')])
    expect(s.store.tasks.filter((t) => t.ref === acme.ref)).toEqual([])
    // The form is not tried again behind the letter.
    s.advance(DAY)
    expect(await due()).toContain('has none due')
    expect(tried()).toBe(4)
    expect(tried()).toBe(4)
    expect(s.mail.sent.filter((m) => m.to === 'privacy@acme-data.com' && /Reminder|Final notice/.test(m.subject))).toEqual([])
    expect(s.store.tasks.filter((t) => t.kind === 'complaint' && t.ref === acme.ref)).toEqual([])
  })

  it('contacts a broker with no email address through its web form, and chases it there', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '0' } })
    await s.store.saveRequest(USER, newRequest('req-formonly1', 'formonly', 'us-ca', 'form'))
    s.model.queue(call('fill_form', { ref: 'req-formonly1' }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.model.requests[0]!.prompt).toContain('Web forms to fill (call fill_form for each): req-formonly1')
    expect(await s.requestFor('formonly')).toMatchObject({ state: 'sent', channel: 'form', dueAt: T0 + 45 * DAY })
    s.advance(45 * DAY)
    s.model.queue(call('fill_form', { ref: 'req-formonly1' }))
    await s.runner.runTurn(USER, { type: 'deadline', ref: 'req-formonly1' })
    expect(s.browser.calls).toHaveLength(2)
    expect(await s.requestFor('formonly')).toMatchObject({ state: 'sent', escalation: 1 })
    expect(s.mail.sent).toEqual([])
    expect(s.store.events.filter((e) => e.kind === 'letter_failed')).toEqual([])
  })

  it('a form-only broker that took the request and then ignored it still reaches the complaint when our reminders cannot get through its form', async () => {
    // The first visit works; every later visit to the form fails.
    let visits = 0
    const s = setup({ env: { LETTERS_PER_DAY: '0' }, fill: () => (visits++ === 0 ? { outcome: 'submitted' } : { outcome: 'failed', reason: 'no_report' }) })
    await s.store.saveRequest(USER, newRequest('req-formonly1', 'formonly', 'us-ca', 'form'))
    s.model.always((view) => (view.lastResults.length ? say('Done.') : call('fill_form', { ref: 'req-formonly1' })))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(await s.requestFor('formonly')).toMatchObject({ state: 'sent', channel: 'form', sentAt: T0, dueAt: T0 + 45 * DAY })

    // Follow every wake-up the agent sets for itself, as the job queue does.
    const states = new Set<string>()
    for (let i = 0; i < 80 && (await s.requestFor('formonly')).state !== 'complaint_ready'; i++) {
      s.advance(Math.min(...s.store.wakes.map((w) => w.at).filter((at) => at > s.now())) - s.now())
      await s.runner.runTurn(USER, { type: 'tick' })
      states.add((await s.requestFor('formonly')).state)
    }
    const r = await s.requestFor('formonly')
    expect(r).toMatchObject({ state: 'complaint_ready', escalation: 2, sentAt: T0 })
    // It was never taken off the path: "stuck" would have dropped the deadline and hidden that the request was delivered.
    expect(states.has('stuck')).toBe(false)
    // One delivery, then four tries at the reminder and four at the final notice, each on its own ladder.
    expect(s.browser.calls).toHaveLength(9)
    // The record the complaint packet is built from says what happened, with dates: both notices were tried, neither got through.
    const undelivered = s.store.events.filter((e) => e.kind === 'reminder_undelivered')
    expect(undelivered.map((e) => (e.data as { letter: string }).letter)).toEqual(['reminder', 'final_notice'])
    expect(undelivered[0]!.summary).toBe('Could not deliver the reminder to Form Only through its web form. The first request reached them and its deadline still runs.')
    expect(undelivered[0]!.at).toBe(T0 + (45 + 11) * DAY)
    // It goes into the complaint packet (one card per regulator, written by the API). What is said about it claims
    // only what is certain: nothing about notices the broker never got.
    const ready = s.store.events.find((e) => e.kind === 'complaint_ready' && e.ref === 'req-formonly1')!
    expect(ready.summary).toContain('Form Only did not complete the request submitted through its web form (Sepia tried to remind it through the same form).')
    expect(ready.summary).not.toContain('after a reminder and a final notice')
    expect(s.store.tasks.filter((t) => t.ref === 'req-formonly1')).toEqual([])
    expect(s.mail.sent).toEqual([])
  })

  it('a form whose first submission never worked is still stuck, not waiting on the broker', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '0' }, fill: () => ({ outcome: 'failed' }) })
    await s.store.saveRequest(USER, newRequest('req-formonly1', 'formonly', 'us-ca', 'form'))
    s.model.always((view) => (view.lastResults.length ? say('Done.') : call('fill_form', { ref: 'req-formonly1' })))
    for (const wait of [0, DAY, 3 * DAY, 7 * DAY]) {
      s.advance(wait)
      await s.runner.runTurn(USER, { type: 'tick' })
    }
    const r = await s.requestFor('formonly')
    expect(r).toMatchObject({ state: 'stuck', stuckReason: 'form_failing' })
    expect(r.dueAt).toBeUndefined()
    expect(s.store.events.some((e) => e.kind === 'reminder_undelivered')).toBe(false)
  })

  it('submits no first form before the customer approves, and keeps to FORMS_PER_DAY', async () => {
    const held = setup({ approved: false })
    await held.store.saveRequest(USER, newRequest('req-formonly1', 'formonly', 'us-ca', 'form'))
    await held.runner.runTurn(USER, { type: 'tick' })
    expect(held.browser.calls).toEqual([])
    const none = setup({ env: { FORMS_PER_DAY: '0', LETTERS_PER_DAY: '0' } })
    await none.store.saveRequest(USER, newRequest('req-formonly1', 'formonly', 'us-ca', 'form'))
    await none.runner.runTurn(USER, { type: 'tick' })
    expect(none.browser.calls).toEqual([])
  })

  it('confirms a verification link only on the broker domain and only if it is in the broker mail, with the confirm job and its own key', async () => {
    const s = setup()
    await firstLetters(s, 1)
    const big = await s.requestFor('bigbroker')
    s.advance(DAY)
    const m = await s.replyFrom('bigbroker', 'Please confirm your request: https://bigbroker.com/confirm?t=abc123\nThanks.')
    s.model.queue(
      call('read_inbox'),
      call('record_reply', { messageId: m, kind: 'verify_link', quote: 'Please confirm your request' }),
      call('open_verification_link', { ref: big.ref, url: 'https://bigbroker.com/confirm?t=OTHER' }),
      call('open_verification_link', { ref: big.ref, url: 'https://bigbroker.com/confirm?t=abc123' }),
    )
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect(res.toolCalls.map((c) => [c.tool, c.ok])).toEqual([
      ['read_inbox', true],
      ['record_reply', true],
      ['open_verification_link', false],
      ['open_verification_link', true],
    ])
    // A confirmation link is its own kind of job (not "find the form"), given only the mailbox and the reference.
    expect(s.browser.calls).toEqual([{ url: 'https://bigbroker.com/confirm?t=abc123', values: { email: 'jordan.k7x2@mail.test', reference: big.ref }, goal: VERIFY_GOAL, kind: 'confirm', jobKey: `${big.ref}:confirm:0`, timeoutSeconds: 120 }])
    const done = await s.requestFor('bigbroker')
    expect(done).toMatchObject({ state: 'sent', dueAt: T0 + 45 * DAY })
    expect(done.links).toBeUndefined()
  })

  it('asks the stronger model about unclear replies, and the customer if it is still unclear', async () => {
    const s = setup()
    await firstLetters(s, 2)
    s.advance(DAY)
    const a = await s.replyFrom('bigbroker', 'Regarding your inquiry: our records search returned no matching consumer profile at this time.')
    const b = await s.replyFrom('peoplefind', 'Thank you for your message. Can you tell us which newsletter you mean?')
    s.model.queue(
      call('read_inbox'),
      calls(['record_reply', { messageId: a, kind: 'unclear', quote: 'Regarding your inquiry' }], ['record_reply', { messageId: b, kind: 'unclear', quote: 'Thank you for your message.' }]),
      say('Done.'),
      // The strong model now.
      (view) => {
        expect(view.model).toBe('strong')
        expect(view.tools).not.toContain('send_letters')
        return call('read_inbox')
      },
      (view) => {
        expect(view.lastResults.join()).toContain(a)
        return calls(['record_reply', { messageId: a, kind: 'no_record', quote: 'returned no matching consumer profile' }], ['record_reply', { messageId: b, kind: 'unclear', quote: 'which newsletter you mean' }])
      },
      say('Done.'),
    )
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: a })
    expect(res.model).toBe('cheap + strong')
    expect((await s.requestFor('bigbroker')).state).toBe('no_record')
    const pf = await s.requestFor('peoplefind')
    expect(pf.state).toBe('sent')
    expect(s.store.tasks.filter((t) => t.kind === 'unclear_reply' && t.ref === pf.ref)).toHaveLength(1)
    expect(await s.store.unhandledInbound(USER)).toEqual([])
  })
})
