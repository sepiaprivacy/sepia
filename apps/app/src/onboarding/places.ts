// Where a person can say they live. Every US state is on the list, also the ones with no privacy law on file: brokers
// and people-search sites tell people apart by state, so "Another US state" alone would leave it out of the letters
// and make some sites impossible to search.

import { LAWS, type JurisdictionId, type Law } from '@sepia/core'

const STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine',
  MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
  NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
}

export interface Place {
  /** Unique in the list. */
  key: string
  label: string
  /** The law's short name, where one is on file. */
  detail?: string
  jurisdiction: JurisdictionId
  /** Two-letter state code, for a US state. */
  region: string | null
}

const all = Object.values(LAWS) as Law[]
const stateLaw = (code: string) => all.find((l) => l.region === 'US' && l.id === `us-${code.toLowerCase()}`)

const PLACES: Place[] = [
  ...Object.entries(STATES).map(([code, label]): Place => {
    const law = stateLaw(code)
    return { key: code, label, jurisdiction: law?.id ?? 'us-other', region: code, ...(law ? { detail: law.short } : {}) }
  }),
  // A territory, or somebody who would rather not say which state.
  { key: 'us-other', label: 'Elsewhere in the US', jurisdiction: 'us-other', region: null },
  ...all.filter((l) => l.region !== 'US').map((l): Place => ({ key: l.id, label: l.place, detail: l.short, jurisdiction: l.id, region: null })),
]

/** The places that match what was typed, by name, state code or law. */
export function placesFor(query: string): Place[] {
  const q = query.trim().toLowerCase()
  if (!q) return PLACES
  return PLACES.filter((p) => p.label.toLowerCase().includes(q) || p.detail?.toLowerCase().includes(q) || p.region?.toLowerCase() === q)
}

/** The place a profile is saved with. */
export function placeFor(jurisdiction: JurisdictionId | null | undefined, region: string | null | undefined): Place | null {
  if (!jurisdiction) return null
  const code = region?.trim().toUpperCase()
  return PLACES.find((p) => p.jurisdiction === jurisdiction && (jurisdiction !== 'us-other' || p.region === (code && STATES[code] ? code : null))) ?? null
}

/** Region and country as the profile stores them. */
export function placeOf(jurisdiction: JurisdictionId, region?: string | null): { region?: string; country?: string } {
  if (jurisdiction.startsWith('us-')) {
    const code = placeFor(jurisdiction, region)?.region
    return { ...(code ? { region: code } : {}), country: 'US' }
  }
  if (jurisdiction === 'uk') return { country: 'United Kingdom' }
  if (jurisdiction === 'canada') return { country: 'Canada' }
  return {}
}
