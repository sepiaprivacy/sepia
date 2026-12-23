// One sample request, rendered with the product's own letter templates (@sepia/core), so the site shows the exact words
// Sepia sends. The person and the broker are fictional; the text is not.

import { DAY, LAWS, letter, NOTICE_GRACE_DAYS, REMINDER_GRACE_DAYS, type Broker, type Profile, type Request } from '@sepia/core'

export const REF = 'req-1a2b3c4d'
export const SENT = Date.UTC(2026, 10, 2, 9, 14)
const ca = LAWS['us-ca']

export const profile: Profile = {
  legalName: 'Jordan Kim',
  replyTo: 'jordan.k7x2@mail.sepiaprivacy.com',
  knownEmails: ['jordan.kim@example.com'],
  city: 'Oakland',
  region: 'CA',
  country: 'US',
  jurisdiction: 'us-ca',
  // The hosted service sends letters as the person's authorized agent, and the first letter says so.
  agent: { signedAt: SENT - DAY, signedBy: 'Jordan Kim' },
}

export const broker: Broker = {
  id: 'northwind-data',
  name: 'Northwind Data, Inc.',
  email: 'privacy@northwind-data.example',
  domains: ['northwind-data.example'],
  sources: ['ca'],
}

const request: Request = {
  ref: REF, brokerId: broker.id, jurisdiction: 'us-ca', channel: 'email', state: 'sent', escalation: 0, refusals: 0,
  sentAt: SENT, dueAt: SENT + ca.responseDays * DAY, answered: [], deletionChased: false,
}

export const firstLetter = letter({ kind: 'request', profile, broker, request, now: SENT })
export const refuseIdLetter = letter({ kind: 'refuse_id', profile, broker, request, now: SENT + 3 * DAY })
export const reminderLetter = letter({ kind: 'reminder', profile, broker, request, now: SENT + (ca.responseDays + 1) * DAY })

const day = (d: number) => new Date(SENT + d * DAY).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

export const law = ca
export const sentLabel = new Date(SENT).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

/** The story of one request, day by day. Days follow the product's real clock (45 days, then 15 days of grace). */
export const timeline = [
  { day: 0, date: day(0), kind: 'sent', title: 'Letter sent', body: `From Jordan's private Sepia mailbox to ${broker.email}. The ${ca.short} clock starts.`, tag: 'request' },
  { day: 3, date: day(3), kind: 'excuse', title: '“Please attach a copy of your driver’s license.”', body: 'Sepia reads the reply, recognizes the ID demand, and answers with the refusal letter. No document leaves your account.', tag: 'refuse_id' },
  { day: ca.responseDays, date: day(ca.responseDays), kind: 'clock', title: `Day ${ca.responseDays}. No answer.`, body: 'The deadline in the letter passes. Sepia logs it and keeps counting.', tag: 'deadline' },
  { day: ca.responseDays + 1, date: day(ca.responseDays + 1), kind: 'reminder', title: 'Reminder sent', body: `Same thread, same reference, ${REMINDER_GRACE_DAYS} days to comply. Still nothing? A final notice gives them ${NOTICE_GRACE_DAYS} more. After that the request goes into a complaint packet for the ${ca.regulator.name}, which you file yourself.`, tag: 'reminder' },
  { day: ca.responseDays + 6, date: day(ca.responseDays + 6), kind: 'done', title: 'Deleted. Confirmed in writing.', body: 'The broker’s confirmation is filed with the request, next to every letter and reply.', tag: 'deleted' },
]
