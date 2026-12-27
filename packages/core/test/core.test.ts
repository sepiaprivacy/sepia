import { describe, expect, it } from 'vitest'
import { authenticate, citation, regulatorIn, requestForSender, DAY, refsIn, formValues, HOLD_DAYS, letter, linkAllowed, LAWS, newRef, newRequest, transition, VERIFY_DAYS, type Broker, type Event, type LetterKind, type Profile, type Request } from '../src/index.ts'

const T0 = Date.UTC(2026, 0, 5)
const broker: Broker = { id: 'acme', name: 'Acme Data', email: 'privacy@acme-data.com', website: 'https://acme-data.com', domains: ['acme-data.com'], sources: ['test'] }
const profile: Profile = { legalName: 'Jordan Lee', replyTo: 'jordan.k7x2@mail.example', knownEmails: ['jordan@example.com'], city: 'Oakland', region: 'CA', jurisdiction: 'us-ca' }

function run(events: Event[], start: Request = newRequest('req-0000abcd', 'acme', 'us-ca')) {
  let r = start
  const log: string[] = []
  for (const e of events) {
    const t = transition(r, e)
    r = t.request
    log.push(...t.effects.map((x) => (x.type === 'send' ? 'send:' + x.letter : x.type === 'task' ? 'task:' + x.kind : x.type === 'complaint' ? 'complaint:' + x.reason : x.type === 'hold' ? 'hold:' + x.kind : x.type)))
  }
  return { r, log }
}

describe('state machine', () => {
  it('sets the legal deadline when sent', () => {
    const { r } = run([{ type: 'sent', at: T0 }])
    expect(r.state).toBe('sent')
    expect(r.dueAt).toBe(T0 + 45 * DAY)
  })

  it('uses each law’s own deadline', () => {
    const { r } = run([{ type: 'sent', at: T0 }], newRequest('req-1', 'acme', 'us-ia'))
    expect(r.dueAt).toBe(T0 + 90 * DAY)
  })

  it('escalates silence: reminder, final notice, complaint', () => {
    const { r, log } = run([
      { type: 'sent', at: T0 },
      { type: 'deadline', at: T0 + 45 * DAY },
      { type: 'deadline', at: T0 + 60 * DAY },
      { type: 'deadline', at: T0 + 70 * DAY },
    ])
    expect(log.filter((l) => l.startsWith('send:') || l.startsWith('complaint:'))).toEqual(['send:reminder', 'send:final_notice', 'complaint:silence'])
    expect(r.state).toBe('complaint_ready')
    expect(r.dueAt).toBeUndefined()
  })

  it('ignores a stale timer that fires before the deadline', () => {
    const { r, log } = run([{ type: 'sent', at: T0 }, { type: 'deadline', at: T0 + DAY }])
    expect(r.escalation).toBe(0)
    expect(log).not.toContain('send:reminder')
  })

  it('refuses ID demands once and keeps the original clock', () => {
    const { r, log } = run([
      { type: 'sent', at: T0 },
      { type: 'reply', at: T0 + 3 * DAY, kind: 'wants_id' },
      { type: 'reply', at: T0 + 6 * DAY, kind: 'wants_id' },
    ])
    expect(log.filter((l) => l === 'send:refuse_id')).toHaveLength(1)
    expect(r.dueAt).toBe(T0 + 45 * DAY)
  })

  it('answers the first refusal and escalates the second', () => {
    const { r, log } = run([
      { type: 'sent', at: T0 },
      { type: 'reply', at: T0 + DAY, kind: 'refused' },
      { type: 'reply', at: T0 + 9 * DAY, kind: 'refused' },
    ])
    expect(log).toContain('send:refusal_response')
    expect(log).toContain('complaint:refused')
    expect(r.state).toBe('complaint_ready')
  })

  it('chases deletion once after an opt-out', () => {
    const { r, log } = run([
      { type: 'sent', at: T0 },
      { type: 'reply', at: T0 + DAY, kind: 'opted_out' },
      { type: 'reply', at: T0 + 5 * DAY, kind: 'opted_out' },
    ])
    expect(log.filter((l) => l === 'send:deletion_followup')).toHaveLength(1)
    expect(r.state).toBe('opted_out')
  })

  it('routes "use our form" and bounces to the form pipeline', () => {
    expect(run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0, kind: 'wants_form' }]).log).toContain('form')
    expect(run([{ type: 'sent', at: T0 }, { type: 'bounced', at: T0, hasForm: true }]).r.state).toBe('form_needed')
    expect(run([{ type: 'sent', at: T0 }, { type: 'bounced', at: T0, hasForm: false }]).r.state).toBe('bounced')
  })

  it('closes on deletion and ignores later timers', () => {
    const { r, log } = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'deleted' }, { type: 'deadline', at: T0 + 90 * DAY }])
    expect(r.state).toBe('deleted')
    expect(log).not.toContain('send:reminder')
  })

  it('sends a person to look at unclear replies without changing state', () => {
    const { r, log } = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'unclear' }])
    expect(r.state).toBe('sent')
    expect(log).toContain('task:unclear_reply')
  })
})

