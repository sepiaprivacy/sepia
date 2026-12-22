// Web forms and confirmation links: evidence, the bounded ladder, the operator's list, and mail that answers a form.

import { newRequest, transition, type Request } from '@sepia/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formLadder, linkLadder, outageWakeAt, type FormAttempt } from '../src/form-ladder.ts'
import { formRequestFor } from '../src/form-mail.ts'
import { cleanPageText, formAddresses, pickLinks } from '../src/forms.ts'
import { call, calls, inbound, say } from '../src/testing/index.ts'
import { BROKERS, DAY, setup, T0, USER } from './fixture.ts'

const HOUR = 3_600_000
const FORM_ONLY = 'req-formonly1'

/** A broker with no email address: its web form is the only way in. */
async function formOnly(s: ReturnType<typeof setup>) {
  await s.store.saveRequest(USER, newRequest(FORM_ONLY, 'formonly', 'us-ca', 'form'))
}
/** A broker that answered "use our form". */
async function wantsForm(s: ReturnType<typeof setup>, brokerId = 'acme', ref = 'req-acme0001'): Promise<Request> {
  const r = transition(transition(newRequest(ref, brokerId, 'us-ca'), { type: 'sent', at: T0 - DAY }).request, { type: 'reply', at: T0, kind: 'wants_form' }).request
  await s.store.saveRequest(USER, r)
  return r
}
async function fill(s: ReturnType<typeof setup>, ref: string) {
  s.model.queue(call('fill_form', { ref }))
  const res = await s.runner.runTurn(USER, { type: 'tick' })
  return res.toolCalls.find((c) => c.tool === 'fill_form')
}

afterEach(() => vi.useRealTimers())

describe('"submitted" needs evidence', () => {
  it('a submit the page did not confirm is never reported as done, is not sent again at once, and stops after one more try', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '0', BROWSER_MODEL_STRONG: 'strong/vision' }, fill: () => ({ outcome: 'unconfirmed', reason: 'confirmation_not_on_page', submitPressed: true }) })
    await formOnly(s)
    const first = await fill(s, FORM_ONLY)
    expect(first).toMatchObject({ ok: false, summary: `Sent Form Only's web form, but its page did not confirm it. Waiting for their email; trying again on 2027-01-09 if none comes.` })
    // One run: the form may have gone through, so it is not sent a second time on the stronger model.
    expect(s.browser.calls).toHaveLength(1)
    // Not sent, no legal clock: nothing downstream may treat it as submitted.
    const r = await s.requestFor('formonly')
    expect(r).toMatchObject({ state: 'draft', channel: 'form' })
    expect(r.sentAt).toBeUndefined()
    expect(r.dueAt).toBeUndefined()
    // The broker's email gets five days to arrive.
    s.advance(4 * DAY)
    expect(await fill(s, FORM_ONLY)).toBeUndefined() // nothing due: the model is not even asked
    expect(s.browser.calls).toHaveLength(1)
    s.advance(DAY + 1)
    const second = await fill(s, FORM_ONLY)
    expect(s.browser.calls).toHaveLength(2)
    // A third copy helps nobody: it goes to the operator's list, with the reason.
    expect(second!.summary).toBe('Sepia sent Form Only\'s web form, but its website did not confirm it and no email came. It is on our list to fix. You do not need to do anything.')
    expect(await s.requestFor('formonly')).toMatchObject({ state: 'stuck', stuckReason: 'form_unconfirmed' })
    expect(s.store.tasks).toEqual([])
  })

  it('stores what the run returned: the start address, the job key, and page text made safe to show', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '0' }, fill: () => ({ outcome: 'submitted', confirmation: 'Thank you. Reference ACME-0001. Questions? Call 1-800-555-0199.', notes: 'The page confirmed the request. Agent note: see https://evil.example/pay', costUsd: 0.0421, filled: ['fullName', 'email'], submitPressed: true }) })
    await formOnly(s)
    expect(await fill(s, FORM_ONLY)).toMatchObject({ ok: true, summary: "Submitted Form Only's web form. Their page confirmed it." })
    const run = s.store.formRuns[0]!
    expect(run).toMatchObject({ ref: FORM_ONLY, url: 'https://formonly.com', jobKey: `${FORM_ONLY}:form:0` })
    expect(run.result).toMatchObject({ costUsd: 0.0421, filled: ['fullName', 'email'] })
    expect(run.result.confirmation).toBe('Thank you. Reference ACME-0001. Questions? Call [number removed].')
    expect(run.result.notes).toBe('The page confirmed the request. Agent note: see [link removed]')
    expect(await s.requestFor('formonly')).toMatchObject({ state: 'sent', channel: 'form', dueAt: T0 + 45 * DAY })
  })

  it('the same attempt recorded twice (two copies of one turn) is one run', async () => {
    const s = setup()
    const result = { outcome: 'failed' as const, finalUrl: null, screenshot: null, notes: '', steps: 1, model: 'm', seconds: 1 }
    const a = await s.store.addFormRun(USER, FORM_ONLY, result, { url: 'https://formonly.com', jobKey: `${FORM_ONLY}:form:0` })
    const b = await s.store.addFormRun(USER, FORM_ONLY, result, { url: 'https://formonly.com', jobKey: `${FORM_ONLY}:form:0` })
    expect(a).toBe(b)
    expect(s.store.formRuns).toHaveLength(1)
  })

  it('removes links, addresses and phone numbers from page text, and keeps reference numbers', () => {
    expect(cleanPageText('Removal failed.\n Call 1-800-555-0199 or (510) 555-0100, visit www.evil.example/x or evil-site.com, write help@evil.example')).toBe('Removal failed. Call [number removed] or [number removed], visit [link removed] or [link removed], write [address removed]')
    expect(cleanPageText('Reference number: ACME-0001, case REQ-2026-000123')).toBe('Reference number: ACME-0001, case REQ-2026-000123')
  })
})

