// Merges the MIT-licensed f-ck_data_brokers dataset (vendored in data/vendor/f-ck_data_brokers, see its README) into
// the brokers built from the official registries. Pure functions: sync.ts reads the files and writes the result, the
// tests call them with small fixtures. Nothing here touches the network.

import type { BrokerKind, JurisdictionId } from '@sepia/core'
import { cleanEmail, hostOf, nameKey, normalizeUrl, slug, type BrokerRecord } from './registry.ts'

/** One entry of their brokers.json `brokers` map. */
export interface VendorEntry {
  name: string
  website?: string
  email?: string
  rights_url?: string
  source?: string
  same_as?: string
  only?: string[]
  delete_url?: string
  export_url?: string
  business?: boolean
  request_subject?: string
}

/** One entry of their more_brokers.json `regional` map (companies covering places outside our laws). */
export interface VendorRegional {
  name: string
  website?: string
  email?: string
  rights_url?: string
  coverage?: Record<string, string>
  mode?: string
}

/** The corrections their tool applies on top of brokers.json (from more_brokers.json). */
export interface VendorFixes {
  /** Registry addresses that cannot take a request, keyed by address. */
  dead?: Record<string, string>
  /** Registry keys whose company gets no letters. */
  left_out?: Record<string, unknown>
  /** Registry keys with the address or page read on the company's own pages. */
  found?: Record<string, { email?: string; rights_url?: string; preferred?: boolean }>
}

export interface VendorData {
  brokers: Record<string, VendorEntry>
  regional?: Record<string, VendorRegional>
  fixes?: VendorFixes
}

// ───────────────────────────── vocabularies ─────────────────────────────

/** Their `source` text → our source tag. */
export function sourceTag(source = ''): string {
  const s = source.toLowerCase()
  if (s.startsWith('california')) return 'ca'
  if (s.startsWith('texas')) return 'tx'
  if (s.startsWith('oregon')) return 'or'
  if (s.startsWith('platform')) return 'platform'
  if (s.startsWith('phone')) return 'telecom'
  if (s.startsWith('reported')) return 'reported'
  return slug(s) || 'reported'
}

const US_STATES: Record<string, JurisdictionId> = {
  california: 'us-ca', virginia: 'us-va', colorado: 'us-co', connecticut: 'us-ct', utah: 'us-ut', texas: 'us-tx',
  oregon: 'us-or', montana: 'us-mt', iowa: 'us-ia', indiana: 'us-in', tennessee: 'us-tn', delaware: 'us-de',
  new_hampshire: 'us-nh', new_jersey: 'us-nj', nebraska: 'us-ne', maryland: 'us-md', minnesota: 'us-mn',
  kentucky: 'us-ky', rhode_island: 'us-ri', us_other: 'us-other',
}

/** Their region code → our law id, or undefined for places we have no law for (Australia, Brazil, …). */
export function jurisdictionOf(code: string): JurisdictionId | undefined {
  const c = code.toLowerCase().replace(/[\s-]+/g, '_')
  if (c in US_STATES) return US_STATES[c]
  if (c === 'eu' || c === 'uk') return c
  if (c === 'canada' || c === 'canada_other' || c === 'quebec') return 'canada'
  return undefined
}

