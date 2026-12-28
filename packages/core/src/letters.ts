// Every letter we send, as fixed templates. Models never write these. Plain text, with the reference in the subject so
// replies thread and match. Counsel reviews this file before launch.
//
// Who speaks. A letter is the person's own request, in the first person. On the hosted service it is sent for them by
// their authorized agent (Sepia), and the first letter says so once, plainly, and offers the signed authorization (a
// copy when its text is kept, its details otherwise); the `authorization` letter gives that when a broker asks. For a child or an adult under care, the guardian who
// signed speaks, about the person by name: a letter never pretends a dependent wrote it. Self-hosted, the person
// sends their own mail and no agent is named.
//
// What is claimed. A duty ("you must", a section number, what a refusal must contain) is stated only under a law row
// a lawyer verified (laws.ts). Under an unverified row the letter names the law and asks. Where no law binds the
// broker the letter is a polite request from first line to last: no deadline, no notice, no regulator.

import { citation, law, regulatorIn, type Law } from './laws.ts'
import { DAY, NOTICE_GRACE_DAYS, REMINDER_GRACE_DAYS } from './machine.ts'
import type { Broker, LetterKind, Profile, Request, Voice } from './types.ts'

/**
 * Every letter speaks as the person, in the first person. A web form for the same reference must speak the same way
 * (forms.ts `formVoice`): a broker never hears two stories about who is asking.
 */
export const LETTER_VOICE: Voice = 'consumer'

/** The agent the authorization appoints. Must match the authorization text the person signs. */
export const AGENT_NAME = 'Sepia Privacy'

export interface Letter {
  kind: LetterKind
  to: string
  from: string
  subject: string
  body: string
}

/**
 * One more sentence a reminder or final notice may carry for a company that tends to stall (approach.ts). Which one is
 * chosen from how that company answers. Each only asks: it claims nothing and names no law, so it is true in every letter.
 * Never in a first letter: the person approved its words.
 */
export const SAY_LINES = ['name_what_is_missing', 'opt_out_now', 'all_brands'] as const
export type SayLine = (typeof SAY_LINES)[number]
const SAY: Record<SayLine, (v: Speaker) => string> = {
  name_what_is_missing: () => 'If anything keeps you from completing it, please tell me exactly what, by replying to this email.',
  opt_out_now: (v) => `If the deletion takes you longer, please stop selling and sharing ${v.my} personal information now and confirm that part first.`,
  all_brands: () => 'If you run more than one product or brand, please apply the request to all of them.',
}

export interface LetterInput {
  kind: LetterKind
  profile: Profile
  broker: Broker
  request: Request
  now: number
  /** The law row to write under, in place of the table's. For tests and for previewing verified wording. */
  law?: Law
  /** For a reminder or final notice only; any other letter leaves it out. */
  say?: SayLine | null
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)
/** The day of a signature, as the signed text has it (apps/api/src/authorization.ts): both name the zone. */
const signedDay = (ms: number) => `${isoDay(ms)} (UTC)`

export function subjectBase(l: Law, profile: Profile, ref: string) {
  return `${l.short === 'request' ? 'Personal data' : l.short} deletion and opt-out request: ${profile.legalName} [${ref}]`
}

/** Whose data the letter is about, in the words of whoever signs it. */
interface Speaker {
  /** "me", or the dependent's name. */
  me: string
  /** "my", or "Jordan Lee's". */
  my: string
  /** "I am", or "Jordan Lee is". */
  am: string
  guardian: string | null
}

function voice(p: Profile): Speaker {
  const g = p.agent?.guardian
  if (!g) return { me: 'me', my: 'my', am: 'I am', guardian: null }
  return { me: p.legalName, my: `${p.legalName}'s`, am: `${p.legalName} is`, guardian: g.name }
}

const residence = (l: Law) => (l.region === 'EU' || l.region === 'UK' ? `the ${l.place}` : l.place)

/** What a letter says to find the person by. Never a phone number: no letter carries one (fields.ts `phones`). */
function identifiers(p: Profile): string {
  const lines = [`Name: ${p.legalName}`]
  if (p.knownEmails.length) lines.push(`Email ${p.knownEmails.length > 1 ? 'addresses' : 'address'}: ${p.knownEmails.join(', ')}`)
  const place = [p.city, p.region, p.country].filter(Boolean).join(', ')
  if (place) lines.push(`Location: ${place}`)
  return lines.map((line) => '  ' + line).join('\n')
}

function signoff(p: Profile, ref: string) {
  const v = voice(p)
  return `${v.guardian ? `${v.guardian}, for ${p.legalName}` : p.legalName}\nReference: ${ref}`
}

function replyLine(p: Profile) {
  return `Please reply to ${p.replyTo}. That address is used only for privacy requests; do not add it to any record about ${voice(p).me}.`
}

