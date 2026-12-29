// What the screens say, worked out apart from how it is drawn, so it can be tested: who a sentence is about, which
// numbers go together, and what is still true about a listing.

import { LISTING_ANSWERS, type BillingStatus, type FirstLetters, type HouseholdMember, type SearchHintsInput } from '@sepia/contracts'
import { boughtLine } from '../billing/offer'
import { longDate } from './format'

/** The label on a card's button. A dependent's card is read by the adult who manages them, and must not say "me". */
export function optionLabel(option: string, name: string | null): string {
  // The answer itself is a fixed word the server knows. People read "company".
  if (option === 'Skip this broker') return 'Stop writing to this company'
  if (!name) return option
  if (option === LISTING_ANSWERS.yes) return `Yes, that's ${name}`
  if (option === LISTING_ANSWERS.no) return `Not ${name}`
  return option
}

/** "This was not me", for a page we asked about unasked: what follows, said before it is done. Nothing can call a sent request back. */
export const notMeAsk = (name: string | null) => ({ title: `Not ${name ?? 'you'}?`, message: 'We stop, and erase what we kept of this page. A request that already went out cannot be called back.', confirmLabel: `It is not ${name ?? 'me'}`, destructive: true })
export const NOT_ME_DONE = 'We stopped, and erased what we kept of this page.'

/** Who a plan is for, in the site's words. */
export const forWhom = (p: { people: string }) => (p.people === 'You' ? 'For one person' : p.people)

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
 * On Home while the operator holds all letters, under the sentence that says they wait. The one place that explains it; other screens only
 * promise nothing. `sent`: something of this person's went out before the hold.
 */
export const lettersHeld = (sent: boolean): string =>
  sent
    ? 'What was already sent stays as it is. The rest goes out by itself: there is nothing you need to do.'
    : 'Letters have not started yet, and nothing has been sent in your name. Yours start by themselves: there is nothing you need to do.'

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
  if (s.setUp && s.paused) return { label: 'Paused', detail: 'No letters, replies or forms until you resume. Companies may still answer what was sent.' }
  if (s.noPlan) return { label: 'No plan', detail: s.sent ? 'Nothing new is sent. What companies answer is still read and kept.' : 'Nothing is sent. The free audit searches and shows what it finds.' }
  if (!s.setUp) return { label: 'Not set up yet', detail: `Starts when you finish setup and approve ${name ? 'the' : 'your'} first letters.` }
  if (s.held && s.lettersOnly) return { label: 'Working', detail: 'New letters wait their turn. Replies, forms and opt-outs go on.' }
  if (s.held) return s.sent ? { label: 'On hold', detail: 'Letters are on hold. The rest goes out by itself.' } : { label: 'Ready', detail: 'Letters have not started yet. They start by themselves.' }
  return { label: 'Working', detail: 'Sends letters, reads replies and follows up.' }
}

/** Over the button that approves the letters: how many go when, and what else the yes starts. */
export function firstLettersSaid(d: Pick<FirstLetters, 'perDay' | 'byEmail' | 'byForm' | 'optOuts'>, name: string | null): string {
  return [
    `Up to ${d.perDay} a day, until all ${d.byEmail.toLocaleString('en-US')} companies that take requests by email have heard from ${name ?? 'you'}.`,
    d.byForm ? `Another ${d.byForm.toLocaleString('en-US')} only take a web form: we fill in a few a day.` : '',
    d.optOuts ? `This also asks for the ${d.optOuts === 1 ? 'page' : `${d.optOuts} pages`} you said ${d.optOuts === 1 ? 'is' : 'are'} you to come down.` : '',
  ].filter(Boolean).join(' ')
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
  const start = 'Nothing is sent now.'
  if (site.manualOptOut) return `${start} Sepia cannot ask this site for you.${site.optOutUrl ? ' You can ask it yourself.' : ''}`
  return `${start} Sepia asks the site to remove it once you turn on removal and approve.${site.optOutUrl ? ' You can also ask the site yourself.' : ''}`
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
  const people = active.some((m) => m.onboardingStep == null) ? [`${active.length} ${active.length === 1 ? 'person' : 'people'}`] : [`${active.length - settingUp} covered`, settingUp ? `${settingUp} setting up` : '']
  return `${[...people, out ? `${out} without a place` : '', invited ? `${invited} invited` : ''].filter(Boolean).join(', ')}.`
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