/** Sites whose business is looking people up by name, phone or address. Matched on registrable domain. */
const PEOPLE_SEARCH_DOMAINS = new Set([
  '411.com', '411locate.com', 'addresses.com', 'advancedbackgroundchecks.com', 'advanced-people-search.com', 'anywho.com',
  'arrestfacts.com', 'backgroundalert.com', 'backgroundcheck.run', 'beenverified.com', 'blockshopper.com', 'checkpeople.com',
  'clustrmaps.com', 'cocofinder.com', 'councilon.com', 'cyberbackgroundchecks.com', 'dataveria.com', 'fastbackgroundcheck.com',
  'fastpeoplesearch.com', 'freepeopledirectory.com', 'golookup.com', 'hitta.se', 'idcrawl.com', 'infotracer.com',
  'instantcheckmate.com', 'intelius.com', 'kiwisearches.com', 'locatepeople.org', 'lookup.com', 'mylife.com', 'neighbor.report',
  'nuwber.com', 'officialusa.com', 'peekyou.com', 'peoplebyname.com', 'peopleconnect.us', 'peoplefinder.com',
  'peoplefinders.com', 'peoplelooker.com', 'peoplesearchnow.com', 'peoplesmart.com', 'peoplewhiz.com', 'persopo.com',
  'phonebooks.com', 'privateeye.com', 'publicdatausa.com', 'publicrecordsnow.com', 'quickpeopletrace.com', 'radaris.com',
  'rehold.com', 'searchpeoplefree.com', 'searchquarry.com', 'smartbackgroundchecks.com', 'spokeo.com', 'spydialer.com',
  'staterecords.org', 'thatsthem.com', 'truepeoplesearch.com', 'truthfinder.com', 'usa-people-search.com', 'usphonebook.com',
  'ussearch.com', 'veripages.com', 'voterrecords.com', 'whitepages.com', 'zabasearch.com', 'socialcatfish.com',
  'peoplesearch.com', 'publicreputation.com', 'searchbug.com', 'ufind.name', 'clubset.com', 'inforver.com', 'truthrecord.org',
  'unmask.com', 'verecor.com', 'vericora.com', 'sortedbyname.com', 'neighborwho.com', 'ownerly.com', 'numberguru.com',
  'pub360.com', 'locateplus.com', 'freephonetracer.com', 'reversephonecheck.com', 'familytreenow.com', 'centeda.com',
  'innerfrontier.org', 'information.com', 'checkthem.com', 'searchpeoplefree.com', 'peoplesearchexpert.com',
])

/** Names that say the company looks people up. Conservative: only phrases no other kind of company uses. */
const PEOPLE_SEARCH_NAME = /\b(people ?search(ers?)?|people ?finders?|people ?lookup|people ?trace|background ?checks?|phone ?lookup|reverse ?phone|phone ?owner|public ?records?|person ?lookup)\b/i
/** The same phrases run together, as they appear in domain names (peoplesearch123.com, numlookup.com). */
const PEOPLE_SEARCH_DOMAIN = /peoplesearch|people-search|peoplefinder|peopletrace|personsearch|publicrecord|backgroundcheck|phonelookup|numlookup|reversephone|recordsfinder|phonebook|truthfinder|^zlookup\./
/** Data sold to businesses through an API rather than looked up by the public. */
const NOT_PEOPLE_SEARCH = /daas|data labs|\bapi\b/i

export function looksLikePeopleSearch(name: string, domains: readonly string[]): boolean {
  if (NOT_PEOPLE_SEARCH.test(name)) return false
  return domains.some((d) => PEOPLE_SEARCH_DOMAINS.has(d) || PEOPLE_SEARCH_DOMAIN.test(d)) || PEOPLE_SEARCH_NAME.test(name)
}

/** Free mail providers: a broker writing from one must not make every address there count as the broker. */
const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'live.com', 'aol.com', 'icloud.com', 'me.com', 'protonmail.com', 'proton.me', 'gmx.com', 'gmx.de', 'web.de', 'mail.com', 'yandex.com', 'zoho.com', 'msn.com'])

// ───────────────────────────── domains ─────────────────────────────

/** Second-level labels under which companies register (acme.co.uk, acme.com.au). Enough for dedupe; not a full PSL. */
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'ltd', 'plc', 'or', 'ne', 'gob', 'gv', 'nom'])

/** acme.com for www.privacy.acme.com, acme.co.uk for shop.acme.co.uk. */
export function registrableDomain(host?: string): string | undefined {
  if (!host) return undefined
  const labels = host.toLowerCase().replace(/\.$/, '').split('.').filter(Boolean)
  if (labels.length < 2 || !/^[a-z]{2,}$|^xn--/.test(labels.at(-1)!)) return undefined
  const sld = labels.at(-2)!
  const n = labels.at(-1)!.length === 2 && SECOND_LEVEL.has(sld) && labels.length >= 3 ? 3 : 2
  return labels.slice(-n).join('.')
}