describe('the ladder is bounded and ends at the operator, not the customer', () => {
  it('an outage on our side is not the broker\'s failure: it is not counted, does not use up the day, and is tried again within the hour', async () => {
    let down = true
    const s = setup({ env: { LETTERS_PER_DAY: '0', FORMS_PER_DAY: '1' }, fill: () => (down ? { outcome: 'unavailable', reason: 'model_error', model: '' } : { outcome: 'submitted' }) })
    await formOnly(s)
    for (let i = 0; i < 6; i++) {
      const out = await fill(s, FORM_ONLY)
      expect(out!.summary).toBe("Sepia's browser was not available, so Form Only's web form was not tried. Trying again within the hour.")
      // The wake-up for the next try is 15 to 30 minutes away: soon, and not the same minute for every request.
      const soon = s.store.wakes.map((w) => w.at - s.now()).filter((ms) => ms > 0 && ms < HOUR)
      expect(soon).toHaveLength(1)
      expect(soon[0]).toBeGreaterThanOrEqual(15 * 60_000)
      expect(soon[0]).toBeLessThan(30 * 60_000)
      s.advance(10 * 60_000)
      expect(await fill(s, FORM_ONLY)).toBeUndefined() // not at once
      s.advance(20 * 60_000)
    }
    expect(s.browser.calls).toHaveLength(6)
    expect(outageWakeAt(T0, 'req-aaaa0001')).not.toBe(outageWakeAt(T0, 'req-bbbb0002'))
    // Six outages later the request is exactly where it was: not failed, not stuck, nobody asked.
    expect(await s.requestFor('formonly')).toMatchObject({ state: 'draft' })
    expect(s.store.tasks).toEqual([])
    expect(formLadder(await s.store.formAttempts!(USER), FORM_ONLY)).toMatchObject({ rounds: 0, stop: null })
    down = false
    expect(await fill(s, FORM_ONLY)).toMatchObject({ ok: true })
    expect(await s.requestFor('formonly')).toMatchObject({ state: 'sent' })
  })

  it('"no form here" is an answer: the next round starts from the next address, then it stops', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '0' }, fill: () => ({ outcome: 'not_found' }) })
    const r = await wantsForm(s)
    expect((await fill(s, r.ref))!.summary).toContain('trying again on 2027-01-05')
    s.advance(DAY)
    const last = await fill(s, r.ref)
    expect(s.browser.calls.map((c) => c.url)).toEqual(['https://acme-data.com/privacy-request', 'https://acme-data.com'])
    expect(last!.summary).toBe("We could not find a privacy request form on Acme Data's website. It is on our list to fix. You do not need to do anything.")
    expect(await s.requestFor('acme')).toMatchObject({ state: 'stuck', stuckReason: 'form_not_found' })
    expect(s.store.tasks).toEqual([])
  })

  it('a form that requires a date of birth is not an ID demand: no refusal letter, a truthful reason', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '0' }, fill: () => ({ outcome: 'blocked', missing: ['birth_date'], reason: 'missing_data' }) })
    const r = await wantsForm(s)
    await fill(s, r.ref)
    expect(await s.requestFor('acme')).toMatchObject({ state: 'form_needed' })
    s.advance(DAY)
    const last = await fill(s, r.ref)
    expect(last!.summary).toBe("Acme Data's web form requires a detail Sepia does not have for you, such as a date of birth, a phone number or a street address. It is on our list to fix. You do not need to do anything.")
    expect(await s.requestFor('acme')).toMatchObject({ state: 'stuck', stuckReason: 'form_needs_detail' })
    // Nothing was sent that says "you asked me for an identity document": nobody asked for one.
    expect(s.mail.sent).toEqual([])
  })

  it('an ID demand on a broker with no email address is marked as it is: no pretend refusal, no clock, no card', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '0' }, fill: () => ({ outcome: 'needs_id', missing: ['id_document'], reason: 'id_demanded' }) })
    await formOnly(s)
    const out = await fill(s, FORM_ONLY)
    expect(out!.summary).toBe("Form Only's web form demands an identity document. Sepia never sends one. It is on our list to fix. You do not need to do anything.")
    const r = await s.requestFor('formonly')
    expect(r).toMatchObject({ state: 'stuck', stuckReason: 'id_demanded' })
    expect(r.dueAt).toBeUndefined()
    expect(r.answered).toEqual([]) // no answer was sent, so none is recorded
    expect(s.mail.sent).toEqual([])
    expect(s.store.tasks).toEqual([])
    expect(s.store.events.filter((e) => e.kind === 'letter_failed')).toEqual([])
    // Months later nothing has escalated: no reminder through the form, no complaint about notices never delivered.
    s.advance(120 * DAY)
    await s.runner.runTurn(USER, { type: 'deadline', ref: FORM_ONLY })
    expect(s.browser.calls).toHaveLength(1)
    expect(await s.requestFor('formonly')).toMatchObject({ state: 'stuck', escalation: 0 })
  })

  it('a second try in the same turn only with a stronger model, and never after a button was pressed', async () => {
    const strong = setup({ env: { LETTERS_PER_DAY: '0', BROWSER_MODEL_STRONG: 'strong/vision' }, fill: (req) => (req.model ? { outcome: 'submitted' } : { outcome: 'failed' }) })
    await formOnly(strong)
    expect(await fill(strong, FORM_ONLY)).toMatchObject({ ok: true })
    expect(strong.browser.calls.map((c) => [c.model, c.jobKey])).toEqual([[undefined, `${FORM_ONLY}:form:0`], ['strong/vision', `${FORM_ONLY}:form:1`]])

    const pressed = setup({ env: { LETTERS_PER_DAY: '0', BROWSER_MODEL_STRONG: 'strong/vision' }, fill: () => ({ outcome: 'failed', submitPressed: true }) })
    await formOnly(pressed)
    await fill(pressed, FORM_ONLY)
    expect(pressed.browser.calls).toHaveLength(1)

    const same = setup({ env: { LETTERS_PER_DAY: '0' }, fill: () => ({ outcome: 'failed' }) })
    await formOnly(same)
    await fill(same, FORM_ONLY)
    expect(same.browser.calls).toHaveLength(1) // the same model again would only fail the same way
  })

  it('starts no browser job late in a turn: the rest waits for the next one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    // The first form takes five minutes of wall-clock time.
    const s = setup({ env: { LETTERS_PER_DAY: '0' }, fill: () => (vi.setSystemTime(Date.now() + 5 * 60_000), { outcome: 'submitted' }) })
    await formOnly(s)
    const r = await wantsForm(s)
    s.model.queue(calls(['fill_form', { ref: FORM_ONLY }], ['fill_form', { ref: r.ref }]))
    const res = await s.runner.runTurn(USER, { type: 'tick' })
    expect(res.toolCalls.map((c) => [c.tool, c.ok])).toEqual([['fill_form', true], ['fill_form', false]])
    expect(s.browser.calls).toHaveLength(1)
    expect(res.toolCalls[1]!.summary).toBe("Left Acme Data's web form for the next run.")
    // And the next run is minutes away, not tomorrow.
    expect(s.store.wakes.some((w) => w.at === T0 + 2 * 60_000)).toBe(true)
    expect(await s.requestFor('acme')).toMatchObject({ state: 'form_needed' })
  })

  it('the operator re-queues a stuck request and its earlier tries no longer count', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '0' }, fill: () => ({ outcome: 'not_found' }) })
    const r = await wantsForm(s)
    await fill(s, r.ref)
    s.advance(DAY)
    await fill(s, r.ref)
    const stuck = await s.requestFor('acme')
    expect(stuck.state).toBe('stuck')
    s.advance(DAY)
    await s.store.saveRequest(USER, transition(stuck, { type: 'retry', at: s.now() }).request)
    s.browser.script = () => ({ outcome: 'submitted' })
    expect(await fill(s, r.ref)).toMatchObject({ ok: true })
    // It starts again from the first address.
    expect(s.browser.calls[2]!.url).toBe('https://acme-data.com/privacy-request')
    expect(await s.requestFor('acme')).toMatchObject({ state: 'sent', channel: 'form' })
  })

  it('formLadder: rounds, waits and the stop, read off the recorded runs', () => {
    const at = (outcome: FormAttempt['outcome'], day: number, extra: Partial<FormAttempt> = {}): FormAttempt => ({ ref: 'r', outcome, at: T0 + day * DAY, kind: 'form', ...extra })
    expect(formLadder([], 'r')).toEqual({ rounds: 0, last: null, retryAt: null, stop: null })
    expect(formLadder([at('failed', 0)], 'r')).toMatchObject({ rounds: 1, retryAt: T0 + DAY, stop: null })
    expect(formLadder([at('failed', 0), at('captcha_failed', 1)], 'r')).toMatchObject({ rounds: 2, retryAt: T0 + 4 * DAY })
    expect(formLadder([at('failed', 0), at('failed', 1), at('failed', 4)], 'r')).toMatchObject({ rounds: 3, retryAt: T0 + 11 * DAY })
    expect(formLadder([at('failed', 0), at('failed', 1), at('failed', 4), at('failed', 11)], 'r')).toMatchObject({ rounds: 4, stop: 'form_failing' })
    // Two tries close together (the second on the stronger model) are one round.
    expect(formLadder([at('failed', 0), at('failed', 0.01)], 'r').rounds).toBe(1)
    // A success, or a re-queue by the operator, starts a fresh ladder. Other requests and confirmation links do not count.
    expect(formLadder([at('failed', 0), at('submitted', 1), at('failed', 50)], 'r').rounds).toBe(1)
    expect(formLadder([at('not_found', 0), at('not_found', 1)], 'r', T0 + 2 * DAY)).toMatchObject({ rounds: 0, stop: null })
    expect(formLadder([at('failed', 0), { ...at('failed', 1), ref: 'other' }, { ...at('failed', 2), kind: 'confirm' }], 'r').rounds).toBe(1)
    expect(formLadder([at('blocked', 0, { missing: ['account'] }), at('blocked', 1, { missing: ['account'] })], 'r').stop).toBe('form_blocked')
    // An outage after the last real try only moves the next try out by an hour at most.
    expect(formLadder([at('failed', 0), at('unavailable', 1)], 'r')).toMatchObject({ rounds: 1, retryAt: T0 + DAY + 15 * 60_000 })
  })
})

