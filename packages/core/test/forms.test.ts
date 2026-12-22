import { describe, expect, it } from 'vitest'
import { DAY, formValues, newRequest, transition, type Event, type Profile, type Request } from '../src/index.ts'

const T0 = Date.UTC(2026, 0, 5)
const profile: Profile = { legalName: 'Jordan Avery Lee', replyTo: 'jordan.k7x2@mail.example', knownEmails: ['jordan@example.com'], city: 'Oakland', region: 'CA', country: 'US', phone: '+1 510 555 0100', jurisdiction: 'us-ca' }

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

  it('still takes the broker\'s answer', () => {
    const { r } = run([{ type: 'stuck', at: T0, reason: 'form_unconfirmed' }, { type: 'reply', at: T0 + DAY, kind: 'deleted' }])
    expect(r.state).toBe('deleted')
    expect(r.stuckReason).toBeUndefined()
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
    expect(form.r.state).toBe('verify_needed')
    expect(form.r.links).toBeUndefined()
    const link = run([{ type: 'sent', at: T0 }, { type: 'reply', at: T0, kind: 'verify_link', links: ['https://acme-data.com/confirm?t=1'] }, { type: 'reply', at: T0 + DAY, kind: 'wants_form' }])
    expect(link.r.state).toBe('form_needed')
    expect(link.r.links).toBeUndefined()
  })
})

describe('web form values', () => {
  const request = newRequest('req-0000abcd', 'acme', 'us-ca', 'form')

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
    const unchecked = formValues({ ...profile, jurisdiction: 'us-nj' }, newRequest('req-0000abcd', 'acme', 'us-nj', 'form'))
    expect(String(unchecked.requestText)).not.toMatch(/under|New Jersey/)
  })

  it('never carries a phone number, a street address, a birth date or an ID', () => {
    const v = formValues(profile, request, { name: 'Sepia Privacy' })
    expect(Object.keys(v).sort()).toEqual(['agentEmail', 'agentName', 'city', 'country', 'email', 'firstName', 'fullName', 'lastName', 'otherEmails', 'reference', 'region', 'requestSubject', 'requestText', 'submitterRole'])
    expect(JSON.stringify(v)).not.toContain('555')
    expect([v.firstName, v.lastName]).toEqual(['Jordan', 'Avery Lee'])
  })
})