/** "www.a.com; b.com" → hosts of every URL in a field. */
export function hostsIn(value?: string): string[] {
  return (value ?? '')
    .split(/[\s;,|]+/)
    .map((v) => hostOf(v))
    .filter((h): h is string => !!h && h.includes('.') && /\.[a-z]{2,}$|\.xn--[a-z0-9-]+$/.test(h))
}

/** The first URL in a field, normalized, if its host is usable. */
export function firstUrl(value?: string): string | undefined {
  const first = (value ?? '').split(/[\s;,|]+/).find((v) => hostsIn(v).length > 0)
  return first ? normalizeUrl(first) : undefined
}

/** Hosts that serve many companies' privacy forms; matching on them would merge unrelated companies. */
const SHARED_HOSTS = new Set([
  'onetrust.com', 'trustarc.com', 'truyo.com', 'saymine.io', 'mydatasubjectrequests.com', 'ketch.com', 'ketchcdn.com',
  'osano.com', 'transcend.io', 'securiti.ai', 'privacyportal.com', 'privado.ai', 'datagrail.io', 'zendesk.com', 'hubspot.com',
  'google.com', 'forms.gle', 'office.com', 'microsoft.com', 'jotform.com', 'typeform.com', 'formstack.com', 'wufoo.com',
  'surveymonkey.com', 'smartsheet.com', 'cognitoforms.com', 'salesforce.com', 'force.com', 'my.site.com', 'zohopublic.com',
  'zoho.com', 'freshdesk.com', 'wix.com', 'squarespace.com', 'wordpress.com', 'github.io', 'notion.site', 'termly.io',
  'iubenda.com', 'privacypolicies.com', 'cookiebot.com', 'usercentrics.eu', 'didomi.io', 'clarip.com', 'mineos.ai',
  'privacy-center.org', 'privacycenter.com', 'consentmo.com', 'enzuzo.com', 'bigid.com', 'wirewheel.io', 'relyance.ai',
  'linkedin.com', 'facebook.com', 'twitter.com', 'x.com', 'bit.ly', 'docs.google.com', 'sites.google.com', 'yahoo.com',
  'gmail.com', 'outlook.com', 'hotmail.com', 'aol.com', 'icloud.com', 'protonmail.com', 'example.com',
])

// ───────────────────────────── data quality ─────────────────────────────

/** Addresses nobody reads, or values that only look like addresses. */
const PLACEHOLDER_EMAIL = /^(no-?reply|do-?not-?reply|donotreply|noreply|test|example|email|your-?email|name|user|xxx+|n\/?a|none|null|abc)@|@(example|test|domain|email|yourdomain|company)\.(com|org|net)$|@localhost|\.(test|invalid|example|local)$/i

/** A syntactically valid, non-placeholder address, lowercased; otherwise undefined. */
export function validEmail(value?: string): string | undefined {
  const e = cleanEmail(value)
  if (!e || PLACEHOLDER_EMAIL.test(e) || e.length > 254 || /\.\.|^\.|\.@|@\./.test(e)) return undefined
  return e
}

// ───────────────────────────── merge ─────────────────────────────

/** A vendor entry after `same_as` aliases are folded into the entry they point at. */
interface Group {
  key: string
  members: Array<{ id: string; e: VendorEntry }>
}

/** Follows `same_as` chains to the entry every alias names, so A → B → C all land on C. */
export function collapseAliases(entries: Record<string, VendorEntry>): Group[] {
  const root = (id: string): string => {
    const seen = new Set<string>()
    let at = id
    while (entries[at]?.same_as && entries[entries[at]!.same_as!] && !seen.has(at)) {
      seen.add(at)
      at = entries[at]!.same_as!
    }
    return at
  }
  const groups = new Map<string, Group>()
  for (const id of Object.keys(entries).sort()) {
    const r = root(id)
    const g = groups.get(r) ?? { key: r, members: [] }
    if (id === r) g.members.unshift({ id, e: entries[id]! })
    else g.members.push({ id, e: entries[id]! })
    groups.set(r, g)
  }
  return [...groups.values()]
}

