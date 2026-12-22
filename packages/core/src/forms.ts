// What a broker's web form may be given, and in whose voice. The browser agent chooses fields; it never invents values.

import { law } from './laws.ts'
import type { Profile, Request } from './types.ts'

/**
 * Who submits the form. The hosted service acts as the person's authorized agent under the authorization they signed,
 * and says so wherever a form asks. Someone running Sepia for themself signs nothing and submits as the consumer.
 */
export interface FormAgent {
  /** The agent's name as the signed authorization gives it. */
  name: string
}

export type FormValues = Record<string, string | string[]>

/**
 * The values for one request. Name, the mailbox replies come to, the other addresses the person listed, and where they
 * live: the same details a letter carries. Never a phone number, a street address, a birth date or an ID, which a
 * letter does not carry either; a form that requires one is reported, not guessed.
 *
 * `reference` and `requestSubject` hold the request reference so it lands in a field wherever the form has room for
 * one: a broker that answers by email then names the request it is answering.
 */
export function formValues(profile: Profile, request: Request, agent?: FormAgent): FormValues {
  const l = law(request.jurisdiction)
  const name = profile.legalName.trim()
  const [first = name, ...rest] = name.split(/\s+/)
  // The law is named only where it gives a right to delete and its entry has been checked. Otherwise this is a plain
  // request: no legal claim, no deadline.
  const under = l.binding && l.verified ? ` under the ${l.name}` : ''
  const requestText = agent
    ? `I am the authorized agent of ${name}, who signed an authorization for this request. Please delete all personal information you hold about ${name} and stop selling or sharing it${under}. Reference ${request.ref}.`
    : `Please delete all personal information you hold about me and stop selling or sharing it${under}. Reference ${request.ref}.`
  return {
    fullName: name,
    firstName: first,
    lastName: rest.join(' '),
    email: profile.replyTo,
    otherEmails: profile.knownEmails,
    city: profile.city ?? '',
    region: profile.region ?? '',
    country: profile.country ?? '',
    submitterRole: agent ? 'authorized agent' : 'the consumer (myself)',
    ...(agent ? { agentName: agent.name, agentEmail: profile.replyTo } : {}),
    reference: request.ref,
    requestSubject: `Personal data deletion and opt-out request [${request.ref}]`,
    requestText,
  }
}