describe('letters', () => {
  const sent = run([{ type: 'sent', at: T0 }]).r

  it('puts the reference in every subject and sends from the person’s mailbox', () => {
    for (const kind of ['request', 'reminder', 'final_notice', 'refuse_id', 'more_info', 'refusal_response', 'deletion_followup'] as const) {
      const l = letter({ kind, profile, broker, request: sent, now: T0 + 50 * DAY })
      expect(l.subject).toContain('[req-0000abcd]')
      expect(l.from).toBe(profile.replyTo)
      expect(l.to).toBe(broker.email)
      expect(l.body).toContain('Jordan Lee')
    }
  })

  it('quotes a section and states a duty only under a law row a lawyer verified', () => {
    const body = letter({ kind: 'request', profile, broker, request: sent, now: T0 }).body
    expect(body).toContain('under the California Consumer Privacy Act and any other privacy law that applies')
    expect(body).not.toContain('§')
    expect(body).not.toMatch(/you must/i)
    expect(body).toContain('jordan@example.com')
    expect(body).not.toMatch(/date of birth|social security|driver/i)
    const checked = { ...LAWS['us-ca'], verified: true, verifiedBy: 'A. Lawyer', verifiedAt: '2027-02-01' }
    const firm = letter({ kind: 'request', profile, broker, request: sent, now: T0, law: checked }).body
    expect(firm).toContain('Under the California Consumer Privacy Act (Cal. Civ. Code § 1798.105), I request that you:')
    expect(firm).toContain('You must respond within 45 days of receipt.')
  })

  it('no law row is verified without a named reviewer', () => {
    for (const l of Object.values(LAWS)) if (l.verified) expect(l.verifiedBy && l.verifiedAt, l.id).toBeTruthy()
  })

  it('names unverified laws without inventing a section', () => {
    const r = newRequest('req-1', 'acme', 'us-mn')
    const body = letter({ kind: 'request', profile: { ...profile, jurisdiction: 'us-mn' }, broker, request: r, now: T0 }).body
    expect(body).toContain('Minnesota Consumer Data Privacy Act')
    expect(body).not.toContain('§')
  })

  it('writes a letter for every jurisdiction', () => {
    for (const id of Object.keys(LAWS) as (keyof typeof LAWS)[]) {
      const r = newRequest('req-1', 'acme', id)
      expect(letter({ kind: 'request', profile: { ...profile, jurisdiction: id }, broker, request: r, now: T0 }).body.length).toBeGreaterThan(400)
    }
  })

  it('mentions the regulator in the final notice', () => {
    expect(letter({ kind: 'final_notice', profile, broker, request: sent, now: T0 + 60 * DAY }).body).toContain('California Privacy Protection Agency')
  })
})

