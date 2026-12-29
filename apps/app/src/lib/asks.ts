// Which question stands on Home, and which wait behind the line "Two more things would help". The server ranks them
// (contracts/signed-in.ts); this decides what may ask for attention at once.

import type { Ask, PeopleSearchMode } from '@sepia/contracts'
import { many, Num, num } from './say'

/** Home's own sentence and button already say these. */
const SAID: ReadonlySet<Ask['kind']> = new Set(['setup', 'sign', 'plan'])

export function onHome(all: readonly Ask[], mode: PeopleSearchMode | undefined, /** A search runs and found something: a name it could still look for helps now. */ searching = false): { one: Ask | null; rest: number; all: readonly Ask[] } {
  const open = all.filter((a) => !SAID.has(a.kind))
  // Somebody who asked us to do it all is asked only for what stops the work, what a site insists on, and a step their own browser has to take.
  const may = (a: Ask) => (mode === 'auto' ? a.rank === 1 || a.rank === 3 || (a.do.type === 'task' && !!a.do.handover) : a.rank <= 5 || (searching && a.kind === 'other_names'))
  const one = open.find(may) ?? null
  return { one, rest: open.length - (one ? 1 : 0), all: open }
}

/** "Two more things would help." */
export const restSaid = (n: number, first: boolean): string => `${Num(n)} ${first ? 'more ' : ''}${many(n, 'thing', 'things')} would help`

/** The sentence of the page with all of them. */
export function asksSaid(all: readonly Ask[]): string {
  const n = all.length
  if (!n) return 'Nothing would help right now.'
  if (all.some((a) => a.rank === 1)) return n === 1 ? 'One thing waits for you.' : `${Num(n)} things wait for you.`
  return `${Num(n)} ${many(n, 'answer', 'answers')} would help us get more taken down.`
}

/** The button that opens the pages of a question: "Look at the two". */
export const lookAt = (n: number): string => (n === 1 ? 'Look at the page' : `Look at the ${num(n)}`)

/** The button that saves a yes to pages that may be theirs. */
export const saveYes = (n: number): string => (n === 1 ? 'Save, and ask the site' : n === 2 ? 'Save, and ask both' : `Save, and ask all ${num(n)}`)
