// One person's case, loaded for one step of work: the facts, the listings, what was searched, and from them the open
// directions (core `frontier`) and the picture the lead gets (ids and gaps, `toView`). And how a listing is judged with
// everything known now. Reading and pure code; what changes the case is case-work.ts.

import { appliesTo, brokers } from '@sepia/broker-data'
import { coveredWith, getSite as catalogSite, peopleSearchSites, registryBrokerFor, siteForHost, siteNeeds, type PeopleSearchSite } from '@sepia/broker-data/people-search'
import { firstForm, formDoor, formHandedOver, isPeopleSearchRef, listingIdOfRef, OPT_OUT_ROUNDS, searchVariants, type CaseView, type SearchVariant } from '@sepia/agent'
import { LOOK_ANSWERS, WANTS_FIRST, WEB_ENGINE_NAMES, wantsFirst, type RoundState, type SearchHintsInput, type WantsFirst, type WebEngine } from '@sepia/contracts'
import {
  composeWebQuery, directionKey, ENGINE_PAUSE_MS, ENGINE_REST_MS, engineTurns, FRONTIER_LIMITS, factProves, frontier, isCommonName, isRelativeName, isShut, listingGaps, matchListing, nameCommonness, nameParts, plainWebQueries, recheckDueAt, RECHECK_DAYS, relatedName, sameRecord, webAddsNothing, webDirection, webQueryKey, WEB_QUERY_LIMITS,
  type Direction, type DirectionKind, type FactStanding, type Frontier, type FrontierCase, type FrontierListing, type FrontierSearch, type Judgement, type MatchCandidate, type MatchProfile, type QueryFact, type SearchEnd, type WebQuery,
} from '@sepia/core'
import { normalizeFact, normalizeListingUrl, type FactRecord, type FactValue, type IntentDetailRecord, type ListingRecord, type SubmissionRecord, type VerdictInput } from '@sepia/db'
import { removalStanding, type RemovalStanding } from './case-removal.ts'
import { pagesShowManyNamesakes, searchesForGone } from './people-search-proof.ts'
import { CONFIRMATION_DEADLINE_MS, extraSearches, namesakeOf, notMineCheck, OTHER_PERSON_REASON, SENT } from './people-search.ts'
import { webStanding, type WebStanding } from './investigator.ts'
import { takesLetters } from './playbook.ts'
import { getSite } from './sites.ts'
import type { Deps } from './wiring.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/**
 * A site that turned everybody away lately is not asked for the next person. After this long since the last refusal one search goes
 * there again: sites change, and only a try shows it.
 */
const SHUT_MS = 7 * DAY
/** What was tried for a removal, or put to the person, counts this long. */
const HISTORY_MS = 90 * DAY
/** `ListingRecord.engine` of a listing whose address the person handed in: nobody has read its page yet. */
export const FROM_PERSON = 'you'

/** Steps toward a removal, and those handed to the person. They go on between rounds, for as long as a listing is up. */
export const REMOVAL_KINDS: ReadonlySet<DirectionKind> = new Set(['confirm_link', 'opt_out', 'recheck', 'send_letter', 'hand_over_removal', 'hand_over_look', 'hand_over_search'])
/** What the person asked for with their yes: done at once, unless the lead gives a reason to wait. */
export const MUST_DO: ReadonlySet<DirectionKind> = new Set(['confirm_link', 'opt_out'])
/** Ready searches given to one person: open at once, and in all in `HISTORY_MS`, by code alone and with the lead. */
export const SEARCHES_HANDED = { open: 2, byCode: 4, all: 10 } as const

/** A person seen on a page that did not fit when it was read. Kept, encrypted, until the round ends: a fact found later may show that it is them. */
export interface SetAside {
  siteId: string
  listingUrl: string
  name: string
  age: number | null
  locations: string[]
  relatives: string[]
  phones: string[]
  engine?: string
}
/** What a finished job leaves for the lead and for the end of the round (`case_intents.detail`). */
export interface JobDetail {
  /** Of a site's search: listings kept, so whether it brought anything to decide. */
  kept?: number
  /** For the lead: counts, site ids and codes. Listing and fact ids stand in brackets, {like:this}, and are shortened for it. */
  said?: string
  others?: SetAside[]
  /** Of a site's search that got an answer: how the site closed on the page after it. */
  shut?: ShutBy
}

/** A search the lead planned. Code starts it when its turn comes and it is still allowed (case-work.ts `workPlan`). */
export interface PlanStep {
  siteId: string
  nameId: string
  cityId: string | null
  /** The lead's reason, as `keepWhy` keeps it. */
  why: string
}
export const planKey = (s: PlanStep): string => directionKey.search(s.siteId, s.nameId, s.cityId)

export interface CaseFile {
  userId: string
  scanId: string
  round: RoundState
  /** A round of searching is under way. Without one, only removal is worked on. */
  searching: boolean
  /** Where the lead's cost is written: the round's scan, or this month's work between rounds. */
  ref: string
  now: number
  legalName: string
  city: string | null
  region: string | null
  hints: SearchHintsInput
  facts: FactRecord[]
  listings: ListingRecord[]
  /** What is still to come of the lead's plan for this round, in its order, and the goal it is kept on. */
  plan: readonly PlanStep[]
  goalId: string | null
  /** Jobs of this round, newest first. */
  jobs: IntentDetailRecord[]
  /** Every job of the last `HISTORY_MS`, newest first. */
  history: IntentDetailRecord[]
  /** Jobs that wait, run or were dropped, whenever they were made. */
  taken: IntentDetailRecord[]
  pageLooks: { listingId: string; outcome: string; at: number }[]
  openTasks: ReadonlySet<string>
  /** Per listing the person was asked to look at themselves: when, and what they saw. Null: no answer yet. */
  ownLooks: ReadonlyMap<string, { at: number; answer: string | null }>
  consent: { search: boolean; remove: boolean }
  removal: RemovalStanding
  /** Listings with an unread confirmation email. */
  mail: ReadonlySet<string>
  /** Forms and links that went out, or may have, and nothing shows how they ended. */
  unsettled: SubmissionRecord[]
  /** Per site with a confirmed listing: can its company still be written to? */
  letters: ReadonlyMap<string, 'available' | 'sent' | 'none'>
  /** When that company's letter went out. */
  lettersSentAt: ReadonlyMap<string, number>
  /** `ready`: may be asked in this round, now or after a short pause (`pauses`). One that asked for a human check or refused flatly rests. */
  web: { standing: WebStanding; used: number; engines: { id: WebEngine; ready: boolean; pauses?: boolean }[] }
  answerRates: ReadonlyMap<string, number>
  /** Sites that showed nobody anything lately, whoever was searched for, and how the last search there ended. */
  shut: ReadonlyMap<string, ShutBy>
}

// ───────────── facts ─────────────

/** What the person gives now, as the case keeps it: the legal name first, then the rest in their own order. */
export function givenFacts(c: { legalName: string; city: string | null; region: string | null; emails: readonly string[] }, hints: SearchHintsInput): FactValue[] {
  const birthYear = hints.birthYear ?? (hints.birthDate ? Number(hints.birthDate.slice(0, 4)) : null)
  return [
    { kind: 'name', role: 'legal', text: c.legalName },
    ...(hints.otherNames ?? []).map((text): FactValue => ({ kind: 'name', role: 'other', text })),
    ...(c.city ? [{ kind: 'city', role: 'current', text: c.city, region: c.region } satisfies FactValue] : []),
    ...(hints.pastCities ?? []).map((p): FactValue => ({ kind: 'city', role: 'past', text: p.city, region: p.region ?? null })),
    ...(birthYear ? [{ kind: 'birth_year', text: String(birthYear) } satisfies FactValue] : []),
    ...(hints.relatives ?? []).map((text): FactValue => ({ kind: 'relative', text })),
    ...(hints.phones ?? []).map((text): FactValue => ({ kind: 'phone', text })),
    ...c.emails.map((text): FactValue => ({ kind: 'email', text })),
  ]
}