describe('inbound authenticity', () => {
  const ids = new Map([['<abc@mail.example>', 'req-0000abcd']])
  const brokerFor = (ref: string) => (ref === 'req-0000abcd' ? broker : undefined)

  it('accepts a signed reply from the broker’s domain naming the request', () => {
    expect(authenticate({ from: 'Privacy <privacy@acme-data.com>', subject: 'Re: [req-0000abcd]', spf: 'pass', dkim: 'pass' }, ids, brokerFor)).toMatchObject({ ok: true, via: 'subject' })
    expect(authenticate({ from: 'noreply@mail.acme-data.com', subject: 'Your request', inReplyTo: '<abc@mail.example>', dkim: 'pass' }, ids, brokerFor)).toMatchObject({ ok: true, via: 'thread' })
  })

  it('rejects spoofed, unsigned or unrelated mail', () => {
    expect(authenticate({ from: 'privacy@acme-data.com.evil.io', subject: '[req-0000abcd]', spf: 'fail', dkim: 'pass' }, ids, brokerFor)).toMatchObject({ ok: false, reason: 'auth_failed' })
    expect(authenticate({ from: 'privacy@elsewhere.example', subject: '[req-ffffffff]', spf: 'pass', dkim: 'pass' }, ids, brokerFor)).toMatchObject({ ok: false, reason: 'sender_mismatch' })
    expect(authenticate({ from: 'privacy@acme-data.com', subject: '[req-0000abcd]', spf: 'fail', dkim: 'none' }, ids, brokerFor)).toMatchObject({ ok: false, reason: 'auth_failed' })
    expect(authenticate({ from: 'privacy@acme-data.com', subject: 'Hello', spf: 'pass' }, ids, brokerFor)).toMatchObject({ ok: false, reason: 'no_reference' })
  })

  it('reads signed mail on our thread from a new domain as provisional, never as verified', () => {
    const helpdesk = authenticate({ from: 'support@acme.helpdesk.example', subject: 'Ticket 4411', inReplyTo: '<abc@mail.example>', spf: 'pass', dkim: 'pass' }, ids, brokerFor)
    expect(helpdesk).toEqual({ ok: true, ref: 'req-0000abcd', via: 'thread', provisional: true, senderDomain: 'acme.helpdesk.example' })
    // A lookalike domain is only ever provisional: it cannot close a request or have a link opened.
    expect(authenticate({ from: 'privacy@acme-data.com.evil.io', subject: '[req-0000abcd]', spf: 'pass', dkim: 'pass' }, ids, brokerFor)).toMatchObject({ ok: true, provisional: true })
    // Unsigned mail from a new domain is not read at all.
    expect(authenticate({ from: 'support@acme.helpdesk.example', subject: '[req-0000abcd]', spf: 'none', dkim: 'none' }, ids, brokerFor)).toMatchObject({ ok: false, reason: 'auth_failed' })
  })

  it('opens only https links on the broker or a privacy vendor', () => {
    expect(linkAllowed('https://privacy.acme-data.com/verify?t=1', broker)).toBe(true)
    expect(linkAllowed('https://acme.my.onetrust.com/x', broker)).toBe(true)
    expect(linkAllowed('http://acme-data.com/verify', broker)).toBe(false)
    expect(linkAllowed('https://acme-data.com.evil.io/verify', broker)).toBe(false)
  })
})

it('makes unguessable references', () => {
  // 64 random bits: references are unique across every customer, so two never clash.
  expect(newRef()).toMatch(/^req-[0-9a-f]{16}$/)
  expect(refsIn(`Re: request [${newRef()}] and the older [req-0000abcd]`)).toHaveLength(2)
  expect(refsIn('req-0000abcd1')).toEqual([])
})

