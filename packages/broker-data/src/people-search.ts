// The people-search catalog (data/people-search.json): the sites the free audit searches and the opt-out each one
// takes. Hand-maintained, separate from the official registries in brokers.json. Facts come from each site's own pages
// (`checkedAt` set when we read them) or, marked `source: "big-ass-list"`, from the facts (never the prose) of the
// Big-Ass Data Broker Opt-Out List. Anything nobody verified is "unknown".
//
// Catalog entries link to registry brokers by domain at runtime (`registryBrokerFor`), never by id.

import { FORM_REQUIREMENTS, type Broker, type FieldSite, type FormRequirement } from '@sepia/core'
import data from '../data/people-search.json' with { type: 'json' }

export type SearchInputKind = 'name' | 'city' | 'state' | 'age' | 'phone' | 'email'
export type Confirmation = 'email_link' | 'phone' | 'none' | 'unknown'
export type Tri = boolean | 'unknown'

export interface PeopleSearchSite {
  id: string
  name: string
  /** Registrable domains (no www.) its search, listings, opt-out and mail live on. */
  domains: string[]
  /** False for a site that no longer runs a people search (never searched or opted out of). */
  active: boolean
  /**
   * Where a search starts: a results-page URL template (see `fillSearchUrl`), or, without placeholders, the page with
   * the site's own search form, which the browser fills with `searchInputs`. Null when searching needs an account.
   */
  searchUrl: string | null
  /**
   * The results address for a name in one city, where the site has one. It is opened after `searchUrl`, when the city and the state are known:
   * a page for the whole country shows the first few dozen of thousands who share a common name, and nobody from the city.
   */
  placeUrl?: string
  /**
   * `sometimes`: the site asks this browser for a human check on some days and answers on others (seen both ways). Then one more try on another
   * day is worth it. Absent: it answers the same every time, as far as is known.
   */
  humanCheck?: 'sometimes'
  /** Plain code reads this site's results (confirmed in a real browser), so the free audit searches it. */
  plainSearch?: boolean
  /**
   * The id of the site whose search stands for this one: the same owner, by its own registry filing. It is not searched by itself. A listing
   * of it that turns up elsewhere is asked about and taken down like any other: this is no word on its opt-out (`optOutGroup`).
   */
  coveredBy?: string
  /** For an active site that is not searched: why, as a sentence the person reads in their report. */
  noSearch?: string
  searchInputs: SearchInputKind[]
  optOutUrl: string | 'unknown'
  needsListingUrl: Tri
  confirmation: Confirmation
  needsAccount: Tri
  /** Company family: one opt-out may cover several brands. */
  parent: string | null
  /**
   * Sites with the same word here are covered by one opt-out: the owner's own page names them all (in `notes`, read on the
   * site). Absent wherever that is only likely, such as the same owner or a shared footer.
   */
  optOutGroup?: string
  notes: string
  /** When we last read the site's own pages (YYYY-MM-DD); null if never. */
  checkedAt: string | null
  /** Where the facts come from: the site's own pages, the Big-Ass list (facts only), both, or nothing yet (all unknown). */
  source: 'site' | 'big-ass-list' | 'site+big-ass-list' | 'unverified'
  sources: string[]
  /**
   * Personal details the opt-out will not proceed without, beyond name, place and the Sepia mailbox. Sepia sends them
   * to this site only, at this precision only (`birthYear`: the year alone), and only if the person gave them; without
   * them the listing waits on one "add it?" task. Absent: the form needs nothing more.
   */
  formRequires?: FormRequirement[]
  /** Where `formRequires` comes from: read on the site's own form (`checkedAt`), or reported by the Big-Ass list. */
  formRequiresSource?: 'site' | 'big-ass-list'
  /**
   * The site's own words on the page of a listing that is no longer there ("This record is not available"), read on
   * the site. A removal is only called proven when the listing's page says so; common wordings are recognised without this.
   */
  goneText?: string[]
}

const SEARCH_INPUTS: readonly SearchInputKind[] = ['name', 'city', 'state', 'age', 'phone', 'email']
const CONFIRMATIONS: readonly Confirmation[] = ['email_link', 'phone', 'none', 'unknown']
const PLACEHOLDERS = new Set(['first', 'last', 'name', 'city', 'state', 'zip', 'phone', 'age', 'first_slug', 'last_slug', 'name_slug', 'city_slug', 'state_lc', 'state_name_slug', 'phone_digits', 'last_initial', 'state_words', 'city_words'])

