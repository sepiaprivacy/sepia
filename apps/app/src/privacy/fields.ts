// The personal-field registry (@sepia/core personalFields) computed against the catalog facts the app ships with
// (src/data/fieldSites.ts, generated from packages/broker-data). Every disclosure in the app reads from this.

import { groupDisclosure, personalFields, withSearchEngines, type FieldDisclosure, type PersonalFieldId } from '@sepia/core'
import { FIELD_SITES } from '../data/fieldSites'

export const FIELDS: Record<PersonalFieldId, FieldDisclosure> = personalFields(FIELD_SITES)

const TYPED = FIELDS.pastCities.sentTo
const audit = (id: PersonalFieldId, over: Partial<FieldDisclosure>): FieldDisclosure => ({ ...FIELDS[id], usedFor: ['search', 'matching'], sentTo: TYPED, storage: FIELDS.pastCities.storage, ...over })

/**
 * The same registry for an audit-only install, which writes no letter, fills in no form and asks no model: only the
 * search and the comparing are left of each use. The sites the audit reads take a name and a place, never an age.
 */
export const AUDIT_FIELDS: Record<PersonalFieldId, FieldDisclosure> = {
  ...FIELDS,
  legalName: audit('legalName', { why: 'People-search sites file people under their name, so the search uses it exactly as you type it.', withoutIt: 'Sepia cannot search for you.' }),
  place: audit('place', { why: 'Many people share your name. Your city and state find the listings that are more likely yours.', withoutIt: 'Some sites cannot be searched, and more of what is found is somebody else.' }),
  jurisdiction: audit('jurisdiction', { why: 'Sites that search by state get yours, and listings in your state are more likely yours.', withoutIt: 'More of what is found is somebody else.', storage: FIELDS.jurisdiction.storage }),
  birthYear: audit('birthYear', { why: 'Listings show an age, so your birth year rules out people with the same name and another age.', usedFor: ['matching'], sentTo: [], sites: [], withoutIt: 'More listings are left for you to look at.', storage: FIELDS.relatives.storage }),
}

/** One field, or several shown as one group. `engines`: the search engines that may be asked here, once the person says yes. */
export function disclosureFor(ids: PersonalFieldId | readonly PersonalFieldId[], auditOnly = false, engines: readonly string[] = []): FieldDisclosure {
  const of = (id: PersonalFieldId) => withSearchEngines((auditOnly ? AUDIT_FIELDS : FIELDS)[id], engines)
  if (typeof ids === 'string') return of(ids)
  return ids.length === 1 ? of(ids[0]!) : groupDisclosure(ids.map(of))
}
