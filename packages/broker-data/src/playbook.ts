// What the catalog and the register know about each company, in the playbook's form (docs/playbook.md), and the companies
// themselves with the domains and names that are theirs. Facts read on public pages by hand are in data/playbook.json.

import type { PlaybookCompany, PlaybookKind, PlaybookSubject } from '@sepia/core'
import researched from '../data/playbook.json' with { type: 'json' }
import { brokers, syncedAt } from './index.ts'
import { coveredWith, familyOf, peopleSearchCheckedAt, peopleSearchSites, registryBrokerFor } from './people-search.ts'

const companies = new Map<string, PlaybookCompany>()
for (const b of brokers) {
  companies.set(`broker:${b.id}`, { subject: `broker:${b.id}`, name: b.name, domains: b.domains, ...(b.email && !b.excluded ? { email: b.email } : {}), hasPage: !!(b.privacyUrl ?? b.website), names: [b.dba, ...(b.aliases ?? [])].filter((n): n is string => !!n) })
}
for (const s of peopleSearchSites) {
  companies.set(`ps:${s.id}`, { subject: `ps:${s.id}`, name: s.name, domains: s.domains, names: [...(s.parent ? [s.parent] : []), ...familyOf(s).map((f) => f.name)] })
}

export const playbookCompany = (subject: string): PlaybookCompany | undefined => companies.get(subject)
export const playbookSubjects = (): PlaybookSubject[] => [...companies.values()].map((c) => c.subject)

/** The entries about one company under its two roles: the site we search, and the broker we write to. */
export function relatedSubject(subject: PlaybookSubject): PlaybookSubject | null {
  const [role, id] = [subject.slice(0, subject.indexOf(':')), subject.slice(subject.indexOf(':') + 1)]
  if (role === 'ps') {
    const site = peopleSearchSites.find((s) => s.id === id)
    const b = site && registryBrokerFor(site, brokers)
    return b ? `broker:${b.id}` : null
  }
  const site = peopleSearchSites.find((s) => registryBrokerFor(s, brokers)?.id === id)
  return site ? `ps:${site.id}` : null
}

export interface CatalogPlaybookFact {
  subject: PlaybookSubject
  kind: PlaybookKind
  value: Record<string, unknown>
  /** The day of the source it stands in. */
  at: number
}

/** The first address in a field some registries fill with several. */
const firstUrl = (raw: string) => raw.split(/[;\s]+/)[0]!

/** Every fact the two catalogs hold. "unknown" is no fact, and prose (`notes`) is not taken over. */
export function catalogFacts(): CatalogPlaybookFact[] {
  const facts: CatalogPlaybookFact[] = []
  const registryDay = Date.parse(syncedAt)
  for (const b of brokers) {
    const add = (kind: PlaybookKind, value: Record<string, unknown>) => facts.push({ subject: `broker:${b.id}`, kind, value, at: registryDay })
    // A company that is listed but gets no letters (`excluded`) has no mailbox here either.
    if (b.email && !b.excluded) add('contact_email', { email: b.email })
    if (b.privacyUrl) add('privacy_page', { url: firstUrl(b.privacyUrl) })
    // As filed with the California registry. Zero requests say nothing about how long one takes.
    if (b.stats.deleteRequests && b.stats.deleteMedianDays) add('usual_days', { step: 'delete', days: Math.min(400, Math.round(b.stats.deleteMedianDays)) })
  }
  for (const s of peopleSearchSites) {
    if (!s.active) continue
    const at = Date.parse(s.checkedAt ?? peopleSearchCheckedAt)
    const add = (kind: PlaybookKind, value: Record<string, unknown>) => facts.push({ subject: `ps:${s.id}`, kind, value, at })
    if (s.optOutUrl !== 'unknown') add('form_address', { url: s.optOutUrl })
    if (s.confirmation !== 'unknown') add('confirmation', { by: s.confirmation })
    if (s.needsAccount !== 'unknown') add('account_needed', { needed: s.needsAccount })
    if (s.needsListingUrl === true) add('field', { field: 'listing_url', required: true })
    for (const f of s.formRequires ?? []) add('field', { field: f === 'birthYear' ? 'birth_year' : 'birth_date', required: true })
    for (const other of coveredWith(s)) add('covers', { subject: `ps:${other.id}` })
  }
  return facts
}

/** Facts researched on public pages, as they are in the repository (contracts `PlaybookFile`; the gate checks each). */
export const researchedFile: unknown = researched
