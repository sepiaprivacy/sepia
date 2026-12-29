// The rules of the benchmark against real sites (benchmark.ts): who may be searched for, how often a site may be visited, what is kept of an
// answer, and how two runs are compared. Pure code, so that every rule has a test.
//
// Real sites answer with real people. So only names that thousands share, or that nobody has, are ever searched for, and of what comes back
// only counts and fixed words are kept: no name, place, age, address, page text or picture.

import { composeWebQuery, nameParts, normalizeText, readResult, type QueryFact, type WebQuery } from '@sepia/core'
import { siteForHost, type PeopleSearchSite } from '@sepia/broker-data/people-search'
import type { SearchResult, WebSearchResult } from '@sepia/contracts'

// ───────────── who ─────────────

export interface Person {
  id: string
  name: string
  city: string
  region: string
  /** Beside the name in a web query only. Made up: they fit nobody in particular. */
  pastCity: string
  pastRegion: string
  birthYear: number
  relative: string
}

/** The only people the benchmark can ask for. A command-line option for any other name is left out on purpose. */
export const PEOPLE: readonly Person[] = [
  { id: 'smith', name: 'James Smith', city: 'Chicago', region: 'IL', pastCity: 'Peoria', pastRegion: 'IL', birthYear: 1970, relative: 'Mary Smith' },
  { id: 'garcia', name: 'Maria Garcia', city: 'Houston', region: 'TX', pastCity: 'Dallas', pastRegion: 'TX', birthYear: 1975, relative: 'Jose Garcia' },
  { id: 'miller', name: 'David Miller', city: 'Columbus', region: 'OH', pastCity: 'Dayton', pastRegion: 'OH', birthYear: 1965, relative: 'Susan Miller' },
  // Nobody has this name: what a site says when it has no one.
  { id: 'nobody', name: 'Zorvane Quillmorrow', city: 'Columbus', region: 'OH', pastCity: 'Dayton', pastRegion: 'OH', birthYear: 1970, relative: 'Ostrelle Quillmorrow' },
]

// ───────────── how often ─────────────

/** Over all runs of the last `days`. No option raises them. */
export const LIMITS = { days: 7, visitsPerSite: 6, engineQueries: 40, usd: 6, siteGapMs: 5 * 60_000, engineGapMs: 60_000 } as const

/** One line of the ledger. A visit is written down before it is made, so a run that breaks off has still counted it. */
export type Entry = { at: number; kind: 'site' | 'engine'; id: string } | { at: number; kind: 'cost'; id: string; usd: number }

export function parseLedger(text: string): Entry[] {
  // A line that cannot be read would be a visit nobody counts.
  return text.split('\n').filter((l) => l.trim()).map((l, i) => {
    try {
      return JSON.parse(l) as Entry
    } catch {
      throw new Error(`The ledger's line ${i + 1} cannot be read. Mend it by hand: it is what keeps the visits within the limits.`)
    }
  })
}

const recent = (ledger: readonly Entry[], now: number) => ledger.filter((e) => e.at > now - LIMITS.days * 86_400_000)

/** What is on one main domain is one site, also under two names (one of them lives on another's address). */
export function touches(site: PeopleSearchSite, all: readonly PeopleSearchSite[]): string[] {
  return [...new Set([site.id, ...all.filter((s) => site.domains.includes(s.domains[0]!) || s.domains.includes(site.domains[0]!)).map((s) => s.id)])]
}

export type Allowed = { ok: true; waitMs: number } | { ok: false; why: 'site_limit' | 'query_limit' | 'money_limit' }

export function spentUsd(ledger: readonly Entry[], now: number): number {
  return recent(ledger, now).reduce((n, e) => n + (e.kind === 'cost' ? e.usd : 0), 0)
}

/** `reserveUsd`: what this job and those under way may still cost. */
export function mayVisitSite(ledger: readonly Entry[], ids: readonly string[], now: number, reserveUsd: number): Allowed {
  const visits = recent(ledger, now).filter((e) => e.kind === 'site' && ids.includes(e.id))
  if (visits.length >= LIMITS.visitsPerSite) return { ok: false, why: 'site_limit' }
  if (spentUsd(ledger, now) + reserveUsd > LIMITS.usd) return { ok: false, why: 'money_limit' }
  return { ok: true, waitMs: Math.max(0, ...visits.map((v) => v.at + LIMITS.siteGapMs - now)) }
}

