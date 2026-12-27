// Is this people-search listing the customer? Deterministic scoring with reasons a person can read. The model only
// extracts what the listing shows (name, age, places, relatives, phones); this code decides.
//
// match:    the exact name (the legal name, or one the customer listed), no contradiction, something that tells them
//           apart from a relative with the same name (the age fits, an email of theirs, the same Jr/Sr), and something
//           that tells them apart from a stranger with the same name (a city, a relative, a phone).
// possible: the name fits and the listing could be theirs, but it could as well be a relative or a namesake. The
//           customer is asked "Is this you?".
// no:       the name does not fit, or a hard fact rules it out (a different Jr/Sr, an age far off, a different middle
//           name) with nothing personal pointing the other way.
//
// The people most easily confused with the customer live in the same home: a parent or child with the same name, a
// spouse, a twin. They share the city, the phone and the relatives, so those never make a sure match on their own.

import { COMMON_NAME_AT, estimatedNamesakes, mostlySurname } from './name-frequency.ts'
import { nicknameOf } from './nicknames.ts'

export interface MatchProfile {
  legalName: string
  /** Maiden names, nicknames, earlier names: full names the customer has gone by. */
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
  /** Phones and relatives shown on listings the customer said are NOT them (a parent, a namesake). */
  notMine?: { phones: string[]; relatives: string[] }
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

const unaccent = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')

/** Lowercase, no accents, no punctuation, single spaces. */
export function normalizeText(s: string): string {
  return unaccent(s)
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

// ───────────── names ─────────────

const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'rev', 'sir', 'hon'])
const CREDENTIALS = new Set(['md', 'phd', 'esq', 'dds', 'dvm', 'cpa', 'rn', 'jd'])
/** Jr, Sr and the numerals say which of two people with one name this is, so they are kept and compared. */
const GENERATIONS: Record<string, string> = { jr: 'Jr', junior: 'Jr', sr: 'Sr', senior: 'Sr', ii: 'II', '2nd': 'II', iii: 'III', '3rd': 'III', iv: 'IV', '4th': 'IV', v: 'V', '5th': 'V' }
/** Words that belong to the surname after them: "de la Cruz", "van der Berg", "St John". */
const PARTICLES = new Set(['de', 'del', 'della', 'la', 'las', 'los', 'le', 'van', 'von', 'der', 'den', 'di', 'da', 'dos', 'du', 'st', 'mc', 'mac', 'bin', 'al', 'el'])
/**
 * "Van" and "Le" are also given names. "Minh Van Nguyen" is Minh Nguyen with the middle name Van; "Erik Van Dyke" has
 * the surname Van Dyke. Both readings are kept and compared. Which one is typed into a search or a form is decided by
 * the word after it: before one of the most frequent Vietnamese family names it is read as a middle name.
 */
const GIVEN_TOO = new Set(['van', 'le'])
const AFTER_A_MIDDLE_NAME = new Set(['nguyen', 'tran', 'le', 'pham', 'huynh', 'hoang', 'phan', 'vu', 'vo', 'dang', 'bui', 'do', 'ho', 'ngo', 'duong', 'ly', 'truong', 'dinh', 'lam', 'trinh', 'doan', 'luong'])

export interface NameParts {
  first: string
  middle: string[]
  /**
   * One part for "Smith"; two for a hyphenated or "Last Last, First" surname; particles are parts of their own
   * (["de", "la", "cruz"]). Lower-case, no punctuation.
   */
  last: string[]
  /** "Jr", "Sr", "II", "III", "IV", "V", or null. */
  suffix: string | null
  /**
   * The name as typed, without title or suffix: { first: "John", last: "Smith-Jones", full: "John A Smith-Jones" }.
   * Searches use `first` and `last`; `full` has the middle name in it, which a site's search box takes for surname.
   */
  typed: { first: string; last: string; full: string }
  /** The other way to read the same words, when a lone "Van" or "Le" may be a middle name or the start of the surname. */
  alt?: Omit<NameParts, 'alt'>
}