/** The facts a listing that is theirs shows, for the case. */
export function shownFacts(l: Pick<MatchCandidate, 'name' | 'locations' | 'relatives' | 'phones'>, quotes: ReadonlyMap<string, string> = new Map(), otherNames: readonly string[] = []): (FactValue & { quote?: string })[] {
  const q = (kind: string, v: string) => (quotes.get(`${kind}|${v}`) ? { quote: quotes.get(`${kind}|${v}`)!.slice(0, 300) } : {})
  return [
    ...l.locations.map((v) => {
      const cut = v.lastIndexOf(',')
      return { kind: 'city' as const, text: (cut < 0 ? v : v.slice(0, cut)).trim(), region: cut < 0 ? null : v.slice(cut + 1).trim(), ...q('city', v) }
    }),
    ...l.relatives.map((v) => ({ kind: 'relative' as const, text: v, ...q('relative', v) })),
    ...(l.phones ?? []).map((v) => ({ kind: 'phone' as const, text: v, ...q('phone', v) })),
    ...otherNames.map((v) => ({ kind: 'name' as const, text: v, ...q('name', v) })),
  ]
}

/** Is it settled that this listing is theirs: they said so, or it is a sure match nobody has denied. */
export const isTheirs = (l: ListingRecord): boolean => l.status !== 'rejected' && (l.approved || (l.verdict === 'match' && l.status === 'found' && !l.engine))

/** Everybody who stands beside the person as a relative: those they named, and those a listing of theirs shows. */
const kinOf = (facts: readonly FactRecord[], listings: readonly ListingRecord[]): string[] => [
  ...facts.flatMap((f) => (f.kind === 'relative' && f.standing !== 'rejected' && f.text ? [f.text] : [])),
  ...listings.filter(isTheirs).flatMap((l) => l.relatives),
]
/**
 * A name some page gave the person, and that is a relative's. A page can be wrong or misread, and a spouse's own listing has the same
 * city and nearly the same age: such a name is never searched for and proves nothing. A name the person gave themselves is theirs.
 */
export const isKinsName = (f: Pick<FactRecord, 'kind' | 'standing' | 'text'>, c: { facts: readonly FactRecord[]; listings: readonly ListingRecord[] }): boolean =>
  f.kind === 'name' && f.standing !== 'given' && !!f.text && isRelativeName(f.text, kinOf(c.facts, c.listings))

/** Which found facts may help to prove another listing now, and which no longer may. */
export function standings(facts: readonly FactRecord[], listings: readonly ListingRecord[]): { id: string; standing: FactStanding }[] {
  const byId = new Map(listings.map((l) => [l.id, l]))
  return facts.flatMap((f) => {
    if (f.standing !== 'lead' && f.standing !== 'proven') return []
    const from = f.sources.map((s) => byId.get(s.listingId)).filter((l): l is ListingRecord => !!l && isTheirs(l))
    // A phone number is recycled and a site copies another's: only the person's own word makes one of those a proof.
    const proven = f.kind !== 'phone' && !isKinsName(f, { facts, listings }) && factProves({ confirmedByPerson: from.some((l) => l.approved), provenOn: from.map((l) => ({ siteId: l.siteId, owner: getSite(l.siteId)?.parent ?? null })) })
    const standing: FactStanding = proven ? 'proven' : 'lead'
    return standing === f.standing ? [] : [{ id: f.id, standing }]
  })
}

/** Facts work may be built on: given and proven ones, and those that only a listing of theirs shows. */
function usableFacts(c: Pick<CaseFile, 'facts' | 'listings' | 'legalName'>): FactRecord[] {
  const theirs = new Set(c.listings.filter(isTheirs).map((l) => l.id))
  return c.facts.filter((f) => {
    if (f.standing === 'rejected' || !f.text) return false
    if (f.standing === 'given') return true
    if (!f.sources.some((s) => theirs.has(s.listingId))) return false
    // Another name counts only when it is one of the same person: it shares the first name or the surname.
    return f.kind !== 'name' || (relatedName(c.legalName, f.text) && !isKinsName(f, c))
  })
}

// ───────────── judging ─────────────

export interface Judge {
  /** The verdict on what one address shows now. `changed`: it is one they confirmed, and it shows somebody else now. */
  of(site: { id: string }, listingUrl: string, shown: MatchCandidate, o?: { engine?: boolean; readAt?: number }): { judgement: Judgement; changed: string | null; known: ListingRecord | null }
  uses(j: Judgement): VerdictInput['uses']
  commonName: boolean
}

const fixed = (verdict: 'match' | 'possible' | 'no', score: number, reasons: string[]): Judgement => ({ verdict, score, reasons, facts: [], missing: verdict === 'possible' ? [{ kind: 'answer', from: 'person' }] : [] })

/** Judges with what is known now: given and proven facts, what the person answered, and the listings that are theirs. */
export function judgeFor(deps: Pick<Deps, 'store'>, c: CaseFile, onOneSite: readonly MatchCandidate[] = []): Judge {
  const good = usableFacts(c).filter((f) => f.standing !== 'lead')
  const texts = (kind: FactRecord['kind']) => good.filter((f) => f.kind === kind).map((f) => f.text!)
  const birthYear = texts('birth_year')[0]
  const profile: MatchProfile = {
    legalName: c.legalName,
    otherNames: good.filter((f) => f.kind === 'name' && f.role !== 'legal').map((f) => f.text!),
    birthYear: birthYear ? Number(birthYear) : null,
    city: c.city,
    region: c.region,
    pastCities: good.filter((f) => f.kind === 'city' && f.role !== 'current').map((f) => ({ city: f.text!, region: f.region })),
    phones: texts('phone'),
    emails: texts('email'),
    relatives: texts('relative'),
    sameNameRelative: namesakeOf(c.hints),
  }
  const names = [c.legalName, ...profile.otherNames!]
  const commonName = names.some(isCommonName) || c.listings.some((l) => l.commonName) || pagesShowManyNamesakes(profile, [onOneSite.map((x) => ({ ...x, listingUrl: 'https://x.invalid/', phones: x.phones ?? [], screenshot: null }))])
  const theirs = c.listings.filter(isTheirs)
  const sharesNotMine = notMineCheck(deps.store, c.listings.filter((l) => l.status === 'rejected'))
  const byAddress = new Map(c.listings.filter((l) => l.listingUrl).map((l) => [`${l.siteId}|${normalizeListingUrl(l.listingUrl)}`, l]))
  return {
    commonName,
    of(site, listingUrl, shown, o = {}) {
      const known = byAddress.get(`${site.id}|${normalizeListingUrl(listingUrl)}`) ?? null
      const now = o.readAt ?? c.now
      if (known?.status === 'rejected') return { judgement: fixed('no', 0, ['You said this listing is not you.']), changed: null, known }
      if (known?.approved && !o.engine) {
        // The approval was for a person, not for an address (people-search.ts `judge`).
        if (!sameRecord(known, shown, { now, readAt: known.lastSeenAt })) return { judgement: fixed('possible', 0, [OTHER_PERSON_REASON]), changed: known.id, known }
        return { judgement: { ...fixed('match', 100, known.reasons), facts: known.facts ?? [] }, changed: null, known }
      }
      const others = theirs.filter((l) => l.id !== known?.id)
      const linked = { phones: others.flatMap((l) => l.phones), relatives: others.flatMap((l) => l.relatives) }
      return { judgement: matchListing({ ...profile, linked }, shown, { now, commonName, sharesNotMine: sharesNotMine(shown), ...(o.engine ? { searchResultOnly: true } : {}) }), changed: null, known }
    },
    uses(j) {
      const kinds: Partial<Record<Judgement['facts'][number]['kind'], FactRecord['kind']>> = { name: 'name', middle_name: 'name', surname_spelling: 'name', suffix: 'name', age: 'birth_year', current_city: 'city', past_city: 'city', relative: 'relative', linked_relative: 'relative', phone: 'phone', linked_phone: 'phone', email: 'email' }
      return j.facts.flatMap((u) => {
        const kind = kinds[u.kind]
        if (!kind || !u.ours) return []
        const cut = kind === 'city' ? u.ours.lastIndexOf(',') : -1
        const want = kind === 'city' ? normalizeFact({ kind, text: cut < 0 ? u.ours : u.ours.slice(0, cut), region: cut < 0 ? null : u.ours.slice(cut + 1) }) : normalizeFact({ kind, text: u.ours })
        const f = kind === 'birth_year' ? c.facts.find((x) => x.kind === kind && x.standing !== 'rejected') : c.facts.find((x) => x.kind === kind && x.text && normalizeFact({ kind, text: x.text, region: x.region }) === want)
        return f ? [{ factId: f.id, effect: u.effect }] : []
      })
    },
  }
}