export function mayAskEngine(ledger: readonly Entry[], engine: string, now: number): Allowed {
  const asked = recent(ledger, now).filter((e) => e.kind === 'engine')
  if (asked.length >= LIMITS.engineQueries) return { ok: false, why: 'query_limit' }
  return { ok: true, waitMs: Math.max(0, ...asked.filter((e) => e.id === engine).map((e) => e.at + LIMITS.engineGapMs - now)) }
}

// ───────────── what happened on a site ─────────────

export const RESULTS = {
  answered: 'Answered',
  unread: 'Reached, we failed to read it',
  wants_something: 'Reached, wants something first',
  refused: 'Refused outright',
  check_at_door: 'Human check at the front door',
  check_after_search: 'Human check once the search was sent',
  our_side: 'Our own browser or model failed',
  not_visited: 'Not visited (a limit)',
} as const
export type Result = keyof typeof RESULTS

export interface SiteRecord {
  site: string
  result: Result
  /** A fixed word: never the page's or the model's. */
  why: string
  httpStatus: number | null
  nameSent: boolean
  placeSent: boolean
  /** People listed, and how many of them with an age, with a place, and with the place that was asked for. */
  listed: number
  withAge: number
  withPlace: number
  inCity: number
  /** Answered by plain code (0), or after this many steps of the model. */
  steps: number
  seconds: number
  usd: number | null
  /** Seconds from the start of the command to this answer. Means something only for a run made with one command. */
  doneAt?: number
}

/** What a site asks for before it shows anything, from words in the model's note. Only the fixed word leaves this function. */
export function wanted(notes: string): string {
  const found = ([
    ['agreement', /\bagree|terms|certif|fcra|consent|acknowledg/i], ['email', /e-?mail/i], ['payment', /\bpay|\bpaid|card\b|trial|subscri|purchase|checkout|\$/i], ['account', /sign[ -]?up|sign[ -]?in|log[ -]?in|account|regist|member/i],
  ] as const).filter(([, re]) => re.test(notes)).map(([w]) => w)
  return found.length ? found.join('+') : 'not_said'
}

export function siteRecord(site: string, person: Person, res: SearchResult | null): SiteRecord {
  const blank = { site, httpStatus: null, nameSent: false, placeSent: false, listed: 0, withAge: 0, withPlace: 0, inCity: 0, steps: 0, seconds: 0, usd: null }
  if (!res) return { ...blank, result: 'our_side', why: 'service_error' }
  const sent = res.proof?.nameSent ?? false
  const [result, why] = ((): [Result, string] => {
    if (res.reason) return ['our_side', res.reason]
    switch (res.outcome) {
      case 'found':
        return ['answered', res.listingsClosed ? `found_listings_${res.listingsClosed}` : 'found']
      case 'none':
        return ['answered', 'none']
      case 'captcha_failed':
        return [sent ? 'check_after_search' : 'check_at_door', res.why ?? 'words']
      case 'blocked':
        if (res.why === 'no_link' || res.why === 'left_site' || res.why?.startsWith('wants_')) return ['wants_something', res.why]
        // Without a sentence or a sign that code read on the page, "blocked" is the model's word for something in the way.
        return res.why || res.proof?.answer ? ['refused', res.why ?? 'words'] : ['wants_something', wanted(res.notes)]
      default:
        return ['unread', res.why ?? 'no_answer']
    }
  })()
  const city = normalizeText(person.city)
  return {
    ...blank, result, why, httpStatus: res.proof?.httpStatus ?? null, nameSent: sent, placeSent: !!res.proof?.searchedPlace,
    listed: res.candidates.length, withAge: res.candidates.filter((c) => c.age).length, withPlace: res.candidates.filter((c) => c.locations.length).length,
    inCity: res.candidates.filter((c) => c.locations.some((l) => normalizeText(l).startsWith(city))).length,
    steps: res.steps, seconds: res.seconds, usd: res.costUsd ?? null,
  }
}

// ───────────── web queries ─────────────

const FACTS = (p: Person): QueryFact[] => [
  { id: 'name', kind: 'name', role: 'legal', standing: 'given', text: p.name },
  { id: 'home', kind: 'city', role: 'current', standing: 'given', text: p.city, region: p.region },
  { id: 'past', kind: 'city', role: 'past', standing: 'given', text: p.pastCity, region: p.pastRegion },
  { id: 'born', kind: 'birth_year', role: null, standing: 'given', text: String(p.birthYear) },
  { id: 'kin', kind: 'relative', role: null, standing: 'given', text: p.relative },
]

