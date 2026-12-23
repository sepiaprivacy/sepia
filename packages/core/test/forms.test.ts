import { describe, expect, it } from 'vitest'
import { DAY, deliveredByForm, formValues, formVoice, LETTER_VOICE, letter, newRequest, NOTICE_GRACE_DAYS, REMINDER_GRACE_DAYS, STUCK_FOR_GOOD, STUCK_REASONS, transition, type Event, type Profile, type Request } from '../src/index.ts'

const T0 = Date.UTC(2026, 0, 5)
const profile: Profile = { legalName: 'Jordan Avery Lee', replyTo: 'jordan.k7x2@mail.example', knownEmails: ['jordan@example.com'], city: 'Oakland', region: 'CA', country: 'US', jurisdiction: 'us-ca' }

function run(events: Event[], start: Request = newRequest('req-0000abcd', 'acme', 'us-ca')) {
  let r = start
  const log: string[] = []
  for (const e of events) {
    const t = transition(r, e)
    r = t.request
    log.push(...t.effects.map((x) => (x.type === 'send' ? 'send:' + x.letter : x.type === 'task' ? 'task:' + x.kind : x.type)))
  }
  return { r, log }
}

describe('a request Sepia could not finish by itself', () => {
  it('goes to the operator with a reason, with no deadline running against the broker', () => {
    const { r, log } = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'wants_form' }, { type: 'stuck', at: T0 + 9 * DAY, reason: 'form_not_found' }])
    expect(r.state).toBe('stuck')
    expect(r.stuckReason).toBe('form_not_found')
    expect(r.dueAt).toBeUndefined()
    // No customer card: nothing here is the person's to do.
    expect(log.filter((l) => l.startsWith('task'))).toEqual([])
  })

  it('never escalates while stuck: no reminder, no final notice, no complaint built on our own failure', () => {
    const { r, log } = run([{ type: 'form_submitted', at: T0 }, { type: 'stuck', at: T0 + DAY, reason: 'id_demanded' }, { type: 'deadline', at: T0 + 400 * DAY }])
    expect(r.state).toBe('stuck')
    expect(log).not.toContain('send:reminder')
    expect(log).not.toContain('task:complaint')
  })

  it('is due again when the operator re-queues it', () => {
    const form = run([{ type: 'stuck', at: T0, reason: 'form_failing' }, { type: 'retry', at: T0 + DAY }])
    expect(form.r.state).toBe('form_needed')
    expect(form.r.stuckReason).toBeUndefined()
    // Earlier tries are spent: the ladder starts over from here.
    expect(form.r.retryFrom).toBe(T0 + DAY)
    expect(form.log).toContain('form')
    const link = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0, kind: 'verify_link', links: ['https://acme-data.com/c?t=1'] }, { type: 'stuck', at: T0, reason: 'verify_failed' }, { type: 'retry', at: T0 + DAY }])
    expect(link.r.state).toBe('verify_needed')
    expect(link.r.links).toEqual(['https://acme-data.com/c?t=1'])
    // Only a stuck request can be re-queued.
    expect(run([{ type: 'sent', at: T0 }, { type: 'retry', at: T0 + DAY }]).r.state).toBe('sent')
  })

  it('a confirmation mail with no link we may open has nothing to retry', () => {
    const { r } = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0, kind: 'verify_link' }, { type: 'stuck', at: T0, reason: 'verify_link_offsite' }])
    const t = transition(r, { type: 'retry', at: T0 + DAY })
    expect(t.request).toMatchObject({ state: 'stuck', stuckReason: 'verify_link_offsite' })
    expect(t.effects).toEqual([])
  })

  it('names the reasons no retry can change', () => {
    expect([...STUCK_FOR_GOOD].sort()).toEqual(['form_blocked', 'form_needs_detail', 'form_wants_authorization', 'id_demanded', 'verify_link_offsite'])
    for (const reason of STUCK_FOR_GOOD) expect(STUCK_REASONS).toContain(reason)
  })

  it('still takes the broker\'s answer', () => {
    const { r } = run([{ type: 'stuck', at: T0, reason: 'form_unconfirmed' }, { type: 'reply', at: T0 + DAY, kind: 'deleted' }])
    expect(r.state).toBe('deleted')
    expect(r.stuckReason).toBeUndefined()
  })
})