// ───────────── searches ─────────────

/** The searches of one site for one name and place: a surname that can be read in two ways is one search and its second reading. */
export function variantsFor(c: Pick<CaseFile, 'facts' | 'hints' | 'region'>, site: PeopleSearchSite, nameId: string, cityId: string | null, now: number): SearchVariant[] {
  const name = c.facts.find((f) => f.id === nameId && f.kind === 'name' && f.standing !== 'rejected')
  if (!name?.text) return []
  const city = cityId ? c.facts.find((f) => f.id === cityId && f.kind === 'city' && f.standing !== 'rejected') : undefined
  if (cityId && !city?.text) return []
  const birthYear = c.facts.find((f) => f.kind === 'birth_year' && f.standing === 'given')?.text
  return searchVariants(site, { legalName: name.text, ...(city ? { city: city.text!, ...(city.region ? { region: city.region } : {}) } : c.region ? { region: c.region } : {}) }, { birthYear: birthYear ? Number(birthYear) : null }, 1, now)
}

/** The names and places known to be theirs, the legal name and the current city first. */
export interface KnownPerson {
  names: string[]
  cities: { city: string; region: string | null }[]
  region: string | null
  birthYear: number | null
}
export function knownPerson(c: Pick<CaseFile, 'facts' | 'listings' | 'legalName' | 'region'>): KnownPerson {
  const facts = usableFacts(c)
  const firstOf = (kind: FactRecord['kind'], role: FactRecord['role']) => facts.filter((f) => f.kind === kind).sort((a, b) => Number(b.role === role) - Number(a.role === role))
  const born = facts.find((f) => f.kind === 'birth_year' && f.standing === 'given')?.text
  return { names: [c.legalName, ...firstOf('name', 'legal').filter((f) => f.role !== 'legal').map((f) => f.text!)], cities: firstOf('city', 'current').map((f) => ({ city: f.text!, region: f.region })), region: c.region, birthYear: born ? Number(born) : null }
}

/** `searchesForGone` as searches of this site. Null: the site cannot be asked all of them. */
export function clearingSearches(site: PeopleSearchSite, l: Pick<ListingRecord, 'name' | 'locations' | 'foundAs'>, known: KnownPerson, now: number): SearchVariant[] | null {
  const wanted = searchesForGone(l, known, takesCity(site))
  const made = wanted?.flatMap((s) => searchVariants(site, { legalName: s.name, ...(s.city ? { city: s.city.city, ...(s.city.region ? { region: s.city.region } : {}) } : known.region ? { region: known.region } : {}) }, { birthYear: known.birthYear }, 1, now)[0] ?? [])
  return made && made.length === wanted!.length ? made : null
}