describe('endings', () => {
  const ohio = () => newRequest('req-0000abcd', 'acme', 'us-other')

  it('where no law binds the broker: one polite reminder, then a quiet close', () => {
    const { r, log } = run([{ type: 'sent', at: T0 }, { type: 'deadline', at: T0 + 45 * DAY }, { type: 'deadline', at: T0 + 60 * DAY }], ohio())
    expect(log.filter((l) => l.startsWith('send:') || l.startsWith('complaint:'))).toEqual(['send:reminder'])
    expect(r).toMatchObject({ state: 'no_answer', closedAt: T0 + 60 * DAY })
    expect(r.dueAt).toBeUndefined()
  })

  it('where no law binds the broker: a second refusal closes the request, with no complaint', () => {
    const { r, log } = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'refused' }, { type: 'reply', at: T0 + 5 * DAY, kind: 'refused' }], ohio())
    expect(log.filter((l) => l.startsWith('complaint:'))).toEqual([])
    expect(r.state).toBe('refused')
  })

  it('closes a complaint the person filed, and nothing else', () => {
    const ready = run([{ type: 'sent', at: T0 }, { type: 'deadline', at: T0 + 45 * DAY }, { type: 'deadline', at: T0 + 60 * DAY }, { type: 'deadline', at: T0 + 70 * DAY }]).r
    expect(transition(ready, { type: 'complaint_filed', at: T0 + 80 * DAY }).request).toMatchObject({ state: 'complaint_filed', closedAt: T0 + 80 * DAY })
    const open = run([{ type: 'sent', at: T0 }]).r
    expect(transition(open, { type: 'complaint_filed', at: T0 + DAY }).request.state).toBe('sent')
  })

  it('respects the extra time the law allows, once', () => {
    const { r, log } = run([
      { type: 'sent', at: T0 },
      { type: 'reply', at: T0 + 20 * DAY, kind: 'extension' },
      { type: 'reply', at: T0 + 80 * DAY, kind: 'extension' },
      { type: 'deadline', at: T0 + 45 * DAY },
    ])
    expect(r).toMatchObject({ state: 'acknowledged', extendedUntil: T0 + 90 * DAY, dueAt: T0 + 90 * DAY, escalation: 0 })
    expect(log).not.toContain('send:reminder')
    const late = transition(r, { type: 'deadline', at: T0 + 90 * DAY })
    expect(late.effects).toContainEqual({ type: 'send', letter: 'reminder' })
    expect(letter({ kind: 'reminder', profile, broker, request: late.request, now: T0 + 90 * DAY }).body).toContain('The extra time you told me you needed has passed')
    // No law, no extension to claim: it is an acknowledgement.
    expect(run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'extension' }], ohio()).r).toMatchObject({ state: 'acknowledged', dueAt: T0 + 45 * DAY })
  })

  it('answers a request for proof of authority once, with the authorization letter', () => {
    const { r, log } = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'wants_authorization' }, { type: 'reply', at: T0 + 2 * DAY, kind: 'wants_authorization' }])
    expect(log.filter((l) => l === 'send:authorization')).toHaveLength(1)
    expect(r).toMatchObject({ state: 'answered', dueAt: T0 + 45 * DAY })
  })

  it('holds a closing reply from a sender not yet approved, and lets other replies through', () => {
    const held = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + 40 * DAY, kind: 'deleted', provisional: true }])
    expect(held.log).toEqual(['schedule', 'schedule', 'hold:deleted'])
    expect(held.r).toMatchObject({ state: 'sent', heldAt: T0 + 40 * DAY, dueAt: T0 + (40 + HOLD_DAYS) * DAY })
    // A second held reply cannot push the deadline again.
    const again = transition(held.r, { type: 'reply', at: T0 + 50 * DAY, kind: 'no_record', provisional: true })
    expect(again.request.dueAt).toBe(T0 + (40 + HOLD_DAYS) * DAY)
    expect(again.effects).toEqual([{ type: 'hold', kind: 'no_record' }])
    for (const kind of ['verify_link', 'extension', 'not_a_broker'] as const) expect(run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + DAY, kind, provisional: true }]).r.state).toBe('sent')
    // An ID demand from a helpdesk still gets the refusal letter (it goes to an accepted address, never to the sender).
    expect(run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'wants_id', provisional: true }]).log).toContain('send:refuse_id')
    // Once the sender is approved the same reply is applied for real.
    expect(transition(held.r, { type: 'reply', at: T0 + 41 * DAY, kind: 'deleted' }).request.state).toBe('deleted')
  })

  it('keeps the confirmation links, and confirms by letter when the link cannot be used', () => {
    const links = ['https://acme-data.com/confirm?t=1']
    const waiting = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'verify_link', links }])
    expect(waiting.r).toMatchObject({ state: 'verify_needed', dueAt: T0 + 45 * DAY, links, verify: { until: T0 + (1 + VERIFY_DAYS) * DAY } })
    const verified = transition(waiting.r, { type: 'verified', at: T0 + DAY }).request
    expect(verified).toMatchObject({ state: 'sent', dueAt: T0 + 45 * DAY })
    expect(verified.verify).toBeUndefined()
    expect(verified.links).toBeUndefined()
    // Every link is spent (the agent's link ladder says so). There is an address to write to: confirmed by letter.
    const spent = transition(waiting.r, { type: 'stuck', at: T0 + 2 * DAY, reason: 'verify_failed', canEmail: true })
    expect(spent.effects).toContainEqual({ type: 'send', letter: 'confirm_by_reply' })
    expect(spent.request).toMatchObject({ state: 'answered', dueAt: T0 + 45 * DAY })
    expect(spent.request.verify).toBeUndefined()
    expect(spent.request.links).toBeUndefined()
    expect(spent.request.stuckReason).toBeUndefined()
    // No address to write to: it goes to the operator's list with its reason, and no letter is claimed.
    const nowhere = transition(waiting.r, { type: 'stuck', at: T0 + 2 * DAY, reason: 'verify_failed', canEmail: false })
    expect(nowhere.request).toMatchObject({ state: 'stuck', stuckReason: 'verify_failed' })
    expect(nowhere.effects.some((e) => e.type === 'send')).toBe(false)
    // The operator's retry gives the link a new time limit.
    expect(transition(nowhere.request, { type: 'retry', at: T0 + 9 * DAY }).request).toMatchObject({ state: 'verify_needed', verify: { until: T0 + (9 + VERIFY_DAYS) * DAY } })
    // An unopened link expires: the timer alone moves the request on. Before that it does nothing.
    expect(transition(waiting.r, { type: 'deadline', at: T0 + 2 * DAY }).effects).toEqual([])
    expect(transition(waiting.r, { type: 'deadline', at: T0 + (1 + VERIFY_DAYS) * DAY }).effects).toContainEqual({ type: 'send', letter: 'confirm_by_reply' })
    // No link on the broker's own domains: straight to the letter.
    expect(run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'verify_link', links: [] }]).log).toContain('send:confirm_by_reply')
  })

  it('does not wait forever on a web form: back to email where there is one, a clear ending where there is none', () => {
    const asked = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + 5 * DAY, kind: 'wants_form' }])
    expect(asked.r.state).toBe('form_needed')
    const fallback = transition(asked.r, { type: 'deadline', at: T0 + 45 * DAY, canEmail: true })
    expect(fallback.effects).toContainEqual({ type: 'send', letter: 'form_fallback' })
    expect(fallback.request).toMatchObject({ state: 'answered', escalation: 0, dueAt: T0 + 60 * DAY })
    // The form's own tries ran out first (the agent's ladder): the same way out, at once, and the clock keeps running.
    const early = transition(asked.r, { type: 'stuck', at: T0 + 16 * DAY, reason: 'form_failing', canEmail: true })
    expect(early.effects).toContainEqual({ type: 'send', letter: 'form_fallback' })
    expect(early.request).toMatchObject({ state: 'answered', dueAt: T0 + 45 * DAY })
    expect(early.request.stuckReason).toBeUndefined()
    // The address bounced and the form never went through: the deadline closes nothing and builds no complaint
    // (it may be our browser that failed). The form's tries decide, and they end on the operator's list.
    const bounced = run([{ type: 'sent', at: T0 }, { type: 'bounced', at: T0 + DAY, hasForm: true }])
    expect(bounced.r).toMatchObject({ state: 'form_needed', emailDead: true })
    const late = transition(bounced.r, { type: 'deadline', at: T0 + 45 * DAY, canEmail: true })
    expect(late.request).toEqual(bounced.r)
    expect(late.effects).toEqual([])
    const end = transition(bounced.r, { type: 'stuck', at: T0 + 12 * DAY, reason: 'form_failing', canEmail: false })
    expect(end.request).toMatchObject({ state: 'stuck', stuckReason: 'form_failing' })
    expect(end.request.dueAt).toBeUndefined()
    expect(end.effects.some((e) => e.type === 'complaint' || e.type === 'send')).toBe(false)
  })

  it('renews a request a year on, only for brokers that confirmed deletion or never answered', () => {
    const deleted = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'wants_id' }, { type: 'reply', at: T0 + 3 * DAY, kind: 'deleted' }]).r
    const renewed = transition(deleted, { type: 'rerequest', at: T0 + 370 * DAY })
    expect(renewed.request).toMatchObject({ state: 'sent', sentAt: T0 + 370 * DAY, dueAt: T0 + 415 * DAY, escalation: 0, answered: [] })
    expect(renewed.request.closedAt).toBeUndefined()
    const skipped = run([{ type: 'sent', at: T0 }, { type: 'skip', at: T0 + DAY }]).r
    expect(transition(skipped, { type: 'rerequest', at: T0 + 370 * DAY }).request).toBe(skipped)
  })
})

