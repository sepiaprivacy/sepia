import type { JurisdictionId } from './laws.ts'

/**
 * What we know about the person. Only what letters need: never ID numbers, documents, photos or a birth date.
 *
 * A birth year or date of birth is not part of the profile. It lives with the people-search details (encrypted), is
 * given only if the person adds it, and is sent only to a people-search site whose opt-out will not proceed without
 * it (`formRequires` in the catalog), at the precision that site requires: the year alone when the year suffices
 * (`birthValues` in fields.ts). An ID number, SSN, license, passport, photo or selfie is never collected or sent.
 */
export interface Profile {
  legalName: string
  /** The mailbox we host for them; letters are sent from it and brokers reply to it. */
  replyTo: string
  /** Addresses brokers may hold, each confirmed by the person. */
  knownEmails: string[]
  city?: string
  region?: string
  country?: string
  phone?: string
  jurisdiction: JurisdictionId
}

export interface Broker {
  id: string
  name: string
  dba?: string
  website?: string
  email?: string
  privacyUrl?: string
  /** Domains whose mail we accept as coming from this broker. */
  domains: string[]
  sources: string[]
  /** What the company is. Missing means 'broker'. Only brokers and people-search sites get letters automatically. */
  kind?: BrokerKind
  /** Jurisdictions whose residents it holds data on. Missing means anyone may write; empty means none of ours. */
  only?: JurisdictionId[]
  /** The source's own region codes for `only`, kept as given, including places we have no law for. */
  regions?: string[]
  /** Other names the same company is listed under. */
  aliases?: string[]
  /** A page that deletes the person's data directly (usually an account deletion page). */
  deleteUrl?: string
  /** Sells work contact details only (name, job, work email); written to only when the person asks. */
  business?: boolean
  /** Why no letters go to it although it is listed: it closed, asked for named letters to stop, or cannot match one. */
  excluded?: string
}

export type BrokerKind = 'broker' | 'people_search' | 'platform' | 'telecom'

export type Channel = 'email' | 'form'

export type RequestState =
  | 'draft' // written, not sent
  | 'sent' // with the broker, clock running
  | 'acknowledged' // broker said it received it
  | 'answered' // we answered an excuse; clock still running
  | 'form_needed' // broker insists on its web form
  | 'verify_needed' // broker sent a confirmation link or code
  | 'complaint_ready' // ignored or refused through every escalation
  | 'deleted' // broker confirmed deletion
  | 'no_record' // broker says it holds nothing on the person
  | 'opted_out' // broker opted the person out but did not confirm deletion
  | 'not_a_broker' // company says it is not a data broker
  | 'bounced' // no working way to reach the broker
  | 'skipped' // the person chose not to write to this broker

export const CLOSED: ReadonlySet<RequestState> = new Set(['deleted', 'no_record', 'not_a_broker', 'bounced', 'skipped'])

/** The fixed set of things a broker reply can mean. The agent classifies; the code decides what happens. */
export type ReplyKind =
  | 'deleted'
  | 'no_record'
  | 'opted_out'
  | 'acknowledged'
  | 'wants_form'
  | 'wants_id'
  | 'wants_more_info'
  | 'not_a_broker'
  | 'refused'
  | 'verify_link'
  | 'auto_reply'
  | 'unclear'

export const REPLY_KINDS: readonly ReplyKind[] = [
  'deleted', 'no_record', 'opted_out', 'acknowledged', 'wants_form', 'wants_id', 'wants_more_info', 'not_a_broker', 'refused', 'verify_link', 'auto_reply', 'unclear',
]

export interface Request {
  ref: string
  brokerId: string
  jurisdiction: JurisdictionId
  channel: Channel
  state: RequestState
  /** 0 first letter, 1 reminder sent, 2 final notice sent. */
  escalation: 0 | 1 | 2
  refusals: number
  sentAt?: number
  dueAt?: number
  closedAt?: number
  /** Kinds of answer letters already sent, so the same excuse never gets the same answer twice. */
  answered: ReplyKind[]
  deletionChased: boolean
}

export type LetterKind =
  | 'request'
  | 'reminder'
  | 'final_notice'
  | 'refuse_id'
  | 'more_info'
  | 'refusal_response'
  | 'deletion_followup'

export type Event =
  | { type: 'sent'; at: number; channel?: Channel }
  | { type: 'reply'; at: number; kind: ReplyKind }
  | { type: 'bounced'; at: number; hasForm: boolean }
  | { type: 'form_submitted'; at: number }
  | { type: 'verified'; at: number }
  | { type: 'deadline'; at: number }
  | { type: 'skip'; at: number }

export type Effect =
  | { type: 'send'; letter: LetterKind }
  | { type: 'schedule'; at: number }
  | { type: 'cancel_schedule' }
  | { type: 'form'; reason: 'wants_form' | 'bounced' }
  | { type: 'verify' }
  | { type: 'task'; kind: 'unclear_reply' | 'complaint' | 'form_blocked'; note: string }
