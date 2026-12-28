import type { AdminPlanKind, AdminSiteState, AdminSpendKind, SiteCheckReason } from '@sepia/contracts'

// What the admin panel calls things, and how it writes a number, an amount and a time. Times are the reader's own.

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

export const nf = (n: number): string => n.toLocaleString('en-US')
/** "1 letter", "2,000 letters". */
export const count = (n: number, one: string, many = `${one}s`): string => `${nf(n)} ${n === 1 ? one : many}`
/** "once", "twice", "12 times". */
export const times = (n: number): string => (n === 1 ? 'once' : n === 2 ? 'twice' : `${nf(n)} times`)
/** "a", "a and b", "a, b and c". */
export const listed = (xs: readonly string[]): string => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`)
export const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
/** A fixed word of the code, for one that has no name here: "timeout_before_start" -> "timeout before start". */
export const plain = (v: string): string => v.replace(/_/g, ' ').trim()

/** Dollars, without cents when there are none. An amount too small for cents says so, so that it does not read as nothing. */
export function usd(n: number, cents = false): string {
  if (n > 0 && n < 0.005) return 'less than $0.01'
  const abs = Math.round(Math.abs(n) * 100) / 100
  const digits = cents || !Number.isInteger(abs) ? 2 : 0
  const s = abs.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  return n < 0 && abs > 0 ? `−$${s}` : `$${s}`
}

// ───────────── time ─────────────

export const startOfDay = (at: number): number => {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}
/** Days between two moments on the reader's calendar: 0 is the same day. A day of 23 or 25 hours counts as one. */
const daysApart = (a: number, b: number): number => Math.round((startOfDay(b) - startOfDay(a)) / DAY)
/** "2:53 PM". */
export const clock = (at: number): string => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\u202f/g, ' ')
/** "Dec 24", with the year when it is another one. */
export const date = (at: number, now = Date.now()): string => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(new Date(at).getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) })
/** The head of a day in a list: "Today", "Yesterday", "Thursday, Dec 24". */
export function day(at: number, now = Date.now()): string {
  const n = daysApart(at, now)
  return n === 0 ? 'Today' : n === 1 ? 'Yesterday' : n > 1 && n < 7 ? `${new Date(at).toLocaleDateString('en-US', { weekday: 'long' })}, ${date(at, now)}` : date(at, now)
}
/** "just now", "12 minutes ago", "yesterday", "5 days ago", "on Nov 3". */
export function ago(at: number, now = Date.now()): string {
  const ms = now - at
  const days = daysApart(at, now)
  if (ms < MIN) return 'just now'
  if (ms < HOUR) return `${count(Math.floor(ms / MIN), 'minute')} ago`
  if (days === 0 || ms < 6 * HOUR) return `${count(Math.floor(ms / HOUR), 'hour')} ago`
  return days === 1 ? 'yesterday' : days < 14 ? `${days} days ago` : `on ${date(at, now)}`
}
/** How long something has been so: "for 40 minutes", "since yesterday", "for 6 days", "since Oct 3". */
export function span(since: number, now = Date.now()): string {
  const ms = now - since
  const days = daysApart(since, now)
  if (ms < HOUR) return `for ${count(Math.max(1, Math.floor(ms / MIN)), 'minute')}`
  if (days === 0 || ms < 6 * HOUR) return `for ${count(Math.floor(ms / HOUR), 'hour')}`
  return days === 1 ? 'since yesterday' : days < 60 ? `for ${days} days` : `since ${date(since, now)}`
}
/** Has it been so for two days or more? Less says little about how a site does. */
export const isLong = (since: number | null, now = Date.now()): since is number => since !== null && now - since >= 2 * DAY
/** Something to come: "today at 9:00 PM", "tomorrow at 3:00 AM", "on Dec 30". */
export function next(at: number, now = Date.now()): string {
  const n = daysApart(now, at)
  return at <= now ? 'in a moment' : n === 0 ? `today at ${clock(at)}` : n === 1 ? `tomorrow at ${clock(at)}` : `on ${date(at, now)}`
}
/** "2026-12" -> "December 2026". */
export const month = (ym: string): string => new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })

// ───────────── fixed words ─────────────

export const SITE_STATE: Record<AdminSiteState, string> = {
  working: 'Works',
  turns_away: 'Turns us away',
  human_check: 'Asks for a human check',
  changed: 'Page changed',
  not_checked: 'Not tried yet',
}

/** What a visit to the search page met, as a sentence. */
export const CHECK_REASON: Record<SiteCheckReason, string> = {
  no_form: 'The page opens, but we find no search form on it.',
  page_gone: 'The search page is gone.',
  server_error: 'The site answers with an error.',
  not_reached: 'The site does not answer.',
  moved: 'Its address now leads to another site.',
  timeout: 'The page takes too long to load.',
  check_page: 'A human check stands in front of the search.',
  refused: 'The site turned us away.',
  bad_address: 'We have no usable address for it.',
  browser_error: 'Our browser failed.',
  network: 'Our network failed.',
  abandoned: 'The visit was cut off.',
  service_down: 'Our browser service did not answer.',
}

/** Why a try failed, after a colon. The words come from the browser service and the agent; one that is not here is shown as it is. */
export const FAILED: Record<string, string> = {
  no_form: 'we found no form',
  field_missing: 'a field was missing',
  id_demanded: 'they want an ID',
  unreachable: 'the page did not open',
  timeout: 'it took too long',
  cost_limit: 'it reached its cost limit',
  browser_error: 'our browser failed',
  model_error: 'the AI service failed',
  no_model_key: 'the AI service has no key',
  abandoned: 'it was cut off',
  lost: 'our side lost the result',
}

export const PLAN: Record<AdminPlanKind, string> = { bought: 'Paid', code: 'Access code', given: 'Free from us', test: 'Test purchase', covered: 'On another plan', open: 'Open to all', free: 'Free audit' }
export const STORE = { app_store: 'the App Store', play_store: 'Google Play', web: 'the website', other: 'another store' } as const
export const SPEND: Record<AdminSpendKind, string> = { turn: 'reading and answering', form: 'web forms', scan: 'site searches', opt_out: 'removals from sites', research: 'research', lead: 'choosing the next step', strategy: 'finding better ways' }

/** Why code refused a step the agent asked for, after "mostly because". The rules are in apps/api/src/case-work.ts and packages/core/src/web-query.ts. */
const REFUSED: [string, readonly string[]][] = [
  ['they were done already', ['already_done', 'already_there', 'asked_already', 'handed_already', 'challenged_already', 'sent_already', 'went_out', 'nothing_new', 'removal_over', 'same_request']],
  ['the site has to be left alone for now', ['resting', 'site_limit', 'turned_away', 'page_unreachable', 'engines_rest', 'look_turned_away', 'form_shut', 'other_round', 'too_soon']],
  ['the customer has not allowed them', ['web_off', 'removal_off', 'not_theirs_yet']],
  ['another step was under way on the same site', ['busy']],
  ['other work has to come first', ['not_finished', 'must_be_done', 'must_go_now', 'engines_first', 'look_first', 'form_first', 'not_worth_asking']],
  ['they would have searched for a relative or named one to a search engine', ['relative_as_person', 'relative_not_given']],
  ['they were about something that is not in the case', ['unknown_fact', 'unknown_site', 'no_such_listing', 'no_such_direction', 'not_a_name']],
  ['a limit was reached', ['web_used_up', 'enough_handed', 'round_over', 'question_limit', 'no_model', 'no_money']],
  ['a web search would have been too wide', ['too_wide', 'too_long', 'too_many_parts', 'lead_needs_anchor']],
]
/** The reason most of them share. Empty: none we have words for. */
export function mostlyRefused(rows: readonly { why: string; n: number }[]): string {
  const sums = REFUSED.map(([say, codes]) => ({ say, n: rows.reduce((t, r) => t + (codes.includes(r.why) ? r.n : 0), 0) })).sort((a, b) => b.n - a.n)
  return sums[0]!.n * 2 > rows.reduce((t, r) => t + r.n, 0) ? sums[0]!.say : ''
}