describe('mail from a broker with no reference', () => {
  const signed = { spf: 'pass', dkim: 'pass' }
  const at = (state: Request['state'], channel: Request['channel'] = 'email'): Request => ({ ...newRequest('req-0000abcd', 'acme', 'us-ca', channel), state, sentAt: T0, dueAt: T0 + 45 * DAY })
  const brokerFor = () => broker
  const ref = (subject: string, r: Request, from = 'tickets@acme-data.com', auth = signed) => requestForSender({ from, subject, ...auth }, [r], brokerFor)

  it('is the answer to a request that went through the web form or waits for a link, whatever its subject', () => {
    expect(ref('Thank you', at('form_needed'))).toBe('req-0000abcd')
    expect(ref('Thank you', at('verify_needed'))).toBe('req-0000abcd')
    expect(ref('Thank you', at('sent', 'form'))).toBe('req-0000abcd')
  })

  it('is a reply to an emailed request only when the subject reads like a privacy desk', () => {
    for (const subject of ['Your request has been received', 'Ticket 4411 opened', 'Case #88213', 'Re: data subject request', 'Your deletion is complete', 'Opt-out confirmation'])
      expect(ref(subject, at('sent')), subject).toBe('req-0000abcd')
    // Brokers are marketers: their newsletters and offers are not replies.
    for (const subject of ['Save 20% on audience data this week', 'Our March newsletter', 'In case you missed it: new segments', 'Webinar: reaching more customers', 'We updated our terms'])
      expect(ref(subject, at('answered')), subject).toBeUndefined()
  })

  it('is never taken unsigned, from another domain, for a closed request, or when two requests fit', () => {
    expect(ref('Your request', at('sent'), 'tickets@acme-data.com', { spf: 'none', dkim: 'none' })).toBeUndefined()
    expect(ref('Your request', at('sent'), 'tickets@acme-data.com', { spf: 'pass', dkim: 'fail' })).toBeUndefined()
    expect(ref('Your request', at('sent'), 'tickets@onetrust.com')).toBeUndefined()
    expect(ref('Your request', at('deleted'))).toBeUndefined()
    expect(ref('Your request', at('draft'))).toBeUndefined()
    const two = [at('sent'), { ...at('sent'), ref: 'req-0000ffff' }]
    expect(requestForSender({ from: 'tickets@acme-data.com', subject: 'Your request', ...signed }, two, brokerFor)).toBeUndefined()
  })
})

