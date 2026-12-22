// Is this people-search listing the customer? Deterministic scoring with reasons a person can read. The model only
// extracts what the listing shows (name, age, places, relatives, phones); this code decides.
//
// match:    the name fits and at least two independent facts agree (or one strong one: a known phone or email).
// possible: the name fits and nothing contradicts it, but the evidence is thin: the customer is asked "Is this you?".
// no:       the name does not fit, or a hard fact contradicts it (age far off, a different state only).

export interface MatchProfile {
  legalName: string
  /** Maiden names, nicknames, earlier names. */
  otherNames?: string[]
  birthYear?: number | null
  city?: string | null
  /** State or region: "CA" or "California". */
  region?: string | null
  pastCities?: { city: string; region?: string | null }[]
  phones?: string[]
  emails?: string[]
  relatives?: string[]
  /** Phones and relatives shown on listings already known to be this person: they tie other sites' listings to it. */
  linked?: { phones: string[]; relatives: string[] }
}

export interface MatchCandidate {
  name: string
  age: number | null
  /** As the site shows them: "Oakland, CA", "Portland OR", "San Francisco, California". */
  locations: string[]
  relatives: string[]
  phones?: string[]
  emails?: string[]
}

export type MatchVerdictKind = 'match' | 'possible' | 'no'

export interface MatchResult {
  verdict: MatchVerdictKind
  score: number
  reasons: string[]
}

const US_STATES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC',
  florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME',
  maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV',
  'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK',
  oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT',
  virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
}
const CODES = new Set(Object.values(US_STATES))