export interface MergeReport {
  vendorEntries: number
  aliasesCollapsed: number
  leftOut: number
  deadEmailsRemoved: number
  invalidEmails: string[]
  dropped: string[]
  matchedRegistry: number
  matchedVendor: number
  added: number
  registryLeftOut: string[]
  freeMailRemoved: number
}

const LETTER_KINDS: ReadonlySet<BrokerKind> = new Set(['broker', 'people_search'])
const REGISTRY_TAGS: ReadonlySet<string> = new Set(['ca', 'or', 'tx'])

/** Lower sorts first: registry listings name the company, then open-to-all reports, platforms, and regional ones. */
function priority(e: VendorEntry): number {
  const tag = sourceTag(e.source)
  if (REGISTRY_TAGS.has(tag)) return 0
  if (e.only?.length) return 3
  return tag === 'platform' || tag === 'telecom' ? 2 : 1
}

/**
 * Registry rows stay as they are (their ids, names, stats); vendor entries join them by registrable domain of
 * website or rights page, then by normalized name, or become new brokers. Two registry rows are never merged with
 * each other here, so the California numbers keep meaning what California published.
 *
 * Restrictions decide what may merge: a company listed for one region only (Acxiom's UK arm, say) joins only another
 * listing for a region it shares, unless the dataset itself says `same_as`. Otherwise a US resident would be written
 * to at a UK address, or a UK resident lose the UK address. Platforms and phone companies match on their website
 * only, so a broker whose privacy page sits on its parent's domain does not swallow the parent.
 */
