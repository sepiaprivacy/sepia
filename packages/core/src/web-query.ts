// A search engine query, and what its results show. Pure code.
//
// Whoever composes a query (the lead, a model) names facts of the case by id and never sees a value. Code checks the
// query, fills in the person's own text and quotes it, so nothing outside the case can be searched. Every query is about
// the person: a relative or a city can only narrow it.
//
// A result is what the engine showed, not what the site shows. It can make a listing "possibly you" and give its
// address; it never proves "this is you" and never "gone".

import type { Direction, FactStanding } from './frontier.ts'
import { doubleSurname, isRelativeName, nameParts, namesState, nameStrength, normalizeText, toStateCode, type MatchCandidate, type NameParts } from './match.ts'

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

/** Among the searches the web comes first: it runs beside them, on hosts of its own, and holds none of them up. */
export function webDirection(q: WebQuery, rank = 4999): Direction {
  return { key: webQueryKey(q), kind: 'web_search', reason: 'web_lead', siteId: WEB, nameId: q.name, cityId: null, listingId: null, visitsSite: true, needsModel: false, rank }
}

const query = (q: Partial<WebQuery> & { name: string }): WebQuery => ({ spelling: 'first_last', all: [], any: [], sites: [], notSites: [], words: [], ...q })

/** Earlier cities, relatives and other names that get plain queries of their own, at most. */
const PLAIN = { past: 3, relatives: 2, names: 3 } as const

/**
 * The queries in the order they are worth asking, few words before many and one city at a time:
 *
 * 1. The name, the city where they live and the age on the open web. Pages that list people print an age, news about a namesake seldom does.
 * 2. The name and that city on the sites that are closed to us, six at a time.
 * 3. The same as the first for each earlier city, and on the first six closed sites.
 * 4. Clues: a relative they named, their other names.
 * 5. The name and the city alone. With a frequent name it brings mostly news and profiles, so it comes last.
 *
 * `closed`: the ids of sites that show us nothing, those that matter most first. `asked`: the queries of this round. A site they
 * named for the same name and city is left out, so that one more closed site does not bring a whole group up again.
 */
export function plainWebQueries(facts: readonly QueryFact[], closed: readonly string[], asked: readonly WebQuery[] = []): WebQuery[] {
  const good = facts.filter((f) => f.standing === 'given' || f.standing === 'proven')
  const legal = good.find((f) => f.kind === 'name' && f.role === 'legal')
  if (!legal) return []
  const cities = good.filter((f) => f.kind === 'city')
  const home = cities.find((c) => c.role === 'current') ?? cities[0]
  const past = cities.filter((c) => c !== home).slice(0, PLAIN.past)
  const age = good.filter((f) => f.kind === 'birth_year').slice(0, 1).map((f) => f.id)
  const place = home ? [home.id] : age
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x))
  const groups = (all: string[]): WebQuery[] => {
    const done = new Set(asked.filter((q) => q.name === legal.id && !q.any.length && same(q.all, all)).flatMap((q) => q.sites))
    const left = [...new Set(closed)].filter((id) => !done.has(id))
    return Array.from({ length: Math.ceil(left.length / WEB_QUERY_LIMITS.sites) }, (_, i) => query({ name: legal.id, all, sites: left.slice(i * WEB_QUERY_LIMITS.sites, (i + 1) * WEB_QUERY_LIMITS.sites) }))
  }
  const out = [query({ name: legal.id, all: home ? [home.id, ...age] : age }), ...groups(place)]
  for (const c of past) out.push(query({ name: legal.id, all: [c.id, ...age] }), ...groups([c.id]).slice(0, 1))
  // Only relatives the person named: no other is told to an engine.
  for (const r of good.filter((f) => f.kind === 'relative' && f.standing === 'given').slice(0, PLAIN.relatives)) out.push(query({ name: legal.id, all: [r.id] }))
  if (home) for (const n of good.filter((f) => f.kind === 'name' && f !== legal).slice(0, PLAIN.names)) out.push(query({ name: n.id, all: [home.id] }))
  if (home && age.length) out.push(query({ name: legal.id, all: [home.id] }))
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

