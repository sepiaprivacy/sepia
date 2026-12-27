// The key of the store reviewers' demo account: how it is made, checked and compared (review.ts).

import { createHash, randomInt, timingSafeEqual } from 'node:crypto'

/** No I, L, O, U, 0 or 1: a reviewer types it from another screen. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ'
const KEY_LENGTH = 25

/** A new key, e.g. 7K3QF-M2XWA-9PDHT-CV4RS-8JN2B: more than 120 random bits. */
export function newReviewKey(): string {
  const s = Array.from({ length: KEY_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')
  return s.match(/.{5}/g)!.join('-')
}

/** As compared: how it was typed (case, spaces, hyphens) does not matter. */
export const plainKey = (s: string) => s.toUpperCase().replace(/[\s-]/g, '')

/** Why this value may not be the key, or null. A word somebody chose is refused: only a random key is long enough and varied enough. */
export function weakKey(key: string): string | null {
  const k = plainKey(key)
  if (k.length < KEY_LENGTH || [...k].some((c) => !ALPHABET.includes(c)) || new Set(k).size < 10) return 'REVIEW_KEY must be a key made by "pnpm --filter @sepia/api review key"'
  return null
}

/** Compared as digests, so neither the time nor the length of the comparison says anything about the key. */
export function sameKey(given: string, key: string): boolean {
  const digest = (s: string) => createHash('sha256').update(plainKey(s)).digest()
  return timingSafeEqual(digest(given), digest(key))
}