/** Throws on a malformed entry, so a bad edit to the JSON fails tests rather than a customer's scan. */
export function validateSite(s: PeopleSearchSite): PeopleSearchSite {
  const bad = (why: string) => new Error(`people-search.json: ${s.id ?? '?'}: ${why}`)
  if (!/^[a-z0-9-]+$/.test(s.id)) throw bad('id must be a lowercase slug')
  if (!s.name) throw bad('no name')
  if (!s.domains.length || s.domains.some((d) => !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) || d.startsWith('www.'))) throw bad('domains must be registrable domains without www.')
  for (const field of ['searchUrl', 'placeUrl', 'optOutUrl'] as const) {
    const v = s[field]
    if (v === undefined || v === null || v === 'unknown') continue
    let u: URL
    try {
      u = new URL(v.replace(/\{[a-z_]+\}/g, 'x'))
    } catch {
      throw bad(`${field} is not a URL`)
    }
    if (u.protocol !== 'https:') throw bad(`${field} must be https`)
    if (!onDomains(u.hostname, s.domains)) throw bad(`${field} is not on the site's domains`)
  }
  if (s.placeUrl !== undefined && (!/\{city/.test(s.placeUrl) || !/\{state/.test(s.placeUrl) || !s.searchInputs.includes('city') || !s.searchInputs.includes('state'))) throw bad('placeUrl needs a city and a state, also in searchInputs')
  if (s.coveredBy !== undefined && (s.coveredBy === s.id || !s.noSearch)) throw bad('coveredBy names another site, and noSearch says so')
  if (s.humanCheck !== undefined && s.humanCheck !== 'sometimes') throw bad('humanCheck is "sometimes" or absent')
  for (const m of `${s.searchUrl ?? ''}${s.placeUrl ?? ''}`.matchAll(/\{([a-z_]+)\}/g)) if (!PLACEHOLDERS.has(m[1]!)) throw bad(`unknown placeholder {${m[1]}}`)
  const hasSearch = typeof s.searchUrl === 'string' && s.searchUrl !== 'unknown'
  if (s.active && !hasSearch && !s.noSearch) throw bad('an active site needs a searchUrl, or noSearch saying why it has none')
  if (hasSearch && !s.searchInputs.includes('name')) throw bad('searchInputs must include name')
  if (s.searchInputs.some((i) => !SEARCH_INPUTS.includes(i))) throw bad('bad searchInputs')
  if (!CONFIRMATIONS.includes(s.confirmation)) throw bad('bad confirmation')
  if (s.checkedAt !== null && !/^\d{4}-\d{2}-\d{2}$/.test(s.checkedAt)) throw bad('checkedAt must be YYYY-MM-DD or null')
  if (!['site', 'big-ass-list', 'site+big-ass-list', 'unverified'].includes(s.source)) throw bad('bad source')
  if (s.source.startsWith('site') && !s.checkedAt) throw bad('facts from the site need checkedAt')
  if (typeof s.active !== 'boolean') throw bad('active must be true or false')
  if (s.formRequires !== undefined) {
    if (!Array.isArray(s.formRequires) || !s.formRequires.length || s.formRequires.some((f) => !FORM_REQUIREMENTS.includes(f))) throw bad('bad formRequires')
    if (new Set(s.formRequires).size !== s.formRequires.length) throw bad('formRequires has duplicates')
    if (s.formRequires.includes('birthYear') && s.formRequires.includes('birthDate')) throw bad('formRequires: birthDate already includes the year')
    if (s.formRequiresSource !== 'site' && s.formRequiresSource !== 'big-ass-list') throw bad('formRequires needs formRequiresSource (site or big-ass-list)')
    if (s.formRequiresSource === 'site' && !s.checkedAt) throw bad('formRequires from the site needs checkedAt')
    if (s.formRequiresSource === 'big-ass-list' && !s.source.includes('big-ass-list')) throw bad('formRequires from the Big-Ass list needs that source')
  } else if (s.formRequiresSource !== undefined) throw bad('formRequiresSource without formRequires')
  if (s.optOutGroup !== undefined) {
    if (!/^[a-z0-9-]+$/.test(s.optOutGroup)) throw bad('optOutGroup must be a lowercase word')
    if (!s.parent || s.optOutUrl === 'unknown' || !s.source.startsWith('site')) throw bad('optOutGroup needs an owner, an optOutUrl and a page of the site that says so')
    // Where the form is about one listing, the request covers that listing and no other site.
    if (s.needsListingUrl === true) throw bad('optOutGroup on a site whose opt-out is about one listing')
  }
  if (s.goneText !== undefined && (!Array.isArray(s.goneText) || s.goneText.some((t) => typeof t !== 'string' || t.trim().length < 6))) throw bad('goneText must be phrases of six characters or more')
  return s
}

export const peopleSearchSites: readonly PeopleSearchSite[] = (data.sites as PeopleSearchSite[]).map(validateSite)
for (const s of peopleSearchSites) {
  const other = s.optOutGroup && peopleSearchSites.find((x) => x.optOutGroup === s.optOutGroup && (x.parent !== s.parent || x.optOutUrl !== s.optOutUrl))
  if (other) throw new Error(`people-search.json: ${s.id} and ${other.id} share an optOutGroup but not the owner and the opt-out page`)
}
export const peopleSearchCheckedAt: string = data.updatedAt

const byId = new Map(peopleSearchSites.map((s) => [s.id, s]))

export function getSite(id: string): PeopleSearchSite | undefined {
  return byId.get(id)
}

function onDomains(host: string, domains: readonly string[]): boolean {
  const h = host.toLowerCase()
  return domains.some((d) => h === d || h.endsWith('.' + d))
}

/** The catalog site a host (or a mail sender's domain) belongs to. */
export function siteForHost(host: string): PeopleSearchSite | undefined {
  return peopleSearchSites.find((s) => onDomains(host, s.domains))
}

/** True when the url is https on one of the site's domains (listing URLs, confirmation links). */
export function urlOnSite(url: string, site: PeopleSearchSite): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && onDomains(u.hostname, site.domains)
  } catch {
    return false
  }
}

