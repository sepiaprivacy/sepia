// The personal-field registry (@sepia/core personalFields) computed against the catalog facts the app ships with
// (src/data/fieldSites.ts, generated from packages/broker-data). Every disclosure in the app reads from this.

import { groupDisclosure, personalFields, type FieldDisclosure, type PersonalFieldId } from '@sepia/core'
import { FIELD_SITES } from '../data/fieldSites'

export const FIELDS: Record<PersonalFieldId, FieldDisclosure> = personalFields(FIELD_SITES)

/** One field, or several shown as one group. */
export function disclosureFor(ids: PersonalFieldId | readonly PersonalFieldId[]): FieldDisclosure {
  if (typeof ids === 'string') return FIELDS[ids]
  return ids.length === 1 ? FIELDS[ids[0]!] : groupDisclosure(ids.map((id) => FIELDS[id]))
}
