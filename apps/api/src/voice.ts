// Words shared by the places of the signed-in app: whom a sentence is about, numbers, and companies' names. A profile somebody
// manages is named ("June"), never "they": the parent reads it, and a guessed pronoun can be wrong.

import { shortName } from '@sepia/core'
import { dependentName } from './about.ts'
import { BROKERS } from './views.ts'

export interface Voice {
  /** Null: their own profile. */
  name: string | null
  /** "you", "June" */
  you: string
  /** "your", "June's" */
  your: string
  You: string
  Your: string
}

export function voiceOf(profileId: string, legalName: string | null | undefined): Voice {
  const name = dependentName(profileId, legalName)
  return name ? { name, you: name, your: `${name}'s`, You: name, Your: `${name}'s` } : { name: null, you: 'you', your: 'your', You: 'You', Your: 'Your' }
}

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
/** Numbers to ten in words. */
export const num = (n: number): string => WORDS[n] ?? n.toLocaleString('en-US')
export const Num = (n: number): string => upper(num(n))
export const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
/** "one page", "three pages" */
export const count = (n: number, one: string, many = `${one}s`): string => `${num(n)} ${n === 1 ? one : many}`
export const Count = (n: number, one: string, many?: string): string => upper(count(n, one, many))
/** Sentences that are there, with a space between them. */
export const join = (...parts: (string | null | undefined | false)[]): string => parts.filter(Boolean).join(' ')
/** "A", "A and B", "A, B and two more" */
export function names(all: readonly string[], shown = 3): string {
  const xs = [...new Set(all)]
  const some = xs.length > shown + 1 ? [...xs.slice(0, shown), `${num(xs.length - shown)} more`] : xs
  return some.length < 2 ? (some[0] ?? '') : `${some.slice(0, -1).join(', ')} and ${some.at(-1)}`
}

/** The name people know a company by. */
export const companyName = (brokerId: string | null | undefined): string => {
  const name = brokerId ? BROKERS.get(brokerId)?.name : undefined
  return name ? shortName(name) : 'A company'
}
