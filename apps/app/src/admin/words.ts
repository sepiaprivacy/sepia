import type { AdminAction, AdminActionRow, AdminCases, AdminLetters, AdminLogKind, AdminPage, AdminPlanKind, AdminSite, AdminSiteState, AdminSpendKind, AdminTries, AdminWorkState, SiteCheckReason, SiteCheckResult } from '@sepia/contracts'

// What the admin panel calls things. Short words, the same on every page.

export type Tone = 'neutral' | 'good' | 'warn' | 'bad'
export type Said = { label: string; tone: Tone }

export const SITE_STATE: Record<AdminSiteState, Said> = {
  working: { label: 'Working', tone: 'good' },
  turns_away: { label: 'Turns us away', tone: 'bad' },
  human_check: { label: 'Asks for a human check', tone: 'warn' },
  changed: { label: 'Changed or unreadable', tone: 'warn' },
  not_checked: { label: 'Not checked lately', tone: 'neutral' },
}
/** In the order somebody wants to look at them: trouble first. */
export const SITE_STATES = ['turns_away', 'human_check', 'changed', 'working', 'not_checked'] as const satisfies readonly AdminSiteState[]

export const CHECK_RESULT: Record<SiteCheckResult, Said> = {
  works: { label: 'Opens, form readable', tone: 'good' },
  unreadable: { label: 'Form not readable', tone: 'warn' },
  human_check: { label: 'Asks for a human check', tone: 'warn' },
  turned_away: { label: 'Turns us away', tone: 'bad' },
  our_error: { label: 'Error on our side', tone: 'neutral' },
}
export const CHECK_REASON: Record<SiteCheckReason, string> = {
  no_form: 'It opens, but no search form was found',
  page_gone: 'The page is not there (404)',
  server_error: 'The site answered with an error',
  not_reached: 'No answer from this address',
  moved: 'It leads to another site',
  timeout: 'It took too long to load',
  check_page: 'A human check stands in front of the page',
  refused: 'Access was refused',
  bad_address: 'We have no usable address for it',
  browser_error: 'Our browser failed',
  network: 'Our network failed',
  abandoned: 'The check was cut off',
  service_down: 'The browser service did not answer',
}

export const PAGE: Record<AdminPage, string> = { search: 'Search', audit: 'Free audit', opt_out: 'Opt-out', confirm: 'Confirmation', form: 'Form' }
export const KIND: Record<AdminSite['kind'], string> = { people_search: 'People search', broker_form: 'Broker form' }

const OUTCOME: Record<string, Said> = {
  found: { label: 'Found', tone: 'good' },
  none: { label: 'Nobody found', tone: 'good' },
  submitted: { label: 'Sent', tone: 'good' },
  unconfirmed: { label: 'Sent, not confirmed', tone: 'warn' },
  captcha_failed: { label: 'Human check', tone: 'warn' },
  blocked: { label: 'Turned away', tone: 'bad' },
  needs_id: { label: 'Wants an ID', tone: 'bad' },
  not_found: { label: 'Form not found', tone: 'warn' },
  failed: { label: 'Failed', tone: 'bad' },
}
export const outcome = (v: string): Said => OUTCOME[v] ?? { label: plain(v), tone: 'neutral' }