const bare = (token: string) => unaccent(token).toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '')

interface Token {
  /** As typed, without surrounding punctuation. */
  raw: string
  key: string
}
const tokensOf = (s: string): Token[] =>
  s
    .split(/\s+/)
    .map((w) => ({ raw: w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''), key: bare(w) }))
    .filter((t) => t.key)
const trailer = (t: Token) => !!GENERATIONS[t.key] || CREDENTIALS.has(t.key)

/** Takes "Jr", "III", "MD" off the end, leaving at least `keep` words. Returns the generation found, if any. */
function peel(list: Token[], keep: number, skip: ReadonlySet<string> = new Set()): string | null {
  let suffix: string | null = null
  while (list.length > keep && trailer(list.at(-1)!) && !skip.has(list.at(-1)!.key)) suffix = GENERATIONS[list.pop()!.key] ?? suffix
  return suffix
}

function partsOf(given: Token[], lastTokens: Token[], suffix: string | null): Omit<NameParts, 'alt'> | null {
  const first = given[0]
  const last = lastTokens.flatMap((t) => t.key.split('-')).filter(Boolean)
  if (!first || !last.length) return null
  return {
    first: first.key.replace(/-/g, ''),
    middle: given.slice(1).map((t) => t.key.replace(/-/g, '')),
    last,
    suffix,
    typed: { first: first.raw, last: lastTokens.map((t) => t.raw).join(' '), full: [...given, ...lastTokens].map((t) => t.raw).join(' ') },
  }
}

/**
 * "Dr. John A. Smith Jr." / "SMITH, JOHN A" / "Mary Smith-Jones" / "Maria de la Cruz" -> parts. Null when there is no
 * first and last name. A second surname written with a space ("Maria Garcia Lopez") cannot be told from a middle
 * name, so it is read as one; the comparison allows for both readings.
 */
export function nameParts(full: string): NameParts | null {
  const comma = full.indexOf(',')
  const left = comma >= 0 ? tokensOf(full.slice(0, comma)) : []
  const right = comma >= 0 ? tokensOf(full.slice(comma + 1).replace(/,/g, ' ')) : []
  if (left.length && right.length && !right.every(trailer)) {
    // "Smith, John A": last name first. A lone V after the first name is a middle initial, not "the fifth".
    let given = right
    while (given.length > 1 && TITLES.has(given[0]!.key)) given = given.slice(1)
    const suffix = peel(left, 1) ?? peel(given, 1, new Set(['v']))
    return partsOf(given, left, suffix)
  }
  // "John Smith" and "John Smith, Jr."
  let all = tokensOf(full.replace(/,/g, ' '))
  while (all.length > 2 && TITLES.has(all[0]!.key)) all = all.slice(1)
  const suffix = peel(all, 2)
  if (all.length < 2) return null
  // Particles directly before the last word are part of the surname: "de la Cruz".
  let n = 1
  while (n < all.length - 1 && PARTICLES.has(all[all.length - n - 1]!.key)) n++
  const read = (words: number) => partsOf(all.slice(0, all.length - words), all.slice(all.length - words), suffix)
  const particle = all[all.length - 2]!
  // One particle that is also a given name: two readings. Written small in a name that has capitals ("Erik van Dyke"),
  // it is a particle.
  const isLower = (t: Token) => t.raw[0] !== t.raw[0]!.toUpperCase()
  const writtenSmall = isLower(particle) && !all.every(isLower)
  if (n !== 2 || !GIVEN_TOO.has(particle.key) || writtenSmall) return read(n)
  const asSurname = read(2)
  const asMiddle = read(1)
  if (!asSurname || !asMiddle) return asSurname ?? asMiddle
  return AFTER_A_MIDDLE_NAME.has(all.at(-1)!.key) ? { ...asMiddle, alt: asSurname } : { ...asSurname, alt: asMiddle }
}

/** Every way the words of a name may be read: one, or two for "Minh Van Nguyen" and "Erik Van Dyke". */
export function nameReadings(full: string): Omit<NameParts, 'alt'>[] {
  const p = nameParts(full)
  return p ? (p.alt ? [p, p.alt] : [p]) : []
}