describe('the address a broker gives is the address used', () => {
  it('"use our form" with a link on the broker\'s own domain: the form is opened there, not at the registry\'s policy page', async () => {
    const s = setup({ fill: () => ({ outcome: 'submitted' }) })
    s.model.queue(call('send_letters', { count: 4 }))
    await s.runner.runTurn(USER, { type: 'tick' })
    s.advance(DAY)
    const m = await s.replyFrom('acme', 'We only take requests through our portal: https://privacy.acme-data.com/dsar/form?lang=en. A copy is at https://evil.example/dsar/form and our logo at https://acme-data.com/logo.png')
    const acme = await s.requestFor('acme')
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'wants_form', quote: 'We only take requests through our portal' }), call('fill_form', { ref: acme.ref }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect(s.browser.calls).toHaveLength(1)
    expect(s.browser.calls[0]!.url).toBe('https://privacy.acme-data.com/dsar/form?lang=en')
    expect(await s.requestFor('acme')).toMatchObject({ state: 'sent', channel: 'form' })
  })

  it('keeps only links that are https, on the broker\'s domains, in the mail, and look like the next step', () => {
    const broker = BROKERS.find((b) => b.id === 'acme')!
    const mail = { text: 'Form: https://acme-data.com/privacy/request-form and http://acme-data.com/plain and https://acme-data.com/unsubscribe?u=1 and https://other.example/form and https://privacyportal.onetrust.com/webform/abc' }
    expect(pickLinks(mail, broker, 'wants_form')).toEqual(['https://acme-data.com/privacy/request-form', 'https://privacyportal.onetrust.com/webform/abc'])
    // The model's pick goes first, if it passes the same check; a pick that does not is dropped.
    expect(pickLinks(mail, broker, 'wants_form', 'https://privacyportal.onetrust.com/webform/abc')[0]).toBe('https://privacyportal.onetrust.com/webform/abc')
    expect(pickLinks(mail, broker, 'wants_form', 'https://other.example/form')).not.toContain('https://other.example/form')
    expect(pickLinks({ text: 'Our home page is https://acme-data.com/ thanks' }, broker, 'wants_form')).toEqual([])
    expect(pickLinks({ text: 'Confirm: https://acme-data.com/c/9f3a?x=1 or read https://acme-data.com/about' }, broker, 'verify_link')).toEqual(['https://acme-data.com/c/9f3a?x=1', 'https://acme-data.com/about'])
    expect(formAddresses(broker, { links: ['https://acme-data.com/dsar', 'https://evil.example/x'] })).toEqual(['https://acme-data.com/dsar', 'https://acme-data.com/privacy-request', 'https://acme-data.com'])
  })
})

