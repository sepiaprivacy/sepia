import { describe, expect, it } from 'vitest'
import { authenticate, DAY, letter, linkAllowed, LAWS, newRef, newRequest, transition, type Broker, type Event, type Profile, type Request } from '../src/index.ts'

const T0 = Date.UTC(2026, 0, 5)
const broker: Broker = { id: 'acme', name: 'Acme Data', email: 'privacy@acme-data.com', website: 'https://acme-data.com', domains: ['acme-data.com'], sources: ['test'] }
const profile: Profile = { legalName: 'Jordan Lee', replyTo: 'jordan.k7x2@mail.example', knownEmails: ['jordan@example.com'], city: 'Oakland', region: 'CA', jurisdiction: 'us-ca' }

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
    expect(log.filter((l) => l.startsWith('send:') || l.startsWith('task:'))).toEqual(['send:reminder', 'send:final_notice', 'task:complaint'])
    expect(r.state).toBe('complaint_ready')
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
    expect(log).toContain('task:complaint')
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

  it('cites verified California sections and never asks for more than it gives', () => {
    const body = letter({ kind: 'request', profile, broker, request: sent, now: T0 }).body
    expect(body).toContain('Cal. Civ. Code § 1798.105')
    expect(body).toContain('jordan@example.com')
    expect(body).not.toMatch(/date of birth|social security|driver/i)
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
    expect(authenticate({ from: 'privacy@acme-data.com.evil.io', subject: '[req-0000abcd]', spf: 'pass', dkim: 'pass' }, ids, brokerFor)).toMatchObject({ ok: false, reason: 'sender_mismatch' })
    expect(authenticate({ from: 'privacy@acme-data.com', subject: '[req-0000abcd]', spf: 'fail', dkim: 'none' }, ids, brokerFor)).toMatchObject({ ok: false, reason: 'auth_failed' })
    expect(authenticate({ from: 'privacy@acme-data.com', subject: 'Hello', spf: 'pass' }, ids, brokerFor)).toMatchObject({ ok: false, reason: 'no_reference' })
  })

  it('opens only https links on the broker or a privacy vendor', () => {
    expect(linkAllowed('https://privacy.acme-data.com/verify?t=1', broker)).toBe(true)
    expect(linkAllowed('https://acme.my.onetrust.com/x', broker)).toBe(true)
    expect(linkAllowed('http://acme-data.com/verify', broker)).toBe(false)
    expect(linkAllowed('https://acme-data.com.evil.io/verify', broker)).toBe(false)
  })
})

it('makes unguessable references', () => {
  expect(newRef()).toMatch(/^req-[0-9a-f]{8}$/)
})
