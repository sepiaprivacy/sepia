// The broker playbook's shapes (docs/playbook.md): the value of each kind of fact, what an agent may hand in, the file of
// researched facts, and an entry as agents and staff read it. The rules behind them are in core/playbook.ts, and the one
// place that writes is packages/db/src/playbook.ts.

import { z } from 'zod'
import { FORM_PROVIDERS, PLAYBOOK_KINDS, PLAYBOOK_SUBJECT, type ApproachPlan, type NEVER_GIVEN, type PlaybookKind, type PlaybookRefusal, type PlaybookResult, type PlaybookStanding, type PlaybookSubject } from '@sepia/core'

const Subject = z.string().regex(PLAYBOOK_SUBJECT) as unknown as z.ZodType<PlaybookSubject>
const Way = z.enum(['email', 'form'])
const address = z.string().max(300)

/** What a form can ask for. The personal details a form was missing (`FormMissing`), and what we do fill in. */
export const PLAYBOOK_FIELDS = [
  'full_name', 'first_name', 'last_name', 'email', 'other_emails', 'city', 'state', 'country', 'postal_code', 'street_address', 'phone', 'birth_year', 'birth_date',
  'listing_url', 'request_type', 'request_text', 'reference', 'submitter_role', 'id_document', 'id_number', 'authorization_document', 'account', 'payment', 'other',
] as const
export type PlaybookField = (typeof PLAYBOOK_FIELDS)[number]

export const NUANCE_ABOUT = ['channel', 'form', 'confirmation', 'identity', 'reply', 'timing', 'other'] as const

/** One fixed shape per kind. Strict: a value with one more field in it is refused. */
export const PLAYBOOK_VALUES = {
  channel: z.strictObject({ channel: Way, works: z.boolean() }),
  preferred_channel: z.strictObject({ channel: Way }),
  contact_email: z.strictObject({ email: address }),
  privacy_page: z.strictObject({ url: address }),
  form_address: z.strictObject({ url: address }),
  form_provider: z.strictObject({ provider: z.enum(FORM_PROVIDERS) }),
  field: z.strictObject({ field: z.enum(PLAYBOOK_FIELDS), required: z.boolean() }),
  confirmation: z.strictObject({ by: z.enum(['email_link', 'phone', 'none']) }),
  confirmation_domain: z.strictObject({ domain: z.string().max(100).regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/) }),
  human_check: z.strictObject({ present: z.boolean() }),
  account_needed: z.strictObject({ needed: z.boolean() }),
  identity_demanded: z.strictObject({ demanded: z.boolean() }),
  usual_days: z.strictObject({ step: z.enum(['acknowledge', 'delete']), days: z.number().int().min(0).max(400) }),
  covers: z.strictObject({ subject: Subject }),
  /** A mailbox or a web address. */
  dead_address: z.strictObject({ address }),
  nuance: z.strictObject({ about: z.enum(NUANCE_ABOUT), text: z.string().max(240) }),
} as const satisfies Record<PlaybookKind, z.ZodType>

export type PlaybookValue<K extends PlaybookKind = PlaybookKind> = z.infer<(typeof PLAYBOOK_VALUES)[K]>

export const PlaybookFactInput = z.object({ kind: z.enum(PLAYBOOK_KINDS), value: z.record(z.string(), z.unknown()) })
export type PlaybookFactInput = z.infer<typeof PlaybookFactInput>

/**
 * What stands behind a note from a customer's case: a stored record, by its id. The gate reads that record itself, so nobody
 * can say more than it shows. `reply`: a message. `form`: a run of a broker's web form or of a site's opt-out. `bounce`: the
 * reference of a request whose letter could not be delivered.
 */
export const PlaybookEvidence = z.strictObject({ from: z.enum(['reply', 'form', 'bounce']), id: z.string().min(3).max(80) })
export type PlaybookEvidence = z.infer<typeof PlaybookEvidence>

/** What an agent, or code that follows a case, hands in. It cannot say that it read a public page or speaks for staff. */
export const PlaybookNote = z.strictObject({ subject: Subject, kind: z.enum(PLAYBOOK_KINDS), value: z.record(z.string(), z.unknown()), evidence: PlaybookEvidence })
export type PlaybookNote = z.infer<typeof PlaybookNote>

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), 'must be a day')

/** One researched fact: read by us on a public page. `page` is where, `readOn` the day. docs/playbook.md "Researched facts". */
export const ResearchedFact = z.strictObject({
  subject: Subject,
  kind: z.enum(PLAYBOOK_KINDS),
  value: z.record(z.string(), z.unknown()),
  page: z.string().url().max(300).refine((u) => u.startsWith('https://'), 'must be https'),
  readOn: day,
})
export type ResearchedFact = z.infer<typeof ResearchedFact>