describe('confirmation links never stick', () => {
  async function asked(s: ReturnType<typeof setup>, text: string) {
    s.model.queue(call('send_letters', { count: 1 }))
    await s.runner.runTurn(USER, { type: 'tick' })
    s.advance(DAY)
    const m = await s.replyFrom('bigbroker', text)
    // The turn that reads the email ends right after classifying it.
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'verify_link', quote: 'confirm your request' }), say('Done.'))
    return s.runner.runTurn(USER, { type: 'inbound', messageId: m })
  }

  it('a link the turn did not get to is opened by code in the next turn, without the model', async () => {
    const s = setup()
    const first = await asked(s, 'Please confirm your request: https://bigbroker.com/confirm?t=abc123')
    const big = await s.requestFor('bigbroker')
    expect(big).toMatchObject({ state: 'verify_needed', links: ['https://bigbroker.com/confirm?t=abc123'] })
    expect(s.browser.calls).toEqual([])
    // A wake-up minutes later is already scheduled.
    expect(first.nextWakeAt).toBe(s.now() + 2 * 60_000)
    s.advance(2 * 60_000)
    const next = await s.runner.runTurn(USER, { type: 'tick' })
    // Code opened it: the model made no tool call for it.
    expect(next.toolCalls.map((c) => c.tool)).not.toContain('open_verification_link')
    expect(s.browser.calls.map((c) => [c.url, c.kind])).toEqual([['https://bigbroker.com/confirm?t=abc123', 'confirm']])
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'sent' })
    expect(s.store.events.some((e) => e.kind === 'verify_link_opened' && e.summary === 'Confirmed the request with Big Broker.')).toBe(true)
  })

  it('a link that does not work is opened once, then the request goes to the operator: no card asks the customer to open an email', async () => {
    const s = setup({ fill: (req) => ({ outcome: 'failed', reason: 'link_expired', finalUrl: req.url }) })
    await asked(s, 'Please confirm your request: https://bigbroker.com/confirm?t=old')
    s.advance(2 * 60_000)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(1)
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'stuck', stuckReason: 'verify_failed' })
    expect(s.store.tasks).toEqual([])
    // A link is never opened a second time, however often the agent wakes or is asked to.
    s.advance(DAY)
    const big = await s.requestFor('bigbroker')
    s.model.queue(call('open_verification_link', { ref: big.ref, url: 'https://bigbroker.com/confirm?t=old' }))
    await s.runner.runTurn(USER, { type: 'user', note: 'check' })
    expect(s.browser.calls).toHaveLength(1)
  })

  it('our own outage does not use the link up', async () => {
    let down = true
    const s = setup({ fill: () => (down ? { outcome: 'unavailable', reason: 'browser_error', finalUrl: null } : { outcome: 'submitted' }) })
    await asked(s, 'Please confirm your request: https://bigbroker.com/confirm?t=abc123')
    s.advance(2 * 60_000)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'verify_needed' })
    down = false
    s.advance(HOUR)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(2)
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'sent' })
  })

  it('a confirmation email with no link we may open is said so at once, not left waiting for ever', async () => {
    const s = setup()
    const res = await asked(s, 'Please confirm your request: https://click.mailtracker.example/c/abc123')
    expect(res.toolCalls.find((c) => c.tool === 'record_reply')!.summary).toContain('Big Broker asked to confirm the request with a link, and the link could not be completed.')
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'stuck', stuckReason: 'verify_failed' })
    expect(s.browser.calls).toEqual([])
    expect(s.store.tasks).toEqual([])
  })

  it('linkLadder: each link once, a run that never reached the page once more a day later', () => {
    const run = (startUrl: string, outcome: FormAttempt['outcome'], finalUrl: string | null, at = T0): FormAttempt => ({ ref: 'r', kind: 'confirm', startUrl, outcome, finalUrl, at })
    const links = ['https://b.example/1', 'https://b.example/2']
    expect(linkLadder([], 'r', links, T0)).toEqual({ next: links[0], retryAt: null, stop: false })
    expect(linkLadder([run(links[0]!, 'failed', links[0]!)], 'r', links, T0).next).toBe(links[1])
    expect(linkLadder([run(links[0]!, 'failed', links[0]!), run(links[1]!, 'blocked', links[1]!)], 'r', links, T0)).toEqual({ next: null, retryAt: null, stop: true })
    // Our own outage is not a try: the same link again, a little later.
    expect(linkLadder([run(links[0]!, 'unavailable', null)], 'r', [links[0]!], T0 + 60_000)).toEqual({ next: null, retryAt: T0 + 15 * 60_000, stop: false })
    expect(linkLadder([run(links[0]!, 'unavailable', null)], 'r', [links[0]!], T0 + 15 * 60_000).next).toBe(links[0])
    // Never reached the page: one more try, a day later.
    expect(linkLadder([run(links[0]!, 'failed', null)], 'r', [links[0]!], T0 + HOUR)).toEqual({ next: null, retryAt: T0 + DAY, stop: false })
    expect(linkLadder([run(links[0]!, 'failed', null)], 'r', [links[0]!], T0 + DAY).next).toBe(links[0])
    expect(linkLadder([run(links[0]!, 'failed', null), run(links[0]!, 'failed', null, T0 + DAY)], 'r', [links[0]!], T0 + 9 * DAY).stop).toBe(true)
    expect(linkLadder([], 'r', [], T0).stop).toBe(true)
  })
})

