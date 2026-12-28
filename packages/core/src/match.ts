// Is this people-search listing the customer? Deterministic scoring with reasons a person can read. The model only
// extracts what the listing shows (name, age, places, relatives, phones); this code decides.
//
// Two questions must both be settled. Is it a relative with the same name? Only an age or a Jr/Sr settles that. Is it a
// stranger with the same name? Telling facts settle that: a past city, a relative the person named, their own phone.
//
// match:    the exact name (the legal name, or one the customer listed), nothing that conflicts, the age within a year or
//           the same Jr/Sr, and enough telling facts. An uncommon name needs one, or the current city. A common name,
//           or one the frequency list does not know, needs two of different kinds, or their own phone plus the age.
// possible: anything short of that, or a conflict (a wrong age or middle name, one wrong letter in the surname) while
//           two telling facts agree. The customer is asked "Is this you?".
// no:       the name does not fit, a different Jr/Sr, or a conflict with fewer than two telling facts.
//
// The people most easily confused with the customer live in the same home: a parent or child with the same name, a
// spouse, a twin. They share the city, the phone and the relatives, so those never make a sure match on their own.
//
// The result also says, as data, which facts it used and what is missing, so that a caller can judge again when a fact
// is withdrawn, and can tell whether reading the listing's page could still change the answer.

import { mostlySurname, nameFrequency, type NameFrequency } from './name-frequency.ts'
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
  /** A relative with the same first and last name, as the person told us. Their birth year, if known, tells the two apart. */
  sameNameRelative?: { birthYear: number | null } | null
  /**
   * Phones and relatives shown on listings already known to be this person. Hints only: numbers are recycled and sites
   * copy each other, so they order the questions and never decide.
   */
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

export type FactKind =
  | 'name' | 'middle_name' | 'surname_spelling' | 'suffix' | 'age' | 'current_city' | 'past_city' | 'region' | 'other_place'
  | 'relative' | 'phone' | 'email' | 'linked_phone' | 'linked_relative' | 'rejected_listing'

/** One thing the verdict rests on. `ours` and `shown` are personal: store them encrypted and never give them to a model. */
export interface UsedFact {
  kind: FactKind
  /** `conflicts` counts against the listing. `hint` only orders the questions. */
  effect: 'agrees' | 'conflicts' | 'hint'
  /** How much it counts as a telling fact: 1, 0.5 (a relative with a common or unknown name) or 0. */
  telling: number
  /** The person's own detail it was compared with, as they gave it. Null when there is none to point to. */
  ours: string | null
  /** What the listing shows. */
  shown: string | null
}

export type MissingKind =
  /** The listing shows no age (its page may), or one that is near and proves nothing. */
  | 'age'
  /** The person has not told us their birth year, so no age can be compared. */
  | 'birth_year'
  /** Whether the listing is for the Jr or the Sr. */
  | 'suffix'
  /** Another telling fact: a past city, a relative or a phone. */
  | 'telling_fact'
  /** Seen in a search engine only: the listing's own page has to be read. */
  | 'page'
  /** Only the person can say: something conflicts, the name is not exactly theirs, or it resembles one they rejected. */
  | 'answer'

export interface MissingFact {
  kind: MissingKind
  /** Who could still supply it: the listing's own page, or the person. The person's yes always settles a listing. */
  from: 'page' | 'person'
}