describe('what the letters say', () => {
  const KINDS: LetterKind[] = ['request', 'reminder', 'final_notice', 'refuse_id', 'more_info', 'refusal_response', 'deletion_followup', 'authorization', 'confirm_by_reply', 'form_fallback', 'rerequest']
  const hosted: Profile = { ...profile, agent: { signedAt: T0 - DAY, signedBy: 'Jordan Lee', text: 'AUTHORIZATION OF AN AUTHORIZED AGENT\n\nI, Jordan Lee, authorize Sepia Privacy ...' } }
  const sentIn = (id: keyof typeof LAWS) => ({ ...newRequest('req-0000abcd', 'acme', id), state: 'sent' as const, sentAt: T0, dueAt: T0 + 45 * DAY })

  // "the the Montana ...", "the your national ...", "the my ...": an article in front of a word that already has one.
  const ARTICLE = /\bthe (the|your|my)\b/i

  it('never doubles an article or leaves a placeholder, in any place', () => {
    for (const id of Object.keys(LAWS) as (keyof typeof LAWS)[]) {
      for (const kind of KINDS) {
        const l = letter({ kind, profile: { ...hosted, jurisdiction: id }, broker, request: sentIn(id), now: T0 + 50 * DAY })
        expect(l.body, `${id} ${kind}`).not.toMatch(ARTICLE)
        expect(l.body, `${id} ${kind}`).not.toMatch(/undefined|\[object|NaN/i)
        expect(l.subject).toContain('[req-0000abcd]')
      }
      expect(formValues({ ...hosted, jurisdiction: id }, sentIn(id)).requestText).not.toMatch(/\bthe (the|your|my)\b|\(/i)
      // The regulator as other code writes it into cards, events and packets.
      for (const whose of ['my', 'your'] as const) expect(`with ${regulatorIn(LAWS[id], whose)}.`, id).not.toMatch(ARTICLE)
    }
    // A regulator that is described, not named, takes "my" in a letter: never "the your ...".
    const euNotice = letter({ kind: 'final_notice', profile: { ...hosted, jurisdiction: 'eu' }, broker, request: sentIn('eu'), now: T0 + 50 * DAY }).body
    expect(euNotice).toContain('I may file a complaint with my national data protection authority and include this correspondence.')
    expect(letter({ kind: 'refusal_response', profile: { ...hosted, jurisdiction: 'eu' }, broker, request: sentIn('eu'), now: T0 }).body).toContain('I may file a complaint with my national data protection authority.')
    expect(regulatorIn(LAWS.eu, 'your')).toBe('your national data protection authority')
    expect(regulatorIn(LAWS['us-ca'], 'your')).toBe('the California Privacy Protection Agency')
    expect(citation(LAWS['us-mt'], 'delete')).toBe('the Montana Consumer Data Privacy Act')
    expect(letter({ kind: 'request', profile: { ...profile, jurisdiction: 'eu' }, broker, request: sentIn('eu'), now: T0 }).body).toContain('I am a resident of the European Union.')
  })

  it('states no duty, deadline or threat where no law binds the broker', () => {
    for (const kind of KINDS.filter((k) => k !== 'final_notice')) {
      const body = letter({ kind, profile: { ...hosted, jurisdiction: 'us-other' }, broker, request: sentIn('us-other'), now: T0 + 50 * DAY }).body
      expect(body, kind).not.toMatch(/you must|time to respond has passed|final notice|complaint|Federal Trade Commission|regulator|deadline|by 20\d\d-/i)
    }
    expect(letter({ kind: 'reminder', profile: { ...profile, jurisdiction: 'us-other' }, broker, request: sentIn('us-other'), now: T0 + 50 * DAY }).subject).toMatch(/^Following up: /)
  })

  it('asserts nothing as law under a row no lawyer has verified', () => {
    for (const id of Object.keys(LAWS) as (keyof typeof LAWS)[]) {
      for (const kind of KINDS) {
        const body = letter({ kind, profile: { ...hosted, jurisdiction: id }, broker, request: sentIn(id), now: T0 + 50 * DAY }).body
        expect(body, `${id} ${kind}`).not.toMatch(/§|you must|you may not|needs no verification|a refusal must|The time to respond has passed|I will file a complaint/i)
      }
    }
  })

  it('says once who sends the letter, and produces the signed authorization when asked', () => {
    const first = letter({ kind: 'request', profile: hosted, broker, request: sentIn('us-ca'), now: T0 }).body
    expect(first).toContain('This request is sent for me by Sepia Privacy, my authorized agent, from a mailbox it hosts for me. I signed the authorization on 2026-01-04 (UTC) and will send you a copy if you ask.')
    for (const kind of ['reminder', 'final_notice', 'refuse_id', 'more_info', 'refusal_response', 'deletion_followup'] as const)
      expect(letter({ kind, profile: hosted, broker, request: sentIn('us-ca'), now: T0 + 50 * DAY }).body, kind).not.toContain('authorized agent')
    const proof = letter({ kind: 'authorization', profile: hosted, broker, request: sentIn('us-ca'), now: T0 + DAY }).body
    expect(proof).toContain('On 2026-01-04 (UTC) I signed an authorization that appoints Sepia Privacy as my authorized agent')
    expect(proof).toContain('----- Authorization as signed -----\n\nAUTHORIZATION OF AN AUTHORIZED AGENT')
    // Without the stored text no letter offers a copy or claims to enclose one: only what can be given.
    const untexted: Profile = { ...hosted, agent: { signedAt: T0 - DAY, signedBy: 'Jordan Lee' } }
    const bare = letter({ kind: 'authorization', profile: untexted, broker, request: sentIn('us-ca'), now: T0 + DAY }).body
    expect(bare).not.toMatch(/copied in full|as signed/)
    for (const kind of ['request', 'rerequest'] as const) {
      const body = letter({ kind, profile: untexted, broker, request: sentIn('us-ca'), now: T0 }).body
      expect(body, kind).toContain('I signed the authorization on 2026-01-04 (UTC) and will give you its details if you ask.')
      expect(body, kind).not.toMatch(/\bcopy\b/)
    }
    const guardianOnly: Profile = { ...untexted, legalName: 'Sam Lee', agent: { signedAt: T0 - DAY, signedBy: 'Jordan Lee', guardian: { name: 'Jordan Lee', relationship: 'child' } } }
    expect(letter({ kind: 'request', profile: guardianOnly, broker, request: sentIn('us-ca'), now: T0 }).body).toContain('I will give you the details of the authorization if you ask.')
    expect(letter({ kind: 'request', profile: { ...guardianOnly, agent: { ...guardianOnly.agent!, text: 'AUTHORIZATION' } }, broker, request: sentIn('us-ca'), now: T0 }).body).toContain('I will send you a copy of the authorization if you ask.')
    // Self-hosted: the person writes for themselves, and says so.
    expect(letter({ kind: 'request', profile, broker, request: sentIn('us-ca'), now: T0 }).body).not.toMatch(/agent/i)
    expect(letter({ kind: 'authorization', profile, broker, request: sentIn('us-ca'), now: T0 }).body).toContain('No agent acts for me.')
    // A web form says the same as the first letter: the person asks, and Sepia is named as the agent that sends it.
    const form = formValues(hosted, sentIn('us-ca'))
    expect(form.submitterRole).toBe('the consumer (myself)')
    expect(form.requestText).toContain('This request is sent for me by Sepia Privacy, my authorized agent.')
    expect(formValues(profile, sentIn('us-ca')).submitterRole).toBe('the consumer (myself)')
    expect(String(formValues(profile, sentIn('us-ca')).requestText)).not.toMatch(/agent/i)
  })

  it('speaks as the guardian for a child, never as the child', () => {
    const child: Profile = { ...profile, legalName: 'Sam Lee', agent: { signedAt: T0 - DAY, signedBy: 'Jordan Lee', guardian: { name: 'Jordan Lee', relationship: 'child' } } }
    const l = letter({ kind: 'request', profile: child, broker, request: sentIn('us-ca'), now: T0 })
    expect(l.body).toContain('Sam Lee is a resident of California.')
    expect(l.body).toContain('I am Jordan Lee, the parent or legal guardian of Sam Lee, and I make this request for Sam Lee.')
    expect(l.body).toContain('Delete all personal information you hold about Sam Lee')
    expect(l.body).not.toMatch(/\babout me\b|\bmy personal\b/)
    expect(l.body).toContain('Jordan Lee, for Sam Lee\nReference: req-0000abcd')
    // A web form for the child says the same: the guardian asks, about the child by name.
    const form = formValues(child, sentIn('us-ca'))
    expect(form.submitterRole).toBe('parent or legal guardian of the consumer')
    expect(form.requestText).toBe('I am Jordan Lee, the parent or legal guardian of Sam Lee. Please delete all personal information you hold about Sam Lee and stop selling or sharing it under the California Consumer Privacy Act. This request is sent for Sam Lee by Sepia Privacy, the authorized agent I appointed. Reference req-0000abcd.')
    expect(String(formValues(child, sentIn('us-ca'), { name: 'Sepia Privacy' }).requestText)).not.toMatch(/\b(me|my)\b/)
  })

  it('answers where the broker answered from, and falls back to the listed address', () => {
    const r = { ...sentIn('us-ca'), replyTo: 'ticket-881@support.acme-data.com' }
    expect(letter({ kind: 'refuse_id', profile, broker, request: r, now: T0 }).to).toBe('ticket-881@support.acme-data.com')
    expect(letter({ kind: 'refuse_id', profile, broker, request: sentIn('us-ca'), now: T0 }).to).toBe('privacy@acme-data.com')
    // A listed address that bounced is never written to again.
    expect(() => letter({ kind: 'reminder', profile, broker, request: { ...sentIn('us-ca'), emailDead: true }, now: T0 })).toThrow(/no email address/)
    const formOnly: Broker = { ...broker, email: undefined }
    expect(letter({ kind: 'confirm_by_reply', profile, broker: formOnly, request: r, now: T0 }).to).toBe('ticket-881@support.acme-data.com')
  })
})