/** Six sites that turn the cloud browser away, as in the first query of a round. */
export const CLOSED_SIX = ['fastpeoplesearch', 'truepeoplesearch', 'peoplefinders', 'radaris', 'familytreenow', 'whitepages'] as const

type Shape = { say: string; sites?: readonly string[] } & ({ q: Partial<WebQuery> } | { text: (p: Person, domains: string[]) => string })
const or = (domains: string[]) => `(${domains.map((d) => `site:${d}`).join(' OR ')})`

/** Ways to ask the same thing. Those with `q` are written out by the service's own code, those with `text` are tried beside them. */
export const SHAPES: Record<string, Shape> = {
  'six-sites': { say: 'name, "City, ST", six sites (what a round asks first)', q: { all: ['home'], sites: [...CLOSED_SIX] }, sites: CLOSED_SIX },
  'one-site': { say: 'name, "City, ST", one site', q: { all: ['home'], sites: ['fastpeoplesearch'] }, sites: ['fastpeoplesearch'] },
  open: { say: 'name, "City, ST", open web', q: { all: ['home'] } },
  'two-cities': { say: 'name, one of two cities, open web', q: { any: ['home', 'past'] } },
  age: { say: 'name, "City, ST", age, open web', q: { all: ['home', 'born'] } },
  relative: { say: 'name, "City, ST", a relative, open web', q: { all: ['home', 'kin'] } },
  everything: { say: 'name, two cities, age, a relative, six sites', q: { all: ['born', 'kin'], any: ['home', 'past'], sites: [...CLOSED_SIX] }, sites: CLOSED_SIX },
  words: { say: 'name, "City, ST", "people search", open web', q: { all: ['home'], words: ['people search'] } },
  'name-six-sites': { say: 'name alone, six sites', text: (p, d) => `"${p.name}" ${or(d)}`, sites: CLOSED_SIX },
  'loose-six-sites': { say: 'name, city without quotes, six sites', text: (p, d) => `"${p.name}" ${p.city} ${p.region} ${or(d)}`, sites: CLOSED_SIX },
  'loose-one-site': { say: 'name, city without quotes, one site', text: (p, d) => `"${p.name}" ${p.city} ${p.region} site:${d[0]}`, sites: ['fastpeoplesearch'] },
  'loose-open': { say: 'name, city without quotes, open web', text: (p) => `"${p.name}" ${p.city} ${p.region}` },
  'no-quotes': { say: 'no quotes at all, open web', text: (p) => `${p.name} ${p.city} ${p.region}` },
}

export function queryText(shape: string, p: Person, sites: readonly PeopleSearchSite[], now = Date.now()): string {
  const s = SHAPES[shape]
  if (!s) throw new Error(`No such query: ${shape}. There are ${Object.keys(SHAPES).join(', ')}`)
  if ('text' in s) return s.text(p, (s.sites ?? []).map((id) => sites.find((x) => x.id === id)!.domains[0]!))
  const made = composeWebQuery({ name: 'name', spelling: 'first_last', all: [], any: [], sites: [], notSites: [], words: [], ...s.q }, FACTS(p), sites, { commonName: true, now })
  if (!made.ok) throw new Error(`The service would not ask ${shape}: ${made.why}`)
  return made.query.text
}

export interface WebRecord {
  engine: string
  query: string
  outcome: WebSearchResult['outcome'] | 'our_side' | 'not_asked'
  why: string
  httpStatus: number | null
  /** Results shown, those that name the person, those about one person of that name, and those on a site we know. */
  shown: number
  fits: number
  onePerson: number
  known: number
  /** About one person, on a site we know, with an address that can be used: what a round can turn into a listing. */
  usable: number
  /** Did it keep to the sites that were asked for? Null when none were. */
  onWanted: number | null
  /** Known sites that came up: ids of the catalog. */
  sites: string[]
  seconds: number
  doneAt?: number
}