/**
 * Said once, in the first letter of a request: who sends this, and that the signed authorization can be produced.
 * A copy is offered only when the signed text is kept with the signature; otherwise its details are (when and how it
 * was signed), which is what the `authorization` letter can then give.
 */
function agentLine(p: Profile): string | null {
  const a = p.agent
  if (!a) return null
  const g = a.guardian
  if (!g) return `This request is sent for me by ${AGENT_NAME}, my authorized agent, from a mailbox it hosts for me. I signed the authorization on ${signedDay(a.signedAt)} and ${a.text ? 'will send you a copy' : 'will give you its details'} if you ask.`
  const standing = g.relationship === 'child' ? `the parent or legal guardian of ${p.legalName}` : `legally authorized to act for ${p.legalName}`
  return `I am ${g.name}, ${standing}, and I make this request for ${p.legalName}. It is sent through ${AGENT_NAME}, the authorized agent I appointed on ${signedDay(a.signedAt)}, from a mailbox it hosts. I will ${a.text ? 'send you a copy of the authorization' : 'give you the details of the authorization'} if you ask.`
}

function deadlinePhrase(l: Law) {
  const month = l.region === 'EU' || l.region === 'UK'
  if (!l.binding) return `I would appreciate a reply within ${l.responseDays} days.`
  if (!l.verified) return month ? 'Please respond without undue delay and within one month, the time I understand that law allows.' : `Please respond within ${l.responseDays} days, the time I understand that law allows.`
  return month ? 'You must respond without undue delay and within one month of receipt.' : `You must respond within ${l.responseDays} days of receipt.`
}

function verificationPhrase(p: Profile, l: Law) {
  const v = voice(p)
  const optOut = l.id === 'us-ca' && l.verified ? ' A request to opt out of sale or sharing does not require verification.' : ''
  return `The details below are enough to find ${v.my} records. Please verify the request against the information you already hold; I will not send identity documents.${optOut}`
}

function requestOpening(p: Profile, l: Law): string {
  const v = voice(p)
  if (!l.binding) return 'I am writing to ask you to do the following:'
  const ask = v.guardian ? `I request on ${v.my} behalf that you:` : 'I request that you:'
  if (l.verified) return `${v.am} a resident of ${residence(l)}. Under ${citation(l, 'delete')}, ${ask}`
  return `${v.am} a resident of ${residence(l)}. I make this request under ${citation(l, 'delete')} and any other privacy law that applies. ${ask}`
}

