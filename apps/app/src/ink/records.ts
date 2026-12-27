// The words the pictures are made of. The records are made up, as on the site's globe: invented people at invented
// addresses, with telephone numbers nobody can have (555-01xx). Nothing here is, or looks like, a finding.

import { LETTER_COMPANIES } from '../data/letterCompanies'

/** A seeded generator (the site's, apps/site/src/scripts/glyphs.ts): every visit draws the same composition. */
export function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const hash = (x: number, y: number) => {
  let h = (x * 374761393 + y * 668265263) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** 2D value noise in [0, 1], the site's. */
export function noise(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y)
  const xf = x - xi, yf = y - yi
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf)
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

export const SEP = ' · '

const FIRST = ['MARIA', 'DAVID', 'PRIYA', 'JAMES', 'LINDA', 'KEVIN', 'ANA', 'ROBERT', 'MEI', 'CARLOS', 'SARAH', 'DANIEL', 'AISHA', 'THOMAS', 'EMILY', 'MARCUS', 'NINA', 'PAUL', 'GRACE']
const LAST = ['KIM', 'GARCIA', 'NGUYEN', 'PATEL', 'SMITH', 'JOHNSON', 'LOPEZ', 'CHEN', 'BROWN', 'DAVIS', 'MARTINEZ', 'WILSON', 'TAYLOR', 'REYES', 'MOORE', 'LEE', 'WALKER', 'HALL', 'YOUNG', 'OKAFOR']
const TOWNS = [['OAKLAND, CA', '510'], ['AUSTIN, TX', '512'], ['DENVER, CO', '720'], ['PORTLAND, OR', '503'], ['RICHMOND, VA', '804'], ['TAMPA, FL', '813'], ['COLUMBUS, OH', '614'], ['TUCSON, AZ', '520'], ['BOISE, ID', '208'], ['RALEIGH, NC', '919'], ['MADISON, WI', '608'], ['SPOKANE, WA', '509'], ['FRESNO, CA', '559'], ['OMAHA, NE', '402']] as const
const STREETS = ['ALDER ST', 'W 3RD AVE', 'LINCOLN WAY', 'OAK KNOLL DR', 'MARKET ST', 'CEDAR LN', 'PARK BLVD', 'HILLCREST RD']
const EXTRA = ['INCOME 75-100K', 'HOMEOWNER', 'RENTER', 'VOTER: REG.', 'PET OWNER', 'NEW MOVER', 'CREDIT TIER B', 'IN-MARKET: AUTO', 'MARRIED', '2 CHILDREN', 'COLLEGE GRAD']

const roll = rng(1798)
const pick = <T,>(from: readonly T[]) => from[Math.floor(roll() * from.length)]!
function record(): string[] {
  const first = pick(FIRST), last = pick(LAST), [town, area] = pick(TOWNS)
  return [
    `${last}, ${first}`,
    `AGE ${22 + Math.floor(roll() * 54)}`,
    town,
    `(${area}) 555-01${String(Math.floor(roll() * 100)).padStart(2, '0')}`,
    `${first[0]!.toLowerCase()}***${Math.floor(roll() * 90 + 10)}@example.com`,
    `REL: ${pick(FIRST)[0]}. ${last}`,
    `${100 + Math.floor(roll() * 9800)} ${pick(STREETS)}`,
    pick(EXTRA),
  ].filter(() => roll() > 0.18)
}

/** Lines of a globe. */
export const LINES = 26
/** The line a name is written into: a little above the middle, where the globe faces the reader. */
export const NAME_LINE = 9

const linesOf = (next: () => string[], length: number): string[][] =>
  Array.from({ length: LINES }, () => {
    const fields: string[] = []
    while (fields.join(SEP).length < length) fields.push(...next())
    return fields
  })

export const RECORDS = linesOf(record, 260)
export const RECORD_TEXT = RECORDS.map((l) => l.join(SEP) + SEP).join('')

/** What the site's ring says, without its claims (how often, to how many): nothing here is counted. */
const ORBIT = ['NAME', 'ADDRESS', 'PHONE', 'RELATIVES', 'AGE', 'INCOME', 'BOUGHT', 'SOLD', 'MATCHED', 'SOLD AGAIN']
/** The words of a ring with room for about `n` characters: whole ones only, so that it closes between two of them. */
export function orbitText(n: number): string {
  let best = ''
  let text = ''
  for (let i = 0; text.length < n; i++) {
    text += ORBIT[i % ORBIT.length] + SEP
    if (!best || Math.abs(text.length - n) < Math.abs(best.length - n)) best = text
  }
  return best
}

/** As a company is written in these pictures: capitals, and plain ones, because not every sign is in the outlines. */
export const plain = (name: string) => name.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').toUpperCase().trim()
export const COMPANIES = LETTER_COMPANIES.map(plain)

/** Words the law and the paperwork are made of (LEGAL in apps/site/src/scripts/glyphs.ts). */
export const LEGAL_TEXT = 'DELETE · OPT OUT · § 1798.105 · § 1798.120 · DO NOT SELL · 45 DAYS · AUTHORIZED AGENT · ART. 17 GDPR · RIGHT TO ERASURE · CONFIRM IN WRITING · NO ID REQUIRED · REQ-1A2B3C4D · FINAL NOTICE · REMINDER · COMPLAINT PACKET · PIPEDA · UK GDPR · RE-SCAN · REMOVED · '

/** The lines of a globe that face the reader, nearest the middle first: what matters most stands there. */
export const FRONT = [8, 9, 7, 10, 6, 11, 5, 12, 13, 14] as const
/** The line the company at this place in `bright` stands on, two to a line. */
export const lineOf = (place: number) => FRONT[Math.floor(place / 2)]

/** A globe of companies: those written to first on the lines that face the reader, the rest from the list. */
export function companyLines(bright: readonly string[]): string[][] {
  const mine = bright.map(plain)
  const rest = COMPANIES.filter((n) => !mine.includes(n))
  let i = 0
  return linesOf(() => [rest[(i++ * 7) % rest.length]!], 240).map((fields, k) => {
    const own = mine.filter((_, place) => lineOf(place) === k)
    return [...own, ...fields.slice(own.length)]
  })
}