/** Whether a city changes what the site is asked. */
export const takesCity = (site: PeopleSearchSite): boolean => site.searchInputs.includes('city') || site.searchInputs.includes('state') || /\{(city|state)/.test(site.searchUrl ?? '')

/**
 * Until when nobody goes back to a listing's page on this site: the last look at the site, or at a page of it, ended in a refusal or a
 * human check. A search that was let in since says nothing about its pages. Null: nothing stands against a look.
 */
export function awayUntil(c: Pick<CaseFile, 'history' | 'pageLooks' | 'listings'>, siteId: string): number | null {
  const here = new Set(c.listings.filter((l) => l.siteId === siteId).map((l) => l.id))
  const looks: { page: boolean; away: boolean; at: number }[] = [
    ...c.history.flatMap((j) => {
      const away = j.outcome === 'refused' || j.outcome === 'human_check'
      return j.siteId === siteId && j.finishedAt !== null && (j.kind === 'search_site' || j.kind === 'open_listing' || j.kind === 'recheck') && (away || j.status === 'done') ? [{ page: j.kind !== 'search_site', away, at: j.finishedAt }] : []
    }),
    ...c.pageLooks.flatMap((x) => (here.has(x.listingId) && ['read', 'listed', 'gone', 'blocked', 'captcha_failed'].includes(x.outcome) ? [{ page: true, away: x.outcome === 'blocked' || x.outcome === 'captcha_failed', at: x.at }] : [])),
  ]
  const last = (xs: typeof looks) => xs.reduce<(typeof looks)[number] | null>((a, x) => (!a || x.at >= a.at ? x : a), null)
  const shut = [last(looks), last(looks.filter((x) => x.page))].flatMap((x) => (x?.away ? [x.at + FRONTIER_LIMITS.refusedRestDays * DAY] : []))
  return shut.length ? Math.max(...shut) : null
}

/** A listing's page there could not be looked at today: a search of the site is still fine, opening listings for their picture is not. */
export const pagesShut = (c: Pick<CaseFile, 'listings' | 'pageLooks' | 'now'>, site: Pick<PeopleSearchSite, 'id'>): boolean =>
  c.pageLooks.some((x) => ['blocked', 'captcha_failed', 'unreadable'].includes(x.outcome) && x.at > c.now - 20 * HOUR && c.listings.some((l) => l.id === x.listingId && l.siteId === site.id))

/** Why a site shows us nothing: the outcome of a job there. What it wants first is named as what it is. */
export type ShutBy = 'refused' | 'human_check' | WantsFirst
const SHUT_BY: ReadonlySet<string> = new Set<ShutBy>(['refused', 'human_check', ...WANTS_FIRST])
export const isShutBy = (outcome: string | null): outcome is ShutBy => outcome !== null && SHUT_BY.has(outcome)
/** The same from what the browser service said. Null: the site did not close. */
export const shutBy = (r: { outcome: string; why?: string | null | undefined }): ShutBy | null => (r.outcome === 'captcha_failed' ? 'human_check' : r.outcome === 'blocked' ? (wantsFirst(r) ?? 'refused') : null)
/** For the lead: what is in the way, in fixed words. */
export const SHUT_WORDS: Record<ShutBy, string> = {
  refused: 'refused us', human_check: 'asked for a human check', wants_agreement: 'wants a legal agreement accepted first', wants_email: 'wants an email address first',
  wants_card: 'wants a payment card first', wants_account: 'wants an account first', left_site: 'sends the search on to another company',
}

const END: Record<string, SearchEnd> = { found: 'answered', none: 'answered', refused: 'refused', human_check: 'human_check', ...Object.fromEntries(WANTS_FIRST.map((w) => [w, 'wants_first' as const])) }

/**
 * A search with a name that only a listing showed, made before the person confirmed that listing: whoever it brought up could not be
 * judged by that name, and was forgotten with the round. Now that the name is theirs, it is asked once more.
 */
function askedTooEarly(c: Pick<CaseFile, 'jobs' | 'facts' | 'listings'>, j: IntentDetailRecord): boolean {
  return j.reason === 'found_fact' && j.outcome === 'found' && c.facts.some((f) => f.id === j.nameId && f.standing === 'proven') && !c.listings.some((l) => l.siteId === j.siteId) && c.jobs.filter((x) => x.key === j.key && x.status === 'done').length === 1
}

function searchesOf(c: Pick<CaseFile, 'jobs' | 'facts' | 'listings'>): FrontierSearch[] {
  return c.jobs.flatMap((j) => {
    if (askedTooEarly(c, j)) return []
    if (j.kind !== 'search_site' || !j.siteId || !j.nameId || j.finishedAt === null || (j.status !== 'done' && j.status !== 'failed')) return []
    // One our own side could not run was tried several times already (case-work.ts): it rests like one that failed.
    return [{ siteId: j.siteId, nameId: j.nameId, cityId: j.cityId, end: END[j.outcome ?? ''] ?? 'failed', at: j.finishedAt }]
  })
}

export function listingState(l: ListingRecord, c: CaseFile): FrontierListing {
  const looks = c.pageLooks.filter((x) => x.listingId === l.id)
  const opens = looks.filter((x) => !['gone', 'listed', 'unreadable', 'shown'].includes(x.outcome))
  const lastRead = opens.filter((x) => x.outcome === 'read').at(-1)?.at ?? 0
  const failed = opens.filter((x) => x.outcome !== 'read' && x.at > lastRead && x.at > c.now - 30 * DAY)
  // Our own browser could not open it, after several tries: no page is worth holding a question up for a day.
  const ourFault = c.history.some((j) => j.kind === 'open_listing' && j.listingId === l.id && j.status === 'failed' && (j.outcome === 'our_side' || j.outcome === 'our_error') && (j.finishedAt ?? 0) > Math.max(lastRead, c.now - DAY))
  const site = getSite(l.siteId)
  const open = c.unsettled.filter((x) => x.listingId === l.id && x.kind !== 'send_letter')
  // The site mails a link and none came: then the form did not do anything, however well it looked.
  const noMail = l.status === 'awaiting_email' && site?.confirmation === 'email_link' && !c.mail.has(l.id) && c.now - Math.max(l.submittedAt ?? l.lastSeenAt, l.confirmMailAt ?? 0) >= CONFIRMATION_DEADLINE_MS
  const removal =
    l.status === 'removed' ? 'gone'
    : open.length || noMail || (l.status === 'awaiting_email' && l.retryAt !== null) ? 'unclear'
    : SENT.includes(l.status) ? 'sent'
    // A demand for an ID is refused in writing: that is the letters' work now.
    : l.status === 'manual' || l.status === 'id_refused' ? 'person'
    : l.status === 'failed' ? 'failed' : 'none'
  // Also a card the older flow gave them, while the investigator was off.
  const card = c.history.find((j) => j.kind === 'hand_over_removal' && j.listingId === l.id && j.status === 'done')?.finishedAt ?? (formHandedOver(l) ? l.formCardAt : null)
  const asked = Math.max(c.lettersSentAt.get(l.siteId) ?? 0, card ?? 0)
  // A letter that was out before anybody knew of the listing counts from their yes.
  const askedOtherwiseAt = l.approved && asked && !['sent', 'unclear', 'gone'].includes(removal) ? Math.max(asked, l.approvedAt ?? 0) : null
  const since = askedOtherwiseAt ?? l.submittedAt
  const checks = looks.filter((x) => ['gone', 'listed', 'unreadable'].includes(x.outcome) && since !== null && x.at > since)
  const last = checks.at(-1)
  const own = c.ownLooks.get(l.id)
  const tried = c.history.filter((j) => j.kind === 'opt_out' && j.siteId && (j.siteId === l.siteId || (site && coveredWith(site).some((x) => x.id === j.siteId))) && j.finishedAt !== null)
  return {
    id: l.id,
    siteId: l.siteId,
    verdict: l.verdict,
    missing: l.missing ?? [{ kind: 'answer', from: 'person' }],
    agrees: listingGaps({ facts: l.facts ?? [], missing: [] }).agrees,
    score: l.score ?? 0,
    pageRead: lastRead > 0,
    // One failed try is enough for a round: then the person is asked, and the page is tried again another time.
    openFailures: Math.max(failed.length, Number(ourFault)) * 3,
    lastOpenAt: opens.at(-1)?.at ?? null,
    question: l.status === 'rejected' || l.ruledOut ? 'no' : l.approved ? 'yes' : l.taskId ? (c.openTasks.has(l.taskId) ? 'open' : 'none') : 'none',
    removal,
    submittedAt: l.submittedAt ?? open[0]?.begunAt ?? null,
    retryAt: removal === 'unclear' ? null : l.retryAt,
    // Given up earlier: another way is due, not the same form again.
    removalFailures: l.status === 'failed' ? Math.max(l.attempts, OPT_OUT_ROUNDS) : l.attempts,
    removalTurnedAway: formDoor(l, c.listings, c.now) !== 'open' || tried.some((j) => j.outcome === 'human_check' || j.outcome === 'refused' || (j.outcome === 'form_wants_more' && l.attempts >= 2)),
    confirmLink: c.mail.has(l.id) && SENT.includes(l.status) && !open.some((x) => x.kind === 'confirm_link'),
    recheckedAt: last?.at ?? null,
    rechecks: checks.length,
    lastRecheck: last ? (last.outcome === 'gone' ? 'gone' : last.outcome === 'listed' ? 'still_there' : 'cannot_confirm') : null,
    handedOver: card !== null,
    askedOtherwiseAt,
    // One that was asked after an earlier form says nothing about this one.
    ownLook: !own || own.at < (l.submittedAt ?? 0) ? null : own.answer === null ? 'open' : own.answer === LOOK_ANSWERS.gone ? 'gone' : 'unsure',
    awayUntil: awayUntil(c, l.siteId),
  }
}

/** The sites this round may still ask, for the frontier. */
function toFrontier(c: CaseFile, readFirst: boolean): FrontierCase {
  const usable = usableFacts(c)
  const legal = usable.find((f) => f.kind === 'name' && f.role === 'legal')
  const home = usable.find((f) => f.kind === 'city' && f.role === 'current')
  const inRound = new Set(c.round.siteIds)
  const closed = closedSites(c)
  // Every site of the catalog, also those only a search engine can show us.
  const wanted = new Set([...c.round.siteIds, ...allSites().map((s) => s.id), ...c.listings.map((l) => l.siteId)])
  return {
    now: c.now,
    consent: c.consent,
    names: usable.filter((f) => f.kind === 'name').map((f) => ({ id: f.id, kind: f === legal ? ('legal' as const) : ('other' as const), standing: f.standing })),
    cities: usable.filter((f) => f.kind === 'city').map((f) => ({ id: f.id, kind: f === home ? ('current' as const) : ('past' as const), standing: f.standing })),
    sites: [...wanted].flatMap((id) => {
      const s = getSite(id)
      if (!s) return []
      const needs = siteNeeds(s)
      return [{
        id,
        owner: s.parent,
        // Without a city some sites cannot be asked at all.
        searchable: inRound.has(id) && !!legal && variantsFor(c, s, legal.id, takesCity(s) ? (home?.id ?? null) : null, c.now).length > 0,
        takesPlace: takesCity(s),
        needsModel: !s.plainSearch,
        answerRate: c.answerRates.get(id) ?? null,
        removal: needs === null ? ('form' as const) : needs === 'inactive' ? ('none' as const) : ('person' as const),
        letter: c.letters.get(id) ?? ('none' as const),
        optOutGroup: s.optOutGroup ?? null,
      }]
    }),
    // A site that shows nobody anything is treated like one that closed in this round: its pages are not opened.
    searches: [...searchesOf(c), ...(legal ? [...closed].map(([siteId, by]) => ({ siteId, nameId: legal.id, cityId: null, end: END[by]!, at: c.now })) : [])],
    listings: c.listings.map((l) => listingState(l, c)),
    readFirst: readFirst && !c.round.plain,
    taken: new Set(c.taken.flatMap((j) => (j.key ? [j.key] : []))),
    dropped: new Set(c.taken.flatMap((j) => (j.status === 'dropped' && j.key ? [j.key] : []))),
    handedOver: new Set(c.history.flatMap((j) => (j.kind === 'hand_over_search' && j.status === 'done' ? [j.siteId!] : []))),
  }
}

export const searchesPerSite = (deps: Pick<Deps, 'env'>, site?: PeopleSearchSite): number => 1 + extraSearches(deps as Deps, site?.plainSearch ?? true)

/** "Possibly you" questions that may wait for the person at once. */
const QUESTIONS = 5

export interface Board {
  frontier: Frontier
  case: FrontierCase
  /** What finds listings and may be handed out now, best first: only the kinds of work this program has a worker for. */
  open: Direction[]
  /** The same for getting them taken down (`REMOVAL_KINDS`). */
  removal: Direction[]
  /** The plain web queries nobody made yet, best first. */
  web: { direction: Direction; query: WebQuery }[]
}

export const queryFacts = (c: Pick<CaseFile, 'facts' | 'listings' | 'legalName'>): QueryFact[] => usableFacts(c).map((f) => ({ id: f.id, kind: f.kind, role: f.role, standing: f.standing, text: f.text, region: f.region }))
export const nameIsCommon = (legalName: string): boolean => nameCommonness(legalName) === 'common'

/**
 * Sites whose listings only a search engine could show us, and why: in this round they asked for a human check, refused, or want something
 * first that nobody gets from Sepia, or they do so to everybody.
 */
export function closedSites(c: Pick<CaseFile, 'jobs' | 'shut'>): Map<string, ShutBy> {
  // `jobs` has the newest first, and a map keeps the last: what the site did last counts.
  const away = c.jobs
    .flatMap((j): [string, ShutBy][] => {
      const how = isShutBy(j.outcome) ? j.outcome : (j.detail as JobDetail | null)?.shut
      return j.siteId && how && (j.kind === 'search_site' || j.kind === 'open_listing' || j.kind === 'recheck') ? [[j.siteId, how]] : []
    })
    .reverse()
  return new Map([...allSites().flatMap((s): [string, ShutBy][] => (c.shut.has(s.id) && !c.jobs.some((j) => j.siteId === s.id && j.status === 'done') ? [[s.id, c.shut.get(s.id)!]] : [])), ...away])
}

/** Sites many people are found on, and which let no program in: a search engine is asked for them before the other closed ones. */
const WEB_FIRST: readonly string[] = ['fastpeoplesearch', 'whitepages']
/** The closed sites in the order the engines are asked for them. One that is searched through another (`coveredBy`) is closed with it. */
export function closedForWeb(c: Pick<CaseFile, 'jobs' | 'shut'>): string[] {
  const closed = closedSites(c)
  const ids = allSites().filter((s) => closed.has(s.id) || (s.coveredBy && closed.has(s.coveredBy))).map((s) => s.id)
  return [...WEB_FIRST.filter((id) => ids.includes(id)), ...ids.filter((id) => !WEB_FIRST.includes(id))]
}

export function boardOf(deps: Pick<Deps, 'env'>, c: CaseFile, kinds: ReadonlySet<string>, o: { allowModel: boolean; /** Off when a round ends: then the person is asked with what is known. */ readFirst?: boolean }): Board {
  const fc = toFrontier(c, (o.readFirst ?? true) && kinds.has('open_listing'))
  // Few questions at once, except about sure matches: those are what the person came for.
  const sure = fc.listings.filter((l) => l.verdict === 'match' && (l.question === 'none' || l.question === 'open')).length
  const f = frontier(fc, { searchesPerSite: searchesPerSite(deps), failedRestDays: 0.75, openQuestions: QUESTIONS + sure })
  const extraAi = 1 + extraSearches(deps as Deps, false)
  // One the lead dropped was never made: it takes nothing from what the site gets.
  const searched = (siteId: string) => fc.searches.filter((s) => s.siteId === siteId).length + c.taken.filter((j) => j.kind === 'search_site' && j.siteId === siteId && j.status !== 'dropped').length
  const offered = new Map<string, number>()
  const open = f.open.filter((d) => {
    if (!kinds.has(d.kind) || REMOVAL_KINDS.has(d.kind)) return false
    // Between rounds nothing new is looked for. A question about what was found may still be put.
    if (!c.searching && ((d.kind !== 'ask_person' && d.kind !== 'open_listing') || resting(c, d.key))) return false
    if (d.kind !== 'search_site') return true
    const site = catalogSite(d.siteId)
    if (!d.needsModel) return true
    // Without a model such a site can still be asked in a plain round only when code can read it.
    if (!o.allowModel || c.round.plain || c.round.codeOnly.includes(d.siteId) || !site) return false
    // No more of its searches than it may still get, the best first: a second one beside its only one would never be made.
    const n = (offered.get(d.siteId) ?? 0) + 1
    offered.set(d.siteId, n)
    return searched(d.siteId) + n <= extraAi
  })
  const made = new Set([...c.jobs, ...c.taken].flatMap((j) => (j.query ? [webQueryKey(j.query)] : [])))
  const facts = queryFacts(c)
  const handed = c.history.filter((j) => j.kind === 'hand_over_search' && j.status === 'done')
  const handedOpen = handed.filter((j) => j.evidence && c.openTasks.has(j.evidence.id)).length + c.taken.filter((j) => j.kind === 'hand_over_search' && j.status !== 'dropped').length
  // An engine may show the listing without troubling the person: it is asked first, while it can be.
  const engineFirst = enginesFirst(deps, c)
  const removal = f.open.filter((d) => {
    if (!kinds.has(d.kind) || !REMOVAL_KINDS.has(d.kind) || resting(c, d.key)) return false
    if (d.kind === 'hand_over_search') return c.removal.state === 'on' && handedOpen < SEARCHES_HANDED.open && handed.length < SEARCHES_HANDED.byCode && !engineFirst
    // Looked at today already, by a search of the site: not twice on one day.
    if (d.kind === 'recheck') return !pagesShut(c, { id: d.siteId })
    return c.removal.state === 'on' && (!d.needsModel || c.removal.model)
  })
  const web = !c.searching || c.round.plain || c.web.standing !== 'on' || !kinds.has('web_search') || c.web.used >= deps.env.investigator.web.perRound || !c.web.engines.some((e) => e.ready)
    ? []
    : plainWebQueries(facts, closedForWeb(c), askedOnWeb(c).map((x) => x.query)).flatMap((query, i) => {
        const ok = !made.has(webQueryKey(query)) && !webAddsNothing(query, askedOnWeb(c), nameTextOf(c)) && composeWebQuery(query, facts, queryable(), { commonName: nameIsCommon(c.legalName), now: c.now }).ok
        return ok ? [{ query, direction: webDirection(query, 4999 - i) }] : []
      })
  return { frontier: f, case: fc, open, removal, web }
}

/**
 * The web query code starts next, beside the searches of the sites. A group of closed sites that is not full waits as long as sites are still
 * being asked: more of them may close, and one query names six.
 */
export function nextOnWeb(c: Pick<CaseFile, 'plan' | 'taken'>, b: Pick<Board, 'web' | 'open'>): Direction[] {
  const [first] = b.web
  if (!first) return []
  const asking = c.plan.length > 0 || b.open.some((d) => d.kind === 'search_site') || c.taken.some((j) => j.kind === 'search_site' && (j.status === 'queued' || j.status === 'running'))
  return asking && first.query.sites.length > 0 && first.query.sites.length < WEB_QUERY_LIMITS.sites ? [] : [first.direction]
}

/** The web queries of this round that were answered, or wait. `empty`: nothing on the page fitted. */
export const askedOnWeb = (c: Pick<CaseFile, 'jobs' | 'taken'>): { query: WebQuery; empty: boolean }[] => [
  ...c.jobs.flatMap((j) => (j.query && j.status === 'done' ? [{ query: j.query, empty: j.outcome === 'none' }] : [])),
  ...c.taken.flatMap((j) => (j.query && j.status !== 'dropped' ? [{ query: j.query, empty: false }] : [])),
]
export const nameTextOf = (c: Pick<CaseFile, 'facts'>) => (id: string): string | null => c.facts.find((f) => f.id === id && f.kind === 'name')?.text ?? null

/** Searches one site may get in one round: fewer where only a model can read it. */
export const searchesThere = (deps: Pick<Deps, 'env'>, site: PeopleSearchSite): number => 1 + extraSearches(deps as Deps, !!site.plainSearch)

/**
 * May an engine still show what the person would be asked to look for? Not after their no. In a round: while an engine can be asked. After one:
 * until the short round has run that asks the engines (case-work.ts `webFollowUp`).
 */
export function enginesFirst(deps: Pick<Deps, 'env'>, c: CaseFile): boolean {
  const { standing, used } = c.web
  if (standing !== 'on' || used >= deps.env.investigator.web.perRound) return false
  if (c.round.plain || !c.web.engines.some((e) => e.ready)) return false
  if (c.searching) return true
  const lately = c.history.filter((j) => j.kind === 'search_site' && (j.finishedAt ?? 0) > c.now - 2 * DAY)
  return lately.length > 0 && !c.history.some((j) => j.kind === 'web_search' && j.finishedAt !== null && j.outcome !== 'round_ended' && j.finishedAt > c.now - 21 * DAY)
}

/** The same step ended without a result a moment ago: it rests, longer each time, so that no fault is run in a circle. */
export function resting(c: Pick<CaseFile, 'history' | 'now'>, key: string): boolean {
  const mine = c.history.filter((j) => j.key === key && j.finishedAt !== null && (j.status === 'failed' || j.status === 'done'))
  return mine.length > 0 && c.now < Math.max(...mine.map((j) => j.finishedAt!)) + Math.min(DAY, HOUR * 2 ** (mine.length - 1))
}

let sites: { id: string; domains: string[] }[] | undefined
/** Every site of the catalog can be named in a web query, also one we cannot search ourselves. */
export const queryable = (): { id: string; domains: string[] }[] => (sites ??= allSites().map((s) => ({ id: s.id, domains: s.domains })))

const allSites = () => peopleSearchSites.filter((s) => s.active)

// ───────────── loading ─────────────

/** `round` null: no search is under way, and only removal is worked on. */
export async function loadCase(deps: Deps, userId: string, scanId: string, open: RoundState | null, now = Date.now()): Promise<CaseFile | null> {
  const { store } = deps
  const customer = await store.getCustomer(userId)
  if (!customer?.legalName) return null
  const { web } = deps.env.investigator
  const round: RoundState = open ?? { siteIds: [], since: now - 30 * DAY, plain: false, codeOnly: [], again: [], wakes: 0, byLead: 0, byCode: 0, lastWakeAt: 0, errors: 0 }
  const [removal, unsettled, hints, facts, listings, all, pageLooks, openTasks, standing, mine, lately, answers] = await Promise.all([
    removalStanding(deps, userId, customer), store.unsettledSubmissions(userId),
    store.getSearchHints(userId), store.listFacts(userId), store.listListings(userId), store.listIntents(userId), store.pageLooks(userId), store.listTasks(userId, 'open'),
    webStanding(deps, userId), store.webSearches(round.since, scanId), store.webSearches(now - ENGINE_REST_MS), store.siteAnswers(now - 30 * DAY),
  ])
  // Too many questions (429) is a pause. A human check or a flat no is a rest: for hours, and for all of the round it happened in.
  const flat = new Set(mine.filter((s) => s.outcome === 'captcha_failed' || (s.outcome === 'blocked' && s.httpStatus !== 429)).map((s) => s.engine))
  const turns = new Map(engineTurns(web.engines, lately, { now, gapMs: web.gapSeconds * 1000 }).map((t) => [t.engine, t]))
  const engineNow = (id: WebEngine) => {
    const t = turns.get(id)!
    return { id, ready: !flat.has(id) && (!t.rests || t.readyAt <= now + ENGINE_PAUSE_MS), ...(t.rests ? { pauses: true } : {}) }
  }
  const measured = answers.filter((s) => s.answered + s.turnedAway >= 3)
  const rate = new Map(measured.map((s) => [s.siteId, s.answered / (s.answered + s.turnedAway)]))
  const jobs = all.filter((j) => !j.goal && !j.shadow)
  const ownLooks = new Map<string, { at: number; answer: string | null }>()
  for (const j of jobs) {
    if (j.kind !== 'hand_over_look' || j.status !== 'done' || !j.listingId || !j.evidence) continue
    const task = await store.taskAnswer(userId, j.evidence.id)
    ownLooks.set(j.listingId, { at: j.finishedAt!, answer: task?.status === 'open' ? null : (task?.answer ?? LOOK_ANSWERS.unsure) })
  }
  const theirs = listings.filter((l) => l.approved && l.status !== 'rejected' && l.status !== 'removed')
  const waitsForMail = theirs.some((l) => l.confirmMailAt !== null && SENT.includes(l.status))
  const mail = new Set(waitsForMail ? (await store.unhandledInbound(userId)).flatMap((m) => (m.authentic && isPeopleSearchRef(m.ref) ? [listingIdOfRef(m.ref)] : [])) : [])
  const goal = open && all.find((j) => j.goal && j.kind === 'find_listings' && j.status === 'open')
  const planned = (goal || null)?.detail as { scanId: string; steps: PlanStep[] } | null | undefined
  return {
    plan: planned?.scanId === scanId ? planned.steps : [], goalId: goal ? goal.id : null,
    userId, scanId, round, now, searching: open !== null, ref: open ? scanId : betweenRounds(now), removal, mail, unsettled,
    ...(theirs.length ? await lettersTo(deps, userId, customer, new Set(theirs.map((l) => l.siteId))) : { letters: new Map(), lettersSentAt: new Map() }),
    history: jobs.filter((j) => j.createdAt > now - HISTORY_MS || (j.finishedAt ?? 0) > now - HISTORY_MS).reverse(), legalName: customer.legalName, city: customer.city, region: customer.region, hints, facts, listings,
    jobs: jobs.filter((j) => j.createdAt >= round.since).reverse(),
    taken: jobs.filter((j) => ['queued', 'running', 'dropped'].includes(j.status)),
    pageLooks,
    openTasks: new Set(openTasks.map((t) => t.id)),
    ownLooks,
    consent: { search: customer.status !== 'paused' && customer.status !== 'deleting' && customer.stoppedByPersonAt == null, remove: removal.state === 'on' },
    web: { standing, used: mine.length, engines: web.engines.map(engineNow) },
    answerRates: rate,
    shut: new Map(measured.flatMap((s): [string, ShutBy][] => (!s.answered && s.lastAt > now - SHUT_MS ? [[s.siteId, shutBy({ outcome: s.last, why: s.why }) ?? 'refused']] : []))),
  }
}

/** The spend ledger's name for the lead's work between rounds: one a month, with the money and wakings of one round. */
export const betweenRounds = (now: number): string => `case-${new Date(now).toISOString().slice(0, 7)}`

/** The broker whose address takes letters for a site, under the person's law. `takes`: with what the playbook knows (`takesLetters`). */
export const letterBrokerFor = (site: PeopleSearchSite, jurisdiction: string, takes: (b: (typeof brokers)[number]) => boolean = (b) => !!b.email) => registryBrokerFor(site, brokers.filter((b) => !b.excluded && takes(b) && appliesTo(b, jurisdiction as Parameters<typeof appliesTo>[1])))

async function lettersTo(deps: Deps, userId: string, customer: { jurisdiction: string | null; firstLettersApprovedAt: number | null }, siteIds: ReadonlySet<string>): Promise<Pick<CaseFile, 'letters' | 'lettersSentAt'>> {
  const requests = await deps.store.listRequests(userId)
  const wait = customer.firstLettersApprovedAt === null || (await deps.outbound.lettersWait())
  const letters = new Map<string, 'available' | 'sent' | 'none'>()
  const lettersSentAt = new Map<string, number>()
  if (!siteIds.size) return { letters, lettersSentAt }
  const [takes, forms] = await Promise.all([takesLetters(deps), deps.store.formAttempts(userId)])
  for (const id of siteIds) {
    const site = getSite(id)
    const broker = site && customer.jurisdiction ? letterBrokerFor(site, customer.jurisdiction, takes) : undefined
    if (!broker) continue
    const sent = requests.filter((r) => r.brokerId === broker.id && r.state !== 'draft')
    // Asked through its form, and that may have arrived: it is waited for, and no letter goes beside it.
    const asked = requests.some((r) => r.brokerId === broker.id && firstForm(forms, r).until > Date.now())
    letters.set(id, sent.length ? 'sent' : wait || asked ? 'none' : 'available')
    const at = Math.max(0, ...sent.map((r) => r.sentAt ?? 0))
    if (at) lettersSentAt.set(id, at)
  }
  return { letters, lettersSentAt }
}

// ───────────── what the lead sees ─────────────

/** Short ids for one waking, and back. */
export interface ShortIds {
  fact: ReadonlyMap<string, string>
  listing: ReadonlyMap<string, string>
  direction: ReadonlyMap<string, string>
  factId(short: string): string | null
  listingId(short: string): string | null
  directionKey(short: string): string | null
}

const RECENT = 10
const OPEN_SHOWN = 24

function shorten(ids: readonly string[], letter: string): Map<string, string> {
  return new Map(ids.map((id, i) => [id, `${letter}${i + 1}`]))
}

/** What is open and not in the lead's plan already. */
export function unplanned(c: Pick<CaseFile, 'plan'>, open: readonly Direction[]): Direction[] {
  const planned = new Set(c.plan.map(planKey))
  return open.filter((d) => !planned.has(d.key))
}

/** `before`: the ids the lead was shown earlier in this waking. A line keeps its number for as long as it is there. */
export function shortIds(c: CaseFile, b: Board, before?: ShortIds): ShortIds {
  const fact = shorten(c.facts.map((f) => f.id), 'F')
  const listing = shorten([...c.listings].sort((a, z) => a.firstSeenAt - z.firstSeenAt || (a.id < z.id ? -1 : 1)).map((l) => l.id), 'L')
  const direction = new Map(before?.direction)
  const next = () => direction.size + 1
  for (const d of [...b.removal, ...unplanned(c, b.open), ...b.web.map((w) => w.direction)].slice(0, OPEN_SHOWN)) if (!direction.has(d.key)) direction.set(d.key, `D${next()}`)
  const back = (m: ReadonlyMap<string, string>) => (short: string) => [...m].find(([, s]) => s === short.trim().toUpperCase())?.[0] ?? null
  return { fact, listing, direction, factId: back(fact), listingId: back(listing), directionKey: back(direction) }
}

/**
 * The lead's reason as it is kept. Its short ids mean something for one waking only, so they are replaced by what they stand
 * for, in brackets like in `JobDetail.said`: {L:listing}, {F:fact}, {S:site}.
 */
export function keepWhy(why: string, ids: ShortIds, siteOfDirection: (key: string) => string | null): string {
  return why.replace(/[{}]/g, '').replace(/\b([FLD])(\d{1,3})\b/g, (short, kind: string) => {
    if (kind === 'D') {
      const site = siteOfDirection(ids.directionKey(short) ?? '')
      return site ? `{S:${site}}` : short
    }
    const id = kind === 'F' ? ids.factId(short) : ids.listingId(short)
    return id ? `{${kind}:${id}}` : short
  })
}

/** A web query as the lead wrote it. */
const sayQuery = (q: WebQuery, ids: ShortIds): string => {
  const f = (xs: readonly string[]) => xs.map((x) => ids.fact.get(x) ?? '?').join('+')
  return [`web_search ${ids.fact.get(q.name) ?? '?'} (${q.spelling})`, q.all.length ? `all ${f(q.all)}` : '', q.any.length ? `any ${f(q.any)}` : '', q.sites.length ? `site: ${q.sites.join(',')}` : 'open web', q.words.join(' ')].filter(Boolean).join(' ')
}

function sayJob(j: Pick<IntentDetailRecord, 'kind' | 'siteId' | 'nameId' | 'cityId' | 'listingId' | 'query'>, ids: ShortIds): string {
  if (j.query) return sayQuery(j.query, ids)
  return [j.kind ?? 'job', j.siteId, j.nameId && ids.fact.get(j.nameId), j.cityId && ids.fact.get(j.cityId), j.listingId && ids.listing.get(j.listingId)].filter(Boolean).join(' ')
}

const REMOVAL_WORDS: Record<RemovalStanding['state'], string> = {
  on: 'yes', dry_run: 'no, this is a test run', not_signed: 'no, they have not signed', not_approved: 'no, they have not said go yet', no_plan: 'no, their plan does not include it', held: 'not now, everything that goes out is on hold', stopped: 'no, they stopped it',
}

/** Where the removal of one confirmed listing stands, in fixed words. */
function sayRemoval(l: ListingRecord, s: FrontierListing, c: CaseFile): string | null {
  if (!l.approved || l.status === 'rejected') return null
  const ago = (at: number | null) => (at === null ? '' : Math.round((c.now - at) / DAY) < 1 ? ' today' : ` ${Math.round((c.now - at) / DAY)} days ago`)
  const days = ago
  // What is under way says it best: while a form is being sent nobody knows yet how it ends.
  const job = c.taken.find((j) => j.listingId === l.id && (j.status === 'running' || j.status === 'queued') && REMOVAL_KINDS.has(j.kind as DirectionKind))
  if (job) {
    const doing: Partial<Record<DirectionKind, string>> = { opt_out: 'its form', confirm_link: 'the link the site mailed', recheck: 'a look at its page', send_letter: 'a letter to the company', hand_over_removal: 'a card for the person', hand_over_look: 'a card that asks the person to look' }
    const wait = job.runAfter > c.now + HOUR ? `planned in ${Math.max(1, Math.round((job.runAfter - c.now) / DAY))} days` : 'under way now'
    return `${doing[job.kind as DirectionKind] ?? 'a step'} is ${wait}`
  }
  const looked = s.lastRecheck ? `, last look${days(s.recheckedAt)}: ${s.lastRecheck.replace(/_/g, ' ')}` : ''
  const own = s.ownLook ? { open: ', the person was asked to look themselves', gone: ', the person looked and says it is gone', unsure: ', the person looked and could not tell' }[s.ownLook] : ''
  const back = l.returnedAt !== null ? ', it came back after it was gone' : ''
  const now =
    s.removal === 'gone' ? 'gone, its page said so'
    : s.confirmLink ? 'the site mailed a link that waits to be opened'
    : s.removal === 'unclear' ? `unclear whether the form sent${days(s.submittedAt)} did anything`
    : s.removal === 'sent' ? `request sent${days(s.submittedAt)}${l.status === 'opted_out' ? ' and confirmed by the site' : l.status === 'awaiting_email' ? ', no email from the site yet' : ''}, not seen to be gone yet`
    : s.removal === 'person' ? (l.status === 'id_refused' ? 'the site wants an ID; refused in writing' : 'with the person')
    : s.removalTurnedAway ? "the site's form turned our browser away"
    : s.removalFailures ? `the form failed ${s.removalFailures}x` : 'nothing sent yet'
  // When somebody looks again, so that nobody asks for it too early or thinks it was forgotten.
  const asked = s.askedOtherwiseAt ?? null
  const step = RECHECK_DAYS[s.rechecks]
  const due = s.removal === 'gone' ? null : (recheckDueAt(s) ?? (asked !== null && step !== undefined ? asked + step * DAY : null))
  const away = (s.awayUntil ?? 0) > c.now
  const next = s.confirmLink || due === null ? '' : away ? ', the site does not let us look' : due > c.now ? `, next look planned in ${Math.max(1, Math.round((due - c.now) / DAY))} days` : ', a look is due'
  return `${now}${looked}${own}${next}${back}${c.letters.get(l.siteId) === 'available' ? ', a letter can be sent' : c.letters.get(l.siteId) === 'sent' ? ', the company has a letter' : ''}`
}

/** Those that answer often first. One nobody measured yet stands between them and those that mostly refuse. */
export const byAnswers = <T>(xs: readonly T[], rate: (x: T) => number | null | undefined): T[] => [...xs].sort((a, b) => (rate(b) ?? 0.5) - (rate(a) ?? 0.5))

/** The plan by what is asked, in the order in which each first comes. */
function grouped(plan: readonly PlanStep[]): { nameId: string; cityId: string | null; sites: string[] }[] {
  const out = new Map<string, { nameId: string; cityId: string | null; sites: string[] }>()
  for (const { nameId, cityId, siteId } of plan) {
    const same = out.get(`${nameId}|${cityId}`)
    if (same) same.sites.push(siteId)
    else out.set(`${nameId}|${cityId}`, { nameId, cityId, sites: [siteId] })
  }
  return [...out.values()]
}

export function toView(deps: Pick<Deps, 'env'>, c: CaseFile, b: Board, ids: ShortIds, left: { jobs: number; /** Jobs that may start now, and more searches than that may be planned. */ places?: number }): CaseView {
  const live = c.taken.filter((j) => j.status === 'queued' || j.status === 'running')
  const usable = new Set(usableFacts(c).map((f) => f.id))
  // Not the stand-in for a site that lets nobody in.
  const searches = b.case.searches.filter((s) => s.at !== c.now)
  const busy = new Set(live.map((j) => j.siteId))
  const closed = closedSites(c)
  const why = (s: string | null) => s && s.replace(/\{(\w+):([^}]+)\}/g, (_, kind: string, id: string) => (kind === 'S' ? id : (kind === 'L' ? ids.listing : ids.fact).get(id) ?? '?'))
  // A later round starts anew. It is told what came before, or it would say that nobody ever asked.
  const daysAgo = (at: number) => Math.max(0, Math.round((c.now - at) / DAY))
  const earlier = c.history.filter((j) => c.searching && j.createdAt < c.round.since && j.finishedAt !== null && (j.status === 'done' || j.status === 'failed'))
  const before = (siteId: string) => {
    const j = earlier.find((x) => x.kind === 'search_site' && x.siteId === siteId)
    return j && `asked ${daysAgo(j.finishedAt!)} days ago, ${j.outcome === 'none' ? 'nobody' : j.outcome === 'found' ? 'showed somebody' : isShutBy(j.outcome) ? SHUT_WORDS[j.outcome] : 'no answer'}`
  }
  const webBefore = earlier.find((x) => x.kind === 'web_search')
  const jobOf = (x: FrontierSearch) => c.jobs.find((j) => j.kind === 'search_site' && j.siteId === x.siteId && j.nameId === x.nameId && j.cityId === x.cityId && j.finishedAt === x.at)
  const keptIn = (j: IntentDetailRecord | undefined) => (j?.detail as JobDetail | null | undefined)?.kept
  const showed = (x: FrontierSearch) => {
    const j = jobOf(x)
    return j?.outcome !== 'found' ? 'nobody' : keptIn(j) === 0 ? 'nobody who fits' : 'found somebody'
  }
  const full = (id: string, mine: readonly FrontierSearch[]) => {
    const site = getSite(id)
    return !!site && new Set(mine.map((x) => `${x.nameId}|${x.cityId}`)).size >= searchesThere(deps, site)
  }
  /** Said elsewhere already: a site with nobody under its site, a question under its listing. Of what was refused, the last few are enough. */
  const refused = c.jobs.filter((j) => j.status === 'refused' && j.kind).sort((a, z) => (z.finishedAt ?? 0) - (a.finishedAt ?? 0)).slice(0, 3)
  const told = (j: IntentDetailRecord) => (j.kind === 'search_site' && j.status === 'done' && (j.outcome === 'none' || keptIn(j) === 0)) || (j.kind === 'ask_person' && j.status === 'done') || (j.status === 'refused' && (!refused.includes(j) || j.outcome === 'busy'))
  const missing = (l: ListingRecord) => (l.missing ?? []).map((m) => `${m.kind} (${m.from})`)
  return {
    name: nameCommonness(c.legalName),
    facts: c.facts.filter((f) => usable.has(f.id)).map((f) => ({ id: ids.fact.get(f.id)!, kind: f.kind, role: f.role, standing: f.standing, seenOn: [...new Set(f.sources.flatMap((s) => (s.siteId ? [s.siteId] : [])))], ...(f.kind === 'name' && !nameParts(f.text!)?.middle.length ? { note: 'no middle name' } : f.kind === 'relative' && f.standing !== 'given' ? { note: 'not for web searches' } : {}) })),
    sites: byAnswers(b.case.sites, (s) => s.answerRate).map((s) => {
      const mine = searches.filter((x) => x.siteId === s.id)
      const shut = closed.get(s.id) ?? (isShut(mine.at(-1)?.end) ? 'refused' : null)
      const rate = s.answerRate
      return {
        id: s.id,
        state: busy.has(s.id) ? 'busy' as const : shut ? 'closed' as const : !c.round.siteIds.includes(s.id) ? 'other_round' as const : !s.searchable ? 'not_searchable' as const : full(s.id, mine) ? 'full' as const : mine.length ? 'searched' as const : 'ready' as const,
        ...(shut && !busy.has(s.id) ? { shut: SHUT_WORDS[shut] } : {}),
        ...(getSite(s.id) && searchesThere(deps, getSite(s.id)!) === 1 ? { once: true } : {}),
        takes: s.takesPlace ? 'name_and_city' as const : 'name' as const,
        ...(c.history.some((j) => j.kind === 'hand_over_search' && j.siteId === s.id && j.status === 'done') ? { handed: true } : {}),
        ...(c.round.siteIds.includes(s.id) && before(s.id) ? { before: before(s.id)! } : {}),
        answers: rate === null ? 'unknown' as const : rate >= 0.7 ? 'often' as const : rate >= 0.3 ? 'sometimes' as const : 'rarely' as const,
        searches: mine.map((x) => `${ids.fact.get(x.nameId) ?? '?'}${x.cityId ? `+${ids.fact.get(x.cityId) ?? '?'}` : ''} ${x.end === 'answered' ? showed(x) : isShutBy(jobOf(x)?.outcome ?? null) ? SHUT_WORDS[jobOf(x)!.outcome as ShutBy] : x.end.replace(/_/g, ' ')}`),
      }
    }),
    listings: c.listings.filter((l) => l.status !== 'rejected' && !l.ruledOut).map((l) => {
      const g = listingGaps({ facts: l.facts ?? [], missing: l.missing ?? [] })
      const s = b.case.listings.find((x) => x.id === l.id)!
      return {
        id: ids.listing.get(l.id)!, siteId: l.siteId,
        state: l.status === 'removed' ? 'gone' : l.approved ? 'theirs (they said so)' : l.verdict === 'match' ? `sure match, ${s.question === 'open' ? 'asked, no answer yet' : 'not asked yet'}` : `possibly theirs, ${s.question === 'open' ? 'asked, no answer yet' : 'not asked yet'}`,
        agrees: [...g.agrees, ...g.hints.map((h) => `${h} (hint)`)], conflicts: g.conflicts, missing: missing(l),
        seen: l.engine === FROM_PERSON ? 'given_by_the_person' as const : l.engine ? 'search_engine_only' as const : s.pageRead ? 'own_page_read' as const : 'on_the_site' as const,
        ...(!l.approved && !s.pageRead && (s.openFailures > 0 || (s.awayUntil ?? 0) > c.now || closed.has(l.siteId)) ? { shut: true } : {}),
        opened: c.pageLooks.filter((x) => x.listingId === l.id && x.outcome !== 'shown').length,
        removal: sayRemoval(l, s, c),
      }
    }),
    open: [
      ...[...b.removal, ...unplanned(c, b.open)].map((d) => ({ id: ids.direction.get(d.key), kind: d.kind as string, reason: d.reason === 'never_searched' && before(d.siteId) ? 'search_again' : (d.reason as string), siteId: d.siteId, nameId: d.nameId && (ids.fact.get(d.nameId) ?? null), cityId: d.cityId && (ids.fact.get(d.cityId) ?? null), listingId: d.listingId && (ids.listing.get(d.listingId) ?? null) })),
      ...b.web.map((w) => ({ id: ids.direction.get(w.direction.key), kind: sayQuery(w.query, ids), reason: 'plain_query', siteId: '', nameId: null, cityId: null, listingId: null })),
    ].flatMap((d) => (d.id ? [{ ...d, id: d.id }] : [])),
    running: live.map((j) => `${sayJob(j, ids)}${j.runAfter > c.now + HOUR ? ` (in ${Math.max(1, Math.round((j.runAfter - c.now) / DAY))} days)` : ''}`),
    removal: c.removal.state === 'on' && !c.removal.model ? 'yes, but the money for forms and links is used up for now' : REMOVAL_WORDS[c.removal.state],
    recent: c.jobs.filter((j) => j.finishedAt !== null && !told(j)).sort((a, z) => z.finishedAt! - a.finishedAt!).slice(0, RECENT).map((j) => ({ what: sayJob(j, ids), result: [j.status === 'done' ? j.outcome : `${j.status}: ${j.outcome}`, why((j.detail as JobDetail | null)?.said ?? null)].filter(Boolean).join('. '), why: j.status === 'refused' ? null : why(j.why), ...(c.searching && j.status !== 'refused' && j.finishedAt! > c.round.lastWakeAt ? { fresh: true } : {}) })),
    web: { state: !c.searching ? 'between_rounds' : c.web.standing === 'on' ? 'on' : c.web.standing, left: Math.max(0, deps.env.investigator.web.perRound - c.web.used), ...(webBefore ? { before: daysAgo(webBefore.finishedAt!) } : {}), engines: c.web.engines.map((e) => ({ name: WEB_ENGINE_NAMES[e.id], state: !e.ready ? 'resting' : e.pauses ? 'pausing' : 'ready' })) },
    ...(left.places === undefined ? {} : { plan: grouped(c.plan).map((g) => ({ nameId: ids.fact.get(g.nameId) ?? '?', cityId: g.cityId && (ids.fact.get(g.cityId) ?? '?'), sites: g.sites })) }),
    left: { ...left, questions: Math.max(0, QUESTIONS - b.case.listings.filter((l) => l.question === 'open').length) },
  }
}

/** The site of the catalog a search engine's result is on, when we may work with it. */
export function siteOfHost(host: string | null): PeopleSearchSite | null {
  const s = host ? siteForHost(host.toLowerCase().replace(/^www\./, '')) : undefined
  return s?.active ? s : null
}

/** An https address below the front page of one of the site's own domains. */
export function onSite(url: string, site: PeopleSearchSite): boolean {
  try {
    const u = new URL(url)
    const h = u.hostname.toLowerCase()
    return u.protocol === 'https:' && u.pathname.length > 1 && site.domains.some((d) => h === d || h.endsWith(`.${d}`))
  } catch {
    return false
  }
}