/** A core `Broker` view of the site, so `core.linkAllowed()` and `core.domainMatches()` work on it unchanged. */
export function siteAsBroker(site: PeopleSearchSite): Broker {
  return { id: `ps:${site.id}`, name: site.name, website: `https://${site.domains[0]}`, domains: [...site.domains], sources: ['people-search'] }
}

/** The registry broker (brokers.json, any version) that shares a domain with this site, if any. */
export function registryBrokerFor<B extends { domains: readonly string[] }>(site: PeopleSearchSite, registry: readonly B[]): B | undefined {
  return registry.find((b) => b.domains.some((d) => onDomains(d, site.domains) || site.domains.some((sd) => sd.endsWith('.' + d))))
}

/** Searchable without an account, by results URL or through the site's own search form. */
export function searchable(site: PeopleSearchSite): boolean {
  return site.active && !site.coveredBy && typeof site.searchUrl === 'string' && site.searchUrl !== 'unknown' && site.needsAccount !== true
}

/**
 * The site's own public search page, for looking whether it opens (the site check). Never an address with a name in it: a
 * `searchUrl` that is a results address with placeholders, or "unknown", gives the site's front page.
 */
export function publicSearchPage(site: PeopleSearchSite): string {
  const front = `https://${site.domains[0]}/`
  if (typeof site.searchUrl !== 'string' || !site.searchUrl.startsWith('https://')) return front
  const u = new URL(site.searchUrl.replace(/\{[a-z_]+\}/g, 'x'))
  if (!site.searchUrl.includes('{') && !u.search && !u.hash) return site.searchUrl
  return site.searchUrl.startsWith(`${u.origin}/`) ? `${u.origin}/` : front
}

/**
 * The step of this site's opt-out Sepia cannot do yet, or null when it does it all alone: a phone call or SMS to a
 * number Sepia does not control ('phone'), an account with a password ('account'), or a site that is gone. These are
 * the seams for the planned drivers: per-customer phone numbers and managed site accounts make them automatic.
 * ID demands are found while submitting and refused in writing (never a hand-off). "unknown" facts are not a blocker:
 * the agent tries.
 */
export type SiteNeeds = 'phone' | 'account' | 'inactive'
export function siteNeeds(site: PeopleSearchSite): SiteNeeds | null {
  if (!site.active) return 'inactive'
  if (site.confirmation === 'phone') return 'phone'
  if (site.needsAccount === true) return 'account'
  return null
}

/** The catalog facts the personal-field registry (`core.personalFields`) needs: who requires what, who searches by what. */
export function fieldSites(sites: readonly PeopleSearchSite[] = peopleSearchSites): FieldSite[] {
  return sites.filter((s) => s.active).map((s) => ({ name: s.name, searchInputs: [...s.searchInputs], ...(s.formRequires ? { formRequires: [...s.formRequires] } : {}) }))
}

/** Active sites whose opt-out requires this detail. */
export function sitesRequiringDetail(detail: FormRequirement): PeopleSearchSite[] {
  return peopleSearchSites.filter((s) => s.active && s.formRequires?.includes(detail))
}

/** The opt-out can be submitted by our browser without a person. */
export function optOutAutomatable(site: PeopleSearchSite): boolean {
  return siteNeeds(site) === null
}

/** Where the browser starts an opt-out: the known form, or the site's home page to find it from (like fill_form does). */
export function optOutTarget(site: PeopleSearchSite): string {
  return site.optOutUrl !== 'unknown' ? site.optOutUrl : `https://${site.domains[0]}/`
}

/** Sites that share a parent: one opt-out may cover the whole family. */
export function familyOf(site: PeopleSearchSite): PeopleSearchSite[] {
  return site.parent ? peopleSearchSites.filter((s) => s.parent === site.parent) : [site]
}