/**
 * "Maria Garcia Lopez" and "Juan Garcia y Lopez": the double surname the words may be, when the word before the last is a
 * frequent surname and no usual first name. Null for a middle name. For searching both ways: a site may file her under Garcia.
 */
export function doubleSurname(full: string): { first: string; last: string } | null {
  const p = nameParts(full)
  if (!p || full.includes(',') || p.last.length !== 1) return null
  const words = p.typed.full.split(' ')
  const from = words.length - (p.middle.at(-1) === 'y' ? 3 : 2)
  return from >= 1 && mostlySurname(normalizeText(words[from]!)) ? { first: p.typed.first, last: words.slice(from).join(' ') } : null
}

/** The surname without its particles ("de la Cruz" -> ["cruz"]); a surname that is only a particle ("Le") stays. */
export function surnameCore(last: readonly string[]): string[] {
  const core = last.filter((x) => !PARTICLES.has(x))
  return core.length ? core : [...last]
}

type Fit = 'exact' | 'close' | 'none'
type Reading = Omit<NameParts, 'alt'>

/** "Mary Ann" and "Maryann" are one name. Only a whole middle name joins: "Paul A" is not "Paula". */
const joined = (x: Reading) => ((x.middle[0]?.length ?? 0) > 1 ? x.first + x.middle[0] : null)

function firstFit(p: Reading, l: Reading): Fit {
  if (p.first === l.first) return 'exact'
  if (joined(p) === l.first || joined(l) === p.first) return 'exact'
  if (p.first.length === 1 || l.first.length === 1) return p.first[0] === l.first[0] ? 'close' : 'none'
  return nicknameOf(p.first, l.first) ? 'close' : 'none'
}

/**
 * Surnames agree exactly when they have the same parts, or one side shows a double surname the other writes with the
 * extra part as a middle name. Half of a double surname (a married or maiden half) is only close, and so is a surname
 * shown without its particles ("Cruz" for "de la Cruz").
 */
function lastFit(p: Reading, l: Reading): Fit {
  const sameSet = (x: readonly string[], y: readonly string[]) => new Set(x).size === new Set(y).size && x.every((part) => y.includes(part))
  if (sameSet(p.last, l.last) || p.last.join('') === l.last.join('')) return 'exact'
  const a = surnameCore(p.last)
  const b = surnameCore(l.last)
  if (sameSet(a, b)) return 'close'
  if (a.some((x) => b.includes(x))) {
    const restOfA = a.filter((x) => !b.includes(x))
    const restOfB = b.filter((x) => !a.includes(x))
    if (restOfA.every((x) => l.middle.includes(x)) && restOfB.every((x) => p.middle.includes(x))) return 'exact'
    return 'close'
  }
  // "Maria Garcia" for "Maria Garcia Lopez": the listing may show the first of two surnames.
  const full = (m: string[]) => m.filter((x) => x.length > 1)
  if (b.some((x) => full(p.middle).includes(x)) || a.some((x) => full(l.middle).includes(x))) return 'close'
  return 'none'
}

interface NameFit {
  strength: 0 | 1 | 2
  profile: Reading
  listed: Reading
}

/** The best fit over the ways each name may be read; the first reading of each wins a tie. */
function compareNames(profileName: string, listed: string): NameFit | null {
  let best: NameFit | null = null
  for (const p of nameReadings(profileName)) {
    for (const l of nameReadings(listed)) {
      const first = firstFit(p, l)
      const last = lastFit(p, l)
      const strength = first === 'none' || last === 'none' ? 0 : first === 'exact' && last === 'exact' ? 2 : 1
      if (!best || strength > best.strength) best = { strength, profile: p, listed: l }
    }
  }
  return best
}

/**
 * Could `other` be another name of the person whose legal name this is? It must keep something of it: the first name
 * (or a nickname of it) or the surname. A maiden or married name keeps the first name, a nickname keeps the surname.
 * A name that keeps neither is somebody else's. An initial alone keeps nothing: "A Stranger" is not "Alice Lee".
 * A single word counts when it is the first name, a nickname of it, or a part of the surname.
 */