/** What `matchListing()` returns: the verdict and, as data, what it rests on. */
export interface Judgement extends MatchResult {
  facts: UsedFact[]
  /** What stands between this and a sure match, the most important first. Empty unless the verdict is `possible`. */
  missing: MissingFact[]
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

const STATE_NAME = new RegExp(`\\b(?:${Object.keys(US_STATES).join('|')})\\b`, 'i')
/** Whether a text has the name of a US state in it. Not its two letters: "or" and "in" are words. */
export const namesState = (text: string): boolean => STATE_NAME.test(text)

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

/**
 * Is this the name of one of these relatives? Also with an initial or a nickname: a relative taken for another name of the person
 * would be searched for, and their listings taken for the person's.
 */
export const isRelativeName = (name: string, relatives: readonly string[]): boolean => relatives.some((r) => nameStrength(r, name) > 0 || (!!normalizeText(r) && normalizeText(r) === normalizeText(name)))

/**
 * How many people share this name: many (`common`), few (`uncommon`), or a name the bundled list does not have
 * (`unknown`). An unknown name needs as much proof as a common one, but is never ruled out for being common.
 */
export function nameCommonness(fullName: string): NameFrequency {
  const p = nameParts(fullName)
  if (!p) return 'unknown'
  // The frequency list writes a surname with particles as one word ("delacruz").
  return nameFrequency(p.first, surnameCore(p.last).length < p.last.length ? [p.last.join('')] : p.last)
}

/** Is this name known to be shared by so many people that a city and an age could fit a stranger? */
export const isCommonName = (fullName: string): boolean => nameCommonness(fullName) === 'common'

/** Exactly one letter apart: one changed, added, left out, or two neighbours swapped. */
function oneLetterApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 3) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  const [x, y] = [a.slice(i), b.slice(i)]
  return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1) || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2))
}

/** The same first name, and a surname one letter off: "John Smyth" for John Smith. Null when it is not that. */
function surnameTypo(profileName: string, listed: string): NameFit | null {
  for (const p of nameReadings(profileName)) for (const l of nameReadings(listed)) if (firstFit(p, l) === 'exact' && oneLetterApart(p.last.join(''), l.last.join(''))) return { strength: 0, profile: p, listed: l }
  return null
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
   * True: several people share this name, for example because the sites' result pages showed many. It can only raise
   * what a match needs. False or left out: the bundled name-frequency list decides, and a name it does not have still
   * needs as much as a common one.
   */
  commonName?: boolean
  /**
   * This listing shares a phone or a relative with a listing the customer said is not them. For a caller that keeps
   * those only as digests and so compares them itself, in place of `MatchProfile.notMine`.
   */
  sharesNotMine?: boolean
  /** Seen in a search engine's result only, not on the site's own page: never a sure match, whatever it shows. */
  searchResultOnly?: boolean
}

/** Is this listing the customer? See the rules at the top of this file. */
export function matchListing(profile: MatchProfile, c: MatchCandidate, opts: MatchOptions = {}): Judgement {
  return judge(profile, c, opts, false)
}

/**
 * Is this record the one described? For finding again, among the records one site shows, a listing the person already
 * confirmed: `record` is what that listing showed. The listing itself was judged by the stricter `matchListing()`, so
 * here one fact beyond the age is enough; with a common name that is an earlier place, a relative or a phone, not the
 * current city. Anything short of `match` means the record is not proven to be the one.
 */
export function matchRecord(record: MatchProfile, c: MatchCandidate, opts: MatchOptions = {}): Judgement {
  return judge(record, c, opts, true)
}