export function mergeVendor(registry: readonly BrokerRecord[], data: VendorData): { brokers: BrokerRecord[]; report: MergeReport } {
  const fixes = data.fixes ?? {}
  const dead = new Set(Object.keys(fixes.dead ?? {}).map((e) => e.toLowerCase()))
  const leftOut = new Set(Object.keys(fixes.left_out ?? {}))
  const report: MergeReport = {
    vendorEntries: 0, aliasesCollapsed: 0, leftOut: 0, deadEmailsRemoved: 0, invalidEmails: [],
    dropped: [], matchedRegistry: 0, matchedVendor: 0, added: 0, registryLeftOut: [], freeMailRemoved: 0,
  }

  const out: BrokerRecord[] = registry.map((b) => ({ ...b, domains: [...b.domains], sources: [...b.sources], stats: { ...b.stats } }))
  const fromRegistry = new Set(out)
  const ids = new Set(out.map((b) => b.id))
  const byWebsite = new Map<string, BrokerRecord[]>()
  const byDomain = new Map<string, BrokerRecord[]>()
  const byName = new Map<string, BrokerRecord[]>()
  const put = (map: Map<string, BrokerRecord[]>, key: string, b: BrokerRecord) => {
    const list = map.get(key) ?? []
    if (!list.includes(b)) list.push(b)
    map.set(key, list)
  }
  const index = (b: BrokerRecord, websites: readonly string[], others: readonly string[], names: readonly string[]) => {
    for (const d of matchDomains(websites)) put(byWebsite, d, b)
    for (const d of matchDomains([...websites, ...others])) put(byDomain, d, b)
    for (const n of names) if (n.length >= 3) put(byName, n, b)
  }
  for (const b of out) index(b, hostsIn(b.website), hostsIn(b.privacyUrl), [nameKey(b.name), ...(b.dba ? [nameKey(b.dba)] : [])])

  // Regional entries already in brokers.json are the same companies; their coverage adds places, not restrictions.
  const regional: Record<string, VendorEntry> = {}
  for (const [id, r] of Object.entries(data.regional ?? {})) {
    if (data.brokers[id]) continue
    regional[id] = { name: r.name, website: r.website, email: r.email, rights_url: r.rights_url, source: 'regional', only: Object.keys(r.coverage ?? {}), ...(r.mode === 'work' ? { business: true } : {}) }
  }
  const all = { ...data.brokers, ...regional }
  report.vendorEntries = Object.keys(all).length

  const groups = collapseAliases(all)
    .map((g) => ({ ...g, members: [...g.members].sort((a, b) => priority(a.e) - priority(b.e)) }))
    .sort((a, b) => priority(a.members[0]!.e) - priority(b.members[0]!.e) || a.key.localeCompare(b.key))

  for (const group of groups) {
    report.aliasesCollapsed += group.members.length - 1
    // "left_out" is per registry key. When the key every alias points at is left out, the company is; when only an
    // alias is (a duplicate listing with no address of its own), only that listing goes.
    if (leftOut.has(group.key)) {
      report.leftOut += group.members.length
      // Its California listing is our row: keep the row (requests may point at it), but send no more letters.
      const why = fixes.left_out?.[group.key]
      const ours = group.key.startsWith('ca-') ? findMatch([all[group.key]!], undefined, false) : undefined
      if (ours && fromRegistry.has(ours)) {
        ours.excluded = (typeof why === 'object' && why && 'why' in why ? String(why.why) : '') || 'The source lists no way to reach it.'
        ours.sources = [...new Set([...ours.sources, ...group.members.map((m) => sourceTag(m.e.source))])]
        report.registryLeftOut.push(ours.name)
      }
      continue
    }
    const members = group.members.filter((m) => !leftOut.has(m.id) || (report.leftOut++, false))

    const tags = new Set<string>()
    const websites: string[] = []
    const others: string[] = []
    const names: string[] = []
    const emails: string[] = []
    const regions = new Set<string>()
    let unrestricted = false
    let business = true
    let preferred = false
    let deleteUrl: string | undefined
    let privacyUrl: string | undefined
    let website: string | undefined
    for (const { id, e } of members) {
      const tag = sourceTag(e.source)
      tags.add(tag)
      websites.push(...hostsIn(e.website))
      others.push(...hostsIn(e.rights_url), ...hostsIn(e.delete_url))
      names.push(e.name.trim())
      // "found": the address read on the company's own pages. A working registry address wins unless it is marked
      // preferred (the registry gave an accounting or sales mailbox, or a named person).
      const found = fixes.found?.[id]
      if (found?.preferred) preferred = true
      for (const raw of found?.preferred ? [found.email] : [e.email, found?.email]) {
        for (const part of (raw ?? '').split(/[\s,;]+/).filter(Boolean)) {
          const ok = validEmail(part)
          if (ok && dead.has(ok)) report.deadEmailsRemoved++
          else if (ok && FREE_MAIL.has(ok.split('@')[1]!)) report.freeMailRemoved++
          else if (ok) emails.push(ok)
          else if (part.includes('@')) report.invalidEmails.push(part)
        }
      }
      if (found?.rights_url && (found.preferred || !e.rights_url)) privacyUrl ??= firstUrl(found.rights_url)
      privacyUrl ??= firstUrl(e.rights_url)
      website ??= firstUrl(e.website)
      deleteUrl ??= firstUrl(e.delete_url)
      if (!e.business) business = false
      if (!e.only?.length) unrestricted = true
      for (const r of e.only ?? []) regions.add(r)
      if (tag === 'reported' && e.only?.includes('eu')) tags.add('eu')
      if (tag === 'reported' && e.only?.includes('uk')) tags.add('uk')
    }
    const firstParty = !hasBrokerSource(tags)
    const kind: BrokerKind = firstParty && tags.has('platform') ? 'platform'
      : firstParty && tags.has('telecom') ? 'telecom'
      : looksLikePeopleSearch(names.join(' '), [...websites, ...others].map((h) => registrableDomain(h) ?? h)) ? 'people_search'
      : 'broker'
    const only = unrestricted ? undefined : [...new Set([...regions].map(jurisdictionOf).filter((j): j is JurisdictionId => !!j))].sort()
    const domains = [...new Set([...websites, ...others, ...emails.map((e) => e.split('@')[1]!)])]
    const match = findMatch(members.map((m) => m.e), unrestricted ? undefined : regions, firstParty)

    if (match) {
      if (fromRegistry.has(match)) report.matchedRegistry++
      else report.matchedVendor++
      const current = match.email && !dead.has(match.email) ? match.email : undefined
      const email = preferred ? emails[0] : current ?? emails[0]
      if (email) match.email = email
      else delete match.email
      if (preferred && privacyUrl) match.privacyUrl = privacyUrl
      else match.privacyUrl ??= privacyUrl
      if (!match.privacyUrl) delete match.privacyUrl
      if (!match.website && website) match.website = website
      if (!match.deleteUrl && deleteUrl) match.deleteUrl = deleteUrl
      match.domains = [...new Set([...match.domains, ...domains])]
      match.sources = [...new Set([...match.sources, ...tags])]
      const known = new Set([match.name, match.dba, ...(match.aliases ?? [])].filter((n): n is string => !!n).map(nameKey))
      const extra = names.filter((n) => !known.has(nameKey(n)) && !!known.add(nameKey(n)))
      if (extra.length) match.aliases = [...(match.aliases ?? []), ...extra]
      // findMatch only pairs restricted with restricted, so the union is the places either listing covers.
      if (match.only && only) {
        match.only = [...new Set([...match.only, ...only])].sort()
        match.regions = [...new Set([...(match.regions ?? []), ...regions])].sort()
      }
      if (!business) delete match.business
      if ((match.kind === 'platform' || match.kind === 'telecom') && !firstParty) match.kind = kind === 'people_search' ? kind : 'broker'
      else if (kind === 'people_search' && match.kind !== 'platform' && match.kind !== 'telecom') match.kind = kind
      index(match, websites, others, names.map(nameKey))
      continue
    }

    const name = names[0]!
    const b: BrokerRecord = { id: uniqueId(name), name, domains, sources: [...tags], stats: {} }
    if (website) b.website = website
    if (emails[0]) b.email = emails[0]
    if (privacyUrl) b.privacyUrl = privacyUrl
    if (deleteUrl) b.deleteUrl = deleteUrl
    const extra = [...new Map(names.slice(1).map((n) => [nameKey(n), n] as const)).entries()].filter(([k]) => k !== nameKey(name)).map(([, n]) => n)
    if (extra.length) b.aliases = extra
    if (kind !== 'broker') b.kind = kind
    if (only) {
      b.only = only
      b.regions = [...regions].sort()
    }
    if (business) b.business = true
    report.added++
    out.push(b)
    index(b, websites, others, names.map(nameKey))
  }

  for (const b of out) {
    // Their dead-address list is about registry addresses, so it applies to our rows that matched nothing too.
    if (b.email && dead.has(b.email)) {
      report.deadEmailsRemoved++
      delete b.email
    }
    // A personal mailbox at a free mail provider is not a privacy desk, and often names a person.
    if (b.email && FREE_MAIL.has(b.email.split('@')[1]!)) {
      report.freeMailRemoved++
      delete b.email
    }
    b.domains = b.domains.filter((d) => !FREE_MAIL.has(d))
    if (!b.domains.length) b.domains = [...new Set([...hostsIn(b.website), ...hostsIn(b.privacyUrl)])].filter((d) => !FREE_MAIL.has(d))
    if (b.kind === undefined && looksLikePeopleSearch([b.name, b.dba ?? ''].join(' '), b.domains.map((d) => registrableDomain(d) ?? d))) b.kind = 'people_search'
  }
  const kept = out.filter((b) => (reachable(b) && b.domains.length > 0) || (report.dropped.push(b.name), false))
  return { brokers: kept.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)), report }

  /** The record these entries belong to: same website, then same domain anywhere, then same name. */
  function findMatch(es: readonly VendorEntry[], regions: ReadonlySet<string> | undefined, firstParty: boolean): BrokerRecord | undefined {
    const fits = (b: BrokerRecord) => (regions === undefined ? b.only === undefined : b.only !== undefined && (b.regions ?? []).some((r) => regions.has(r)))
    const pick = (list?: BrokerRecord[]) => list?.find(fits)
    for (const e of es) for (const d of matchDomains(hostsIn(e.website))) if (pick(byWebsite.get(d))) return pick(byWebsite.get(d))
    if (!firstParty) for (const e of es) for (const d of matchDomains([...hostsIn(e.website), ...hostsIn(e.rights_url)])) if (pick(byDomain.get(d))) return pick(byDomain.get(d))
    for (const e of es) if (pick(byName.get(nameKey(e.name)))) return pick(byName.get(nameKey(e.name)))
    return undefined
  }

  function uniqueId(name: string) {
    const base = slug(name) || 'broker'
    let id = base
    for (let n = 2; ids.has(id); n++) id = `${base}-${n}`
    ids.add(id)
    return id
  }
}