describe('mail that answers a web form', () => {
  it('is matched to the request and closes it, with no letter to thread on', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '0' } })
    await formOnly(s)
    await fill(s, FORM_ONLY)
    s.advance(3 * DAY)
    const m = await s.store.deliver(USER, inbound({ from: 'noreply@formonly.com', to: 'jordan.k7x2@mail.test', subject: 'Your privacy request', text: 'We have deleted your personal information.', at: s.now() }))
    expect(s.store.messages.find((x) => x.id === m)).toMatchObject({ ref: FORM_ONLY, authentic: true })
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'deleted', quote: 'We have deleted your personal information.' }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect(await s.requestFor('formonly')).toMatchObject({ state: 'deleted' })
    // No "message we could not verify" card went to the customer.
    expect(s.store.tasks).toEqual([])
  })

  it('the broker\'s email is the evidence an unconfirmed submit was waiting for: it counts as submitted and is not sent again', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '0' }, fill: () => ({ outcome: 'unconfirmed', reason: 'confirmation_not_on_page', submitPressed: true }) })
    await formOnly(s)
    await fill(s, FORM_ONLY)
    expect(await s.requestFor('formonly')).toMatchObject({ state: 'draft' })
    s.advance(DAY)
    const m = await s.store.deliver(USER, inbound({ from: 'privacy@formonly.com', to: 'jordan.k7x2@mail.test', subject: 'We received your request', text: 'We have received your request and will respond within 45 days.', at: s.now() }))
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'acknowledged', quote: 'We have received your request' }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    // Submitted on the broker's own word, with the legal clock running from now.
    expect(await s.requestFor('formonly')).toMatchObject({ state: 'acknowledged', channel: 'form', sentAt: s.now(), dueAt: s.now() + 45 * DAY })
    expect(s.store.events.some((e) => e.kind === 'form_confirmed_by_mail')).toBe(true)
    // Five days on, the form is not sent a second time.
    s.advance(6 * DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(1)
  })

  it('a request parked as "sent, never confirmed" comes back when the broker\'s email arrives after all', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '0' }, fill: () => ({ outcome: 'unconfirmed', submitPressed: true }) })
    await formOnly(s)
    await fill(s, FORM_ONLY)
    s.advance(5 * DAY + 1)
    await fill(s, FORM_ONLY)
    expect(await s.requestFor('formonly')).toMatchObject({ state: 'stuck', stuckReason: 'form_unconfirmed' })
    const m = await s.store.deliver(USER, inbound({ from: 'privacy@formonly.com', to: 'jordan.k7x2@mail.test', subject: 'Your request', text: 'We have received your request.', at: s.now() }))
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'acknowledged', quote: 'We have received your request.' }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    const r = await s.requestFor('formonly')
    expect(r).toMatchObject({ state: 'acknowledged', channel: 'form', dueAt: s.now() + 45 * DAY })
    expect(r.stuckReason).toBeUndefined()
  })

  it('a form that was never sent is not made "submitted" by a broker email', async () => {
    const s = setup({ env: { LETTERS_PER_DAY: '0' }, fill: () => ({ outcome: 'captcha_failed' }) })
    const r = await wantsForm(s)
    await fill(s, r.ref)
    const m = await s.store.deliver(USER, inbound({ from: 'privacy@acme-data.com', to: 'jordan.k7x2@mail.test', subject: `Re: [${r.ref}]`, text: 'This is an automated message. Your ticket number is 48213.', at: s.now() }))
    s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'auto_reply', quote: 'This is an automated message.' }))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    expect(await s.requestFor('acme')).toMatchObject({ state: 'form_needed', channel: 'email' })
    expect(s.store.events.some((e) => e.kind === 'form_confirmed_by_mail')).toBe(false)
  })

  const sent = (ref: string, brokerId: string): Request => transition(newRequest(ref, brokerId, 'us-ca', 'form'), { type: 'form_submitted', at: T0 }).request
  const brokerFor = (id: string) => BROKERS.find((b) => b.id === id)
  const mail = (over: Partial<Parameters<typeof inbound>[0]>) => inbound({ from: 'privacy@acme-data.com', to: 'jordan.k7x2@mail.test', subject: 'Your request', text: 'Click to confirm.', ...over })

  it('formRequestFor: by the sender\'s own domain when exactly one sent form fits', () => {
    const requests = [sent('req-aaaa0001', 'acme'), sent('req-bbbb0002', 'datacorp')]
    expect(formRequestFor(mail({}), requests, brokerFor, [])).toEqual({ ref: 'req-aaaa0001', via: 'form_sender' })
    expect(formRequestFor(mail({ from: 'dsar@mail.acme-data.com' }), requests, brokerFor, [])?.ref).toBe('req-aaaa0001')
    // A stranger, a failed sender check, or a closed request: no match.
    expect(formRequestFor(mail({ from: 'privacy@acme-data.com.evil.example' }), requests, brokerFor, [])).toBeNull()
    expect(formRequestFor(mail({ dkim: 'fail' }), requests, brokerFor, [])).toBeNull()
    expect(formRequestFor(mail({ spf: 'none', dkim: 'none' }), requests, brokerFor, [])).toBeNull()
    expect(formRequestFor(mail({}), [{ ...requests[0]!, state: 'deleted' }], brokerFor, [])).toBeNull()
  })

  it('formRequestFor: only for a form that was sent', () => {
    const emailed = transition(newRequest('req-aaaa0001', 'acme', 'us-ca'), { type: 'sent', at: T0 }).request
    expect(formRequestFor(mail({}), [emailed], brokerFor, [])).toBeNull()
    const waiting = { ...emailed, state: 'form_needed' as const }
    expect(formRequestFor(mail({}), [waiting], brokerFor, [])).toBeNull()
    // An unconfirmed submit counts: its confirmation email is exactly what we are waiting for.
    expect(formRequestFor(mail({}), [waiting], brokerFor, [{ ref: 'req-aaaa0001', outcome: 'unconfirmed', at: T0, kind: 'form' }])?.ref).toBe('req-aaaa0001')
  })

  it('formRequestFor: by the reference the form was given, also through a privacy vendor; never by guessing', () => {
    const requests = [sent('req-aaaa0001', 'acme'), sent('req-bbbb0002', 'datacorp')]
    const vendor = mail({ from: 'noreply@onetrust.com', text: 'We received: "Please delete... Reference req-bbbb0002."' })
    expect(formRequestFor(vendor, requests, brokerFor, [])).toEqual({ ref: 'req-bbbb0002', via: 'form_reference' })
    // A vendor that names nothing matches only the one request whose form ran on that vendor.
    const silent = mail({ from: 'noreply@onetrust.com' })
    expect(formRequestFor(silent, requests, brokerFor, [])).toBeNull()
    expect(formRequestFor(silent, requests, brokerFor, [{ ref: 'req-aaaa0001', outcome: 'submitted', at: T0, kind: 'form', finalUrl: 'https://privacyportal.onetrust.com/webform/x/thanks' }])).toEqual({ ref: 'req-aaaa0001', via: 'form_sender' })
    // It names one of this customer's requests that it cannot be accepted for (wrong sender): do not fall back to the sender.
    expect(formRequestFor(mail({ text: 'About req-bbbb0002.' }), requests, brokerFor, [])).toBeNull()
    // Two brokers on one domain: ambiguous, so no match.
    const twin = (id: string) => (id === 'acme' || id === 'datacorp' ? { ...brokerFor('acme')!, id } : undefined)
    expect(formRequestFor(mail({}), requests, twin, [])).toBeNull()
  })
})