export function relatedName(legalName: string, other: string): boolean {
  const word = normalizeText(other)
  for (const p of nameReadings(legalName)) {
    if (word && !word.includes(' ')) {
      if (word.length > 1 && (word === p.first || nicknameOf(p.first, word) || p.last.includes(word))) return true
      continue
    }
    for (const l of nameReadings(other)) {
      const first = p.first.length > 1 && l.first.length > 1 && firstFit(p, l) !== 'none'
      if (first || lastFit(p, l) !== 'none') return true
    }
  }
  return false
}

/** Strength of a name match: 2 the same first and last name, 1 close (an initial, a nickname, half a double surname), 0 none. */
export function nameStrength(profileName: string, listed: string): 0 | 1 | 2 {
  return compareNames(profileName, listed)?.strength ?? 0
}

/** Is this name shared by so many people that a city and an age could fit a stranger? From the bundled frequency list. */
export function isCommonName(fullName: string): boolean {
  const p = nameParts(fullName)
  // The frequency list writes a surname with particles as one word ("delacruz").
  const surname = (last: string[]) => (surnameCore(last).length < last.length ? [last.join('')] : last)
  return !!p && estimatedNamesakes(p.first, surname(p.last)) >= COMMON_NAME_AT
}

// ───────────── places ─────────────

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
  /**
   * Several people share this name, so city and age are not proof enough. Left out: decided from the bundled
   * name-frequency list. The caller may add what the sites' result pages showed (many people with the name).
   */
  commonName?: boolean
  /**
   * This listing shares a phone or a relative with a listing the customer said is not them. For a caller that keeps
   * those only as digests and so compares them itself, in place of `MatchProfile.notMine`.
   */
  sharesNotMine?: boolean
}