/** Lowercase, no accents, no punctuation, single spaces. */
export function normalizeText(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** "CA", "ca", "California" -> "CA". */
export function toStateCode(s: string | null | undefined): string | null {
  if (!s) return null
  const n = normalizeText(s)
  if (n.length === 2 && CODES.has(n.toUpperCase())) return n.toUpperCase()
  return US_STATES[n] ?? null
}

const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v', 'mr', 'mrs', 'ms', 'dr'])

interface NameParts {
  first: string
  last: string
  middle: string[]
}

export function nameParts(full: string): NameParts | null {
  const tokens = normalizeText(full)
    .split(' ')
    .filter((t) => t && !SUFFIXES.has(t))
  if (tokens.length < 2) return null
  return { first: tokens[0]!, last: tokens[tokens.length - 1]!, middle: tokens.slice(1, -1) }
}

/** First names agree: equal, one an initial of the other, or a shared 3+ letter start covering the shorter name but its last letter. */
function firstAgrees(a: string, b: string): boolean {
  if (a === b) return true
  if (a.length === 1 || b.length === 1) return a[0] === b[0]
  let shared = 0
  while (shared < a.length && shared < b.length && a[shared] === b[shared]) shared++
  // Kate/Katherine, Alex/Alexander; not Jordan/Jorge.
  return shared >= 3 && shared >= Math.min(a.length, b.length) - 1
}

/** Strength of a name match: 2 exact first+last, 1 close (initial/prefix, or hyphenated last), 0 none. */
export function nameStrength(profileName: string, listed: string): 0 | 1 | 2 {
  const p = nameParts(profileName)
  const l = nameParts(listed)
  if (!p || !l) return 0
  const lastOk = p.last === l.last || p.last.split(' ').includes(l.last) || l.last === p.last.replace(/-/g, '') || normalizeText(listed).split(' ').includes(p.last)
  if (!lastOk) return 0
  if (p.first === l.first) return 2
  return firstAgrees(p.first, l.first) ? 1 : 0
}

interface Place {
  city: string | null
  state: string | null
}

/** "Oakland, CA" / "Oakland CA 94612" / "San Francisco, California" / "CA" -> { city, state }. */
export function parsePlace(s: string): Place {
  const parts = s.split(',').map((x) => x.trim()).filter(Boolean)
  if (parts.length >= 2) {
    const tail = parts[parts.length - 1]!.replace(/\b\d{5}(-\d{4})?\b/, '').trim()
    const state = toStateCode(tail)
    return { city: normalizeText(parts[0]!) || null, state }
  }
  const words = normalizeText(s.replace(/\b\d{5}(-\d{4})?\b/, '')).split(' ').filter(Boolean)
  if (!words.length) return { city: null, state: null }
  // Try the last one or two words as a state.
  for (const n of [2, 1]) {
    if (words.length < n) continue
    const st = toStateCode(words.slice(-n).join(' '))
    if (st) return { city: words.slice(0, -n).join(' ') || null, state: st }
  }
  return { city: words.join(' '), state: null }
}

const digits = (s: string) => s.replace(/\D/g, '').slice(-10)

export interface MatchOptions {
  /** For turning a birth year into an expected age. */
  now?: number
  /** Several people on the site share this name: city and age are then not proof enough. */
  commonName?: boolean
}

export function matchListing(profile: MatchProfile, c: MatchCandidate, opts: MatchOptions = {}): MatchResult {
  const reasons: string[] = []
  const names = [profile.legalName, ...(profile.otherNames ?? [])]
  const strength = Math.max(...names.map((n) => nameStrength(n, c.name))) as 0 | 1 | 2
  if (strength === 0) return { verdict: 'no', score: 0, reasons: [`The name "${c.name}" does not match.`] }
  reasons.push(strength === 2 ? 'Name matches.' : `Name is close ("${c.name}").`)

  let score = 0
  let strong = false
  let facts = 0
  /** Facts few namesakes share: a past city, a relative, a phone, an email, a full middle name. */
  let telling = 0
  let contradiction: string | null = null

  // Middle names: "John A. Smith" is not "John B. Smith".
  const listedMiddle = nameParts(c.name)?.middle[0]
  const middles = names.filter((n) => nameStrength(n, c.name) === strength).map((n) => nameParts(n)?.middle[0])
  if (listedMiddle && middles.length && middles.every((m) => m && m[0] !== listedMiddle[0])) contradiction = `The middle name in "${c.name}" is not yours.`
  else if (listedMiddle && middles.includes(listedMiddle) && listedMiddle.length > 1) {
    score += 2
    facts++
    telling++
    reasons.push('Middle name matches.')
  }

  // Age
  if (profile.birthYear && c.age !== null && c.age > 0) {
    const year = new Date(opts.now ?? Date.now()).getUTCFullYear()
    const expected = year - profile.birthYear
    const off = Math.min(Math.abs(c.age - expected), Math.abs(c.age - (expected - 1)))
    if (off <= 1) {
      score += 2
      facts++
      reasons.push(`Age ${c.age} fits your birth year.`)
    } else if (off >= 3) {
      contradiction ??= `Age ${c.age} does not fit your birth year.`
    } else {
      reasons.push(`Age ${c.age} is close to yours.`)
    }
  }

  // Places
  const current: Place = { city: profile.city ? normalizeText(profile.city) : null, state: toStateCode(profile.region) }
  const past: Place[] = (profile.pastCities ?? []).map((p) => ({ city: normalizeText(p.city), state: toStateCode(p.region ?? null) }))
  const listed = c.locations.map(parsePlace).filter((p) => p.city || p.state)
  const sameCity = (a: Place, b: Place) => !!a.city && !!b.city && a.city === b.city && (!a.state || !b.state || a.state === b.state)
  if (listed.length) {
    const hitCurrent = listed.find((p) => sameCity(p, current))
    const hitPast = listed.find((p) => past.some((q) => sameCity(p, q)))
    const knownStates = new Set([current.state, ...past.map((p) => p.state)].filter(Boolean))
    const hitState = listed.find((p) => p.state && knownStates.has(p.state))
    if (hitCurrent) {
      score += 3
      facts++
      reasons.push(`Lists your city (${c.locations[listed.indexOf(hitCurrent)]}).`)
    }
    if (hitPast) {
      score += 2
      facts++
      telling++
      reasons.push(`Lists a city you lived in (${c.locations[listed.indexOf(hitPast)]}).`)
    }
    if (!hitCurrent && !hitPast && hitState) {
      score += 1
      reasons.push(`Lists your state (${hitState.state}) but not your city.`)
    }
    if (!hitCurrent && !hitPast && !hitState && knownStates.size) contradiction ??= 'None of the places listed are places you have lived.'
  }

  // Phones and emails: strong
  const myPhones = new Set((profile.phones ?? []).map(digits).filter((d) => d.length === 10))
  if ((c.phones ?? []).some((p) => myPhones.has(digits(p)))) {
    score += 4
    strong = true
    facts++
    reasons.push('Lists one of your phone numbers.')
  }
  const myEmails = new Set((profile.emails ?? []).map((e) => e.trim().toLowerCase()))
  if ((c.emails ?? []).some((e) => myEmails.has(e.trim().toLowerCase()))) {
    score += 4
    strong = true
    facts++
    reasons.push('Lists one of your email addresses.')
  }

  // Relatives
  const rel = (profile.relatives ?? []).filter((r) => nameParts(r))
  const relHits = c.relatives.filter((r) => rel.some((k) => nameStrength(k, r) === 2))
  if (relHits.length) {
    score += 2
    facts++
    telling++
    reasons.push(`Lists ${relHits.length === 1 ? 'a relative' : 'relatives'} you named (${relHits.slice(0, 2).join(', ')}).`)
  }

  // The same phone or relative as a listing already known to be theirs.
  const linkedPhones = new Set((profile.linked?.phones ?? []).map(digits).filter((d) => d.length === 10))
  const sharesPhone = (c.phones ?? []).some((p) => linkedPhones.has(digits(p)))
  const shared = c.relatives.filter((r) => (profile.linked?.relatives ?? []).some((k) => nameStrength(k, r) === 2))
  if (!strong && !relHits.length && (sharesPhone || shared.length)) {
    score += 2
    facts++
    telling++
    reasons.push(sharesPhone ? 'Shows the same phone number as another listing of yours.' : `Shows the same relative as another listing of yours (${shared[0]}).`)
  }

  if (strength === 2) score += 1

  if (contradiction && !strong) return { verdict: 'no', score, reasons: [...reasons, contradiction] }
  if (contradiction) reasons.push(contradiction)
  if (strong || (facts >= 2 && strength === 2 && (telling > 0 || !opts.commonName))) return { verdict: 'match', score, reasons }
  if (facts >= 2 && opts.commonName) return { verdict: 'possible', score, reasons: [...reasons, 'Several people share this name, so city and age are not enough.'] }
  return { verdict: 'possible', score, reasons: [...reasons, 'Not enough to be sure it is you.'] }
}