describe('people-search opt-outs share the same rules', () => {
  const SPOKEO_LISTING = 'https://www.spokeo.com/Jordan-Lee/California/Oakland/p1234'

  it('our own outage is not a failed round and is not handed to the customer', async () => {
    const s = setup({ fill: () => ({ outcome: 'unavailable', reason: 'no_model_key', model: '' }) })
    s.store.modes.set(USER, 'auto')
    const id = s.store.addListing(USER, { siteId: 'spokeo', listingUrl: SPOKEO_LISTING, name: 'Jordan Lee', status: 'confirmed', approved: true, attempts: 2 })
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'user', note: 'people-search opt-outs' })
    expect(s.browser.calls).toHaveLength(1)
    // Two failed rounds were on record: an outage must not become the third, which hands the listing to the customer.
    const kept = (await s.store.getListing!(USER, id))!
    expect(kept).toMatchObject({ status: 'confirmed', attempts: 2 })
    expect(kept.retryAt! - T0).toBeGreaterThanOrEqual(15 * 60_000)
    expect(kept.retryAt! - T0).toBeLessThan(30 * 60_000)
    expect(s.store.tasks).toEqual([])
    expect(s.store.siteStats).toEqual([])
  })

  it('an opt-out that may have been sent is not sent again at once', async () => {
    const s = setup({ env: { BROWSER_MODEL_STRONG: 'strong/vision' }, fill: () => ({ outcome: 'unconfirmed', submitPressed: true }) })
    s.store.modes.set(USER, 'auto')
    const id = s.store.addListing(USER, { siteId: 'spokeo', listingUrl: SPOKEO_LISTING, name: 'Jordan Lee', status: 'confirmed', approved: true })
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'user', note: 'people-search opt-outs' })
    expect(s.browser.calls).toHaveLength(1)
    expect(await s.store.getListing!(USER, id)).toMatchObject({ status: 'confirmed', attempts: 1 })
  })
})