/** `records`: compares two records of one site rather than a person and a stranger (`matchRecord`). */
function judge(profile: MatchProfile, c: MatchCandidate, opts: MatchOptions, records: boolean): Judgement {
  const reasons: string[] = []
  const facts: UsedFact[] = []
  const missing: MissingFact[] = []
  let score = 0
  const use = (kind: FactKind, effect: UsedFact['effect'], ours: string | null, shown: string | null, telling = 0) => facts.push({ kind, effect, telling, ours, shown })
  const no = (why?: string): Judgement => ({ verdict: 'no', score, reasons: why ? [...reasons, why] : reasons, facts, missing: [] })
  const lack = (kind: MissingKind, from: MissingFact['from'] = 'page') => {
    if (!missing.some((m) => m.kind === kind)) missing.push({ kind, from })
  }

  const names = [profile.legalName, ...(profile.otherNames ?? [])]
  const fits = names.flatMap((name) => {
    const fit = compareNames(name, c.name)
    return fit ? [{ ...fit, name }] : []
  })
  const strength = Math.max(0, ...fits.map((f) => f.strength)) as 0 | 1 | 2
  // One wrong letter in the surname is a conflict to weigh, not another name.
  const typos = strength ? [] : names.flatMap((name) => {
    const fit = surnameTypo(name, c.name)
    return fit ? [{ ...fit, name }] : []
  })
  const best = strength ? fits.filter((f) => f.strength === strength) : typos
  if (!best.length) {
    use('name', 'conflicts', profile.legalName, c.name)
    return no(`The name "${c.name}" does not match.`)
  }
  const listed = best[0]!.listed
  const conflicts: string[] = []
  if (strength) {
    use('name', strength === 2 ? 'agrees' : 'hint', best[0]!.name, c.name)
    reasons.push(strength === 2 ? 'Name matches.' : `Name is close ("${c.name}").`)
    if (strength === 2) score += 1
  } else {
    use('surname_spelling', 'conflicts', best[0]!.name, c.name)
    conflicts.push(`The surname in "${c.name}" differs by one letter.`)
  }

  // Jr, Sr, II, III: a different one is a different person, whatever else agrees.
  const mySuffix = names.map((n) => nameParts(n)?.suffix).find((s) => s) ?? null
  if (mySuffix && listed.suffix && mySuffix !== listed.suffix) {
    use('suffix', 'conflicts', mySuffix, listed.suffix)
    score = 0
    return no(`The listing is for a ${listed.suffix}; you are a ${mySuffix}.`)
  }
  const sameSuffix = !!mySuffix && mySuffix === listed.suffix
  const suffixUnclear = !!(mySuffix || listed.suffix) && !sameSuffix
  if (sameSuffix) {
    use('suffix', 'agrees', mySuffix, listed.suffix)
    reasons.push(`Shows the same suffix (${mySuffix}).`)
  }

  // Middle names: "John A. Smith" is not "John B. Smith". A part of a double surname is not a middle name. Another name
  // given without its middle name does not excuse a wrong one; another name whose middle name agrees does.
  const middles = best.map((f) => ({ mine: f.profile.middle.filter((m) => !f.listed.last.includes(m))[0], theirs: f.listed.middle.filter((m) => !f.profile.last.includes(m))[0] }))
  const bothShown = middles.filter((m): m is { mine: string; theirs: string } => !!m.mine && !!m.theirs)
  // An initial fits any name it starts. Two whole names have to be one name, give or take a letter ("Ann", "Anne").
  const oneMiddle = (a: string, b: string) => a[0] === b[0] && (a.length === 1 || b.length === 1 || a === b || oneLetterApart(a, b) || nicknameOf(a, b))
  const agreeing = bothShown.filter((m) => oneMiddle(m.mine, m.theirs))
  const wrong = bothShown.find((m) => !oneMiddle(m.mine, m.theirs))
  const whole = agreeing.find((m) => m.mine === m.theirs && m.mine.length > 1)
  if (wrong && !agreeing.length) {
    use('middle_name', 'conflicts', wrong.mine, wrong.theirs)
    conflicts.push(`The middle name in "${c.name}" is not yours.`)
  } else if (whole) {
    use('middle_name', 'agrees', whole.mine, whole.theirs)
    score += 2
    reasons.push('Middle name matches.')
  }

  // Age: the one fact that tells a parent from a child with the same name.
  let ageFits = false
  const twin = profile.sameNameRelative ?? null
  const shownAge = c.age !== null && c.age > 0 ? c.age : null
  // The birthday may still be to come this year.
  const yearsOff = (bornIn: number, age: number) => {
    const expected = new Date(opts.now ?? Date.now()).getUTCFullYear() - bornIn
    return Math.min(Math.abs(age - expected), Math.abs(age - (expected - 1)))
  }
  const fitsTwin = shownAge !== null && !!twin?.birthYear && yearsOff(twin.birthYear, shownAge) <= 1
  // The two are nearly the same age: then an age settles nothing between them.
  const sameAge = !!profile.birthYear && !!twin?.birthYear && Math.abs(profile.birthYear - twin.birthYear) < 3
  if (profile.birthYear && shownAge !== null) {
    const off = yearsOff(profile.birthYear, shownAge)
    const born = String(profile.birthYear)
    if (off <= 1) {
      score += 2
      ageFits = !sameAge
      use('age', 'agrees', born, String(shownAge))
      reasons.push(`Age ${shownAge} fits your birth year.`)
    } else if (off >= 3) {
      use('age', 'conflicts', born, String(shownAge))
      // They share cities, a home and relatives, so whatever else agrees here agrees with that relative too.
      if (fitsTwin) return no(`Age ${shownAge} fits your relative with the same name, not you.`)
      conflicts.push(`Age ${shownAge} does not fit your birth year.`)
    } else {
      use('age', 'hint', born, String(shownAge))
      reasons.push(`Age ${shownAge} is close to yours.`)
    }
  } else if (fitsTwin) {
    use('age', 'conflicts', null, String(shownAge))
    conflicts.push(`Age ${shownAge} fits your relative with the same name.`)
  }

  // Places. A city with no state on one side ("Springfield") fits a dozen towns, so it hints and proves nothing.
  const sameCity = (a: Place, b: Place) => !!a.city && a.city === b.city && (!a.state || !b.state || a.state === b.state)
  const sureCity = (a: Place, b: Place) => sameCity(a, b) && !!a.state && a.state === b.state
  const current: Place = { city: profile.city ? normalizeText(profile.city) : null, state: toStateCode(profile.region) }
  const past = (profile.pastCities ?? [])
    .map((p) => ({ city: normalizeText(p.city), state: toStateCode(p.region ?? null), given: [p.city, p.region].filter(Boolean).join(', ') }))
    // The current city listed once more as a past one is not a second fact.
    .filter((p, i, all) => p.city && !sameCity(p, current) && all.findIndex((q) => sameCity(p, q)) === i)
  const places = c.locations.map((shown) => ({ ...parsePlace(shown), shown })).filter((p) => p.city || p.state)
  const placeOf = (of: Place) => places.find((p) => sureCity(p, of)) ?? places.find((p) => sameCity(p, of))
  const hitCurrent = placeOf(current)
  const hitsPast = past.flatMap((of) => {
    const at = placeOf(of)
    return at ? [{ of, at, sure: sureCity(at, of) }] : []
  })
  const knownStates = new Set([current.state, ...past.map((p) => p.state)].filter(Boolean))
  const hitState = places.find((p) => p.state && knownStates.has(p.state))
  let currentCity = false
  let elsewhere: string | null = null
  if (hitCurrent) {
    currentCity = sureCity(hitCurrent, current)
    score += 3
    use('current_city', currentCity ? 'agrees' : 'hint', [profile.city, profile.region].filter(Boolean).join(', '), hitCurrent.shown)
    reasons.push(`Lists your city (${hitCurrent.shown}).`)
  }
  if (hitsPast.length) {
    score += 2
    for (const h of hitsPast) use('past_city', h.sure ? 'agrees' : 'hint', h.of.given, h.at.shown, h.sure ? 1 : 0)
    reasons.push(`Lists a city you lived in (${hitsPast[0]!.at.shown}).`)
  }
  if (!hitCurrent && !hitsPast.length && places.length) {
    const shown = c.locations.slice(0, 2).join('; ')
    if (hitState) {
      score += 1
      use('region', 'hint', hitState.state, hitState.shown)
      reasons.push(`Lists your state (${hitState.state}) but not your city.`)
    } else if (knownStates.size) {
      // Brokers hold old addresses. Somewhere the customer never told us about may be an old home.
      use('other_place', 'hint', null, shown)
      elsewhere = `Lists only places you have not told us about (${shown}).`
    }
  }

  // A phone ties the listing to the household, not to one person in it: it tells strangers apart, never relatives.
  const samePhone = (a: string, b: string) => digits(a).length === 10 && digits(a) === digits(b)
  const pairOf = (mine: readonly string[] | undefined, shown: readonly string[] | undefined, same: (a: string, b: string) => boolean) => {
    for (const s of shown ?? []) {
      const ours = (mine ?? []).find((m) => same(m, s))
      if (ours !== undefined) return { ours, shown: s }
    }
    return null
  }
  const phone = pairOf(profile.phones, c.phones, samePhone)
  if (phone) {
    score += 4
    use('phone', 'agrees', phone.ours, phone.shown, 1)
    reasons.push('Lists one of your phone numbers.')
  }
  // An email address is one person's, but a site can put it on a relative's record. It never replaces an age.
  const email = pairOf(profile.emails, c.emails, (a, b) => !!a.trim() && a.trim().toLowerCase() === b.trim().toLowerCase())
  if (email) {
    score += 4
    use('email', 'agrees', email.ours, email.shown)
    reasons.push('Lists one of your email addresses.')
  }

  // Relatives the person named, each counted once however often either side writes them.
  const samePerson = (a: string, b: string) => nameStrength(a, b) === 2
  const named = (profile.relatives ?? []).filter((r, i, all) => nameParts(r) && all.findIndex((q) => samePerson(q, r)) === i)
  // One with the person's own name (a father, a son) tells nobody apart: sites list a record's other spellings there too.
  const relativeWeight = (r: string) => (names.some((n) => nameStrength(n, r) === 2) ? 0 : nameCommonness(r) === 'uncommon' ? 1 : 0.5)
  const relatives = named.flatMap((ours) => {
    const shown = c.relatives.find((r) => samePerson(ours, r))
    return shown === undefined ? [] : [{ ours, shown, weight: relativeWeight(ours), knownCommon: isCommonName(ours) }]
  })
  if (relatives.length) {
    score += 2
    for (const r of relatives) use('relative', 'agrees', r.ours, r.shown, r.weight)
    reasons.push(`Lists ${relatives.length === 1 ? 'a relative' : 'relatives'} you named (${relatives.slice(0, 2).map((r) => r.shown).join(', ')}).`)
  }

  // What other listings of theirs show only hints: it orders the questions and never decides.
  const linkedPhone = phone ? null : pairOf(profile.linked?.phones, c.phones, samePhone)
  if (linkedPhone) {
    score += 2
    use('linked_phone', 'hint', linkedPhone.ours, linkedPhone.shown)
    reasons.push('Shows the same phone number as another listing of yours.')
  }
  const linkedRelative = relatives.length ? null : pairOf(profile.linked?.relatives, c.relatives, samePerson)
  if (linkedRelative) {
    score += 1
    use('linked_relative', 'hint', linkedRelative.ours, linkedRelative.shown)
    reasons.push(`Shows the same relative as another listing of yours (${linkedRelative.shown}).`)
  }

  // Two ways to count the telling facts. Toward "this is you", each kind counts once, by its best fact: a namesake of
  // one metropolitan area shares its cities, and a Mary Smith and a Robert Smith are as common together as apart.
  // Toward asking, every past city counts, an email counts, and a relative whose name is not in the frequency list
  // counts whole: the worst case there is a question.
  const most = (xs: number[]) => Math.max(0, ...xs)
  const proof = Math.min(1, hitsPast.filter((h) => h.sure).length) + (phone ? 1 : 0) + most(relatives.map((r) => r.weight))
  const agreeingFacts = hitsPast.length + (phone ? 1 : 0) + (email ? 1 : 0) + most(relatives.map((r) => (r.weight && !r.knownCommon ? 1 : r.weight)))

  const ask = (why: string): Judgement => ({ verdict: 'possible', score, reasons: [...reasons, why], facts, missing })
  if (conflicts.length) {
    if (agreeingFacts < 2) return no(conflicts[0])
    lack('answer', 'person')
    reasons.push(...conflicts)
    return ask('Two other details fit, so we ask.')
  }

  const known = names.map(nameCommonness)
  const common = opts.commonName === true || known.includes('common')
  const needsTwo = !records && (common || known.includes('unknown'))
  const enough = records ? proof > 0 || (currentCity && !common) : needsTwo ? proof >= 2 || (!!phone && ageFits) : proof >= 1 || currentCity
  // For a common name, a listing somewhere else with nothing more is one of thousands of strangers.
  if (!records && elsewhere && common && !ageFits && !sameSuffix && !agreeingFacts && !relatives.length && !linkedPhone) return no(elsewhere)

  // Shares a phone or a relative with a listing the customer said is not them: likely that same other person again.
  const notMine = !ageFits && !!(opts.sharesNotMine || pairOf(profile.notMine?.phones, c.phones, samePhone) || pairOf(profile.notMine?.relatives, c.relatives, samePerson))
  if (notMine) use('rejected_listing', 'hint', null, null)

  // Everything that is missing, in the order it matters. The first reason that applies is the one the person reads.
  if (strength < 2 || notMine) lack('answer', 'person')
  if (opts.searchResultOnly) lack('page')
  if (!ageFits && !sameSuffix) {
    if (mySuffix) lack('suffix')
    // An age that is near and proves nothing will read the same on the page.
    if (profile.birthYear) lack('age', shownAge === null ? 'page' : 'person')
    else if (!mySuffix) {
      if (listed.suffix) lack('suffix', 'person')
      lack('birth_year', 'person')
      if (shownAge === null) lack('age')
    }
  }
  if (!enough) {
    // The page can only show what we have something to compare with. Without that, more has to come from the person.
    const couldProve = Math.min(1, past.filter((p) => p.state).length) + ((profile.phones ?? []).some((p) => digits(p).length === 10) ? 1 : 0) + most(named.map(relativeWeight))
    const phoneAndAge = !!profile.birthYear && (profile.phones ?? []).some((p) => digits(p).length === 10)
    lack('telling_fact', (records || needsTwo ? couldProve >= 2 || phoneAndAge : couldProve >= 1 || !!(current.city && current.state)) ? 'page' : 'person')
  }
  if (!missing.length) return { verdict: 'match', score, reasons, facts, missing }

  if (strength < 2) return ask('The name is not exactly yours. If you go by it, add it to your other names.')
  if (notMine) return ask('Shares details with a listing you said is not you.')
  if (opts.searchResultOnly) return ask("Seen in a search engine only, not on the site's own page.")
  if (elsewhere) return ask(elsewhere)
  if (!ageFits && !sameSuffix) {
    if (suffixUnclear) return ask(mySuffix ? `The listing does not say whether it is the ${mySuffix}.` : `The listing is for a ${listed.suffix}.`)
    const located = !!(hitCurrent || hitsPast.length || phone || email || relatives.length || linkedPhone)
    if (located && twin) return ask(`You have a relative with the same name, and nothing here tells the two of you apart.${profile.birthYear ? '' : ' Your birth year would settle it.'}`)
    return ask(located ? `Nothing here tells you apart from a relative with the same name.${profile.birthYear ? '' : ' Your birth year would settle it.'}` : 'Not enough to be sure it is you.')
  }
  if (needsTwo && (currentCity || proof > 0)) {
    if (common && !proof) return ask('Several people share this name, so city and age are not enough.')
    return ask(`${common ? 'Several people share' : 'Others may share'} this name, so one more detail is needed.`)
  }
  return ask('Not enough to be sure it is you.')
}

