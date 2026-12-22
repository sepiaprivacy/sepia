import type { Group } from '@sepia/contracts'

/** "BeenVerified, LLC and its subsidiaries and affiliates" -> "BeenVerified". */
export function brandName(name: string): string {
  const cut = name
    .replace(/\s+and its (subsidiaries|affiliates).*$/i, '')
    .replace(/,?\s+(LLC|L\.L\.C\.|Inc\.?|Incorporated|Corp\.?|Corporation|Ltd\.?|Limited|LP|L\.P\.|Co\.|Company|Holdings|Technologies|sp\. z o\.o\.)\b\.?/gi, '')
    .replace(/[,\s]+$/, '')
    .trim()
  return cut || name
}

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
  const unit = abs < MIN ? null : abs < HOUR ? `${Math.round(abs / MIN)}m` : abs < DAY ? `${Math.round(abs / HOUR)}h` : `${Math.round(abs / DAY)}d`
  if (!unit) return 'just now'
  return diff > 0 ? `in ${unit}` : `${unit} ago`
}

export function shortDate(at: number | null | undefined): string {
  if (!at) return '—'
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export function longDate(at: number | null | undefined): string {
  if (!at) return '—'
  return new Date(at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
}

export function time(at: number): string {
  return new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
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
  { id: 'removed', label: 'Closed', blurb: 'Deleted, opted out, or they hold nothing on you' },
  { id: 'waiting', label: 'Waiting', blurb: 'Sent; waiting for the broker to answer' },
  { id: 'working', label: 'With Sepia', blurb: 'A web form or a confirmation your agent is working on' },
  { id: 'needs_you', label: 'Needs you', blurb: 'A card on your dashboard asks about it' },
  { id: 'queued', label: 'Queued', blurb: 'Written and waiting to send' },
  { id: 'stuck', label: 'Stuck', blurb: 'The broker could not be reached, or refused or ignored every letter' },
  { id: 'off', label: 'Off list', blurb: 'Skipped or not a broker' },
]

export const groupLabel = (g: Group) => GROUPS.find((x) => x.id === g)?.label ?? g
