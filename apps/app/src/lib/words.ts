// What the screens say, worked out apart from how it is drawn, so it can be tested: who a sentence is about, which
// numbers go together, and what is still true about a listing.

import { LISTING_ANSWERS, type BillingStatus, type Dashboard, type HouseholdMember, type ListingStatus, type PeopleSearchListing, type PeopleSearchReport, type PeopleSearchSiteRow, type RequestRow, type SearchHintsInput, type Task } from '@sepia/contracts'
import { boughtLine } from '../billing/offer'
import { longDate, relative } from './format'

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

/** Who a plan is for, in the site's words. */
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

/** "Maybe you" listings shown per site before "Show more". They come strongest first from the API. */
export const MAYBES_FIRST = 3

/**
 * A site's listings in two parts: what is shown at once and what waits behind "Show more". Only guesses nobody has
 * answered are folded: the person's own listings and the likely ones are always in sight.
 */
export function foldListings<L extends { status: ListingStatus; verdict: PeopleSearchListing['verdict'] }>(listings: readonly L[]): { first: L[]; more: L[] } {
  let maybes = 0
  const first: L[] = []
  const more: L[] = []
  for (const l of listings) (l.status === 'found' && l.verdict === 'possible' && ++maybes > MAYBES_FIRST ? more : first).push(l)
  return { first, more }
}

/** Unanswered guesses, over every site, from which on the report asks for more details first. */
const MANY_MAYBES = 8

/**
 * Many people share the name, so the list of guesses is long: say what would shorten it. Null when there are few. Only
 * what the matching really does is promised: a birth year rules listings out, the other details move the right ones up.
 */
export function tooManyMaybes(d: Pick<PeopleSearchReport, 'sites'>, hints: SearchHintsInput | undefined, name: string | null): string | null {
  const n = d.sites.flatMap((s) => s.listings).filter((l) => l.status === 'found' && l.verdict === 'possible').length
  if (n < MANY_MAYBES) return null
  const [you, your] = name ? [name, `${name}'s`] : ['you', 'your']
  const year = hints?.birthYear || hints?.birthDate ? null : `${your} birth year, which rules out people of another age`
  const rest = [hints?.pastCities?.length ? null : 'past cities', hints?.relatives?.length ? null : 'relatives', hints?.phones?.length ? null : 'phone numbers'].filter((x): x is string => !!x)
  const others = rest.length ? `${rest.length > 1 ? `${rest.slice(0, -1).join(', ')} or ${rest.at(-1)}` : rest[0]}, which move the listings that fit to the top` : null
  const start = `${n} listings could be ${you}. Many people share this name, and the strongest come first.`
  if (!year && !others) return `${start} You gave every detail that helps, so what is left needs a look from you.`
  return `${start} To narrow it down, add ${[year, others].filter(Boolean).join('. You can also add ')}.`
}

/** Where a plan is offered while there is no store: the one line about it, everywhere the same (the site says it too). */
export const NOT_FOR_SALE = 'Plans cannot be bought yet. A code unlocks removal, free, for a set time.'

/** The same line in an app that can neither sell a plan nor take a code (an iPhone before its store is set up). */
export const NOT_IN_THIS_APP = 'Removal needs a plan, and plans are not in this app yet. The audit stays free.'

/**
 * A plan from a code: that it is free, until when, and what happens then. `named`: say that it came from a code, which
 * the iPhone app does not (src/billing/rules.ts). With a subscription behind it something is charged, and that is said.
 */
export const codePlanLine = (s: Pick<BillingStatus, 'expiresAt' | 'bought'>, named = true): string =>
  `Free until ${longDate(s.expiresAt)}${named ? ', from your code' : ''}. ${s.bought ? boughtLine(s.bought) : 'It ends on that day. It does not renew, and nothing is charged.'}`

/**
 * On Home while the operator holds all letters. The one place that explains it; other screens only promise nothing.
 * `sent`: something of this person's went out before the hold.
 */
export const lettersHeld = (sent: boolean): string =>
  sent
    ? 'Letters are on hold right now. What was already sent stays as it is. The rest is queued and goes out by itself: there is nothing you need to do.'
    : 'Letters have not started yet. Nothing has been sent in your name. Yours are queued, and they start by themselves: there is nothing you need to do.'

/** What stands between a person and removal right now, as the sentences below need it (useStanding). */
export interface Standing {
  /** Plans are enforced and this profile has none: nothing new is sent. */
  noPlan: boolean
  /** No letter goes out right now: what is due is queued. */
  held: boolean
  /** Of `held`: letters alone wait. Replies, forms and opt-outs go on. */
  lettersOnly?: boolean
}