/** The other sites that one opt-out here covers as well, proven by the owner's own page (`optOutGroup`). */
export function coveredWith(site: PeopleSearchSite): PeopleSearchSite[] {
  return site.optOutGroup ? peopleSearchSites.filter((s) => s.active && s.optOutGroup === site.optOutGroup && s.id !== site.id) : []
}

/**
 * What the free audit covers, counted from the catalog, so the app and the website can say it without drifting from
 * the data: how many sites are in the catalog, how many can be searched at all, and which ones the free audit reads
 * (plain code can read them; no model is used). `auditSources` counts brands that share an owner or a domain once.
 */
export function auditFacts(sites: readonly PeopleSearchSite[] = peopleSearchSites): { catalog: number; active: number; searchable: number; auditSites: string[]; auditSources: number; checkedAt: string } {
  const audit = sites.filter((s) => searchable(s) && s.plainSearch)
  // Two brands are one source when they share a parent company or a domain (FreePeopleDirectory runs on Spokeo's).
  const groups: Set<string>[] = []
  for (const s of audit) {
    const keys = [...s.domains, ...(s.parent ? [`parent:${s.parent}`] : [])]
    const hit = groups.filter((g) => keys.some((k) => g.has(k)))
    const merged = new Set([...keys, ...hit.flatMap((g) => [...g])])
    for (const g of hit) groups.splice(groups.indexOf(g), 1)
    groups.push(merged)
  }
  return {
    catalog: sites.length,
    active: sites.filter((s) => s.active).length,
    searchable: sites.filter(searchable).length,
    auditSites: audit.map((s) => s.name),
    auditSources: groups.length,
    checkedAt: peopleSearchCheckedAt,
  }
}

export interface SearchValues {
  first: string
  last: string
  city?: string
  /** Two-letter US state code. */
  state?: string
  zip?: string
  phone?: string
  age?: number
}

const STATE_NAMES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine',
  MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
  NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
}

/** "California" or "ca" -> "CA"; null when it is not a US state. */
export function stateCode(region: string | null | undefined): string | null {
  if (!region) return null
  const r = region.trim()
  if (/^[A-Za-z]{2}$/.test(r) && STATE_NAMES[r.toUpperCase()]) return r.toUpperCase()
  const hit = Object.entries(STATE_NAMES).find(([, name]) => name.toLowerCase() === r.toLowerCase())
  return hit ? hit[0] : null
}

const slug = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

/** "New York" -> "New-York", for sites whose addresses keep the capitals. */
const dashed = (s: string) => encodeURIComponent(s.normalize('NFKD').replace(/[\u0300-\u036f.'’]/g, '').trim().replace(/\s+/g, '-'))

/**
 * Fill a searchUrl template. Returns null when the template needs a value we do not have (the caller then skips the
 * site or uses a broader template). Every value is encoded: nothing a customer typed can change the URL's host or path
 * structure.
 */
export function fillSearchUrl(template: string, v: SearchValues): string | null {
  const name = `${v.first} ${v.last}`.trim()
  const values: Record<string, string | undefined> = {
    first: v.first && encodeURIComponent(v.first),
    last: v.last && encodeURIComponent(v.last),
    name: name && encodeURIComponent(name),
    city: v.city && encodeURIComponent(v.city),
    state: v.state && encodeURIComponent(v.state.toUpperCase()),
    zip: v.zip && encodeURIComponent(v.zip),
    phone: v.phone && encodeURIComponent(v.phone),
    age: v.age !== undefined ? String(Math.trunc(v.age)) : undefined,
    first_slug: v.first ? slug(v.first) || undefined : undefined,
    last_slug: v.last ? slug(v.last) || undefined : undefined,
    name_slug: name ? slug(name) || undefined : undefined,
    city_slug: v.city ? slug(v.city) || undefined : undefined,
    state_lc: v.state?.toLowerCase(),
    state_name_slug: v.state && STATE_NAMES[v.state.toUpperCase()] ? slug(STATE_NAMES[v.state.toUpperCase()]!) : undefined,
    last_initial: slug(v.last ?? '')[0],
    state_words: v.state && STATE_NAMES[v.state.toUpperCase()] ? dashed(STATE_NAMES[v.state.toUpperCase()]!) : undefined,
    city_words: v.city ? dashed(v.city) || undefined : undefined,
    phone_digits: v.phone ? v.phone.replace(/\D/g, '').slice(-10) || undefined : undefined,
  }
  let missing = false
  const out = template.replace(/\{([a-z_]+)\}/g, (_, key: string) => {
    const val = values[key]
    if (!val) missing = true
    return val ?? ''
  })
  return missing ? null : out
}