/** What a listing shows, without a single value: safe for a model to read when it chooses the next step. */
export interface ListingGaps {
  agrees: FactKind[]
  conflicts: FactKind[]
  hints: FactKind[]
  missing: MissingKind[]
}
export function listingGaps(j: Pick<Judgement, 'facts' | 'missing'>): ListingGaps {
  const kinds = (effect: UsedFact['effect']) => [...new Set(j.facts.filter((f) => f.effect === effect).map((f) => f.kind))]
  return { agrees: kinds('agrees'), conflicts: kinds('conflicts'), hints: kinds('hint'), missing: j.missing.map((m) => m.kind) }
}

/** Where a fact was seen: a site, and the company that owns it when we know one. */
export interface FactSource {
  siteId: string
  owner: string | null
}

/** How many unrelated sources these are. Sites with the same owner count as one. */
export function independentSources(sources: readonly FactSource[]): number {
  return new Set(sources.map((s) => (s.owner ? `owner:${normalizeText(s.owner)}` : `site:${s.siteId}`))).size
}

/**
 * May a fact found on a listing (a past city, another name) help to prove another listing? Only once the person
 * confirmed it, or a proven listing of an unrelated company shows it too. Until then it may start a search and no more.
 * `provenOn`: the proven listings that show it.
 */
