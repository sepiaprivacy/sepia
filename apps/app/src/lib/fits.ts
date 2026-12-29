// "Is this you?" needs more than what a page shows: beside each thing stands whether it fits what the person told us. From the comparison
// the matching made (contracts ListingFact), or, where it made none, from its reasons.

import type { ListingFact, PageBrief } from '@sepia/contracts'
import { listed } from './say'

const LABEL: Record<ListingFact['kind'], string> = {
  name: 'Name', middle_name: 'Middle name', surname_spelling: 'Surname', suffix: 'Jr. or Sr.', age: 'Age', current_city: 'City', past_city: 'Past city', region: 'City', other_place: 'Places', relative: 'Family', phone: 'Phone', email: 'Email',
}
/** What decides comes first: what does not fit, then age and suffix, which tell a relative apart. */
const ORDER: ListingFact['kind'][] = ['age', 'suffix', 'middle_name', 'surname_spelling', 'name', 'current_city', 'past_city', 'relative', 'phone', 'email', 'region', 'other_place']

export interface FactRow {
  label: string
  shown: string
  /** How it stands to what they told us. Null: it was not compared. */
  says: string | null
  /** It speaks against. */
  against: boolean
}

/** What the page shows, each beside what the person told us. A name that is simply theirs is the heading already and is left out. */
export function factRows(page: Pick<PageBrief, 'facts'>, name: string | null = null, now = Date.now()): FactRow[] {
  const you = name ?? 'you'
  // Only the year is compared, so the birthday may still be to come.
  const born = (year: string) => {
    const age = new Date(now).getFullYear() - Number(year)
    return Number.isFinite(age) ? `${name ? `${name} was` : 'You told us you were'} born in ${year} and would be ${age - 1} or ${age}, so this does not fit.` : 'This does not fit.'
  }
  const says = (f: ListingFact): string | null => {
    if (f.effect === 'agrees') return name ? 'Fits.' : 'Fits what you told us.'
    if (f.effect === 'conflicts') return !f.ours ? 'This does not fit.' : f.kind === 'age' ? born(f.ours) : `${name ? 'We have' : 'You told us'} ${f.ours}, so this does not fit.`
    if (f.kind === 'region' || f.kind === 'other_place') return name ? `We know of no such place for ${you}.` : 'You have not told us about this.'
    return !f.ours ? null : f.kind === 'age' ? 'Close to the age that fits.' : `Close to ${f.ours}.`
  }
  return page.facts
    .filter((f) => f.shown && !(f.kind === 'name' && f.effect === 'agrees'))
    .sort((a, b) => Number(b.effect === 'conflicts') - Number(a.effect === 'conflicts') || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
    .map((f) => ({ label: LABEL[f.kind], shown: f.shown!, says: says(f), against: f.effect === 'conflicts' }))
}

const MATCHED: [RegExp, string][] = [[/^Name matches\.$/, 'name'], [/^Lists .+ city \(.+\)\.$/, 'city'], [/^Age \d+ fits .+ birth year\.$/, 'age'], [/^Lists a relative .+ named\.$/, 'relative']]
/** The reasons in one sentence, where nothing was compared one by one. */
export function reasonsSaid(why: readonly string[]): string {
  const what = why.map((r) => MATCHED.find(([is]) => is.test(r))?.[1])
  return what.length > 1 && what.every((w) => w) ? `The ${listed(what as string[])} match what you told us.` : why.join(' ')
}
