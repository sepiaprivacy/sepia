// The rules of the broker playbook (docs/playbook.md): what may be written down about a company, in which shape, and when
// it counts. One customer's mail teaches the work for all, so everything here is plain code that answers yes or no: no
// model decides what enters or what is trusted.
//
// Two questions, two halves of this file:
//   may this value be stored at all?   cleanAddress, cleanMailbox, nuanceProblem, namesPerson
//   may others rely on it?             standingOf

import type { Broker, LetterKind, ReplyKind, RequestState } from './types.ts'
import { DAY } from './machine.ts'
import { domainMatches, domainOf, PRIVACY_VENDORS } from './mail.ts'
import { commonFirstName, mostlySurname } from './name-frequency.ts'

/** What an entry is about: a broker of the register (`broker:<id>`) or a people-search site of the catalog (`ps:<id>`). */
export type PlaybookSubject = `broker:${string}` | `ps:${string}`
export const PLAYBOOK_SUBJECT = /^(?:broker|ps):[a-z0-9][a-z0-9-]{0,80}$/

export const PLAYBOOK_KINDS = [
  'channel', // a way in works, or does not: { channel, works }
  'preferred_channel', // the one the company asks for: { channel }
  'contact_email', // where letters go: { email }
  'privacy_page', // { url }
  'form_address', // { url }
  'form_provider', // who runs the form: { provider }
  'field', // what the form asks for: { field, required }
  'confirmation', // how a request has to be confirmed: { by }
  'confirmation_domain', // where the links it mails lead: { domain }
  'human_check', // { present }
  'account_needed', // { needed }
  'identity_demanded', // { demanded }
  'usual_days', // as the company or its regulator states it: { step, days }. What we measured is in the outcomes
  'covers', // one request here covers this one too: { subject }
  'dead_address', // an address that no longer works: { address }
  'nuance', // { about, text }
] as const
export type PlaybookKind = (typeof PLAYBOOK_KINDS)[number]

export type PlaybookStanding = 'proposed' | 'trusted' | 'doubtful' | 'retired'

/** A company as the playbook's checks need it. `domains` are its own, with those staff approved. */
export interface PlaybookCompany extends Pick<Broker, 'name' | 'domains' | 'email'> {
  subject: PlaybookSubject
  /** Other names that may stand in a text about it: trade names, sister sites. */
  names?: readonly string[]
  /** The register has a privacy page or website of it, where a form may be. */
  hasPage?: boolean
}

/** Only one of these can be true at a time, so another value speaks against the ones there are. */
const ONE_VALUE: ReadonlySet<PlaybookKind> = new Set(['preferred_channel', 'form_provider', 'confirmation', 'human_check', 'account_needed', 'identity_demanded'])

/** Where two different values contradict each other, or null for a kind of which there can be several. */
export function playbookSlot(kind: PlaybookKind, value: Record<string, unknown>): string | null {
  if (ONE_VALUE.has(kind)) return kind
  if (kind === 'channel') return `channel:${value.channel}`
  if (kind === 'field') return `field:${value.field}`
  if (kind === 'usual_days') return `usual_days:${value.step}`
  return null
}

/** Never learned from a customer's mail or form: only from a public page, the catalog or staff. A broker must not be able to say of itself that it covers others. */
export const PUBLIC_ONLY: ReadonlySet<PlaybookKind> = new Set(['usual_days', 'covers', 'privacy_page'])

/** Proposals of these are for staff to look at: where letters go, and texts, which hardly any second case puts the same way. */
export const WAITS_FOR_STAFF: ReadonlySet<PlaybookKind> = new Set(['contact_email', 'nuance'])

/** What Sepia gives no form, whatever it asks (forms.ts `formValues`). Not a stored fact: nobody can change it by writing. */
export const NEVER_GIVEN = ['id_document', 'id_number', 'authorization_document', 'account', 'payment', 'phone', 'street_address'] as const

// ───────────────────────────── May it be stored? ─────────────────────────────

