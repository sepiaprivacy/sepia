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
  jurisdiction: JurisdictionId
  /**
   * The signed authorization that makes Sepia the person's agent (hosted service). Absent when the person runs Sepia
   * themselves: then they send their own letters and no agent is named in them.
   */
  agent?: AgentAuthorization
}

export interface AgentAuthorization {
  /** When the authorization was signed. */
  signedAt: number
  /** The name typed to sign: the person's own, or the guardian's for a dependent. */
  signedBy: string
  /** Set when someone signed for the person: letters then speak as that guardian, never as the dependent. */
  guardian?: { name: string; relationship: 'child' | 'managed_adult' }
  /** The authorization exactly as it was shown and signed, when it was stored with the signature. */
  text?: string
}

export interface Broker {
  id: string
  name: string
  dba?: string
  website?: string
  email?: string
  privacyUrl?: string
  /** The address of its request form, where the playbook knows one that works. It is opened before `privacyUrl`. */
  formUrl?: string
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
  | 'complaint_ready' // ignored or refused through every escalation: it goes into the regulator complaint packet
  | 'complaint_filed' // the person says they filed the complaint we prepared
  | 'stuck' // we could not finish this by ourselves; it is on the operator's list with a reason, not the person's
  | 'deleted' // broker confirmed deletion
  | 'no_record' // broker says it found nothing with the details given (not proof that it holds nothing)
  | 'opted_out' // broker opted the person out but did not confirm deletion
  | 'not_a_broker' // company says it is not a data broker
  | 'no_answer' // no law binds the broker here and it never answered a request and one polite reminder
  | 'refused' // no law binds the broker here and it declined twice
  | 'bounced' // no working way to reach the broker
  | 'skipped' // the person chose not to write to this broker

export const CLOSED: ReadonlySet<RequestState> = new Set(['deleted', 'no_record', 'not_a_broker', 'bounced', 'skipped', 'no_answer', 'refused', 'complaint_filed'])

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
  | 'wants_authorization'
  | 'wants_more_info'
  | 'not_a_broker'
  | 'refused'
  | 'verify_link'
  | 'extension'
  | 'auto_reply'
  | 'unclear'

export const REPLY_KINDS: readonly ReplyKind[] = [
  'deleted', 'no_record', 'opted_out', 'acknowledged', 'extension', 'wants_form', 'wants_id', 'wants_authorization', 'wants_more_info', 'not_a_broker', 'refused', 'verify_link', 'auto_reply', 'unclear',
]

/** Replies that end a request. They need the strongest evidence, and are held when the sender is not approved yet. */
export const CLOSING_KINDS: ReadonlySet<ReplyKind> = new Set(['deleted', 'no_record', 'not_a_broker'])

/**
 * A confirmation link the broker sent is waiting to be opened. The links themselves are `Request.links`; which one is
 * tried when is decided from the recorded browser runs (the agent's link ladder).
 */
export interface PendingVerification {
  /** After this the link is taken as expired and the request is confirmed by letter instead. */
  until: number
}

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
  /**
   * The address the broker last answered from (its Reply-To, else its From), kept only when it is on the broker's
   * accepted domains. Answers, reminders and final notices go there, not to the registry address.
   */
  replyTo?: string
  /** The Message-ID of that reply, so our answer lands in the broker's own thread or ticket. */
  replyMessageId?: string
  /** Set once when the broker said it needs the extra time the law allows: the deadline it then has. */
  extendedUntil?: number
  /** Set once when a closing reply from a sender not yet approved was held for the operator. */
  heldAt?: number
  /** The broker's listed email address bounced for good: nothing more is sent to it. */
  emailDead?: boolean
  /** The mailbox that bounced: the listed one, or a better one the playbook knew when the letter went out. */
  deadAddress?: string
  verify?: PendingVerification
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
  | 'authorization' // proof that the agent may act, when a broker asks for it
  | 'confirm_by_reply' // the broker's confirmation link could not be used: this email confirms the request
  | 'form_fallback' // the broker's web form could not be completed: the emailed request stands
  | 'rerequest' // the yearly renewed request to a broker that confirmed deletion or never answered

export type Event =
  | { type: 'sent'; at: number; channel?: Channel }
  /**
   * `provisional`: the mail is signed and names our request, but its sender is not on the broker's accepted domains
   * yet. It may move a request along; it may never close one, open a link or move a deadline (those are held).
   * `links`: for `verify_link` and `wants_form`, the https links in the mail that are on the broker's accepted
   * domains and that code may open for that step.
   * `replyTo`, `messageId`: the address on the broker's accepted domains this reply should be answered at, and the
   * reply's Message-ID. The caller checks the address; a provisional reply never sets it.
   */
  | { type: 'reply'; at: number; kind: ReplyKind; provisional?: boolean; links?: string[]; replyTo?: string; messageId?: string }
  | { type: 'bounced'; at: number; hasForm: boolean; address?: string }
  | { type: 'form_submitted'; at: number }
  | { type: 'verified'; at: number }
  /** `canEmail`: the broker has an address we can write to (listed, or one it answered from). Default: the request's channel. */
  | { type: 'deadline'; at: number; canEmail?: boolean }
  | { type: 'skip'; at: number }
  /** The person says they filed the regulator complaint we prepared. */
  | { type: 'complaint_filed'; at: number }
  /** The yearly renewed request went out (the caller sends the `rerequest` letter first). */
  | { type: 'rerequest'; at: number }
  /**
   * A form or confirmation link could not be completed by us. `canEmail`: the broker has an address we can write to.
   * Then a request the broker already has goes on by letter and is not stuck.
   */
  | { type: 'stuck'; at: number; reason: StuckReason; canEmail?: boolean }
  | { type: 'retry'; at: number }
  /** A reminder or final notice that had to go through the broker's web form could not be delivered. */
  | { type: 'reminder_undelivered'; at: number }

export type ComplaintReason = 'silence' | 'refused'

export type Effect =
  | { type: 'send'; letter: LetterKind }
  /** `wake` only wakes the agent then; without it this is the request's new deadline. */
  | { type: 'schedule'; at: number; wake?: true }
  | { type: 'cancel_schedule' }
  | { type: 'form'; reason: 'wants_form' | 'bounced' | 'retry' }
  | { type: 'verify' }
  /** A closing reply from a sender not yet approved: recorded, not applied, and shown to the operator. */
  | { type: 'hold'; kind: ReplyKind }
  /** The request joins the complaint packet for its regulator. Sepia prepares the packet; the person files it. */
  | { type: 'complaint'; reason: ComplaintReason }
  | { type: 'task'; kind: 'unclear_reply' | 'form_blocked'; note: string }
