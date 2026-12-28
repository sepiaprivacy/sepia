// The investigator's case in words, worked out apart from how it is drawn, so it can be tested: what is being done now, the
// one question that comes first, what a listing shows next to what the person told us, and how far a removal has come.

import type { CaseNow, CaseStep, ListingFact, PeopleSearchListing, PeopleSearchReport, PeopleSearchSiteRow } from '@sepia/contracts'
import { shortDate } from './format'

/** The headline of "Right now", when no step is running. `next`: what comes on a later day. */
export function caseLine(c: Pick<CaseNow, 'state' | 'later'>, name: string | null): string {
  switch (c.state) {
    case 'working':
      return 'Working on the next step.'
    case 'deciding':
      return 'Reading what came back and choosing the next step.'
    case 'needs_you':
      return 'Waiting for your answer.'
    case 'paused':
      return `Paused. Nothing is searched or sent for ${name ?? 'you'}.`
    case 'quiet':
      return c.later[0] ? `Nothing to do before ${shortDate(c.later[0].at)}.` : 'Nothing to do right now.'
  }
}

export interface Question {
  site: PeopleSearchSiteRow
  listing: PeopleSearchListing
  /** Questions that come after it. */
  more: number
}

/** The listing to ask about first: one that fits before one that may, and within those the order of the report (strongest first). */
export function firstQuestion(d: Pick<PeopleSearchReport, 'sites'>): Question | null {
  const open = d.sites.flatMap((site) => site.listings.filter((l) => l.status === 'found').map((listing) => ({ site, listing })))
  const first = open.find((x) => x.listing.verdict === 'match') ?? open[0]
  return first ? { ...first, more: open.length - 1 } : null
}

const FACT_LABEL: Record<ListingFact['kind'], string> = {
  name: 'Name', middle_name: 'Middle name', surname_spelling: 'Surname', suffix: 'Jr. or Sr.', age: 'Age', current_city: 'City', past_city: 'Past city', region: 'State', other_place: 'Places', relative: 'Relative', phone: 'Phone', email: 'Email',
}
/** What decides comes first: what does not fit, then age and suffix, which tell a relative apart. */
const FACT_ORDER: ListingFact['kind'][] = ['age', 'suffix', 'middle_name', 'surname_spelling', 'name', 'current_city', 'past_city', 'relative', 'phone', 'email', 'region', 'other_place']

export interface FactRow {
  label: string
  shown: string
  says: string
  fits: boolean | null
}

/** What the listing shows, each beside what the person told us. A name that is simply theirs is the heading already and is left out. */
export function factRows(facts: readonly ListingFact[]): FactRow[] {
  const says = (f: ListingFact): string => {
    if (f.effect === 'agrees') return 'Fits what you told us'
    if (f.effect === 'conflicts') return f.ours ? `You told us ${f.kind === 'age' ? `born in ${f.ours}` : f.ours}` : 'Does not fit'
    if (f.kind === 'region') return 'The same state, another city'
    if (f.kind === 'other_place') return 'You have not told us about this'
    return f.ours ? `Close to what you told us: ${f.kind === 'age' ? `born in ${f.ours}` : f.ours}` : 'Proves nothing by itself'
  }
  return facts
    .filter((f) => f.shown && !(f.kind === 'name' && f.effect === 'agrees'))
    .sort((a, b) => Number(b.effect === 'conflicts') - Number(a.effect === 'conflicts') || FACT_ORDER.indexOf(a.kind) - FACT_ORDER.indexOf(b.kind))
    .map((f) => ({ label: FACT_LABEL[f.kind], shown: f.shown!, says: says(f), fits: f.effect === 'agrees' ? true : f.effect === 'conflicts' ? false : null }))
}

export interface RemovalStep {
  label: string
  detail: string | null
  state: 'done' | 'now' | 'next'
}

/**
 * How far the removal of one listing has come, from the person's yes to the proof. A step is "done" only with something
 * behind it: "gone" has two, that page and the site as a whole. Null: it is not being removed.
 */
export function removalSteps(l: Pick<PeopleSearchListing, 'id' | 'status' | 'optOut' | 'check' | 'gone' | 'removedAt'>, site: Pick<PeopleSearchSiteRow, 'name' | 'searchedAt'>, c: Pick<CaseNow, 'now' | 'later'>, name: string | null): RemovalStep[] | null {
  // What waits for something else says so in its own sentence.
  if (!['confirmed', 'reappeared', 'submitted', 'awaiting_email', 'opted_out', 'removed'].includes(l.status)) return null
  const you = name ?? 'you'
  const mine = (kinds: CaseStep['kind'][]) => ({ now: c.now.find((s) => s.listingId === l.id && kinds.includes(s.kind)), later: c.later.find((s) => s.listingId === l.id && kinds.includes(s.kind)) })
  const sent = l.status !== 'confirmed' && l.status !== 'reappeared'
  const gone = l.status === 'removed'
  const form = mine(['opt_out', 'send_letter'])
  const look = mine(['recheck'])
  const when = (s: CaseStep | undefined, fallback: string) => (s ? `On ${shortDate(s.at)}` : fallback)
  const sentAt = l.optOut && !l.optOut.dryRun ? shortDate(l.optOut.at) : null

  const steps: RemovalStep[] = [
    { label: `You said it is ${you}`, detail: l.status === 'reappeared' ? 'It was gone and came back, so it is removed again' : null, state: 'done' },
    { label: sent ? 'Removal asked for' : 'Ask the site to remove it', detail: sent ? sentAt : form.now ? 'Under way' : form.later ? when(form.later, '') : null, state: sent ? 'done' : form.now ? 'now' : 'next' },
  ]
  if (l.status === 'awaiting_email') steps.push({ label: 'The site mails a link to confirm', detail: mine(['confirm_link']).now ? 'It came. We are opening it' : 'Not here yet', state: 'now' })
  if (l.status === 'opted_out') steps.push({ label: 'The site confirmed the request', detail: null, state: 'done' })
  steps.push(
    gone
      ? { label: `Its page no longer shows ${you}`, detail: l.removedAt ? shortDate(l.removedAt) : null, state: 'done' }
      : l.gone === 'not_seen'
        ? { label: 'See whether its page is gone', detail: `The site did not let us look${look.later ? `. We try again on ${shortDate(look.later.at)}` : ''}`, state: 'now' }
        : l.check?.verdict === 'listed'
          ? { label: 'See whether its page is gone', detail: `Still up on ${shortDate(l.check.finishedAt)}${look.later ? `. We look again on ${shortDate(look.later.at)}` : ''}`, state: 'now' }
          : { label: 'See whether its page is gone', detail: look.now ? 'Looking now' : sent ? when(look.later, 'In a few days') : null, state: look.now ? 'now' : 'next' },
  )
  steps.push(
    l.gone === 'site'
      ? { label: `No longer found on ${site.name}`, detail: 'A new search of the site after that did not show a listing that may be ' + you, state: 'done' }
      : { label: `No longer found on ${site.name}`, detail: gone ? 'Not shown yet. It needs a new search of the site' : null, state: 'next' },
  )
  return steps
}

