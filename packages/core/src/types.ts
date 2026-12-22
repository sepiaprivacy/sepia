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
  | 'stuck' // we could not finish this by ourselves; it is on the operator's list with a reason, not the person's
  | 'deleted' // broker confirmed deletion
  | 'no_record' // broker says it holds nothing on the person
  | 'opted_out' // broker opted the person out but did not confirm deletion
  | 'not_a_broker' // company says it is not a data broker
  | 'bounced' // no working way to reach the broker
  | 'skipped' // the person chose not to write to this broker

export const CLOSED: ReadonlySet<RequestState> = new Set(['deleted', 'no_record', 'not_a_broker', 'bounced', 'skipped'])

/**
 * Why a request is on the operator's list. Each is something Sepia could not do, said plainly: the person is not
 * asked to do it, no deadline runs against the broker for it, and nothing is retried until the operator re-queues it.
 */
export type StuckReason =
  | 'form_not_found' // no privacy request form at any address we have for the broker
  | 'form_blocked' // the form wants a login, a payment or something else we do not give
  | 'form_wants_authorization' // the form wants a document proving an agent may act; we upload nothing
  | 'form_needs_detail' // the form requires a date of birth, phone number or address we were not given
  | 'form_failing' // the form kept failing (a human check, site errors)
  | 'form_unconfirmed' // sent more than once with no confirmation we could check
  | 'id_demanded' // the form demands an identity document and the broker has no address to refuse it in writing
  | 'verify_failed' // the broker's confirmation link could not be completed
  | 'verify_link_offsite' // the confirmation email holds no link on the broker's own domains (a mail service's tracking link)
  | 'no_address' // the broker wants its form used and we have no address for one

export const STUCK_REASONS: readonly StuckReason[] = ['form_not_found', 'form_blocked', 'form_wants_authorization', 'form_needs_detail', 'form_failing', 'form_unconfirmed', 'id_demanded', 'verify_failed', 'verify_link_offsite', 'no_address']

/**
 * Stuck reasons no retry can change under today's rules: the form wants something Sepia does not give, or the link is
 * one Sepia does not open. The person is told so plainly, not that a fix is coming.
 */
export const STUCK_FOR_GOOD: ReadonlySet<StuckReason> = new Set(['id_demanded', 'form_needs_detail', 'form_blocked', 'form_wants_authorization', 'verify_link_offsite'])

/** In whose voice a request is made: the person's own, or an authorized agent's on their behalf. */
export type Voice = 'consumer' | 'agent'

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
  /** Set while `state` is `stuck`. */
  stuckReason?: StuckReason
  /**
   * When the form or confirmation step last started over: the operator re-queued it, or the broker gave a new
   * address. Tries before this are spent and do not count towards giving up.
   */
  retryFrom?: number
  /**
   * Addresses the broker itself gave in a verified reply for the next step (its form, or its confirmation link), best
   * first. Each is https and on the broker's own domains; code checked that before it was stored.
   */
  links?: string[]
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
  | { type: 'reply'; at: number; kind: ReplyKind; links?: string[] }
  | { type: 'bounced'; at: number; hasForm: boolean }
  | { type: 'form_submitted'; at: number }
  | { type: 'verified'; at: number }
  | { type: 'deadline'; at: number }
  | { type: 'skip'; at: number }
  | { type: 'stuck'; at: number; reason: StuckReason }
  | { type: 'retry'; at: number }
  /** A reminder or final notice that had to go through the broker's web form could not be delivered. */
  | { type: 'reminder_undelivered'; at: number }

export type Effect =
  | { type: 'send'; letter: LetterKind }
  | { type: 'schedule'; at: number }
  | { type: 'cancel_schedule' }
  | { type: 'form'; reason: 'wants_form' | 'bounced' | 'retry' }
  | { type: 'verify' }
  | { type: 'task'; kind: 'unclear_reply' | 'complaint' | 'form_blocked'; note: string }