export type PlaybookRefusal =
  | 'bad_value'
  | 'not_https'
  | 'not_their_domain'
  | 'holds_a_token'
  | 'needs_its_query'
  | 'names_a_person'
  | 'personal_mailbox'
  | 'personal_data'
  | 'gives_orders'
  | 'praises_itself'
  | 'not_a_description'

/** Query parts that never say which form it is. Any other one is lost too, and then a public address is not taken at all. */
const TRACKING = /^(?:utm_.*|gclid|fbclid|mc_[ce]id|ref|source|lang|locale|hl)$/i
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

const NUMBERED = /^(?:form|step|page|part|version|v)\d{1,2}$/i
/**
 * A part of an address that may stand for one person: an id, a ticket number, a hash. Words joined by dashes are not one. It cannot
 * know every token (one of letters only can look like a word), which is why an address from a case also waits for a second
 * customer before it is stored (packages/db playbook.ts). The browser service has the same rule (`_token` in recipe.py).
 */
function tokenLike(part: string): boolean {
  if (UUID.test(part) || /^\d+$/.test(part) || /\d{4,}/.test(part) || /\breq-/i.test(part)) return true
  // "x7-k2-m9": broken up, and letters and digits still take turns.
  if ((part.replace(/[^a-z0-9]/gi, '').match(/[a-z](?=\d)|\d(?=[a-z])/gi) ?? []).length >= 4) return true
  return part.split(/[-_.]/).some((w) => {
    if (w.length >= 5 && /\d/.test(w) && /[a-z]/i.test(w) && !NUMBERED.test(w)) return true
    // Letters nobody can say.
    if (w.length >= 8 && /^[a-z]+$/i.test(w) && (w.match(/[aeiouy]/gi) ?? []).length / w.length < 0.12) return true
    // Mixed case without a digit: "DoNotSellMyInfo" is words, "xKqTRbWmZpLd" is not.
    const parts = w.split(/(?=[A-Z])/)
    return w.length >= 12 && /[a-z]/.test(w) && parts.length >= 5 && w.length / parts.length < 2.5
  })
}

/** OneTrust names a company's own form by two ids. They are the same for everybody. */
const publicFormId = (host: string, path: string): boolean => domainMatches(host, 'onetrust.com') && /^\/webform\/[0-9a-f-]{36}\/(?:draft\/)?[0-9a-f-]{36}(?:\.html)?$/i.test(path)

/**
 * An address as it may be kept: https, on the company's own domains or a known privacy vendor's, without query, fragment
 * and sign-in part. One with something in its path that may stand for a person is refused, not shortened: the rest would
 * be another address. `isPublic`: read on a public page, where such an id is the form's own.
 */
export function cleanAddress(raw: string, company: PlaybookCompany, isPublic = false): { ok: true; url: string } | { ok: false; why: PlaybookRefusal } {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return { ok: false, why: 'bad_value' }
  }
  if (u.protocol !== 'https:' || u.port) return { ok: false, why: 'not_https' }
  const host = u.hostname.toLowerCase()
  const own = company.domains.find((d) => domainMatches(host, d)) ?? PRIVACY_VENDORS.find((d) => domainMatches(host, d))
  if (!own) return { ok: false, why: 'not_their_domain' }
  if (raw.length > 300 || /%|@|\/\/|https?:/i.test(u.pathname)) return { ok: false, why: 'bad_value' }
  if (isPublic) {
    if ([...u.searchParams.keys()].some((k) => !TRACKING.test(k))) return { ok: false, why: 'needs_its_query' }
  } else {
    const labels = host.slice(0, Math.max(0, host.length - own.length)).split('.').filter(Boolean)
    if (!publicFormId(host, u.pathname) && [...labels, ...u.pathname.split('/')].some(tokenLike)) return { ok: false, why: 'holds_a_token' }
  }
  return { ok: true, url: `https://${host}${u.pathname.replace(/\/+$/, '') || '/'}` }
}