/** A fixed word of the code, for one that has no name here: "timeout_before_start" -> "Timeout before start". */
export function plain(v: string): string {
  const s = v.replace(/_/g, ' ').trim()
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export const PLAN: Record<AdminPlanKind, string> = { bought: 'Paid', code: 'Access code', given: 'Given', test: 'Test purchase', covered: 'On another plan', open: 'Open to all', free: 'Free audit' }
export const WORK: Record<AdminWorkState, Said> = {
  setting_up: { label: 'Setting up', tone: 'neutral' },
  audit_only: { label: 'Audit only', tone: 'neutral' },
  working: { label: 'Working', tone: 'good' },
  ai_waits: { label: 'AI work waits', tone: 'warn' },
  paused: { label: 'Paused', tone: 'neutral' },
  stopped: { label: 'Stopped', tone: 'bad' },
  leaving: { label: 'Being deleted', tone: 'neutral' },
}
export const STORE = { app_store: 'App Store', play_store: 'Google Play', web: 'Web', other: 'Other' } as const
export const SPEND: Record<AdminSpendKind, string> = { turn: 'Agent', form: 'Web forms', scan: 'Site searches', opt_out: 'Opt-outs', research: 'Research', lead: 'Case lead' }
export const CASE_MODE: Record<AdminCases['mode'], string> = { off: 'Off for everybody.', shadow: 'In shadow: its choices are written down, nothing is done.', on: 'On for everybody.' }
export const CASE_JOB: Record<string, string> = {
  search_site: 'Search a site', web_search: 'Search the web', open_listing: 'Open a listing', ask_person: 'Ask the customer',
  opt_out: 'Send an opt-out', confirm_link: 'Open a confirmation link', recheck: 'Look again', send_letter: 'Write a letter', hand_over_removal: 'Hand over a removal', hand_over_search: 'Hand over a search',
}
export const HAND_OVER: Record<AdminCases['handOvers'][number]['kind'], string> = { removal: 'Finish a removal', search: 'Search a site themselves' }
export const AI_STOP = {
  month: 'their 30-day limit is reached',
  year: 'their 365-day limit is reached',
  household_month: 'the shared 30-day limit is reached',
  household_year: 'the shared 365-day limit is reached',
  global_day: 'the daily stop for everybody is reached',
} as const

export const LETTERS: Record<AdminLetters['state'], Said> = {
  going: { label: 'Going out', tone: 'good' },
  held: { label: 'On hold', tone: 'warn' },
  refused: { label: 'Mail provider refuses', tone: 'bad' },
  waiting: { label: 'Email plan nearly used', tone: 'warn' },
}

export const LOG_KIND: Record<AdminLogKind, string> = {
  search_failed: 'Search failed',
  audit_failed: 'Free audit could not search',
  opt_out_failed: 'Opt-out failed',
  confirm_failed: 'Confirmation failed',
  form_failed: 'Web form failed',
  agent_error: 'AI call failed',
  agent_budget: 'Agent run hit its limit',
  spend_cap: 'AI limit reached',
  scan_cap: 'Scan limit reached',
  browser_outage: 'Browser was down',
  request_stuck: 'Request stuck',
  letter_failed: 'Letter not sent',
  letter_bounced: 'Letter bounced',
  reminder_undelivered: 'Reminder not delivered',
  reply_address_dead: 'Reply address is dead',
  mail_unverified: 'Sender not verified',
  mail_set_aside: 'Mail set aside',
  reply_held: 'Reply held',
  reply_unclear: 'Reply unclear',
  reply_dropped: 'Reply dropped',
  ps_handoff: 'Opt-out needs a person',
  ps_opt_out_failed: 'Opt-out given up',
  ps_opt_out_unconfirmed: 'Opt-out not confirmed',
  ps_confirmation_missing: 'No confirmation email',
  ps_id_refused: 'Site wanted an ID',
}

export const ACTION: Record<AdminAction, string> = { customer_opened: 'Opened a customer', email_revealed: 'Asked for an address', letters_held: 'Put letters on hold', letters_resumed: 'Let letters go again', site_check: 'Checked a site' }
export const ACTION_OUTCOME: Record<AdminActionRow['outcome'], Said> = {
  asked: { label: 'Asked', tone: 'neutral' },
  done: { label: 'Done', tone: 'good' },
  refused: { label: 'Refused', tone: 'warn' },
  not_found: { label: 'Not found', tone: 'warn' },
  failed: { label: 'Failed', tone: 'bad' },
}

export const TREND = { better: '↑ Better', worse: '↓ Worse', same: 'Same' } as const

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const two = (n: number) => String(n).padStart(2, '0')
/** "Dec 27, 14:03". The panel counts in UTC days, so it says every time in UTC. */
export function utc(at: number, now = Date.now()): string {
  const d = new Date(at)
  const year = d.getUTCFullYear() === new Date(now).getUTCFullYear() ? '' : ` ${d.getUTCFullYear()}`
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}${year}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`
}
export const clock = (at: number): string => new Date(at).toISOString().slice(11, 16)
/** "2026-12" -> "Dec 2026". */
export const month = (ym: string): string => `${MONTHS[Number(ym.slice(5, 7)) - 1] ?? ''} ${ym.slice(0, 4)}`

/** Dollars. An amount too small for cents says so, so that it does not read as nothing. */
export function usd(n: number): string {
  if (n > 0 && n < 0.005) return '< $0.01'
  const s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return n < 0 && s !== '0.00' ? `−$${s}` : `$${s}`
}
export const NOT_SET = 'Not set'

/** "82% of 34". */
export const tries = (t: AdminTries): string => (t.rate === null ? 'No tries' : `${Math.round(t.rate * 100)}% of ${t.tries.toLocaleString('en-US')}`)
export const share = (part: number, whole: number): number => (whole > 0 ? Math.min(100, Math.round((part / whole) * 100)) : 0)
