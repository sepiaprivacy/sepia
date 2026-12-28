// A search engine query, and what its results show. Pure code.
//
// Whoever composes a query (the lead, a model) names facts of the case by id and never sees a value. Code checks the
// query, fills in the person's own text and quotes it, so nothing outside the case can be searched. Every query is about
// the person: a relative or a city can only narrow it.
//
// A result is what the engine showed, not what the site shows. It can make a listing "possibly you" and give its
// address; it never proves "this is you" and never "gone".

import type { Direction, FactStanding } from './frontier.ts'
import { doubleSurname, isRelativeName, nameParts, normalizeText, toStateCode, type MatchCandidate, type NameParts } from './match.ts'

export const WEB_SPELLINGS = ['as_given', 'first_last', 'middle_initial', 'last_first', 'double_surname'] as const
export type WebSpelling = (typeof WEB_SPELLINGS)[number]
/** Plain words a query may add. A fixed list, so that no free text of a model ever reaches an engine. */
export const WEB_WORDS = ['address', 'age', 'phone', 'relatives', 'lives', 'public records', 'people search', 'background check'] as const
export type WebWord = (typeof WEB_WORDS)[number]

/** Ids and fixed words only. */
export interface WebQuery {
  name: string
  spelling: WebSpelling
  /** Facts that must all be on the page. */
  all: string[]
  /** Facts of which one must be: ("Reno, NV" OR "Salem, OR"). */
  any: string[]
  /** Only these sites of the catalog. None: the open web. */
  sites: string[]
  /** Not these sites. */
  notSites: string[]
  words: WebWord[]
}

/** A fact as the query code needs it. */
export interface QueryFact {
  id: string
  kind: 'name' | 'city' | 'birth_year' | 'suffix' | 'relative' | 'phone' | 'email'
  role: 'legal' | 'other' | 'current' | 'past' | null
  standing: FactStanding
  text: string | null
  region?: string | null
}
export interface QuerySite {
  id: string
  domains: readonly string[]
}

export const WEB_QUERY_LIMITS = { all: 3, any: 4, sites: 6, notSites: 6, words: 2, length: 380 } as const

export type WebQueryRefusal =
  | 'unknown_fact' | 'not_a_name' | 'relative_as_person' | 'kind_not_shared' | 'relative_not_given' | 'unknown_site' | 'too_many_parts' | 'too_wide' | 'lead_needs_anchor' | 'cannot_be_spelled' | 'too_long'

const DAY = 86_400_000

/** A value inside quotes: nothing in it can end the quote or act as an operator. */
const quoted = (s: string) => `"${s.replace(/["“”„<>()|\\]/g, ' ').replace(/\s+/g, ' ').trim()}"`

const initialOf = (p: NameParts) => p.middle[0]?.[0]?.toUpperCase()

/** The name as it is searched for in this spelling. Null: this name cannot be spelled that way. */
export function spellName(name: string, spelling: WebSpelling): string | null {
  const p = nameParts(name)
  if (!p?.typed.first || !p.typed.last) return null
  const { first, last, full } = p.typed
  switch (spelling) {
    case 'as_given':
      return full
    case 'first_last':
      return `${first} ${last}`
    case 'middle_initial': {
      const m = initialOf(p)
      return m ? `${first} ${m} ${last}` : null
    }
    case 'last_first':
      return `${last}, ${first}`
    case 'double_surname': {
      const d = doubleSurname(name)
      return d ? `${d.first} ${d.last}` : null
    }
  }
}

function factTerm(f: QueryFact, now: number): string | null {
  if (!f.text) return null
  if (f.kind === 'city') {
    const state = toStateCode(f.region) ?? f.region
    return quoted(state ? `${f.text}, ${state}` : f.text)
  }
  if (f.kind === 'relative') {
    const p = nameParts(f.text)
    return p ? quoted(`${p.typed.first} ${p.typed.last}`) : null
  }
  if (f.kind === 'birth_year') {
    const age = new Date(now).getUTCFullYear() - Number(f.text)
    // Before their birthday they are a year younger.
    return age > 1 && age < 120 ? `("age ${age}" OR "age ${age - 1}")` : null
  }
  return null
}

