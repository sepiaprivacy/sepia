// What a broker's web form may be given, and in whose voice. The browser agent chooses fields; it never invents values.

import { citation, law } from './laws.ts'
import { AGENT_NAME, LETTER_VOICE } from './letters.ts'
import { deliveredByForm } from './machine.ts'
import type { Broker, Profile, Request, Voice } from './types.ts'

/**
 * Who submits the form when it speaks as an authorized agent: the name the person's signed authorization gives.
 */
export interface FormAgent {
  /** The agent's name as the signed authorization gives it. */
  name: string
}

/**
 * The voice a form for this broker speaks in. One reference, one voice: a broker that can be written to gets letters,
 * and every letter speaks as the person (`LETTER_VOICE`), so its form does too, whatever the setting says. Only a
 * broker with no email address, which can never get a letter, takes the configured voice.
 */
export function formVoice(setting: Voice, broker: Pick<Broker, 'email'>): Voice {
  return broker.email ? LETTER_VOICE : setting
}

export type FormValues = Record<string, string | string[]>

/**
 * The values for one request. Name, the mailbox replies come to, the other addresses the person listed, and where they
 * live: the same details a letter carries. Never a phone number, a street address, a birth date or an ID, which a
 * letter does not carry either; a form that requires one is reported, not guessed.
 *
 * Who is submitting is said in the same words as the letters. As the person: in the first person, naming Sepia as the
 * agent that sends it when one does (the hosted service). For a child or an adult under care the guardian who signed
 * speaks, about the person by name: a form never pretends a dependent filled it in. With `agent`, the form speaks as
 * the authorized agent and never in the first person about the data.
 *
 * `reference` and `requestSubject` hold the request reference so it lands in a field wherever the form has room for
 * one: a broker that answers by email then names the request it is answering.
 *
 * A broker with no email address gets its reminder and final notice through the same form. Those visits say what
 * they are, with the day of the first request, so the record of a complaint can say a reminder was sent. Only where
 * a law binds the broker: elsewhere the second visit is the same polite request.
 */
export function formValues(profile: Profile, request: Request, agent?: FormAgent): FormValues {
  const l = law(request.jurisdiction)
  const name = profile.legalName.trim()
  const [first = name, ...rest] = name.split(/\s+/)
  const guardian = profile.agent?.guardian
  const standing = guardian ? (guardian.relationship === 'child' ? 'parent or legal guardian' : 'legal representative') : null
  // As in the letters: the law is named where one gives a right to delete (its section only once a lawyer has
  // checked the entry, `citation`). Where none binds the broker this is a plain request: no law, no deadline.
  const under = l.binding ? ` under ${citation(l, 'delete')}` : ''
  const ask = (whose: string) => `Please delete all personal information you hold about ${whose} and stop selling or sharing it${under}.`
  let submitterRole: string
  let opening: string
  if (agent) {
    submitterRole = 'authorized agent'
    opening = guardian
      ? `I am the authorized agent for ${name}, appointed by ${guardian.name}, their ${standing}, who signed an authorization for this request. ${ask(name)}`
      : `I am the authorized agent of ${name}, who signed an authorization for this request. ${ask(name)}`
  } else if (guardian) {
    submitterRole = `${standing} of the consumer`
    opening = `I am ${guardian.name}, the ${standing} of ${name}. ${ask(name)}`
  } else {
    submitterRole = 'the consumer (myself)'
    opening = ask('me')
  }
  // As in the first letter: on the hosted service the request is the person's own, sent for them by their agent.
  const sentBy = !agent && profile.agent ? ` This request is sent for ${guardian ? name : 'me'} by ${AGENT_NAME}, ${guardian ? 'the authorized agent I appointed' : 'my authorized agent'}.` : ''
  const whose = agent ? 'the' : 'my'
  const firstSent = new Date(request.sentAt ?? 0).toISOString().slice(0, 10)
  const chase = l.binding && deliveredByForm(request) ? (request.escalation === 2 ? `This is ${whose} final notice about ${whose} request of ${firstSent}. ` : `This is a reminder of ${whose} request of ${firstSent}. `) : ''
  return {
    fullName: name,
    firstName: first,
    lastName: rest.join(' '),
    email: profile.replyTo,
    otherEmails: profile.knownEmails,
    city: profile.city ?? '',
    region: profile.region ?? '',
    country: profile.country ?? '',
    submitterRole,
    ...(agent ? { agentName: agent.name, agentEmail: profile.replyTo } : {}),
    reference: request.ref,
    requestSubject: `Personal data deletion and opt-out request [${request.ref}]`,
    requestText: `${chase}${opening}${sentBy} Reference ${request.ref}.`,
  }
}