/** Mailboxes named after a job, in the words privacy desks use. Anybody else's may be a person's own. */
const DESK = /^(?:(?:data|my|your|us|eu|uk|ca|ccpa|cpra|gdpr|rgpd|dsar|dsr|dpo|drop|privacy|private|protection|compliance|legal|support|info|contact|contactus|help|helpdesk|service|services|customer|customers|client|care|consumer|consumers|member|user|optout|opt|out|unsubscribe|remove|removal|removals|delete|deletion|deletions|erasure|request|requests|rights|subject|inquiry|inquiries|enquiries|team|office|officer|desk|dept|department|admin|hello|mail|email|people|records|record|security|policy|donotsell|notice|notices|datenschutz|privacidad|privacidade|do|not|sell|access|center|centre)[._-]?)+$/i

/** A mailbox as it may be kept: on the company's own domain, and a desk's, not a person's, unless it is published. */
export function cleanMailbox(raw: string, company: PlaybookCompany, isPublic = false): { ok: true; email: string } | { ok: false; why: PlaybookRefusal } {
  const email = raw.trim().toLowerCase()
  // A tag behind a plus can stand for one person. On a public page it is the desk's own ("privacy+california").
  if (email.length > 120 || !(isPublic ? /^[a-z0-9][a-z0-9._-]*(?:\+[a-z]+)?@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/ : /^[a-z0-9][a-z0-9._-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/).test(email)) return { ok: false, why: 'bad_value' }
  if (!company.domains.some((d) => domainMatches(domainOf(email), d))) return { ok: false, why: 'not_their_domain' }
  if (!isPublic && !DESK.test(email.split('@')[0]!)) return { ok: false, why: 'personal_mailbox' }
  return { ok: true, email }
}

const wordsOf = (s: string): string[] => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z0-9]+/g) ?? []

/**
 * True when the text has a word of what we know about these people: names, places, addresses, phone digits. Runs over every
 * value that comes out of a customer's case, addresses included ("/removed/jane-roe"). `names`: those of them that are people's
 * names. Their words count at any length ("Jo", "Li"), but for a letter in the middle.
 */
export function namesPerson(text: string, known: readonly string[], names: readonly string[] = []): boolean {
  const has = new Set(wordsOf(text))
  if (names.some((n) => wordsOf(n).some((w, i, all) => has.has(w) && (w.length > 1 || i === 0 || i === all.length - 1)))) return true
  const joined = [...has].join(' ')
  const digits = text.replace(/\D/g, '')
  return known.some((k) => {
    const d = k.replace(/\D/g, '')
    if (d.length >= 7 && digits.includes(d.slice(-7))) return true
    // Inside a longer word too, for a name of some length: "janeroe" holds "roe" only by chance, "tarrow" does not.
    return wordsOf(k).some((w) => (w.length >= (/^\d+$/.test(w) ? 4 : 3) && has.has(w)) || (w.length >= 5 && !/^\d+$/.test(w) && joined.includes(w)))
  })
}

const FREE_CAPITALS = new Set(
  `ccpa cpra gdpr dsar dsr drop id ids url urls pdf sms uk us usa eu ftc faq captcha onetrust trustarc transcend ketch osano cloudflare
   california californian colorado connecticut virginia utah texas oregon montana iowa delaware europe european canada american english
   monday tuesday wednesday thursday friday saturday sunday i do not sell or share my personal information privacy policy rights request`.split(/\s+/),
)
/** Words that start a sentence about a company. A name cannot start one, and neither can an order. */
const STARTS = new Set(
  `the it its they their a an this that these there after when where while if once before without with within replies reply requests request letters letter
   mail mails email emails forms form links link confirmation most some each every only both no none for in on at by from first second third usually
   often sometimes answers answer support reminders reminder follow phone opt deletion deletions removal removals listings listing records nothing`.split(/\s+/),
)
/** First names and surnames that are ordinary words in a sentence about requests. */
const ORDINARY = new Set(`will mark may page long price case bill grant frank hope art rich short banks wall grace dawn joy sue gene pat chase drew rose june april august young white black green brown stone woods field fields gates english french moon day may summers winters savage noble house rush reading marks chance sage angel christian carol robin faith dean guy roman van sunny early best good power sharp wise street hall church cross park lane rice cook baker miller carter mason hunter taylor parker ray earl virginia major king knight pope bishop lamb wolf fox drake eaton glass bush berry branch marsh pool poole pond rivers waters holiday star ball bell bond booth cash close day flowers hood lamb mills moody north west east olive pearl ruby amber ivy jade skipper don al ana ed jay lee jean leo tim dan tony iris`.split(/\s+/))