/** Learned in cases of customers of another install, which chose to hand it out. It starts as a proposal here. */
export const LearnedFact = z.strictObject({ subject: Subject, kind: z.enum(PLAYBOOK_KINDS), value: z.record(z.string(), z.unknown()), seenOn: day })
export type LearnedFact = z.infer<typeof LearnedFact>

export const PlaybookFile = z.strictObject({ format: z.literal(1), facts: z.array(ResearchedFact).max(50_000), learned: z.array(LearnedFact).max(50_000).optional() })
export type PlaybookFile = z.infer<typeof PlaybookFile>

/** `learning_off`: PLAYBOOK or PLAYBOOK_LEARN. `no_proof`: the record named does not exist, is not this customer's or not about this company. `not_shown`: it does not show this. */
export type PlaybookWhy = PlaybookRefusal | 'learning_off' | 'unknown_company' | 'no_proof' | 'unproven_sender' | 'not_shown' | 'public_only' | 'wrong_page' | 'not_yet' | 'too_many' | 'bad_day'

/** `factId` null: an address nobody else knows yet. Only a hash of it is kept until a second customer's case brings the same one. */
export type PlaybookNoted = { ok: true; factId: string | null; standing: PlaybookStanding } | { ok: false; why: PlaybookWhy; say: string }

export type PlaybookSource = 'catalog' | 'research' | 'reply' | 'form' | 'bounce' | 'staff'

export interface PlaybookFact<K extends PlaybookKind = PlaybookKind> {
  id: string
  subject: PlaybookSubject
  kind: K
  value: PlaybookValue<K>
  standing: PlaybookStanding
  sources: PlaybookSource[]
  /** The public page it was read on last, and the day. */
  page: string | null
  readAt: number | null
  confirmed: number
  contradicted: number
  /** How many different customers' cases bore it out. A count only: nothing leads back to them. */
  customers: number
  firstSeenAt: number
  lastSeenAt: number
  /** Older than its kind should be: look again before relying on it for something that matters. */
  stale: boolean
}

export interface PlaybookTally {
  total: number
  results: Partial<Record<PlaybookResult, number>>
  /** Of the deleted: seen to be gone by our own look. */
  proven: number
  /** Medians, null under two requests. */
  daysToAnswer: number | null
  daysToEnd: number | null
}

export interface PlaybookOutcomes extends PlaybookTally {
  byChannel: Partial<Record<'email' | 'form', PlaybookTally>>
  /** The letter a request had reached when it ended. */
  byLetter: Record<string, PlaybookTally>
  /** Only laws at least two requests were made under. */
  byLaw: Record<string, PlaybookTally>
}

export interface PlaybookEntry {
  subject: PlaybookSubject
  name: string
  /** Trusted facts only, when agents read. Staff see every standing. Best first within a kind. */
  facts: PlaybookFact[]
  outcomes: PlaybookOutcomes
  /** Fields it asks for that Sepia gives nobody. From our own rules, not from what is stored. */
  weRefuse: (typeof NEVER_GIVEN)[number][]
  /** How we go about it now, where that is not the usual way. Chosen by code from what worked, or on trial. */
  approaches?: { status: 'trial' | 'in_use'; plan: ApproachPlan }[]
}

/** One company among all, for staff. */
export interface PlaybookGlance {
  subject: PlaybookSubject
  name: string
  /** A mailbox, a form or a privacy page is known that still works. */
  reach: boolean
  /** `by`: the way most of them went. null: none has ended yet. */
  outcomes: (PlaybookTally & { by: 'email' | 'form' }) | null
  /** It turns letters away, or asks for its form. */
  wantsForm: boolean
  /** The worst that is weak about it. `no_way`: its mailbox is dead and nothing else is known. `doubt`: cases contradict a fact. `poor`: most requests to it end badly. */
  weak: 'no_way' | 'doubt' | 'poor' | null
}

export interface PlaybookChange {
  id: number
  at: number
  subject: PlaybookSubject
  /** Of the fact, or of the learned way through a form (`recipe`). */
  factId: string
  kind: PlaybookKind | 'recipe'
  /** Null once the fact was erased, and for a recipe. */
  value: PlaybookValue | null
  /** `standing`: the counts or its age moved it. The rest are what somebody or a file did. */
  what: 'added' | 'standing' | 'approved' | 'declined' | 'corrected' | 'left_catalog' | 'erased'
  before: PlaybookStanding | null
  after: PlaybookStanding | null
  source: PlaybookSource | null
  /** Staff only: who, and what they wrote. */
  who: string | null
  reason: string | null
}

export type PlaybookImport = { added: number; confirmed: number; refused: { index: number; subject: string; kind: string; why: PlaybookWhy; say: string }[] }