describe('a reminder that has to go through the broker\'s web form', () => {
  // A broker with no email address: its form took the request, then it let the deadline pass. The reminder is another
  // visit to the form (the agent puts the request in form_needed for it).
  const ignored = () => {
    const sent = run([{ type: 'form_submitted', at: T0 }], newRequest('req-0000abcd', 'formonly', 'us-ca', 'form'))
    const due = sent.r.dueAt!
    const reminded = transition(sent.r, { type: 'deadline', at: due })
    expect(reminded.effects).toContainEqual({ type: 'send', letter: 'reminder' })
    return { due, waiting: { ...reminded.request, state: 'form_needed' as const } }
  }

  it('that cannot be delivered does not let the broker off: back to waiting with the same deadline and step', () => {
    const { due, waiting } = ignored()
    expect(deliveredByForm(waiting)).toBe(true)
    const t = transition(waiting, { type: 'reminder_undelivered', at: due + 11 * DAY })
    expect(t.request).toMatchObject({ state: 'sent', escalation: 1, dueAt: due + REMINDER_GRACE_DAYS * DAY, sentAt: T0, retryFrom: due + 11 * DAY + 1 })
    expect(t.request.stuckReason).toBeUndefined()
    // A wake-up for the deadline it kept.
    expect(t.effects).toEqual([{ type: 'schedule', at: due + REMINDER_GRACE_DAYS * DAY }])
  })

  it('that is delivered gives the broker the grace of a reminder, not the whole response period again', () => {
    const { due, waiting } = ignored()
    // The form took the reminder two days after the deadline.
    const reminded = transition(waiting, { type: 'form_submitted', at: due + 2 * DAY })
    expect(reminded.request).toMatchObject({ state: 'sent', channel: 'form', escalation: 1, sentAt: T0, dueAt: due + (2 + REMINDER_GRACE_DAYS) * DAY })
    // Then the final notice, the same way: its own, shorter grace.
    const noticed = transition(reminded.request, { type: 'deadline', at: reminded.request.dueAt! })
    expect(noticed.effects).toContainEqual({ type: 'send', letter: 'final_notice' })
    const delivered = transition({ ...noticed.request, state: 'form_needed' }, { type: 'form_submitted', at: reminded.request.dueAt! + DAY })
    expect(delivered.request).toMatchObject({ state: 'sent', escalation: 2, dueAt: reminded.request.dueAt! + (1 + NOTICE_GRACE_DAYS) * DAY })
    const last = transition(delivered.request, { type: 'deadline', at: delivered.request.dueAt! })
    expect(last.request.state).toBe('complaint_ready')
    // From the first request to the packet: the response period, two graces and the three days the forms took. Not three response periods.
    expect(delivered.request.dueAt! - T0).toBe((45 + REMINDER_GRACE_DAYS + NOTICE_GRACE_DAYS + 3) * DAY)
    // A first submission still gets the whole period, also when the broker asked for the form after a letter.
    expect(run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'wants_form' }, { type: 'form_submitted', at: T0 + 2 * DAY }]).r.dueAt).toBe(T0 + 47 * DAY)
  })

  it('says in the form what the visit is: a reminder, then a final notice, each with the day of the first request', () => {
    const { waiting } = ignored()
    const first = String(formValues(profile, { ...waiting, escalation: 0, state: 'draft', sentAt: undefined } as Request).requestText)
    expect(first).toMatch(/^Please delete all personal information you hold about me/)
    const reminder = String(formValues(profile, waiting).requestText)
    expect(reminder).toBe(`This is a reminder of my request of 2026-01-05. ${first}`)
    const notice = String(formValues(profile, { ...waiting, escalation: 2 }).requestText)
    expect(notice).toBe(`This is my final notice about my request of 2026-01-05. ${first}`)
    // As the authorized agent, never in the first person about the request.
    expect(String(formValues(profile, waiting, { name: 'Sepia Privacy' }).requestText)).toMatch(/^This is a reminder of the request of 2026-01-05\. I am the authorized agent of Jordan Avery Lee/)
    // Where no law binds the broker the second visit is the same polite request: no "final notice".
    const polite = { ...waiting, jurisdiction: 'us-other' as const }
    expect(String(formValues(profile, polite).requestText)).not.toMatch(/reminder|final notice/i)
    // A form the broker asked for by email, after a reminder went by letter, is the request itself: not a form reminder.
    expect(String(formValues(profile, { ...waiting, channel: 'email' }).requestText)).toBe(first)
  })

  it('still ends at the complaint when the final notice cannot be delivered either', () => {
    const { due, waiting } = ignored()
    let r = transition(waiting, { type: 'reminder_undelivered', at: due + 11 * DAY }).request
    const second = transition(r, { type: 'deadline', at: r.dueAt! })
    expect(second.effects).toContainEqual({ type: 'send', letter: 'final_notice' })
    r = transition({ ...second.request, state: 'form_needed' }, { type: 'reminder_undelivered', at: r.dueAt! + 11 * DAY }).request
    // The tries took longer than the grace period: the deadline it kept is already past, and is due at once.
    expect(r).toMatchObject({ state: 'sent', escalation: 2 })
    expect(r.dueAt).toBe(second.request.dueAt! + (11 - NOTICE_GRACE_DAYS) * DAY)
    const last = transition(r, { type: 'deadline', at: r.dueAt! })
    expect(last.request.state).toBe('complaint_ready')
    // It goes into the regulator packet. What the packet and the feed say about a form-channel request is checked
    // where that text is written (packages/agent/test/lifecycle.test.ts): nothing about notices the broker never got.
    expect(last.effects).toContainEqual({ type: 'complaint', reason: 'silence' })
  })

  it('is only for a request the broker really received: a first submission that never worked can still be stuck', () => {
    const never = { ...newRequest('req-0000abcd', 'formonly', 'us-ca', 'form'), state: 'form_needed' as const }
    expect(deliveredByForm(never)).toBe(false)
    expect(transition(never, { type: 'reminder_undelivered', at: T0 }).request).toEqual(never)
    // Delivered and still inside its first response period: nothing was ignored yet.
    expect(deliveredByForm(run([{ type: 'form_submitted', at: T0 }]).r)).toBe(false)
  })
})