function hasBrokerSource(tags: ReadonlySet<string>) {
  return [...tags].some((t) => t !== 'platform' && t !== 'telecom')
}


/** Registrable domains worth matching on: never a shared form host or mail provider. */
function matchDomains(hosts: readonly string[]): string[] {
  return [...new Set(hosts.map((h) => registrableDomain(h)).filter((d): d is string => !!d && !SHARED_HOSTS.has(d)))]
}

// ───────────────────────────── who gets letters ─────────────────────────────

/** True when a resident of `jurisdiction` may write to this broker under our letters. */
export function appliesTo(b: { only?: readonly string[] }, jurisdiction: JurisdictionId): boolean {
  return b.only === undefined || b.only.includes(jurisdiction)
}

/**
 * Brokers and people-search sites, which the first-letter batch writes to. Platforms and phone companies are the
 * person's own accounts, and work-contact lists are opt-in: they wait for the person to ask. So do listed companies
 * the source found closed or unable to match a letter.
 */
export function isLetterBroker(b: { kind?: BrokerKind; business?: boolean; excluded?: string }): boolean {
  return LETTER_KINDS.has(b.kind ?? 'broker') && !b.business && !b.excluded
}

/** The brokers a first letter goes to for a resident of `jurisdiction`, in list order. */
export function lettersFor<B extends Pick<BrokerRecord, 'kind' | 'business' | 'excluded' | 'only' | 'email' | 'privacyUrl' | 'website' | 'deleteUrl'>>(list: readonly B[], jurisdiction: JurisdictionId): B[] {
  return list.filter((b) => isLetterBroker(b) && appliesTo(b, jurisdiction) && reachable(b))
}

