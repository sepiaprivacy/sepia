// What the screens say, worked out apart from how it is drawn, so it can be tested: who a sentence is about, which
// numbers go together, and what is still true about a listing.

import { LISTING_ANSWERS, type HouseholdMember, type ListingStatus, type PeopleSearchListing, type PeopleSearchReport, type PeopleSearchSiteRow, type RequestRow, type SearchHintsInput, type Task } from '@sepia/contracts'
import { relative } from './format'

/** The label on a card's button. A dependent's card is read by the adult who manages them, and must not say "me". */
export function optionLabel(option: string, name: string | null): string {
  if (!name) return option
  if (option === LISTING_ANSWERS.yes) return `Yes, that's ${name}`
  if (option === LISTING_ANSWERS.no) return `Not ${name}`
  return option
}

/**
 * Under the number of open cards. The bar next to it counts companies. Not every card is about one, and two cards can
 * be about the same one, so the two numbers differ: say how. Counted from the cards themselves.
 */
export function needsYouNote(tasks: readonly Pick<Task, 'ref'>[]): string {
  const n = tasks.length
  const refs = tasks.flatMap((t) => (t.ref ? [t.ref] : []))
  const companies = new Set(refs).size
  if (!n) return 'nothing right now'
  if (!refs.length) return n === 1 ? 'see the question below' : 'see the questions below'
  if (refs.length < n) return `questions below: ${refs.length} about a company, ${n - refs.length} about something else`
  if (companies < n) return `questions below, about ${companies} ${companies === 1 ? 'company' : 'companies'}`
  return n === 1 ? 'one company, question below' : 'one company each, questions below'
}

/** Who a plan is for, in the site's words. The price beside it says the rest. */
export const forWhom = (p: { people: string }) => (p.people === 'You' ? 'For one person' : p.people)

const ORDER: Record<RequestRow['group'], number> = { needs_you: 0, stuck: 1, working: 2, waiting: 3, removed: 4, closed: 5, queued: 6, off: 7 }

/** Requests with something to see first: hundreds that are only queued must not hide the ones that were sent. */
export function byInterest(rows: readonly RequestRow[]): RequestRow[] {
  return [...rows].sort((a, b) => Number(b.overdue) - Number(a.overdue) || ORDER[a.group] - ORDER[b.group])
}

/** How many companies are on the list and how many were written to. Nothing is a letter before it is sent. */
export function requestsLine(rows: readonly RequestRow[]): string {
  const sent = rows.filter((r) => r.sentAt != null).length
  return `${rows.length.toLocaleString('en-US')} ${rows.length === 1 ? 'company' : 'companies'}, ${sent ? `${sent.toLocaleString('en-US')} written to so far` : 'none written to yet'}`
}

/** Once the person said "that's me", guesses about whether it is them are over. */
export function listingBadge(l: { status: ListingStatus; verdict: PeopleSearchListing['verdict'] }, name: string | null): { label: string; tone: 'neutral' | 'warn' | 'good'; guess: boolean } {
  const you = name ?? 'you'
  if (l.status === 'removed') return { label: 'Gone', tone: 'good', guess: false }
  if (l.status !== 'found' && l.status !== 'rejected') return { label: name ? `${name}'s` : 'Yours', tone: 'neutral', guess: false }
  return l.verdict === 'match' ? { label: `Likely ${you}`, tone: 'warn', guess: true } : { label: `Maybe ${you}`, tone: 'neutral', guess: true }
}

/** A site where all listings found were proven gone. It is not where the person is listed any more. */
export const siteGone = (s: Pick<PeopleSearchSiteRow, 'listings'>): boolean => s.listings.length > 0 && s.listings.every((l) => l.status === 'removed')

/** The dashboard's one line about people-search. */
export function peopleSearchLine(d: PeopleSearchReport, name: string | null, now = Date.now()): string {
  if (!d.scan) return 'Not searched yet. Open to start a search.'
  if (d.scan.status === 'running') return `Searching ${d.scan.sitesSearched} of ${d.scan.sitesTotal} sites…`
  const sites = (n: number) => `${n} site${n === 1 ? '' : 's'}`
  const gone = d.totals.removed ?? 0
  const goneToo = gone ? ` ${gone} listing${gone === 1 ? ' is' : 's are'} gone.` : ''
  const { found, possible, notFound } = d.totals
  if (!found && !possible) return `No clear listing on the ${sites(notFound)} we could read.${goneToo} That does not prove ${name ? `${name} is` : 'you are'} not listed.${d.nextScanAt ? ' A new scan runs every month.' : ''}`
  const where = found && possible ? `Found on ${sites(found)}, maybe on ${possible} more` : found ? `Found on ${sites(found)}` : `Maybe on ${sites(possible)}`
  return `${where}.${goneToo} Last scan ${relative(d.scan.finishedAt ?? d.scan.startedAt, now)}.`
}

/**
 * Protected means set up: letters go out for them. Somebody just added is not protected yet. A plain member is not told
 * how far the others are (no step at all), so for them the line only counts people.
 */
export function householdLine(members: readonly Pick<HouseholdMember, 'status' | 'onboardingStep'>[]): string {
  const active = members.filter((m) => m.status === 'active')
  const settingUp = active.filter((m) => m.onboardingStep && m.onboardingStep !== 'done').length
  const invited = members.length - active.length
  const people = active.some((m) => m.onboardingStep == null) ? [`${active.length} member${active.length === 1 ? '' : 's'}`] : [`${active.length - settingUp} protected`, settingUp ? `${settingUp} setting up` : '']
  return [...people, invited ? `${invited} invite${invited === 1 ? '' : 's'} pending` : ''].filter(Boolean).join(' · ')
}

/** Are any optional details on file? Clearing the form is then a change to save, not a step to skip. */
export const hasDetails = (h: SearchHintsInput | undefined): boolean => !!h && Object.values(h).some((v) => (Array.isArray(v) ? v.length > 0 : v != null))

/** Phone numbers that are too short to be one, so they are pointed out instead of dropped without a word. */
export const shortPhones = (typed: string): string[] => typed.split(',').map((p) => p.trim()).filter((p) => p && p.replace(/\D/g, '').length < 7)

/**
 * Text cut at its web addresses: every second piece is an address. A full stop or comma after one belongs to the
 * sentence, so it is neither underlined nor opened.
 */
export const splitLinks = (text: string): string[] => text.split(/(https:\/\/[^\s<>"'`)\]]*[^\s<>"'`)\].,;:!?])/)