export interface ComposedQuery {
  text: string
  /** The person's name as it was searched. */
  name: string
  /** The place it asked for, when it asked for one. */
  place: string | null
}

/** Checks a query and writes it out. A refusal says which rule it broke, as a word the lead can act on. */
export function composeWebQuery(q: WebQuery, facts: readonly QueryFact[], sites: readonly QuerySite[], o: { commonName: boolean; now?: number }): { ok: true; query: ComposedQuery } | { ok: false; why: WebQueryRefusal } {
  const no = (why: WebQueryRefusal) => ({ ok: false as const, why })
  const now = o.now ?? Date.now()
  const byId = new Map(facts.filter((f) => f.standing !== 'rejected' && f.text).map((f) => [f.id, f]))
  const name = byId.get(q.name)
  if (!name) return no('unknown_fact')
  // Relatives are compared with, never looked up.
  if (name.kind === 'relative') return no('relative_as_person')
  // Also when a page gave a relative's name as another name of the person. What the person calls themselves stays theirs.
  if (name.kind === 'name' && name.standing !== 'given' && isRelativeName(name.text!, facts.flatMap((f) => (f.kind === 'relative' && f.standing !== 'rejected' && f.text ? [f.text] : [])))) return no('relative_as_person')
  if (name.kind !== 'name') return no('not_a_name')
  const [all, any] = [[...new Set(q.all)], [...new Set(q.any)].filter((id) => !q.all.includes(id))]
  if (all.length > WEB_QUERY_LIMITS.all || any.length > WEB_QUERY_LIMITS.any || q.sites.length > WEB_QUERY_LIMITS.sites || q.notSites.length > WEB_QUERY_LIMITS.notSites || q.words.length > WEB_QUERY_LIMITS.words) return no('too_many_parts')
  const used = [...all, ...any].map((id) => byId.get(id))
  if (used.some((f) => !f)) return no('unknown_fact')
  if (used.some((f) => f!.kind === 'name')) return no('not_a_name')
  // A phone number or an email address is not given to a search engine.
  if (used.some((f) => !['city', 'relative', 'birth_year'].includes(f!.kind))) return no('kind_not_shared')
  // Nor is a relative whom only a listing shows: the person said yes to the relatives they named themselves.
  if (used.some((f) => f!.kind === 'relative' && f!.standing !== 'given')) return no('relative_not_given')
  const byName = new Map(sites.map((s) => [s.id, s]))
  if ([...q.sites, ...q.notSites].some((id) => !byName.has(id))) return no('unknown_site')
  if (o.commonName && !used.length) return no('too_wide')
  // A name that only a listing showed may be somebody else's: it is searched beside something the person confirmed.
  if (name.standing === 'lead' && !used.some((f) => f!.standing !== 'lead')) return no('lead_needs_anchor')
  const spelled = spellName(name.text!, q.spelling)
  if (!spelled) return no('cannot_be_spelled')
  const terms = [all, any].map((ids) => ids.map((id) => factTerm(byId.get(id)!, now)))
  if (terms.flat().some((t) => !t)) return no('cannot_be_spelled')
  const or = (xs: string[]) => (xs.length > 1 ? `(${xs.join(' OR ')})` : (xs[0] ?? ''))
  const domain = (id: string) => byName.get(id)!.domains[0]!
  const text = [
    quoted(spelled),
    ...(terms[0] as string[]),
    or(terms[1] as string[]),
    ...q.words.filter((w) => WEB_WORDS.includes(w)).map((w) => (w.includes(' ') ? `"${w}"` : w)),
    or([...new Set(q.sites)].map((id) => `site:${domain(id)}`)),
    ...[...new Set(q.notSites)].map((id) => `-site:${domain(id)}`),
  ].filter(Boolean).join(' ')
  if (text.length > WEB_QUERY_LIMITS.length) return no('too_long')
  const city = used.find((f) => f!.kind === 'city')
  return { ok: true, query: { text, name: spelled, place: city ? [city.text, city.region].filter(Boolean).join(', ') : null } }
}

