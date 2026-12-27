import type { Group } from '@sepia/contracts'

/** The name people know a company by (core), for screens. Letters and the request page use the legal one. */
export { shortName as brandName } from '@sepia/core'

export function firstName(legalName: string | null | undefined): string {
  return (legalName ?? '').trim().split(/\s+/)[0] ?? ''
}

export const nf = (n: number) => n.toLocaleString('en-US')

export function pct(part: number, whole: number): number {
  return whole ? Math.round((part / whole) * 100) : 0
}

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

/** "in 3h", "2d ago", "just now". */
export function relative(at: number | null | undefined, now = Date.now()): string {
  if (!at) return '—'
  const diff = at - now
  const abs = Math.abs(diff)
  const unit = abs < MIN ? null : abs < 59.5 * MIN ? `${Math.round(abs / MIN)}m` : abs < 23.5 * HOUR ? `${Math.round(abs / HOUR)}h` : `${Math.round(abs / DAY)}d`
  if (!unit) return 'just now'
  return diff > 0 ? `in ${unit}` : `${unit} ago`
}

export function shortDate(at: number | null | undefined): string {
  if (!at) return '—'
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/**
 * The day an answer is due. Letters state it as a UTC date ("by 2027-02-06"), so it is shown as that same day: in the
 * evening in the US, local time would name the day before.
 */
export function dueDate(at: number | null | undefined): string {
  if (!at) return '—'
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

/** The day a paper was signed, as the paper itself writes it: in UTC, and saying so (apps/api/src/authorization.ts). */
export const signedDate = (at: number): string => `${new Date(at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })} (UTC)`

export function longDate(at: number | null | undefined): string {
  if (!at) return '—'
  return new Date(at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
}

export function time(at: number): string {
  return new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

/** A moment as a record states it, with its time zone: "Dec 14, 2026, 3:05:09 PM EST". */
export function stamp(at: number): string {
  return new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })
}

/** Day heading for a feed: "Today", "Yesterday", "Mon, Dec 14". */
export function dayLabel(at: number, now = Date.now()): string {
  const d = new Date(at)
  const today = new Date(now)
  const startToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  if (at >= startToday) return 'Today'
  if (at >= startToday - DAY) return 'Yesterday'
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}

export const GROUPS: { id: Group; label: string; blurb: string }[] = [
  { id: 'removed', label: 'Removed', blurb: 'The broker says it deleted your data, or opted you out' },
  { id: 'waiting', label: 'Waiting', blurb: 'Sent; waiting for the broker to answer' },
  { id: 'working', label: 'With Sepia', blurb: 'A web form or a confirmation your agent is working on' },
  { id: 'needs_you', label: 'Needs you', blurb: 'A card on your dashboard asks about it' },
  { id: 'queued', label: 'Queued', blurb: 'Written and waiting to send' },
  { id: 'stuck', label: 'Stuck', blurb: 'The broker could not be reached, or refused or ignored every letter' },
  { id: 'closed', label: 'Closed', blurb: 'No record found, no answer, or a complaint you filed' },
  { id: 'off', label: 'Off list', blurb: 'Skipped or not a broker' },
]

export const groupLabel = (g: Group) => GROUPS.find((x) => x.id === g)?.label ?? g

/**
 * What to tell someone whose letters list no email address, or null when one is listed. The server counts
 * (`lettersEmails`: confirmed addresses switched on for letters); the app does not work the rule out again.
 * `name`: the dependent's first name when the profile is someone else's.
 */
export function noLettersEmailWarning(customer: { lettersEmails: number; knownEmails: { verifiedAt: number | null; letters?: boolean }[] } | null | undefined, name?: string): string | null {
  if (!customer || customer.lettersEmails > 0) return null
  const whose = name ? `${name}'s` : 'your'
  const them = name ? name : 'you'
  const get = `Brokers will only get ${whose} name and city, and may not find ${them}.`
  // An address was added for letters but its confirmation link has not been clicked yet.
  if (customer.knownEmails.some((e) => !e.verifiedAt && e.letters !== false)) return `No email address is listed in ${whose} letters yet. An address counts once its confirmation link is clicked. Until then: ${get.charAt(0).toLowerCase()}${get.slice(1)}`
  return `No email address is listed in ${whose} letters. ${get} Put in an address brokers are likely to hold.`
}

/** What a setup page keeps free on each side of a phone, and the width of a letter of the mono face for its size. */
const ADDRESS_MARGIN = 24
const MONO_ADVANCE = 0.6
/** The largest type in which the whole address stands on one line of a narrow screen, and never too small to read. */
export const addressSize = (address: string, width: number, wide: boolean): number =>
  Math.max(12, Math.min(wide ? 22 : 18, Math.floor((width - 2 * ADDRESS_MARGIN) / (address.length * MONO_ADVANCE))))
