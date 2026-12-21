// Every letter we send, as fixed templates. Models never write these. Plain text, first person from the person,
// and the reference in the subject so replies thread and match. Counsel reviews this file before launch.

import { citation, law, type Law } from './laws.ts'
import { DAY, NOTICE_GRACE_DAYS, REMINDER_GRACE_DAYS } from './machine.ts'
import type { Broker, LetterKind, Profile, Request } from './types.ts'

export interface Letter {
  kind: LetterKind
  to: string
  from: string
  subject: string
  body: string
}

export interface LetterInput {
  kind: LetterKind
  profile: Profile
  broker: Broker
  request: Request
  now: number
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export function subjectBase(l: Law, profile: Profile, ref: string) {
  return `${l.short === 'request' ? 'Personal data' : l.short} deletion and opt-out request: ${profile.legalName} [${ref}]`
}

function identifiers(p: Profile, extended = false): string {
  const lines = [`Name: ${p.legalName}`]
  if (p.knownEmails.length) lines.push(`Email ${p.knownEmails.length > 1 ? 'addresses' : 'address'}: ${p.knownEmails.join(', ')}`)
  const place = [p.city, p.region, p.country].filter(Boolean).join(', ')
  if (place) lines.push(`Location: ${place}`)
  if (extended && p.phone) lines.push(`Phone: ${p.phone}`)
  return lines.map((line) => '  ' + line).join('\n')
}

function signoff(p: Profile, ref: string) {
  return `${p.legalName}\nReference: ${ref}`
}

function replyLine(p: Profile) {
  return `Please reply to ${p.replyTo}. I use that address only for privacy requests; do not add it to any record about me.`
}

function deadlinePhrase(l: Law) {
  if (l.region === 'EU' || l.region === 'UK') return 'You must respond without undue delay and within one month of receipt.'
  if (!l.binding) return `Please respond within ${l.responseDays} days.`
  return `You must respond within ${l.responseDays} days of receipt.`
}

function verificationPhrase(l: Law) {
  const optOut = l.id === 'us-ca' ? ' A request to opt out of sale or sharing does not require verification.' : ''
  return `The details below are enough to find my records. Please verify me against the information you already hold; I will not send identity documents.${optOut}`
}

function requestLetter(p: Profile, b: Broker, r: Request, l: Law): string {
  const opening = l.binding
    ? `I am a resident of ${l.place}. Under the ${citation(l, 'delete')}, I request that you:`
    : `I am asking you to honor the following requests, as many companies do for every US resident:`
  const optOut =
    l.region === 'EU' || l.region === 'UK'
      ? `Stop processing my personal data for direct marketing, including profiling, under ${citation(l, 'optOut')}, and stop selling or disclosing it to third parties.`
      : `Stop selling or sharing my personal information and stop using it for targeted advertising${l.optOutCite && l.optOutCite !== l.deleteCite && l.verified ? ` (${l.optOutCite})` : ''}.`
  return [
    `To the privacy team at ${b.name},`,
    '',
    opening,
    '',
    `1. Delete all personal information you hold about me, and tell your service providers and anyone you have sold or disclosed it to that they must delete it too.`,
    `2. ${optOut}`,
    `3. Confirm in writing, by replying to this email, once you have done so. If you hold no information about me, please say so.`,
    '',
    verificationPhrase(l),
    '',
    identifiers(p),
    '',
    deadlinePhrase(l),
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

function reminderLetter(p: Profile, b: Broker, r: Request, l: Law, now: number): string {
  return [
    `To the privacy team at ${b.name},`,
    '',
    `On ${isoDay(r.sentAt ?? now)} I asked you to delete my personal information and to stop selling or sharing it (reference ${r.ref}). The time to respond has passed and the request has not been completed.`,
    '',
    `Please complete it and confirm in writing by ${isoDay(now + REMINDER_GRACE_DAYS * DAY)}.`,
    '',
    identifiers(p),
    '',
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

function finalNotice(p: Profile, b: Broker, r: Request, l: Law, now: number): string {
  return [
    `To the privacy team at ${b.name},`,
    '',
    `This is my final notice about my request of ${isoDay(r.sentAt ?? now)} (reference ${r.ref}) to delete my personal information and stop selling or sharing it. I sent a reminder and the request is still not complete.`,
    '',
    `If you do not complete it and confirm in writing by ${isoDay(now + NOTICE_GRACE_DAYS * DAY)}, I will file a complaint with the ${l.regulator.name}, enclosing this correspondence.`,
    '',
    identifiers(p),
    '',
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

function refuseId(p: Profile, b: Broker, r: Request, l: Law, now: number): string {
  const due = r.dueAt ?? now
  return [
    `To the privacy team at ${b.name},`,
    '',
    `You asked me for an identity document to process my request ${r.ref}. I will not send one. You sell personal information; I will not give you more of it.`,
    '',
    `You can verify me against the details you already hold, listed below. ${l.id === 'us-ca' ? 'Under California law you may not require verification at all for a request to opt out of sale or sharing, so please complete that part now. ' : 'At a minimum, stop selling and sharing my information now; that needs no verification. '}If you claim you cannot verify me for deletion, explain why the details below are not enough.`,
    '',
    identifiers(p, true),
    '',
    `The deadline for this request remains ${isoDay(due)}.`,
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

function moreInfo(p: Profile, b: Broker, r: Request): string {
  return [
    `To the privacy team at ${b.name},`,
    '',
    `You asked for more information to find my records for request ${r.ref}. Here is everything I am willing to provide:`,
    '',
    identifiers(p, true),
    '',
    `Please complete the deletion and opt-out and confirm in writing.`,
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

function refusalResponse(p: Profile, b: Broker, r: Request, l: Law): string {
  return [
    `To the privacy team at ${b.name},`,
    '',
    `You declined my request ${r.ref}. ${l.binding ? `Under the ${citation(l, 'delete')}, a refusal must state the specific legal reason.` : 'Please state the specific reason.'} If an exception applies to part of my information, delete everything else and tell me what you kept and why.`,
    '',
    `Whatever the outcome on deletion, stop selling and sharing my personal information and stop using it for targeted advertising.`,
    '',
    `If you do not reconsider, I will file a complaint with the ${l.regulator.name}.`,
    '',
    identifiers(p),
    '',
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

function deletionFollowup(p: Profile, b: Broker, r: Request): string {
  return [
    `To the privacy team at ${b.name},`,
    '',
    `Thank you for opting me out (reference ${r.ref}). My request was also to delete my personal information. Please delete it, tell your service providers and anyone you disclosed it to that they must delete it too, and confirm in writing.`,
    '',
    identifiers(p),
    '',
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

export function letter({ kind, profile, broker, request, now }: LetterInput): Letter {
  const l = law(request.jurisdiction)
  if (!broker.email) throw new Error(`${broker.name} has no email address; this request goes through its form.`)
  const base = subjectBase(l, profile, request.ref)
  const bodies: Record<LetterKind, () => string> = {
    request: () => requestLetter(profile, broker, request, l),
    reminder: () => reminderLetter(profile, broker, request, l, now),
    final_notice: () => finalNotice(profile, broker, request, l, now),
    refuse_id: () => refuseId(profile, broker, request, l, now),
    more_info: () => moreInfo(profile, broker, request),
    refusal_response: () => refusalResponse(profile, broker, request, l),
    deletion_followup: () => deletionFollowup(profile, broker, request),
  }
  const prefix: Record<LetterKind, string> = {
    request: '', reminder: 'Reminder: ', final_notice: 'Final notice: ', refuse_id: 'Re: ', more_info: 'Re: ', refusal_response: 'Re: ', deletion_followup: 'Re: ',
  }
  return { kind, to: broker.email, from: profile.replyTo, subject: prefix[kind] + base, body: bodies[kind]() }
}

/** The values a broker's web form may receive. The browser agent chooses fields; it never invents values. */
export function formValues(profile: Profile, request: Request) {
  const l = law(request.jurisdiction)
  return {
    fullName: profile.legalName,
    firstName: profile.legalName.split(/\s+/)[0] ?? profile.legalName,
    lastName: profile.legalName.split(/\s+/).slice(1).join(' '),
    email: profile.replyTo,
    otherEmails: profile.knownEmails,
    city: profile.city ?? '',
    region: profile.region ?? '',
    country: profile.country ?? '',
    requestText: `Please delete all personal information you hold about me and stop selling or sharing it, under the ${citation(l, 'delete')}. Reference ${request.ref}.`,
  }
}