export function factProves(fact: { confirmedByPerson: boolean; rejectedByPerson?: boolean; provenOn: readonly FactSource[] }): boolean {
  return !fact.rejectedByPerson && (fact.confirmedByPerson || independentSources(fact.provenOn) >= 2)
}

/** Details a page prints that cannot be told to be its person's: they may be a relative's or a neighbour's. */
export interface Elsewhere {
  locations: string[]
  ages: number[]
  phones: string[]
}

/**
 * Is what a listing's address shows now still the record it showed before? A site can reuse an address: the next
 * person with that name moves into the slot once a record is removed, or the link only meant "third result". So an
 * approval given for one record is never carried over to another. The earlier record stands in as the profile:
 * a different name, an age three or more years off, another middle name or suffix means another person. Where that
 * leaves it open, the two must share a city or a relative, unless one of them shows neither.
 * `readAt` is when `before` was read, so its age is compared as a birth year.
 * `elsewhere`: what the page prints too, though it is unclear whose it is. It never proves who somebody is, but a detail
 * we knew that is still on the page is no sign of another person either.
 */
export function sameRecord(before: MatchCandidate, after: MatchCandidate, opts: { now?: number; readAt?: number; elsewhere?: Elsewhere } = {}): boolean {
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
  // Both were read at one address, so anything that conflicts settles it.
  const m = matchRecord(asProfile, after, { now })
  if (m.facts.some((f) => f.effect === 'conflicts')) return false
  if (m.verdict !== 'possible') return m.verdict === 'match'
  const shows = (c: MatchCandidate) => places(c).length > 0 || c.relatives.length > 0
  if (!shows(before) || !shows(after)) return true
  const samePlace = places(after).some((p) => places(before).some((q) => p.city === q.city && (!p.state || !q.state || p.state === q.state)))
  if (samePlace || after.relatives.some((r) => before.relatives.some((k) => nameStrength(k, r) === 2))) return true
  const e = opts.elsewhere
  if (!e) return false
  const digits = (p: string) => p.replace(/\D/g, '').slice(-10)
  const years = asProfile.birthYear ? new Date(now).getUTCFullYear() - asProfile.birthYear : null
  return (
    e.locations.map(parsePlace).some((p) => places(before).some((q) => p.city === q.city && (!p.state || !q.state || p.state === q.state))) ||
    (years !== null && e.ages.some((a) => Math.abs(a - years) <= 1)) ||
    e.phones.some((p) => (before.phones ?? []).some((k) => digits(k).length === 10 && digits(k) === digits(p)))
  )
}