/** Reachable by a letter (email) or a form (any page of its own). */
export function reachable(b: { email?: string; privacyUrl?: string; website?: string; deleteUrl?: string }): boolean {
  return !!(b.email || b.privacyUrl || b.website || b.deleteUrl)
}

export interface Coverage {
  /** Brokers and people-search sites a first letter can go to for someone in at least one of our jurisdictions. */
  total: number
  /** Of those, the ones a US resident (California) gets letters to. */
  us: number
  byKind: Record<BrokerKind, number>
  bySource: Record<string, number>
  email: number
  formOnly: number
  /** Listed by at least one state registry (California, Oregon, Texas). */
  registered: number
  /** Restricted to places we have no law for, so nobody gets letters to them yet. */
  noJurisdiction: number
  business: number
  /** Listed, but the source found them closed or unable to match a named letter. */
  excluded: number
}

export function coverageOf(list: readonly BrokerRecord[]): Coverage {
  const letters = list.filter((b) => isLetterBroker(b) && reachable(b) && b.only?.length !== 0)
  const byKind: Record<BrokerKind, number> = { broker: 0, people_search: 0, platform: 0, telecom: 0 }
  const bySource: Record<string, number> = {}
  for (const b of list) {
    byKind[b.kind ?? 'broker']++
    for (const s of b.sources) bySource[s] = (bySource[s] ?? 0) + 1
  }
  return {
    total: letters.length,
    us: lettersFor(list, 'us-ca').length,
    byKind,
    bySource: Object.fromEntries(Object.entries(bySource).sort(([a], [b]) => a.localeCompare(b))),
    email: list.filter((b) => b.email).length,
    formOnly: list.filter((b) => !b.email).length,
    registered: list.filter((b) => b.sources.some((s) => s === 'ca' || s === 'or' || s === 'tx')).length,
    noJurisdiction: list.filter((b) => b.only?.length === 0).length,
    business: list.filter((b) => b.business).length,
    excluded: list.filter((b) => b.excluded).length,
  }
}