/** The agent's line in Settings: what it is, and what that means. Only what is true for this profile now. */
export function agentStanding(s: Standing & { setUp: boolean; stopped: boolean; revoked: boolean; paused: boolean; /** Letters went out before. */ sent: boolean }, name: string | null): { label: string; detail: string } {
  if (s.stopped) return { label: `Stopped by ${name ?? 'them'}`, detail: `Nothing is sent or searched until ${name ?? 'they'} ${name ? 'allows' : 'allow'} it again, from the private link Sepia emailed them.` }
  if (s.revoked) return { label: 'Stopped: authorization withdrawn', detail: 'Nothing is sent or searched until a new authorization is signed.' }
  if (s.setUp && s.paused) return { label: 'Paused', detail: 'No letters, replies or forms until you resume. Brokers may still answer what was sent.' }
  if (s.noPlan) return { label: 'No plan', detail: s.sent ? 'Nothing new is sent. What brokers answer is still filed.' : 'Nothing is sent. The free audit searches and shows what it finds.' }
  if (!s.setUp) return { label: 'Not set up yet', detail: `Starts when you finish setup and approve ${name ? 'the' : 'your'} first letters.` }
  if (s.held && s.lettersOnly) return { label: 'Working', detail: 'New letters wait their turn. Replies, forms and opt-outs go on.' }
  if (s.held) return s.sent ? { label: 'On hold', detail: 'Letters are on hold. The rest goes out by itself.' } : { label: 'Ready', detail: 'Letters have not started yet. They start by themselves.' }
  return { label: 'Working', detail: 'Sends letters, reads replies and follows up.' }
}

/** Beside the title on Home and Activity. A next check is named only when it will do something. Never "idle" to somebody whose plan is on. */
export function agentLine(agent: Pick<Dashboard['agent'], 'status' | 'nextRunAt' | 'held'>, s: Pick<Standing, 'noPlan'>): string {
  if (agent.status === 'paused') return 'Agent paused'
  if (agent.status === 'working') return 'Agent working…'
  if (s.noPlan) return 'Agent idle'
  if (agent.held) return 'Letters on hold'
  return agent.nextRunAt ? `Next check ${relative(agent.nextRunAt)}` : 'Nothing due right now'
}

/** On a request that has not gone out yet. */
export const queuedLine = (s: Standing): string => (s.noPlan ? 'Written. It goes out once you have a plan.' : s.held ? 'Written and waiting its turn.' : 'Written and waiting its turn. Letters go out in daily batches.')

/** Under the scan: what the person does with a listing, and what follows (search mode "approve"). */
export function listingsNote(s: Standing, name: string | null): string {
  const start = `You say which listings are ${name ?? 'you'}.`
  const agent = name ? 'the agent' : 'your agent'
  if (s.noPlan) return `${start} With a plan, ${agent} asks the site to remove each one and keeps proof.`
  if (s.held && !s.lettersOnly) return `${start} Once letters start, ${agent} asks the site to remove each one and keeps proof.`
  return `${start} ${agent.replace(/^./, (c) => c.toUpperCase())} then asks the site to remove each one and keeps proof.`
}

/** On a listing the person said is them, or one that came back, whose opt-out is still to go. */
export function optOutNext(status: 'confirmed' | 'reappeared', s: Standing): string {
  const start = status === 'confirmed' ? 'You said it is you' : 'Back after it was removed'
  if (s.noPlan) return `${start}. The opt-out waits for a plan`
  if (s.held && !s.lettersOnly) return `${start}. The opt-out waits until letters start`
  return status === 'confirmed' ? `${start}: opt-out is next` : `${start}: removing again`
}

/** The heading of the approval screen, in its two lines. While letters are held nothing is about to be sent. */
export function approveTitle(first: string | null, dependent: string | null, held: boolean): [title: string, quiet: string] {
  if (dependent) return [held ? 'Approve' : 'Ready to send', `${dependent}'s first letters?`]
  if (held) return first ? [`${first}, approve`, 'the first letters?'] : ['Approve', 'the first letters?']
  return [first ? `${first}, ready` : 'Ready', 'to send the first letters?']
}

/** What the updates are for an account that only has the audit, in Settings. */
export const auditEmails = 'With the free audit you get the result, and after that at most one email in 30 days, when it has a question for you. The rest starts with the first letter.'

/** On Home, when the code from sign-up gave nothing. `why`: the server's words, which already say what to do. */
export const codeFailed = (why: string): string => why.replace(/^That code does not work\./, 'Your code did not work.')

/** The button on the plan while it comes from a code only. null: the ordinary button. */
export function codeCta(people: number, s: Pick<BillingStatus, 'people' | 'coveredBy'> | null): { label: string; disabled: boolean } | null {
  // On already, for as many as are chosen. A code for more people would still give something.
  if (s && s.people >= people) return null
  // Nothing to enter a code for: the household's plan covers them.
  if (s?.coveredBy === 'household') return { label: 'Included', disabled: true }
  return { label: 'I have a code', disabled: false }
}

/** What an audit-only install says about removal, wherever it would otherwise offer it. */
export const AUDIT_ONLY_NOTE = 'Sepia only searches here. It sends no letter and submits no form or opt-out. To turn on removal, add a mailbox and a model to .env and start Sepia with scripts/dev.sh --self --own-browser (or --self for the browser inside Docker). Everything you see here stays. Listings you said are you get their opt-out once you approve the first letters, or at once if you did before.'

