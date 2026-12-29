/** The name people know a company by (core), for screens. Letters and the request page use the legal one. */
export { shortName as brandName } from '@sepia/core'

export function firstName(legalName: string | null | undefined): string {
  return (legalName ?? '').trim().split(/\s+/)[0] ?? ''
}

export const nf = (n: number) => n.toLocaleString('en-US')

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

export function shortDate(at: number | null | undefined): string {
  if (!at) return '—'
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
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

/**
 * What to tell someone whose letters list no email address, or null when one is listed. The server counts
 * (`lettersEmails`: confirmed addresses switched on for letters); the app does not work the rule out again.
 * `name`: the dependent's first name when the profile is someone else's.
 */
export function noLettersEmailWarning(customer: { lettersEmails: number; knownEmails: { verifiedAt: number | null; letters?: boolean }[] } | null | undefined, name?: string): string | null {
  if (!customer || customer.lettersEmails > 0) return null
  const whose = name ? `${name}'s` : 'your'
  const them = name ? name : 'you'
  const get = `Companies only get ${whose} name and city, and may not find ${them}.`
  // An address was added for letters but its confirmation link has not been clicked yet.
  if (customer.knownEmails.some((e) => !e.verifiedAt && e.letters !== false)) return `No email address is listed in ${whose} letters yet. An address counts once its confirmation link is clicked. Until then: ${get.charAt(0).toLowerCase()}${get.slice(1)}`
  return `No email address is listed in ${whose} letters. ${get} Put in an address companies are likely to hold.`
}