export function webRecord(engine: string, shape: string, p: Person, res: WebSearchResult | null): WebRecord {
  const blank = { engine, query: shape, httpStatus: null, shown: 0, fits: 0, onePerson: 0, known: 0, usable: 0, onWanted: null, sites: [], seconds: 0 }
  if (!res) return { ...blank, outcome: 'our_side', why: 'service_error' }
  if (res.reason) return { ...blank, outcome: 'our_side', why: res.reason, seconds: res.seconds }
  const read = res.results.map((r) => ({ r, site: r.host ? siteForHost(r.host) : undefined, about: readResult(r, { names: [p.name], relatives: [p.relative] }).about }))
  const wantedSites = SHAPES[shape]?.sites
  return {
    ...blank, outcome: res.outcome, why: res.why ?? '', httpStatus: res.proof?.httpStatus ?? null, seconds: res.seconds,
    shown: read.length, fits: res.results.filter((r) => r.fits).length, onePerson: read.filter((x) => x.about === 'person').length, known: read.filter((x) => x.site).length,
    usable: read.filter((x) => x.site && x.about === 'person' && x.r.url && ['exact', 'resolved', 'display'].includes(x.r.quality)).length,
    onWanted: wantedSites ? read.filter((x) => x.site && wantedSites.includes(x.site.id)).length : null,
    sites: [...new Set(read.flatMap((x) => (x.site ? [x.site.id] : [])))].sort(),
  }
}

// ───────────── a run, and two of them ─────────────

export interface Run {
  /** `person`: the id in PEOPLE. */
  label: string
  person: string
  commit: string
  model: string
  browser: string
  startedAt: string
  sites: SiteRecord[]
  web: WebRecord[]
}

/** Nothing that names anybody may be in a file. The last look before it is written: a leak stops the run instead. */
export function assertNobodyIn(run: Run, seen: readonly string[]): void {
  const text = ` ${normalizeText(JSON.stringify(run))} `
  const names = [...PEOPLE.flatMap((p) => [p.name, p.relative]), ...seen]
  for (const n of names) if (nameParts(n) && text.includes(` ${normalizeText(n)} `)) throw new Error('A name was about to be written into the results. Nothing was saved.')
}

export function totals(run: Run): Record<string, number> {
  const count = (r: Result) => run.sites.filter((s) => s.result === r).length
  const usd = run.sites.reduce((n, s) => n + (s.usd ?? 0), 0)
  const found = run.sites.filter((s) => s.listed && s.doneAt !== undefined).map((s) => s.doneAt!)
  return {
    sites: run.sites.length,
    ...Object.fromEntries((Object.keys(RESULTS) as Result[]).map((r) => [r, count(r)])),
    listed: run.sites.reduce((n, s) => n + s.listed, 0), minutes: Math.round(run.sites.reduce((n, s) => n + s.seconds, 0) / 6) / 10, usd: Math.round(usd * 1000) / 1000,
    firstFoundSeconds: found.length ? Math.min(...found) : 0,
    webQueries: run.web.filter((w) => w.outcome !== 'not_asked').length, webWithUsable: run.web.filter((w) => w.usable > 0).length, webUsable: run.web.reduce((n, w) => n + w.usable, 0),
  }
}

const RANK: Record<Result, number> = { answered: 3, wants_something: 2, unread: 1, check_after_search: 0, check_at_door: 0, refused: 0, our_side: 0, not_visited: 0 }
export interface Change {
  site: string
  before: string
  after: string
  /** `luck`: the site itself opened or closed its door. It does that from day to day, whatever our code does. */
  verdict: 'better' | 'worse' | 'luck' | 'other'
}

/** Only sites that both runs visited: a site left out for a limit says nothing. */
export function compare(a: Run, b: Run): { changes: Change[]; both: number; onlyOne: string[]; totals: { what: string; before: number; after: number }[] } {
  const visited = (r: Run) => new Map(r.sites.filter((s) => s.result !== 'not_visited' && s.result !== 'our_side').map((s) => [s.site, s]))
  const [x, y] = [visited(a), visited(b)]
  const both = [...x.keys()].filter((k) => y.has(k)).sort()
  const say = (s: SiteRecord) => `${s.result} (${s.why})`
  const door = (r: Result) => r === 'refused' || r === 'check_at_door' || r === 'check_after_search'
  const changes = both.flatMap((site): Change[] => {
    const [p, q] = [x.get(site)!, y.get(site)!]
    if (p.result === q.result && p.why === q.why) return []
    const d = RANK[q.result] - RANK[p.result]
    return [{ site, before: say(p), after: say(q), verdict: d === 0 ? 'other' : door(p.result) || door(q.result) ? 'luck' : d > 0 ? 'better' : 'worse' }]
  })
  const only = (r: Run) => totals({ ...r, sites: r.sites.filter((s) => both.includes(s.site)) })
  const [ta, tb] = [only(a), only(b)]
  return { changes, both: both.length, onlyOne: [...new Set([...x.keys(), ...y.keys()])].filter((k) => !both.includes(k)).sort(), totals: Object.keys(ta).filter((k) => ta[k] || tb[k]).map((what) => ({ what, before: ta[what]!, after: tb[what]! })) }
}