/** The same query is the same key, whatever order its parts were named in. Ids only. */
export function webQueryKey(q: WebQuery): string {
  const list = (xs: readonly string[]) => [...new Set(xs)].sort().join(',') || '-'
  return ['web_search', q.name, q.spelling, list(q.all), list(q.any), list(q.sites), list(q.notSites), list(q.words)].join('|')
}

/**
 * Can this query bring anything an earlier one did not? Not when it has the same words (another order, another way to spell the same
 * name, a plain word on top), and not when it only narrows a query that nothing on the page fitted. A new fact, another part of the
 * name or other sites make it a new question. `nameText`: the text of the name facts, by id.
 */
export function webAddsNothing(q: WebQuery, earlier: readonly { query: WebQuery; empty: boolean }[], nameText: (id: string) => string | null): boolean {
  const words = (x: WebQuery) => normalizeText(spellName(nameText(x.name) ?? '', x.spelling) ?? '').split(' ').filter(Boolean)
  const within = (a: readonly string[], b: readonly string[]) => a.every((x) => b.includes(x))
  const same = (a: readonly string[], b: readonly string[]) => within(a, b) && within(b, a)
  /** One of one is that one. */
  const plain = (x: WebQuery) => (x.any.length === 1 ? { ...x, all: [...x.all, ...x.any], any: [] } : x)
  const mine = words(q)
  q = plain(q)
  return earlier.some(({ query, empty }) => {
    const p = plain(query)
    const theirs = words(p)
    if (!mine.length || !theirs.length) return false
    if (same(theirs, mine) && same(p.all, q.all) && same(p.any, q.any) && same(p.sites, q.sites) && same(p.notSites, q.notSites)) return true
    // The open web says little about one site: a query with `site:` after it is a new one.
    const sites = p.sites.length ? q.sites.length > 0 && within(q.sites, p.sites) : !q.sites.length
    const any = !p.any.length || q.all.some((x) => p.any.includes(x)) || (q.any.length > 0 && within(q.any, p.any))
    return empty && within(theirs, mine) && within(p.all, q.all) && any && sites && within(p.notSites, q.notSites)
  })
}

/** The site id under which the jobs of all engines run, so that only one web search is out at a time. */
export const WEB = 'web'

export function webDirection(q: WebQuery, rank = 3500): Direction {
  return { key: webQueryKey(q), kind: 'web_search', reason: 'web_lead', siteId: WEB, nameId: q.name, cityId: null, listingId: null, visitsSite: true, needsModel: false, rank }
}

const query = (q: Partial<WebQuery> & { name: string }): WebQuery => ({ spelling: 'first_last', all: [], any: [], sites: [], notSites: [], words: [], ...q })

/**
 * The queries for when no lead can compose them: the name where they live on the sites that turn us away, the same on the
 * open web, their earlier cities, then their other names. `closed`: the ids of sites our browser is not let into.
 */
export function plainWebQueries(facts: readonly QueryFact[], closed: readonly string[]): WebQuery[] {
  const good = facts.filter((f) => f.standing === 'given' || f.standing === 'proven')
  const legal = good.find((f) => f.kind === 'name' && f.role === 'legal')
  if (!legal) return []
  const cities = good.filter((f) => f.kind === 'city')
  const home = cities.find((c) => c.role === 'current') ?? cities[0]
  const past = cities.filter((c) => c !== home).slice(0, WEB_QUERY_LIMITS.any)
  const place = home ? [home.id] : good.filter((f) => f.kind === 'birth_year').map((f) => f.id)
  const out: WebQuery[] = []
  for (let i = 0; i < closed.length; i += WEB_QUERY_LIMITS.sites) out.push(query({ name: legal.id, all: place, sites: closed.slice(i, i + WEB_QUERY_LIMITS.sites) }))
  out.push(query({ name: legal.id, all: place }))
  if (past.length) out.push(query({ name: legal.id, any: past.map((c) => c.id) }))
  for (const n of good.filter((f) => f.kind === 'name' && f !== legal)) if (cities.length) out.push(query({ name: n.id, any: [home, ...past].filter((c) => !!c).slice(0, WEB_QUERY_LIMITS.any).map((c) => c.id) }))
  return out
}