describe('"use our form" in answer to a form we already sent', () => {
  it('sends the form once more, then changes nothing: no loop of submit, auto-reply, submit', () => {
    const first = run([{ type: 'form_submitted', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'wants_form' }], newRequest('req-0000abcd', 'acme', 'us-ca', 'form'))
    expect(first.r.state).toBe('form_needed')
    expect(first.log).toContain('form')
    const again = run([{ type: 'form_submitted', at: T0 + 2 * DAY }, { type: 'reply', at: T0 + 3 * DAY, kind: 'wants_form', links: ['https://acme-data.com/dsar'] }], first.r)
    // The same answer a second time: the request stays with the broker, its clock runs, nothing is queued.
    expect(again.r).toMatchObject({ state: 'sent', channel: 'form' })
    expect(again.r.dueAt).toBeDefined()
    expect(again.r.links).toBeUndefined()
    expect(again.log).toEqual(['schedule'])
  })

  it('does not touch a request that was only ever a letter: every "use our form" there means the form is still owed', () => {
    const { r, log } = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'wants_form' }, { type: 'reply', at: T0 + 2 * DAY, kind: 'wants_form' }])
    expect(r.state).toBe('form_needed')
    expect(log.filter((l) => l === 'form')).toHaveLength(2)
  })
})

describe('addresses the broker gave in its reply', () => {
  it('keeps the form address from "use our form" until the form is submitted', () => {
    const asked = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'wants_form', links: ['https://acme-data.com/dsar'] }])
    expect(asked.r.links).toEqual(['https://acme-data.com/dsar'])
    expect(transition(asked.r, { type: 'form_submitted', at: T0 + 2 * DAY }).request.links).toBeUndefined()
  })

  it('keeps the confirmation link on the request until it is confirmed', () => {
    const asked = run([{ type: 'form_submitted', at: T0 }, { type: 'reply', at: T0 + DAY, kind: 'verify_link', links: ['https://acme-data.com/confirm?t=abc'] }])
    expect(asked.r.state).toBe('verify_needed')
    expect(asked.r.links).toEqual(['https://acme-data.com/confirm?t=abc'])
    expect(transition(asked.r, { type: 'verified', at: T0 + 2 * DAY }).request.links).toBeUndefined()
  })

  it('a second "use our form" without an address keeps the form address it already had', () => {
    const { r } = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0, kind: 'wants_form', links: ['https://acme-data.com/dsar'] }, { type: 'reply', at: T0 + DAY, kind: 'wants_form' }])
    expect(r.links).toEqual(['https://acme-data.com/dsar'])
  })

  it('never carries an address over to a different step', () => {
    // A form address is not a confirmation link, and a confirmation link is not a form address.
    const form = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0, kind: 'wants_form', links: ['https://acme-data.com/dsar'] }, { type: 'reply', at: T0 + DAY, kind: 'verify_link' }])
    // No link we may open: the request is confirmed by letter, and the form address is not kept for it.
    expect(form.r.state).toBe('answered')
    expect(form.log).toContain('send:confirm_by_reply')
    expect(form.r.links).toBeUndefined()
    const link = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0, kind: 'verify_link', links: ['https://acme-data.com/confirm?t=1'] }, { type: 'reply', at: T0 + DAY, kind: 'wants_form' }])
    expect(link.r.state).toBe('form_needed')
    expect(link.r.links).toBeUndefined()
  })
})