export function matchListing(profile: MatchProfile, c: MatchCandidate, opts: MatchOptions = {}): MatchResult {
  const reasons: string[] = []
  const names = [profile.legalName, ...(profile.otherNames ?? [])]
  const fits = names.map((n) => compareNames(n, c.name)).filter((f): f is NameFit => !!f)
  const strength = Math.max(0, ...fits.map((f) => f.strength)) as 0 | 1 | 2
  if (strength === 0) return { verdict: 'no', score: 0, reasons: [`The name "${c.name}" does not match.`] }
  const best = fits.filter((f) => f.strength === strength)
  const listed = best[0]!.listed
  reasons.push(strength === 2 ? 'Name matches.' : `Name is close ("${c.name}").`)
  const no = (why: string): MatchResult => ({ verdict: 'no', score: 0, reasons: [...reasons, why] })

  // Jr, Sr, II, III: a different one is a different person, whatever else agrees.
  const mySuffix = names.map((n) => nameParts(n)?.suffix).find((s) => s) ?? null
  if (mySuffix && listed.suffix && mySuffix !== listed.suffix) return no(`The listing is for a ${listed.suffix}; you are a ${mySuffix}.`)
  const sameSuffix = !!mySuffix && mySuffix === listed.suffix
  const suffixUnclear = (mySuffix || listed.suffix) && !sameSuffix
  let score = strength === 2 ? 1 : 0
  /** Facts that agree, of any kind. */
  let facts = 0
  if (sameSuffix) {
    facts++
    reasons.push(`Shows the same suffix (${mySuffix}).`)
  }
  /** Facts few namesakes share: a past city, a relative, a phone, an email. */
  let telling = 0
  let contradiction: string | null = null
  const common = opts.commonName ?? names.some(isCommonName)

  // Middle names: "John A. Smith" is not "John B. Smith". A part of a double surname is not a middle name.
  const middleOf = (f: NameFit) => ({ mine: f.profile.middle.filter((m) => !f.listed.last.includes(m))[0], theirs: f.listed.middle.filter((m) => !f.profile.last.includes(m))[0] })
  const middles = best.map(middleOf)
  if (middles.every((m) => m.mine && m.theirs && m.mine[0] !== m.theirs[0])) contradiction = `The middle name in "${c.name}" is not yours.`
  else if (middles.some((m) => m.mine && m.mine === m.theirs && m.mine.length > 1)) {
    score += 2
    facts++
    reasons.push('Middle name matches.')
  }

  // Age: the one fact that tells a parent from a child with the same name.
  let ageFits = false
  if (profile.birthYear && c.age !== null && c.age > 0) {
    const year = new Date(opts.now ?? Date.now()).getUTCFullYear()
    const expected = year - profile.birthYear
    const off = Math.min(Math.abs(c.age - expected), Math.abs(c.age - (expected - 1)))
    if (off <= 1) {
      score += 2
      facts++
      ageFits = true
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
  const places = c.locations.map(parsePlace).filter((p) => p.city || p.state)
  const sameCity = (a: Place, b: Place) => !!a.city && !!b.city && a.city === b.city && (!a.state || !b.state || a.state === b.state)
  let located = false
  let elsewhere: string | null = null
  if (places.length) {
    const hitCurrent = places.find((p) => sameCity(p, current))
    const hitPast = places.find((p) => past.some((q) => sameCity(p, q)))
    const knownStates = new Set([current.state, ...past.map((p) => p.state)].filter(Boolean))
    const hitState = places.find((p) => p.state && knownStates.has(p.state))
    if (hitCurrent) {
      score += 3
      facts++
      located = true
      reasons.push(`Lists your city (${c.locations[places.indexOf(hitCurrent)]}).`)
    }
    if (hitPast) {
      score += 2
      facts++
      telling++
      located = true
      reasons.push(`Lists a city you lived in (${c.locations[places.indexOf(hitPast)]}).`)
    }
    if (!hitCurrent && !hitPast && hitState) {
      score += 1
      reasons.push(`Lists your state (${hitState.state}) but not your city.`)
    }
    // Brokers hold old addresses. Somewhere the customer never told us about may be an old home, so it is asked, not ruled out.
    if (!hitCurrent && !hitPast && !hitState && knownStates.size) elsewhere = `Lists only places you have not told us about (${c.locations.slice(0, 2).join('; ')}).`
  }

  // A phone ties the listing to the household, not to one person in it: it tells strangers apart, never relatives.
  const myPhones = new Set((profile.phones ?? []).map(digits).filter((d) => d.length === 10))
  const phone = (c.phones ?? []).some((p) => myPhones.has(digits(p)))
  if (phone) {
    score += 4
    facts++
    telling++
    located = true
    reasons.push('Lists one of your phone numbers.')
  }
  // An email address is one person's.
  const myEmails = new Set((profile.emails ?? []).map((e) => e.trim().toLowerCase()))
  const email = (c.emails ?? []).some((e) => myEmails.has(e.trim().toLowerCase()))
  if (email) {
    score += 4
    facts++
    telling++
    located = true
    reasons.push('Lists one of your email addresses.')
  }

  // Relatives
  const rel = (profile.relatives ?? []).filter((r) => nameParts(r))
  const relHits = c.relatives.filter((r) => rel.some((k) => nameStrength(k, r) === 2))
  if (relHits.length) {
    score += 2
    facts++
    telling++
    located = true
    reasons.push(`Lists ${relHits.length === 1 ? 'a relative' : 'relatives'} you named (${relHits.slice(0, 2).join(', ')}).`)
  }

  // The same phone as a listing already known to be theirs counts like a phone. The same relative only hints: a
  // namesake's family can hold that name too, so it orders the questions and never decides.
  const has = (list: string[] | undefined, values: string[] | undefined, same: (a: string, b: string) => boolean) => (values ?? []).find((v) => (list ?? []).some((k) => same(k, v)))
  const samePhone = (a: string, b: string) => digits(a).length === 10 && digits(a) === digits(b)
  const samePerson = (a: string, b: string) => nameStrength(a, b) === 2
  if (!phone && has(profile.linked?.phones, c.phones, samePhone)) {
    score += 2
    facts++
    telling++
    located = true
    reasons.push('Shows the same phone number as another listing of yours.')
  }
  const sharedRelative = relHits.length ? undefined : has(profile.linked?.relatives, c.relatives, samePerson)
  if (sharedRelative) {
    score += 1
    reasons.push(`Shows the same relative as another listing of yours (${sharedRelative}).`)
  }

  // Shares a phone or a relative with a listing the customer said is not them: likely that same other person again.
  const notMine = !ageFits && !email && (opts.sharesNotMine || has(profile.notMine?.phones, c.phones, samePhone) || has(profile.notMine?.relatives, c.relatives, samePerson))

  const personal = ageFits || email || sameSuffix
  if (contradiction) {
    // A shared phone or address does not outweigh a wrong age or middle name. With one, it may still be them: ask.
    if (!phone && !email) return { verdict: 'no', score, reasons: [...reasons, contradiction] }
    return { verdict: 'possible', score, reasons: [...reasons, contradiction, 'A phone number or address can be shared by a household, so we ask.'] }
  }
  const ask = (why: string): MatchResult => ({ verdict: 'possible', score, reasons: [...reasons, why] })
  if (elsewhere && !email && !phone) {
    // For a common name, a listing somewhere else with nothing more is one of thousands of strangers.
    if (common && !ageFits && !telling) return { verdict: 'no', score, reasons: [...reasons, elsewhere] }
    return ask(elsewhere)
  }
  if (strength < 2) return ask('The name is not exactly yours. If you go by it, add it to your other names.')
  if (notMine) return ask('Shares details with a listing you said is not you.')
  if (suffixUnclear && !ageFits && !email) return ask(mySuffix ? `The listing does not say whether it is the ${mySuffix}.` : `The listing is for a ${listed.suffix}.`)
  if (email) return { verdict: 'match', score, reasons }
  if (located && !personal) return ask(`Nothing here tells you apart from a relative with the same name.${profile.birthYear ? '' : ' Your birth year would settle it.'}`)
  if (!located || facts < 2) return ask('Not enough to be sure it is you.')
  if (common && !telling) return ask('Several people share this name, so city and age are not enough.')
  return { verdict: 'match', score, reasons }
}

/**
 * Is what a listing's address shows now still the record it showed before? A site can reuse an address: the next
 * person with that name moves into the slot once a record is removed, or the link only meant "third result". So an
 * approval given for one record is never carried over to another. The earlier record stands in as the profile:
 * a different name, an age three or more years off, another middle name or suffix means another person. Where that
 * leaves it open, the two must share a city or a relative, unless one of them shows neither.
 * `readAt` is when `before` was read, so its age is compared as a birth year.
 */
export function sameRecord(before: MatchCandidate, after: MatchCandidate, opts: { now?: number; readAt?: number } = {}): boolean {
  const now = opts.now ?? Date.now()
  if (nameStrength(before.name, after.name) < 2) return false
  const places = (c: MatchCandidate) => c.locations.map(parsePlace).filter((p) => p.city)
  const [home, ...older] = places(before)
  const asProfile: MatchProfile = {
    legalName: before.name,
    birthYear: before.age ? new Date(opts.readAt ?? now).getUTCFullYear() - before.age : null,
    city: home?.city ?? null,
    region: home?.state ?? null,
    pastCities: older.map((p) => ({ city: p.city!, region: p.state })),
    relatives: before.relatives,
  }
  const m = matchListing(asProfile, after, { now, commonName: false })
  if (m.verdict !== 'possible') return m.verdict === 'match'
  const shows = (c: MatchCandidate) => places(c).length > 0 || c.relatives.length > 0
  if (!shows(before) || !shows(after)) return true
  const samePlace = places(after).some((p) => places(before).some((q) => p.city === q.city && (!p.state || !q.state || p.state === q.state)))
  return samePlace || after.relatives.some((r) => before.relatives.some((k) => nameStrength(k, r) === 2))
}