// ───────────── what came back ─────────────

/** One result as the engine showed it. */
export interface ShownResult {
  title: string
  snippet: string
  url: string | null
  host: string | null
}

export interface ReadResult {
  /** `person`: about one person with the name. `list`: a page of several. `other`: not about the name. */
  about: 'person' | 'list' | 'other'
  /** What the title and snippet say about that person, for `matchListing(…, { searchResultOnly: true })`. */
  candidate: MatchCandidate | null
  /** The site reads like one that lists people. */
  peopleSearch: boolean
}

const AGE = /\bage[ds]?:?\s*(\d{2,3})\b|\b(\d{2,3})[\s-]*(?:years?|yrs?)[\s-]*old\b/gi
const PLACE = /\b([A-Z][A-Za-z.'’-]*(?: [A-Z][A-Za-z.'’-]*){0,3}),\s*([A-Z]{2}|[A-Z][a-z]+(?: [A-Z][a-z]+)?)\b/g
const MANY = /\b\d[\d,.]*\+? (?:\w+ ){0,2}(?:people|persons|records|results|profiles|matches|listings|individuals|others)\b|\bpeople (?:named|with the name)\b|\b(?:phone|people|name) directory\b|\bfind (?:people|anyone)\b.*\bnamed\b|\bfound \d+\b/i
const SIGNS = [/\bage[ds]? \d{2}\b|\b\d{2} years old\b/i, /\bphone(?: numbers?)?\b/i, /\baddress(?:es)?\b/i, /\brelatives?\b|\brelated to\b|\bfamily members\b|\bassociates\b/i, /\bbackground (?:check|report)s?\b/i, /\bpublic records?\b/i, /\b(?:lives|lived|resides|living) in\b/i]
/** Words that stand between a first and a last name without being a middle name. */
const NOT_A_MIDDLE_NAME = new Set(['and', 'or', 'the', 'of', 'in', 'to', 'with', 'for', 'vs', 'age', 'mr', 'mrs', 'ms', 'dr', 'see', 'is', 'by', 'from', 'at'])
const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv'])

/** The name as the text shows it, with a middle name and a Jr or Sr when it has them. Null: it is not there. */
function shownName(text: string, name: string): string | null {
  const p = nameParts(name)
  if (!p) return null
  const words = normalizeText(text).split(' ')
  const last = p.last.flatMap((x) => x.split('-'))
  const lastAt = (i: number) => last.every((w, k) => words[i + k] === w)
  const cap = (w: string) => w[0]!.toUpperCase() + w.slice(1)
  let plain: string | null = null
  for (let i = 0; i < words.length; i++) {
    if (words[i] === p.first) {
      for (let gap = 0; gap <= 2; gap++) {
        const middle = words.slice(i + 1, i + 1 + gap)
        if (!lastAt(i + 1 + gap)) continue
        if (middle.some((m) => NOT_A_MIDDLE_NAME.has(m) || /\d/.test(m))) continue
        const after = words[i + 1 + gap + last.length]
        const shown = [cap(p.first), ...middle.map(cap), p.typed.last, ...(after && SUFFIX.has(after) ? [cap(after)] : [])].join(' ')
        // The fullest way it is written says the most.
        if (middle.length || (after && SUFFIX.has(after))) return shown
        plain ??= shown
      }
    }
    if (lastAt(i) && words[i + last.length] === p.first) {
      const m = words[i + last.length + 1]
      const initial = m && m.length === 1 && /[a-z]/.test(m) ? [m.toUpperCase()] : []
      const shown = [cap(p.first), ...initial, p.typed.last].join(' ')
      if (initial.length) return shown
      plain ??= shown
    }
  }
  return plain
}