/** What an audit-only install says about a listing the person said is them. Some sites need a step Sepia cannot take. */
export function auditConfirmedNote(site: { manualOptOut: boolean; optOutUrl: string | null }): string {
  const start = 'You said it is you. Nothing is sent now.'
  if (site.manualOptOut) return `${start} Sepia cannot ask this site for you.${site.optOutUrl ? ' You can ask it yourself.' : ''}`
  return `${start} Sepia asks the site to remove it once you turn on removal and approve.${site.optOutUrl ? ' You can also ask the site yourself.' : ''}`
}

/** The dashboard's one line about people-search. */
export function peopleSearchLine(d: PeopleSearchReport, name: string | null, now = Date.now()): string {
  if (!d.scan) return 'Not searched yet. Open to start a search.'
  if (d.scan.status === 'running') return `Searching ${d.scan.sitesSearched} of ${d.scan.sitesTotal} sites…`
  const sites = (n: number) => `${n} site${n === 1 ? '' : 's'}`
  const gone = d.totals.removed ?? 0
  const goneToo = gone ? ` ${gone} listing${gone === 1 ? ' is' : 's are'} gone.` : ''
  const { found, possible, notFound } = d.totals
  const lists = name ? `${name} is` : 'you are'
  const answered = d.totals.answered ?? notFound
  if (!found && !possible && !answered && (d.totals.answered === 0 || !gone)) return `No site gave an answer this time.${goneToo} That says nothing about whether ${lists} listed.`
  if (!found && !possible) return `No clear listing on the ${sites(answered)} we could read.${goneToo} That does not prove ${lists} not listed.${d.nextScanAt ? ' The sites are searched again later.' : ''}`
  const where = found && possible ? `Found on ${sites(found)}, maybe on ${possible} more` : found ? `Found on ${sites(found)}` : `Maybe on ${sites(possible)}`
  return `${where}.${goneToo} Last scan ${relative(d.scan.finishedAt ?? d.scan.startedAt, now)}.`
}

/** On the Progress page of somebody nothing was sent for yet: what the finished search found, and what to do about it. null: none has finished. */
export function searchedLine(d: Pick<PeopleSearchReport, 'scan' | 'totals' | 'sites'>, name: string | null): string | null {
  if (d.scan?.status !== 'done') return null
  const read = d.totals.found + d.totals.possible + d.totals.notFound + d.sites.filter((s) => s.unanswered?.length).length
  if (!read) return 'No site could be searched this time. The report says what each one did.'
  const pages = d.sites.flatMap((s) => s.listings).filter((l) => l.status === 'found').length
  const start = `${read} site${read === 1 ? '' : 's'} searched.`
  if (!pages) return `${start} No page is left that looks like ${name ?? 'you'}. That does not prove ${name ? `${name} is` : 'you are'} not listed.`
  return `${start} ${pages} page${pages === 1 ? '' : 's'} might be ${name ?? 'you'}. Tell us which ${pages === 1 ? 'is' : 'are'} ${name ? `${name}'s` : 'yours'}.`
}

/**
 * Covered means set up, with a place on the plan: letters go out for them. Somebody just added is not covered yet. A plain member is not told
 * how far the others are (no step at all), so for them the line only counts people.
 */
export function householdLine(members: readonly Pick<HouseholdMember, 'status' | 'onboardingStep' | 'covered'>[]): string {
  const all = members.filter((m) => m.status === 'active')
  // The plan covers fewer people than are set up: nothing new is sent for these, so they are not called covered.
  const out = all.filter((m) => m.covered === false).length
  const active = all.filter((m) => m.covered !== false)
  const settingUp = active.filter((m) => m.onboardingStep && m.onboardingStep !== 'done').length
  const invited = members.length - all.length
  const people = active.some((m) => m.onboardingStep == null) ? [`${active.length} member${active.length === 1 ? '' : 's'}`] : [`${active.length - settingUp} covered`, settingUp ? `${settingUp} setting up` : '']
  return [...people, out ? `${out} without a place` : '', invited ? `${invited} invite${invited === 1 ? '' : 's'} pending` : ''].filter(Boolean).join(' · ')
}

/** Are any optional details on file? Clearing the form is then a change to save, not a step to skip. */
export const hasDetails = (h: SearchHintsInput | undefined): boolean => !!h && Object.entries(h).some(([k, v]) => k !== 'webSearch' && (Array.isArray(v) ? v.length > 0 : v != null))

/** Phone numbers that are too short to be one, so they are pointed out instead of dropped without a word. */
export const shortPhones = (typed: string): string[] => typed.split(',').map((p) => p.trim()).filter((p) => p && p.replace(/\D/g, '').length < 7)

/**
 * Text cut at its web addresses: every second piece is an address. A full stop or comma after one belongs to the
 * sentence, so it is neither underlined nor opened.
 */
export const splitLinks = (text: string): string[] => text.split(/(https:\/\/[^\s<>"'`)\]]*[^\s<>"'`)\].,;:!?])/)