/** "Over 65 years old" is no age. */
const AGE = /(?<!\b(?:over|under|than) )(?:\bage[ds]?:?\s*(\d{2,3})\b|\b(\d{2,3})[\s-]*(?:years?|yrs?)[\s-]*old\b)/gi
const BORN = /\bborn\b[^.\d]{0,20}(?:\d{1,2},? )?((?:19|20)\d{2})\b/i
// The state is only looked at, not taken: in "Cedar St, Reno, NV" the city is the second try.
const PLACE = /\b([A-Z][A-Za-z.'’-]*(?: [A-Z][A-Za-z.'’-]*){0,3}),\s*(?=([A-Z]{2}|[A-Z][a-z]+(?: [A-Z][a-z]+)?)\b)/g
/** Without a comma only in ordinary writing: in capitals "IN" and "OR" are words. */
const PLACE_BARE = /\b([A-Z][a-z.'’-]+(?: [A-Z][a-z.'’-]+){0,3}) (?=([A-Z]{2})\b)/g
const MANY = /\b\d[\d,.]*\+? (?:\w+ ){0,2}(?:people|persons|records|results|profiles|matches|listings|individuals|others)\b|\bpeople (?:named|with the name)\b|\b(?:phone|people|name) directory\b|\bfind (?:people|anyone)\b.*\bnamed\b|\bfound \d+\b/i
const SIGNS = [/\bage[ds]? \d{2}\b|\b\d{2} years old\b/i, /\bphone(?: numbers?)?\b/i, /\baddress(?:es)?\b/i, /\brelatives?\b|\brelated to\b|\bfamily members\b|\bassociates\b/i, /\bbackground (?:check|report)s?\b/i, /\bpublic records?\b/i, /\b(?:lives|lived|resides|living) in\b/i]
/** Words that stand between a first and a last name without being a middle name. */
const NOT_A_MIDDLE_NAME = new Set(['and', 'or', 'the', 'of', 'in', 'to', 'with', 'for', 'vs', 'age', 'mr', 'mrs', 'ms', 'dr', 'see', 'is', 'by', 'from', 'at'])
const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv'])
/** Words of titles and addresses that are no part of anybody's name. */
const PLAIN_WORDS = new Set(('a about address addresses age all and arrest associates background best check city contact county court criminal current details directory email emails family fast find for free ' +
  'full get history home house in info information is its lived lives living location locations lookup map more name names number numbers of official online page pages people person phone phones photos ' +
  'premium profile profiles property public real record records related relatives report reports resident residents results reverse search see site social state street the to true us usa view white who yellow zip').split(' '))
/** What follows, up to the end of the sentence, is about other people. */
const KIN = /\b(?:is |may be |possibly |also )*(?:related to|relatives?|family members?|family|associates?|associated with|married to|spouse|may know|knows|neighbou?rs?|roommates?)\b(?: (?:and associates|and relatives|include|includes|including|are|is|of|with))*:?/i
/** The end of a sentence or of a part of a snippet. A dot after an initial, "St." or "Jr." is none. */
const PARTS = /(?<!(?:^|[\s.])(?:[A-Za-z]|St|Ft|Mt|Jr|Sr|Dr|Mr|Mrs|Ms))\.(?=\s|$)|\s*[·•|…]\s*|\.{3}/
const CUT = /(?:…|\.{3})\s*$/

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