describe('web form values', () => {
  const request = newRequest('req-0000abcd', 'acme', 'us-ca', 'form')

  it('one reference, one voice: a broker that gets letters hears the person in its form too', () => {
    // Every letter is in the first person.
    expect(LETTER_VOICE).toBe('consumer')
    const mailed = { email: 'privacy@acme-data.com' }
    expect(letter({ kind: 'request', profile, broker: { id: 'acme', name: 'Acme', domains: [], sources: [], ...mailed }, request, now: T0 }).body).toMatch(/\bI\b|\bmy\b/)
    // So whatever the setting, the form for a broker that can get a letter speaks as the person.
    expect(formVoice('agent', mailed)).toBe('consumer')
    expect(formVoice('consumer', mailed)).toBe('consumer')
    // Only a broker with no email address, which never gets a letter, takes the configured voice.
    expect(formVoice('agent', {})).toBe('agent')
    expect(formVoice('consumer', {})).toBe('consumer')
  })

  it('speaks as the authorized agent when one acts for the person', () => {
    const v = formValues(profile, request, { name: 'Sepia Privacy' })
    expect(v.submitterRole).toBe('authorized agent')
    expect(v.agentName).toBe('Sepia Privacy')
    expect(v.agentEmail).toBe(profile.replyTo)
    expect(v.requestText).toBe('I am the authorized agent of Jordan Avery Lee, who signed an authorization for this request. Please delete all personal information you hold about Jordan Avery Lee and stop selling or sharing it under the California Consumer Privacy Act. Reference req-0000abcd.')
    // Never first person next to "authorized agent": a broker must not get two stories about who is asking.
    expect(String(v.requestText)).not.toMatch(/\b(me|my)\b/)
  })

  it('speaks as the person when they run Sepia for themself', () => {
    const v = formValues(profile, request)
    expect(v.submitterRole).toBe('the consumer (myself)')
    expect(v.agentName).toBeUndefined()
    expect(v.requestText).toBe('Please delete all personal information you hold about me and stop selling or sharing it under the California Consumer Privacy Act. Reference req-0000abcd.')
  })

  it('carries the reference in fields of its own, so a reply by email can name the request', () => {
    const v = formValues(profile, request, { name: 'Sepia Privacy' })
    expect(v.reference).toBe('req-0000abcd')
    expect(v.requestSubject).toBe('Personal data deletion and opt-out request [req-0000abcd]')
  })

  it('makes no legal claim where no law gives the right, or where the law entry is not checked', () => {
    const polite = formValues({ ...profile, jurisdiction: 'us-other' }, newRequest('req-0000abcd', 'acme', 'us-other', 'form'), { name: 'Sepia Privacy' })
    expect(String(polite.requestText)).not.toMatch(/under|law|must|days/i)
    expect(String(polite.requestText)).toContain('Please delete')
    // Under an entry no lawyer has checked the law is named, as in the letters, and nothing is asserted: no
    // section, no duty, no deadline.
    const unchecked = formValues({ ...profile, jurisdiction: 'us-nj' }, newRequest('req-0000abcd', 'acme', 'us-nj', 'form'))
    expect(String(unchecked.requestText)).toMatch(/under the New Jersey [A-Za-z ]+\. Reference/)
    expect(String(unchecked.requestText)).not.toMatch(/§|\(|must|days|required/i)
  })

  it('never carries a phone number, a street address, a birth date or an ID', () => {
    const v = formValues(profile, request, { name: 'Sepia Privacy' })
    expect(Object.keys(v).sort()).toEqual(['agentEmail', 'agentName', 'city', 'country', 'email', 'firstName', 'fullName', 'lastName', 'otherEmails', 'reference', 'region', 'requestSubject', 'requestText', 'submitterRole'])
    // A profile has no phone number to give: the type holds none, and one smuggled in is not read.
    expect(JSON.stringify(formValues({ ...profile, phone: '+1 510 555 0100' } as Profile, request, { name: 'Sepia Privacy' }))).not.toContain('555')
    expect([v.firstName, v.lastName]).toEqual(['Jordan', 'Avery Lee'])
  })
})