function requestLetter(p: Profile, b: Broker, r: Request, l: Law): string {
  const v = voice(p)
  const optOut =
    l.region === 'EU' || l.region === 'UK'
      ? `Stop processing ${v.my} personal data for direct marketing, including profiling${l.verified ? `, under ${citation(l, 'optOut')}` : ''}, and stop selling or disclosing it to third parties.`
      : `Stop selling or sharing ${v.my} personal information and stop using it for targeted advertising${l.optOutCite && l.optOutCite !== l.deleteCite && l.verified ? ` (${l.optOutCite})` : ''}.`
  const agent = agentLine(p)
  return [
    `To the privacy team at ${b.name},`,
    '',
    requestOpening(p, l),
    '',
    `1. Delete all personal information you hold about ${v.me}, and tell your service providers and anyone you have sold or disclosed it to that they must delete it too.`,
    `2. ${optOut}`,
    `3. Confirm in writing, by replying to this email, once you have done so. If you hold no information about ${v.me}, please say so.`,
    '',
    ...(agent ? [agent, ''] : []),
    verificationPhrase(p, l),
    '',
    identifiers(p),
    '',
    deadlinePhrase(l),
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

function reminderLetter(p: Profile, b: Broker, r: Request, l: Law, now: number, say: string[]): string {
  const v = voice(p)
  const asked = `On ${isoDay(r.sentAt ?? now)} I asked you to delete ${v.my} personal information and to stop selling or sharing it (reference ${r.ref}).`
  // No law binds the broker: a courteous nudge, with no deadline and nothing about what happens next.
  if (!l.binding)
    return [
      `To the privacy team at ${b.name},`,
      '',
      `${asked} I have not heard back.`,
      '',
      'I would be grateful if you would complete the request and confirm by replying to this email.',
      '',
      ...say,
      identifiers(p),
      '',
      replyLine(p),
      '',
      signoff(p, r.ref),
    ].join('\n')
  const late = r.extendedUntil !== undefined
    ? 'The extra time you told me you needed has passed'
    : l.verified
      ? 'The time to respond has passed'
      : `The ${l.responseDays} days I understand the law allows have passed`
  return [
    `To the privacy team at ${b.name},`,
    '',
    `${asked} ${late} and I have not had confirmation that the request is complete.`,
    '',
    `Please complete it and confirm in writing by ${isoDay(now + REMINDER_GRACE_DAYS * DAY)}.`,
    '',
    ...say,
    identifiers(p),
    '',
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

/** Only sent where a law binds the broker. Sepia prepares the complaint; the person decides whether to file it. */
function finalNotice(p: Profile, b: Broker, r: Request, l: Law, now: number, say: string[]): string {
  const v = voice(p)
  return [
    `To the privacy team at ${b.name},`,
    '',
    `This is my final notice about my request of ${isoDay(r.sentAt ?? now)} (reference ${r.ref}) to delete ${v.my} personal information and stop selling or sharing it. I sent a reminder and the request is still not complete.`,
    '',
    `If you do not complete it and confirm in writing by ${isoDay(now + NOTICE_GRACE_DAYS * DAY)}, I may file a complaint with ${regulatorIn(l, 'my')} and include this correspondence.`,
    '',
    ...say,
    identifiers(p),
    '',
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

function refuseId(p: Profile, b: Broker, r: Request, l: Law, now: number): string {
  const v = voice(p)
  const optOut = l.id === 'us-ca' && l.verified
    ? 'Under California law you may not require verification at all for a request to opt out of sale or sharing, so please complete that part now. '
    : `At a minimum, please stop selling and sharing ${v.my} information now. `
  return [
    `To the privacy team at ${b.name},`,
    '',
    `You asked for an identity document to process request ${r.ref}. I will not send one. I am asking you to hold less information about ${v.me}, not more.`,
    '',
    `You can verify the request against the details you already hold, listed below. ${optOut}If you believe you cannot verify it for deletion, please explain why the details below are not enough.`,
    '',
    identifiers(p),
    '',
    ...(l.binding ? [`Please complete the request by ${isoDay(r.dueAt ?? now)}.`] : []),
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

function moreInfo(p: Profile, b: Broker, r: Request): string {
  const v = voice(p)
  return [
    `To the privacy team at ${b.name},`,
    '',
    `You asked for more information to find ${v.my} records for request ${r.ref}. Here is everything I am willing to provide:`,
    '',
    identifiers(p),
    '',
    `Please complete the deletion and opt-out and confirm in writing.`,
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

function refusalResponse(p: Profile, b: Broker, r: Request, l: Law): string {
  const v = voice(p)
  const reason = !l.binding ? 'Please tell me the reason.' : l.verified ? `Under ${citation(l, 'delete')}, a refusal must state the specific legal reason.` : 'Please tell me the specific legal reason.'
  return [
    `To the privacy team at ${b.name},`,
    '',
    `You declined request ${r.ref}. ${reason} If an exception applies to part of ${v.my} information, please delete everything else and tell me what you kept and why.`,
    '',
    `Whatever the outcome on deletion, please stop selling and sharing ${v.my} personal information and stop using it for targeted advertising.`,
    '',
    ...(l.binding ? [`If you do not reconsider, I may file a complaint with ${regulatorIn(l, 'my')}.`, ''] : []),
    identifiers(p),
    '',
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

function deletionFollowup(p: Profile, b: Broker, r: Request): string {
  const v = voice(p)
  return [
    `To the privacy team at ${b.name},`,
    '',
    `Thank you for the opt-out (reference ${r.ref}). My request was also to delete ${v.my} personal information. Please delete it, tell your service providers and anyone you disclosed it to that they must delete it too, and confirm in writing.`,
    '',
    identifiers(p),
    '',
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

/** The answer to "prove you may act for this person": the facts of the signed authorization, and its text when kept. */
function authorizationLetter(p: Profile, b: Broker, r: Request): string {
  const v = voice(p)
  const a = p.agent
  const head = [`To the privacy team at ${b.name},`, '']
  const tail = ['', `Please complete request ${r.ref} and confirm in writing.`, '', identifiers(p), '', replyLine(p), '', signoff(p, r.ref)]
  if (!a)
    return [
      ...head,
      `You asked for proof of authority for request ${r.ref}. No agent acts for me. I make this request myself and send it from my own email address, so there is no authorization to show.`,
      ...tail,
    ].join('\n')
  const appointed = a.guardian
    ? `On ${signedDay(a.signedAt)} I, ${a.guardian.name}, signed an authorization on behalf of ${p.legalName} that appoints ${AGENT_NAME} as ${v.my} authorized agent`
    : `On ${signedDay(a.signedAt)} I signed an authorization that appoints ${AGENT_NAME} as my authorized agent`
  return [
    ...head,
    `You asked for proof that ${AGENT_NAME} may act for ${v.me} on request ${r.ref}.`,
    '',
    `${appointed}: to send deletion and opt-out requests in ${v.my} name, to receive and answer replies at this address, and to confirm requests. I signed it electronically by typing my full legal name, ${a.signedBy}.`,
    '',
    a.text ? 'The authorization is copied in full below, exactly as it was signed.' : 'If you need anything more to accept it, tell me exactly what and I will answer from this address.',
    'You can also confirm it with me directly by replying to this email.',
    ...tail,
    ...(a.text ? ['', '----- Authorization as signed -----', '', a.text.trim()] : []),
  ].join('\n')
}

function confirmByReply(p: Profile, b: Broker, r: Request, now: number): string {
  const v = voice(p)
  return [
    `To the privacy team at ${b.name},`,
    '',
    `You asked me to confirm request ${r.ref} through a link. I was not able to complete that step.`,
    '',
    `I confirm the request by this email: please delete ${v.my} personal information and stop selling or sharing it, as I asked on ${isoDay(r.sentAt ?? now)}. Please treat this email as my confirmation, and tell me if you need anything else.`,
    '',
    identifiers(p),
    '',
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

function formFallback(p: Profile, b: Broker, r: Request, now: number): string {
  const v = voice(p)
  return [
    `To the privacy team at ${b.name},`,
    '',
    `You asked me to make request ${r.ref} through your web form. I was not able to complete the form.`,
    '',
    `My request of ${isoDay(r.sentAt ?? now)}, made by email, stands: please delete ${v.my} personal information, stop selling or sharing it, and confirm in writing. If the form asks for something this email does not give you, tell me what it is.`,
    '',
    identifiers(p),
    '',
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

/** The yearly renewed request. Written from the request as it closed: confirmed deleted, or never answered. */
function rerequestLetter(p: Profile, b: Broker, r: Request, l: Law, now: number): string {
  const v = voice(p)
  const before =
    r.state === 'deleted'
      ? `On ${isoDay(r.closedAt ?? now)} you told me you had deleted ${v.my} personal information (reference ${r.ref}). I am writing again in case you have collected it again since then.`
      : `On ${isoDay(r.sentAt ?? now)} I asked you to delete ${v.my} personal information and to stop selling or sharing it (reference ${r.ref}). I did not receive an answer, so I am asking again.`
  const agent = agentLine(p)
  return [
    `To the privacy team at ${b.name},`,
    '',
    before,
    '',
    `1. Please check your records and delete any personal information you hold about ${v.me} now.`,
    `2. Keep ${v.my} details on your suppression or do-not-sell list, so that they are not added again.`,
    '3. Confirm in writing by replying to this email.',
    '',
    ...(agent ? [agent, ''] : []),
    identifiers(p),
    '',
    deadlinePhrase(l),
    replyLine(p),
    '',
    signoff(p, r.ref),
  ].join('\n')
}

/** Where a letter for this request goes: the address the broker answered from when we know one, else the listed one. */
export function letterRecipient(broker: Broker, request: Request): string | undefined {
  return request.replyTo ?? (request.emailDead ? undefined : broker.email)
}

export function letter({ kind, profile, broker, request, now, law: lawOverride, say }: LetterInput): Letter {
  const l = lawOverride ?? law(request.jurisdiction)
  const to = letterRecipient(broker, request)
  if (!to) throw new Error(`${broker.name} has no email address that takes mail; this request goes through its form.`)
  const base = subjectBase(l, profile, request.ref)
  const extra = say ? [SAY[say](voice(profile)), ''] : []
  const bodies: Record<LetterKind, () => string> = {
    request: () => requestLetter(profile, broker, request, l),
    reminder: () => reminderLetter(profile, broker, request, l, now, extra),
    final_notice: () => finalNotice(profile, broker, request, l, now, extra),
    refuse_id: () => refuseId(profile, broker, request, l, now),
    more_info: () => moreInfo(profile, broker, request),
    refusal_response: () => refusalResponse(profile, broker, request, l),
    deletion_followup: () => deletionFollowup(profile, broker, request),
    authorization: () => authorizationLetter(profile, broker, request),
    confirm_by_reply: () => confirmByReply(profile, broker, request, now),
    form_fallback: () => formFallback(profile, broker, request, now),
    rerequest: () => rerequestLetter(profile, broker, request, l, now),
  }
  const prefix: Record<LetterKind, string> = {
    request: '',
    reminder: l.binding ? 'Reminder: ' : 'Following up: ',
    final_notice: 'Final notice: ',
    refuse_id: 'Re: ',
    more_info: 'Re: ',
    refusal_response: 'Re: ',
    deletion_followup: 'Re: ',
    authorization: 'Re: ',
    confirm_by_reply: 'Re: ',
    form_fallback: 'Re: ',
    rerequest: 'Renewed: ',
  }
  return { kind, to, from: profile.replyTo, subject: prefix[kind] + base, body: bodies[kind]() }
}