const firstOf = (text: string, names: readonly string[]) => names.map((n) => shownName(text, n)).find((n) => n) ?? null
const nameLike = (w: string) => /^\p{Lu}[\p{L}.'’-]*$/u.test(w) && !PLAIN_WORDS.has(normalizeText(w))

/** The words like a name that a title begins with: whom the page is about. Null: it begins with something else. */
function leadName(title: string): string | null {
  const words = title.replace(/^\W+/, '').split(/\s+/)
  while (words.length && PLAIN_WORDS.has(normalizeText(words[0]!))) words.shift()
  const run: string[] = []
  for (const raw of words) {
    const w = raw.replace(/['’]s$/i, '').replace(/[,:;?!)]+$/, '')
    if (!nameLike(w) || run.length === 4) break
    run.push(w)
    if (w !== raw) break
  }
  const name = run.join(' ')
  return run.length >= 2 && !namesState(name) && !toStateCode(run.at(-1)) ? name : null
}

/** What a result says of the person, and what it says of the people around them. */
function partsOf(text: string): { own: string; kin: string[] } {
  const own: string[] = []
  const kin: string[] = []
  const cut = CUT.test(text)
  const parts = text.split(PARTS)
  parts.forEach((part, i) => {
    const m = KIN.exec(part)
    own.push(m ? part.slice(0, m.index) : part)
    if (!m) return
    const names = part.slice(m.index + m[0].length).split(/,|;|&|\band\b/)
    // The last one may have lost its end.
    if (cut && !parts.slice(i + 1).some((x) => x.trim())) names.pop()
    kin.push(...names)
  })
  return { own: own.join(' · '), kin }
}

/** "Lives with Dana Reed, 71", "Also found: ...", "may be his son": whoever is spoken of after these, it is not the person alone. */
const WITH_OTHERS = /\b(?:(?:live|life|lived|living|lives|resid(?:e|es|ed|ing)|shares? (?:a |an )?(?:home|address|house)) with|also found|see also|others? (?:named|found)|(?:is|are|was|may be|might be|could be) (?:his|her|their)|(?:his|her|their) (?:son|daughter|wife|husband|spouse|partner|mother|father|parents?|brother|sister|child(?:ren)?|cousin|uncle|aunt))\b/i
const NO_SURNAME = new Set(('january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday apt suite unit route highway floor box ' +
  'street st avenue ave road rd drive dr lane ln boulevard blvd court ct place pl circle cir parkway pkwy inc llc university college school hospital company church').split(' '))

/** Where in the text somebody is named, and whether it is the person. */
function namedIn(text: string, names: readonly string[]): { at: number; end: number; mine: boolean }[] {
  const plain = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[\\s-]+')
  const parts = names.flatMap((n) => nameParts(n) ?? [])
  const mine = parts.flatMap(({ typed: { first, last } }) => [...text.matchAll(new RegExp(`(?<![\\p{L}'’-])(?:${plain(first)}(?:\\s+(?!(?:and|or|of|the|is|with|vs)\\b)[\\p{L}.'’-]+){0,2}?\\s+${plain(last)}|${plain(last)},?\\s+${plain(first)})(?![\\p{L}'’-])`, 'giu'))]).map((m) => ({ at: m.index, end: m.index + m[0].length, mine: true }))
  const inside = (i: number) => mine.some((m) => i >= m.at && i < m.end)
  const words = [...text.matchAll(/\S+/g)].map((m) => ({ at: m.index, end: m.index + m[0].length, raw: m[0], word: m[0].replace(/^[^\p{L}\d]+|[^\p{L}\d.]+$/gu, '').replace(/['’]s$/, '') }))
  const own = new Set(parts.flatMap((p) => normalizeText(`${p.typed.first} ${p.typed.last} ${p.middle.join(' ')}`).split(' ')))
  const lasts = new Set(parts.flatMap((p) => p.last))
  const state = (w: { word: string } | undefined) => !!w && !!toStateCode(w.word.replace(/\.$/, ''))
  const name = (w: (typeof words)[number] | undefined) => !!w && nameLike(w.word) && !inside(w.at) && !NO_SURNAME.has(normalizeText(w.word))
  const others: { at: number; end: number; mine: boolean }[] = []
  for (let i = 0; i < words.length; i++) {
    if (!name(words[i])) continue
    let j = i
    while (!/[,;:)]$/.test(words[j]!.raw) && name(words[j + 1]) && j - i < 3) j++
    const [run, next] = [words.slice(i, j + 1), words[j + 1]]
    const said = run.map((w) => w.word).join(' ')
    const place = (state(next) && !/^[a-z]/.test(next!.word)) || (run.length > 1 && state(run.at(-1))) || namesState(said) || !!toStateCode(said) || /^\d+$/.test(words[i - 1]?.word ?? '') || NO_SURNAME.has(normalizeText(next?.word ?? ''))
    // One word is a name when an age or "lives" follows it.
    const alone = run.length === 1 && said.replace(/\W/g, '').length > 1 && !own.has(normalizeText(said)) && (/^\(?\d{2}\)?[,.;:]?$/.test(next?.raw ?? '') || /^(?:is|was|lives|lived|resides|aged?)$/i.test(next?.word ?? ''))
    if (!place && (run.length > 1 || alone)) others.push({ at: words[i]!.at, end: words[j]!.end, mine: false })
    i = j
  }
  // The person's surname behind another first name, whatever the capitals.
  words.forEach((w, i) => {
    const before = words[i - 1]
    if (before && !inside(w.at) && lasts.has(normalizeText(w.word)) && /^[\p{L}'’.-]+$/u.test(before.raw) && !own.has(normalizeText(before.word)) && !PLAIN_WORDS.has(normalizeText(before.word)) && !NOT_A_MIDDLE_NAME.has(normalizeText(before.word))) others.push({ at: before.at, end: w.end, mine: false })
  })
  return [...mine, ...others].sort((a, b) => a.at - b.at || Number(b.mine) - Number(a.mine))
}

/**
 * The stretches of a text that speak of the person: from their name on up to the next name, and what follows without any name as long as nobody
 * else came up in between. `mine`: the page is known to be theirs before the first word. In doubt a stretch is left out: an age that is missing
 * costs a look at the page, and a stranger's age is a wrong answer.
 */
function aboutThem(text: string, names: readonly string[], mine: boolean): { text: string; mine: boolean } {
  const out: string[] = []
  for (const part of text.split(PARTS).flatMap((x) => x.split(/\s*;\s*/))) {
    const cuts = [KIN.exec(part), WITH_OTHERS.exec(part)].flatMap((m) => (m ? [m.index] : []))
    const cut = cuts.length ? Math.min(...cuts) : part.length
    const own = part.slice(0, cut)
    const named = namedIn(own, names)
    // What stands before the first name goes with that name ("At 71, Dana Reed ..."), and is the person's only when they were spoken of already.
    if (mine && named[0]?.mine !== false) out.push(own.slice(0, named[0]?.at ?? own.length))
    named.forEach((n, i) => {
      mine = n.mine
      if (mine) out.push(own.slice(n.at, named[i + 1]?.at ?? own.length))
    })
    if (cut < part.length && (WITH_OTHERS.test(part) || namedIn(part.slice(cut), names).length)) mine = false
  }
  return { text: out.join(' · '), mine }
}

function placesIn(text: string, names: readonly string[]): string[] {
  const mine = new Set(names.flatMap((n) => normalizeText(n).split(' ')))
  return [...text.matchAll(PLACE), ...text.matchAll(PLACE_BARE)].sort((a, b) => a.index - b.index).flatMap((m) => {
    const state = toStateCode(m[2])
    let words = m[1]!.split(' ')
    if (!state || (words.length > 1 && words.every((w) => mine.has(normalizeText(w))))) return []
    // "Jordan Brockway Reno, NV" and "Lives In Reno, NV": the city is what is left.
    while (words.length > 1 && (mine.has(normalizeText(words[0]!)) || PLAIN_WORDS.has(normalizeText(words[0]!)))) words = words.slice(1)
    return [`${words.join(' ')}, ${state}`]
  })
}

/** The ages printed for the person: "Age 46", "46 years old", and "Jordan Brockway, 46" right behind the name. */
function agesIn(text: string, name: string): number[] {
  const p = nameParts(name)!
  const plain = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const beside = new RegExp(`\\b${plain(p.typed.first)}(?: [A-Z][\\w.]*){0,2} ${plain(p.typed.last)}(?:,? (?:Jr|Sr|II|III|IV)\\.?)?(?:, | \\()(\\d{2})(?=\\)|,|\\s*[-–—|·]|\\s+(?:of|from|in)\\b|\\s*$)`, 'gi')
  return [...new Set([...[...text.matchAll(AGE)].map((m) => Number(m[1] ?? m[2])), ...[...text.matchAll(beside)].map((m) => Number(m[1]))].filter((a) => a >= 1 && a <= 115))]
}

/** What the address says: whom the page is about, where, and whether it is a page of everybody of that name. */
function readAddress(url: string | null, names: readonly string[]): { name: string | null; somebodyElse: boolean; list: boolean; place: string | null } {
  const nothing = { name: null, somebodyElse: false, list: false, place: null }
  let path: string[]
  try {
    path = new URL(url ?? '').pathname.split('/').filter(Boolean).map((s) => normalizeText(decodeURIComponent(s).replace(/_/g, ' ')))
  } catch {
    return nothing
  }
  const at = path.findIndex((s) => firstOf(s, names))
  if (at < 0) {
    const lasts = names.flatMap((n) => nameParts(n)?.last.at(-1) ?? [])
    const firsts = new Set(names.flatMap((n) => nameParts(n)?.first ?? []))
    const all = path.flatMap((s) => s.split(' '))
    const other = path.some((s) => {
      const w = s.split(' ')
      const i = w.findIndex((x) => lasts.includes(x))
      return i > 0 && w.slice(0, i).every((x) => /^[a-z]+$/.test(x) && !PLAIN_WORDS.has(x))
    })
    return { ...nothing, somebodyElse: other && !all.some((w) => firsts.has(w)) }
  }
  const surname = nameParts(names.find((n) => shownName(path[at]!, n))!)!.last.at(-1)!
  const rest = path[at]!.split(' ').slice(path[at]!.split(' ').lastIndexOf(surname) + 1)
  const place = (city: string[], state: string | undefined) => {
    const code = toStateCode(state)
    const fine = city.length > 0 && city.length <= 3 && city.every((w) => /^[a-z]{2,}$/.test(w) && !PLAIN_WORDS.has(w))
    return code && fine ? `${city.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ')}, ${code}` : null
  }
  const [next, after] = [path[at + 1]?.split(' ') ?? [], path[at + 2]?.split(' ') ?? []]
  return {
    name: firstOf(path[at]!, names), somebodyElse: false,
    list: ['name', 'names', 'directory', 'search', 'results'].includes(path[at - 1] ?? '') && !path.slice(at).some((s) => /\d/.test(s)),
    // jordan-brockway-reno-nv, jordan-brockway/reno-nv, jordan-brockway/nv/reno
    place: place(rest.slice(0, -1), rest.at(-1)) ?? place(next.slice(0, -1), next.at(-1)) ?? place(after, next.join(' ')),
  }
}

/**
 * Reads one result, by plain code: only what literally stands in the title, the snippet and the address. The title says whom the page is
 * about. When it names somebody else, the page is theirs, also when the snippet has the person among their relatives.
 */
export function readResult(r: ShownResult, person: { names: readonly string[]; relatives: readonly string[] }, now = Date.now()): ReadResult {
  const text = `${r.title} · ${r.snippet}`
  const peopleSearch = SIGNS.filter((s) => s.test(text)).length >= 2
  const nobody = (about: 'other' | 'list'): ReadResult => ({ about, candidate: null, peopleSearch })
  const { names } = person
  const lead = leadName(r.title)
  const theirs = !lead || names.some((n) => nameStrength(n, lead) > 0)
  const address = readAddress(r.url, names)
  let name = firstOf(partsOf(r.title).own, names)
  // "Dana Brockway, Jordan Brockway": a relative's page. "Reno Gazette: Jordan Brockway" is not.
  if (name && !theirs && (isRelativeName(lead!, person.relatives) || names.some((n) => nameParts(n)?.last.join(' ') === nameParts(lead!)?.last.join(' ')))) return nobody('other')
  if (!name) {
    if (!theirs || address.somebodyElse) return nobody('other')
    name = firstOf(partsOf(r.snippet).own, names) ?? address.name
    if (!name) return nobody('other')
    // A page about a house names everybody who lived there.
    if (/^\W*\d+ \p{L}/u.test(r.title)) return nobody('list')
  }
  const inTitle = agesIn(partsOf(r.title).own, name)
  const spread = (xs: readonly number[]) => (xs.length ? Math.max(...xs) - Math.min(...xs) : 0)
  // Two ages a year apart are one person read twice; more is a page of several people. A title with the name and one age is one
  // person's page, and other ages below it stand in a list of others: then the title alone counts.
  const single = !!firstOf(r.title, names) && inTitle.length > 0 && spread(inTitle) <= 1 && !MANY.test(r.title)
  const mixed = spread([...inTitle, ...agesIn(partsOf(r.snippet).own, name)]) > 1
  if (address.list || (!single && (mixed || MANY.test(text)))) return nobody('list')
  const { kin } = partsOf(mixed ? r.title : text)
  const title = aboutThem(r.title, names, !!address.name)
  const own = mixed ? title.text : `${title.text} · ${aboutThem(r.snippet, names, title.mine).text}`
  const ages = agesIn(own, name)
  const born = Number(BORN.exec(own)?.[1] ?? 0)
  const bornAge = new Date(now).getUTCFullYear() - born
  const shown = [...new Set(placesIn(own, names))]
  const words = ` ${normalizeText(mixed ? r.title : text)} `
  const known = person.relatives.filter((rel) => {
    const p = nameParts(rel)
    return !!p && words.includes(` ${normalizeText(`${p.typed.first} ${p.typed.last}`)} `)
  })
  const others = kin.map((k) => k.replace(/\(.*?\)|\d+/g, ' ').replace(/\s+/g, ' ').trim()).filter((k) => {
    const w = k.split(' ')
    return w.length >= 2 && w.length <= 4 && w.every(nameLike) && !!nameParts(k) && !names.some((n) => nameStrength(n, k) === 2) && !known.some((n) => nameStrength(n, k) > 0)
  })
  return {
    about: 'person', peopleSearch,
    candidate: { name, age: ages[0] ?? (born && bornAge > 0 && bornAge <= 115 ? bornAge : null), locations: shown.length || !address.place ? shown : [address.place], relatives: [...known, ...new Set(others)].slice(0, 12), phones: [] },
  }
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

// ───────────── whose turn it is ─────────────

/** How long an engine rests after it asked for a human check, at least. In the round it happened in, it always rests. */
export const ENGINE_REST_MS = DAY / 4
/** After its first "too many requests" (429) without a check. After a second one within `ENGINE_REST_MS` it rests that long. */
export const ENGINE_PAUSE_MS = DAY / 48
/** After two answers in a row that could not be read. */
export const ENGINE_UNREAD_MS = DAY / 96

/** One query that was sent, by anybody: `outcome` as the browser service said it. */
export interface EngineAsked {
  engine: string
  outcome: string
  at: number
  /** Without it a refusal counts as a flat one. */
  httpStatus?: number | null
}
export interface EngineTurn {
  engine: string
  /** Not to be asked before this. In the past: it may be asked now. */
  readyAt: number
  /** It turned us away or could not be read. False: only the pause between two queries. */
  rests: boolean
}

/**
 * Which engine to ask next, the best first. `asked`: every query of the last `ENGINE_REST_MS`, over all customers. The order of the setting
 * holds among those that may be asked now. One that was just asked gives way to the next, so the queries spread by themselves. Every refusal of the
 * last hours doubles the pause to that engine, up to eight times: it said that we ask too often.
 */
export function engineTurns(engines: readonly string[], asked: readonly EngineAsked[], o: { now: number; gapMs: number }): EngineTurn[] {
  const turns = engines.map((engine): EngineTurn => {
    const mine = asked.filter((a) => a.engine === engine && a.at > o.now - ENGINE_REST_MS && a.at <= o.now).sort((a, b) => a.at - b.at)
    const last = mine.at(-1)
    if (!last) return { engine, readyAt: 0, rests: false }
    const away = mine.filter((a) => a.outcome === 'blocked' || a.outcome === 'captcha_failed')
    const flat = away.filter((a) => a.outcome === 'captcha_failed' || a.httpStatus !== 429).at(-1)
    const rest = Math.max(
      flat ? flat.at + ENGINE_REST_MS : 0,
      away.length ? away.at(-1)!.at + (away.length > 1 ? ENGINE_REST_MS : ENGINE_PAUSE_MS) : 0,
      mine.length > 1 && mine.slice(-2).every((a) => a.outcome === 'failed') ? last.at + ENGINE_UNREAD_MS : 0,
    )
    const pause = last.at + o.gapMs * Math.min(8, 2 ** away.length)
    return { engine, readyAt: Math.max(rest, pause), rests: rest > o.now }
  })
  // Sorting is stable: those that may be asked now keep the order of the setting.
  return turns.sort((a, b) => Math.max(a.readyAt, o.now) - Math.max(b.readyAt, o.now))
}