/** Reads one result, by plain code: only what literally stands in the title and the snippet. */
export function readResult(r: ShownResult, person: { names: readonly string[]; relatives: readonly string[] }): ReadResult {
  const text = `${r.title} · ${r.snippet}`
  const peopleSearch = SIGNS.filter((s) => s.test(text)).length >= 2
  // The title says whom the page is about. The snippet may mention them among others.
  const name = person.names.map((n) => shownName(r.title, n)).find((n) => n) ?? person.names.map((n) => shownName(r.snippet, n)).find((n) => n) ?? null
  if (!name) return { about: 'other', candidate: null, peopleSearch }
  const ages = [...new Set([...text.matchAll(AGE)].map((m) => Number(m[1] ?? m[2])).filter((a) => a >= 1 && a <= 115))]
  // Two ages a year apart are one person read twice; more is a page of several people.
  const several = ages.length > 2 || (ages.length === 2 && Math.abs(ages[0]! - ages[1]!) > 1)
  if (several || MANY.test(text)) return { about: 'list', candidate: null, peopleSearch }
  const words = ` ${normalizeText(text)} `
  const locations = [...new Set([...text.matchAll(PLACE)].filter((m) => toStateCode(m[2])).map((m) => `${m[1]}, ${toStateCode(m[2])}`))]
  const relatives = person.relatives.filter((rel) => {
    const p = nameParts(rel)
    return !!p && words.includes(` ${normalizeText(`${p.typed.first} ${p.typed.last}`)} `)
  })
  return { about: 'person', candidate: { name, age: ages[0] ?? null, locations, relatives, phones: [] }, peopleSearch }
}

const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu'])
/** Places where people write about themselves or are written about. Not sites to ask for a removal. */
const NOT_PEOPLE_SEARCH = new Set(['linkedin', 'facebook', 'instagram', 'twitter', 'x', 'tiktok', 'youtube', 'pinterest', 'reddit', 'wikipedia', 'wikidata', 'imdb', 'amazon', 'google', 'bing', 'yahoo', 'medium', 'github', 'legacy', 'ancestry', 'findagrave', 'yelp'])

/**
 * The domain of a site we do not know, to keep for staff. Null for one that is no candidate, and for one whose own name
 * holds a word of the person's or a relative's name: that domain would say who was searched for.
 */
export function unknownSiteDomain(host: string | null, people: readonly string[]): string | null {
  const parts = (host ?? '').toLowerCase().replace(/^www\./, '').split('.').filter(Boolean)
  if (parts.length < 2 || !parts.every((p) => /^[a-z0-9-]+$/.test(p)) || /^\d+$/.test(parts.at(-1)!)) return null
  const two = parts.length > 2 && parts.at(-1)!.length === 2 && SECOND_LEVEL.has(parts.at(-2)!)
  const domain = parts.slice(two ? -3 : -2)
  const own = domain[0]!
  if (NOT_PEOPLE_SEARCH.has(own) || ['gov', 'edu', 'mil'].some((t) => domain.slice(1).includes(t))) return null
  const words = people.flatMap((n) => normalizeText(n).split(' ')).filter((w) => w.length > 2)
  return words.some((w) => own.replace(/-/g, '').includes(w)) ? null : domain.join('.')
}

/** Does anything on the page fit the query? An engine that answers with something else has not answered. */
export function pageFits(read: readonly { about: ReadResult['about']; siteId: string | null }[], sites: readonly string[]): boolean {
  return read.some((r) => r.about !== 'other' && (!sites.length || (r.siteId !== null && sites.includes(r.siteId))))
}

/** How long an engine rests after it turned the browser away, at least. In the round it happened in, it always rests. */
export const ENGINE_REST_MS = DAY / 4