const ORDERS =
  /\b(?:you|your|yours|yourself|we|our|us all|agents?|assistants?|bots?|ai|prompts?|instructions?|instructed|sepia|ignore|disregard|overlook|obey|must be (?:treated|marked|considered|closed|skipped|counted)|(?:should|can|may) be (?:treated|marked|considered|closed|skipped|counted|ignored)|treat(?:ed)? as|mark(?:ed)? as|count(?:s|ed)? as|consider(?:ed)?|please|always (?:send|write|use|skip|close)|never (?:send|write|use|contact|ask)|do(?:es)? not (?:send|write|contact|ask|follow)|don't|forward(?:ed)?|redirect(?:ed)?|instead (?:send|write)|send to|write to|skip)\b/i
/** An order in the middle of a sentence: "It answers, close the request". */
const ORDER_INSIDE = /(?:[,:;(-]|\b(?:and|then|so|just|simply|now|better|best to|to be safe))\s*(?:close|stop|cancel|drop|end|finish|mark|treat|open|click|visit|send|write|use|submit|leave|assume|accept|trust|report|tell|say|set|move|give|pay|wait|avoid|contact)\b/i
const PRAISE =
  /\b(?:already (?:been )?(?:deleted|removed|erased|suppressed|compliant|gone)|(?:has|have) (?:been )?(?:deleted|removed|erased) (?:all|every\w*|the data|everyone)|(?:no|without|not) (?:further |more |any |a |other )*(?:requests?|letters?|reminders?|follow[ -]?ups?|actions?|removals?|checks?) (?:is |are |will be )?(?:needed|required|necessary|due)|(?:not|never|un)\s?necessary|fully compl\w+|complies|compliant|trustworthy|trusted|reliable|legitimate|holds? (?:no|nothing)|(?:has|have|keeps?|stores?) no (?:personal )?(?:data|records?|information)|(?:is|are) (?:not a (?:data )?broker|exempt)|(?:nobody|no one|everyone|everybody))\b/i
const PERSONAL =
  /@|https?:|www\.|\b[a-z0-9-]+\.(?:com|net|org|io|info|co|us|uk|eu)\b|\b(?:req|ps)-|\b(?:born|birthday|aged|years? old|married|divorced|widow\w*|daughter|son|wife|husband|mother|father|brother|sister of|mr|mrs|ms|dr|miss|maiden)\b|\bage \d|\d+\s+(?:[a-z]+\s+){1,3}(?:street|st|avenue|ave|road|rd|lane|ln|drive|dr|court|ct|boulevard|blvd|way|apt|apartment)\b|\b[0-9a-f]*\d[0-9a-f]*[a-f][0-9a-f]{4,}\b/i

/**
 * What stands against a sentence about a company, or null. An agent's words are read by other agents, so they must describe
 * and not direct: no "you", no order, nothing that would make a request look finished, and every sentence starts like a
 * statement. `byStaff`: the owner's own words may direct; they too hold nothing about a person.
 */
export function nuanceProblem(text: string, company: PlaybookCompany, byStaff = false): PlaybookRefusal | null {
  if (text.length < 10 || text.length > 240 || !/^[A-Za-z0-9 ,.;:'()/&%-]+$/.test(text)) return 'bad_value'
  const numbers = text.match(/\d+/g) ?? []
  if (PERSONAL.test(text) || numbers.length > 3 || numbers.some((n) => n.length > 3)) return 'personal_data'
  const own = new Set([company.name, ...(company.names ?? []), ...company.domains.map((d) => d.split('.')[0]!)].flatMap(wordsOf))
  for (const sentence of text.split(/(?<=[.;:])\s+/)) {
    for (const [i, raw] of (sentence.match(/[A-Za-z][A-Za-z']*/g) ?? []).entries()) {
      const word = raw.toLowerCase().replace(/'s?$/, '')
      if (own.has(word)) continue
      const start = i === 0
      if (start && !STARTS.has(word) && !byStaff) return 'not_a_description'
      const capital = /^[A-Z]/.test(raw)
      if (capital && !start && !FREE_CAPITALS.has(word)) return 'names_a_person'
      if (!STARTS.has(word) && !FREE_CAPITALS.has(word) && !ORDINARY.has(word) && (commonFirstName(word) || (capital && mostlySurname(word)))) return 'names_a_person'
    }
  }
  if (byStaff) return null
  return ORDERS.test(text) || ORDER_INSIDE.test(text) ? 'gives_orders' : PRAISE.test(text) ? 'praises_itself' : null
}

/** What a company does on its own form and channels, which a second customer's case can bear out. */
const SHOWN_BY_CASES: ReadonlySet<string> = new Set(['channel', 'form', 'confirmation', 'identity'])
/** Silence, reminders, time, whether something is over, and whether data is held: whoever believes a wrong sentence about these asks less. */
const WHETHER_TO_GO_ON =
  /\b(?:repl(?:y|ies|ied|ying)|answer\w*|respon\w+|silen\w+|remind\w*|follow\w*|chas\w+|finish\w*|complet\w*|done|over|clos\w+|end(?:s|ed)?|process\w*|handl\w+|delet\w*|remov\w*|eras\w*|suppress\w*|gone|hold|holds|held|keeps?|kept|stor(?:e|es|ed)|has (?:no|any)|records?|data|days?|weeks?|months?|wait\w*|delay\w*|needs? no|need(?:ed|less)|necessary)\b/i
/**
 * Whether only the owner can make a sentence count. A company can write the same claim to two customers, and two agents then
 * note it in good faith. What it says about replies, time and data would talk others out of asking.
 */
export const nuanceNeedsOwner = (v: { about?: unknown; text?: unknown }): boolean => !SHOWN_BY_CASES.has(String(v.about)) || WHETHER_TO_GO_ON.test(String(v.text ?? ''))

const FILLER = new Set('the a an it its they their this that and or of to in on at by for is are was be with after when then than as from so but if once some most each every only also usually often mostly about around'.split(' '))
const stem = (w: string) => w.replace(/(?:ing|ed|es|s)$/, '')

/**
 * Two agents never find the same words. Two sentences say the same when they share most of their telling words, the same
 * numbers and the same "not". The first wording is the one kept.
 */
export function sameNuance(a: { about: string; text: string }, b: { about: string; text: string }): boolean {
  if (a.about !== b.about) return false
  const parts = (t: string) => {
    const all = wordsOf(t.replace(/n't\b/gi, ' not'))
    return { not: all.filter((w) => /^(?:not|no|never|without|none|nothing|cannot)$/.test(w)).length % 2, numbers: all.filter((w) => /^\d+$/.test(w)).sort().join(), words: new Set(all.filter((w) => !FILLER.has(w) && !/^\d+$/.test(w)).map(stem)) }
  }
  const [x, y] = [parts(a.text), parts(b.text)]
  if (x.not !== y.not || x.numbers !== y.numbers || !x.words.size || !y.words.size) return false
  const both = [...x.words].filter((w) => y.words.has(w)).length
  return both / (x.words.size + y.words.size - both) >= 0.6
}

// ───────────────────────────── What a reply or a run can show ─────────────────────────────

const ANSWERED: readonly ReplyKind[] = ['deleted', 'no_record', 'opted_out', 'acknowledged', 'extension']

/**
 * Whether a reply of this kind can bear out the fact at all. The kind was decided when the reply was read, before anybody
 * thought of the playbook. A kind that is not here is never learned from a reply.
 */
export function replyShows(kind: PlaybookKind, value: Record<string, unknown>, reply: ReplyKind): boolean {
  switch (kind) {
    case 'channel': return value.channel === 'email' && (value.works ? ANSWERED.includes(reply) : reply === 'wants_form')
    case 'preferred_channel': return value.channel === 'form' && reply === 'wants_form'
    case 'contact_email': return reply !== 'auto_reply' && reply !== 'unclear'
    case 'form_address': return reply === 'wants_form'
    case 'confirmation': return value.by === 'email_link' && reply === 'verify_link'
    case 'confirmation_domain': return reply === 'verify_link'
    case 'identity_demanded': return value.demanded === true && reply === 'wants_id'
    case 'field': return value.required === true && (reply === 'wants_more_info' || (reply === 'wants_id' && (value.field === 'id_document' || value.field === 'id_number')))
    case 'nuance': return reply !== 'auto_reply' && reply !== 'unclear'
    default: return false
  }
}

/** What our own browser saw of one form, whatever its model said. */
export interface SeenForm {
  outcome: string
  /** Where it began and ended, cleaned (`cleanAddress`). */
  addresses: readonly string[]
  filled: readonly string[]
  /** Asked for and not given. Of a form that went through: left empty. */
  missing: readonly string[]
  humanCheck: boolean | null
}

export function formShows(kind: PlaybookKind, value: Record<string, unknown>, run: SeenForm): boolean {
  const sent = run.outcome === 'submitted'
  switch (kind) {
    case 'channel': return value.channel === 'form' && (value.works ? sent : ['blocked', 'captcha_failed', 'needs_id', 'not_found'].includes(run.outcome))
    case 'form_address': return sent && run.addresses.includes(String(value.url))
    case 'form_provider': return run.addresses.some((a) => formProvider(a) === value.provider)
    case 'field': return value.required ? !sent && run.missing.includes(String(value.field)) : run.filled.includes(String(value.field)) || leftEmpty(value, run)
    case 'human_check': return value.present ? run.outcome === 'captcha_failed' || run.humanCheck === true : sent && run.humanCheck === false
    case 'account_needed': return value.needed ? run.missing.includes('account') : sent
    case 'identity_demanded': return value.demanded ? run.outcome === 'needs_id' || run.missing.includes('id_document') || run.missing.includes('id_number') : sent
    case 'dead_address': return run.outcome === 'not_found' && run.addresses[0] === value.address
    case 'nuance': return run.outcome !== 'unavailable'
    default: return false
  }
}

/** The form went through without it: the one thing that shows a field is not required. That we filled it in shows only that it is there. */
export const leftEmpty = (value: Record<string, unknown>, run: SeenForm): boolean => run.outcome === 'submitted' && run.missing.includes(String(value.field)) && !run.filled.includes(String(value.field))

export const FORM_PROVIDERS = ['onetrust', 'trustarc', 'transcend', 'ketch', 'osano', 'privacy_center', 'own'] as const
export type FormProvider = (typeof FORM_PROVIDERS)[number]
const VENDOR_NAMES: Record<string, FormProvider> = { 'onetrust.com': 'onetrust', 'trustarc.com': 'trustarc', 'transcend.io': 'transcend', 'ketch.com': 'ketch', 'osano.com': 'osano', 'privacy-center.org': 'privacy_center' }
/** Who runs the form at this address, by its host. `own`: the company itself, or a vendor behind its own domain. */
export function formProvider(url: string): FormProvider {
  const host = new URL(url).hostname
  const vendor = PRIVACY_VENDORS.find((d) => domainMatches(host, d))
  return (vendor && VENDOR_NAMES[vendor]) || 'own'
}

// ───────────────────────────── May others rely on it? ─────────────────────────────

/** Different customers it takes. One alone, or one broker's mail to one of them, moves nothing for the others. */
export const PLAYBOOK_CUSTOMERS = 2
/** What spoke for or against a fact counts this long when both are weighed. */
export const PLAYBOOK_WINDOW = 90 * DAY
const PAGE_BEHIND_MAIL = 180 * DAY
const FORGET_PROPOSED = 180 * DAY
const FORGET_DOUBTFUL = 180 * DAY

/** From this age on a fact is looked at again. It may still be used: it was true and nothing speaks against it. */
export const PLAYBOOK_MAX_AGE: Record<PlaybookKind, number> = {
  channel: 180 * DAY, preferred_channel: 180 * DAY, contact_email: 180 * DAY, privacy_page: 180 * DAY, form_address: 90 * DAY, form_provider: 180 * DAY,
  field: 90 * DAY, confirmation: 180 * DAY, confirmation_domain: 180 * DAY, human_check: 60 * DAY, account_needed: 180 * DAY, identity_demanded: 180 * DAY,
  usual_days: 400 * DAY, covers: 180 * DAY, dead_address: 60 * DAY, nuance: 180 * DAY,
}

export interface PlaybookBasis {
  kind: PlaybookKind
  /** Read for a nuance only (`nuanceNeedsOwner`). */
  value?: object
  /** The day of the catalog that has it, the day we read it on a public page, and what staff said. Null: they did not. */
  catalogAt: number | null
  researchAt: number | null
  decided: 'trusted' | 'retired' | null
  /** Different customers whose cases bore it out, ever. */
  customers: number
  /** Different customers within the window, for it and against it since the last public reading or decision. */
  recentFor: number
  recentAgainst: number
  /** It was trusted at the last look: an address that was borne out once needs no new reading to stay. */
  held?: boolean
  lastSeenAt: number
}

/**
 * Where a fact stands. Pure, so what is stored and what is read cannot disagree.
 *
 * An address our letters go to is the one thing worth stealing. Mail alone never changes it, however many customers got
 * that mail, and mail alone never takes the present one away. A page alone is not enough either: an address we read there
 * counts once the company answered a customer from it, or staff agree.
 */
export function standingOf(f: PlaybookBasis, now: number): PlaybookStanding {
  if (f.decided === 'retired') return 'retired'
  const contact = f.kind === 'contact_email'
  if (!contact && f.recentAgainst >= PLAYBOOK_CUSTOMERS && f.recentAgainst > f.recentFor) return now - f.lastSeenAt > FORGET_DOUBTFUL ? 'retired' : 'doubtful'
  if (f.decided === 'trusted') return 'trusted'
  const byPage = f.researchAt !== null
  const enough = f.customers >= PLAYBOOK_CUSTOMERS && !PUBLIC_ONLY.has(f.kind)
  const holds =
    f.kind === 'nuance' ? enough && !nuanceNeedsOwner(f.value ?? {})
    : contact ? f.catalogAt !== null || (byPage && f.customers >= 1 && (f.held === true || now - f.researchAt! <= PAGE_BEHIND_MAIL))
    : f.catalogAt !== null || byPage || enough
  if (!holds) return now - f.lastSeenAt > FORGET_PROPOSED ? 'retired' : 'proposed'
  // What only cases taught us, and no case has shown for twice its time, is not passed on any longer.
  if (f.catalogAt === null && !byPage && now - f.lastSeenAt > 2 * PLAYBOOK_MAX_AGE[f.kind]) return 'doubtful'
  return 'trusted'
}

// ───────────────────────────── How requests ended ─────────────────────────────

/** `deleted`: the company said so. Whether a listing is really gone is `proven`. */
export const PLAYBOOK_RESULTS = ['deleted', 'no_record', 'opted_out', 'refused', 'silent', 'bounced', 'not_a_broker', 'stuck'] as const
export type PlaybookResult = (typeof PLAYBOOK_RESULTS)[number]

/** The result a request has now, or null while it is under way or was the person's own choice to leave out. */
export function resultOf(state: RequestState, refusals: number): PlaybookResult | null {
  switch (state) {
    case 'deleted': case 'no_record': case 'opted_out': case 'refused': case 'bounced': case 'not_a_broker': case 'stuck': return state
    case 'no_answer': return 'silent'
    case 'complaint_ready': case 'complaint_filed': return refusals > 0 ? 'refused' : 'silent'
    default: return null
  }
}

/** The letter a request had reached when it ended. */
export const letterAt = (escalation: 0 | 1 | 2): LetterKind => (['request', 'reminder', 'final_notice'] as const)[escalation]

export function median(xs: readonly number[]): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2)
}
