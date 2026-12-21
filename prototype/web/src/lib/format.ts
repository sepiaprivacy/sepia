import type { Group, Schedule } from '../types'
import places from '../data/places.json'

const DAY = 86400

export function placeLabel(id: string) {
  return places.find((p) => p.id === id)?.label ?? id
}

export function lawShort(id: string) {
  const law = places.find((p) => p.id === id)?.law ?? ''
  return law.split(/ deletion| request| \(/)[0]
}

export function date(ts: number) {
  if (!ts) return '—'
  return new Date(ts * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(ts * 1000).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })
}

export function relative(ts: number, now = Date.now() / 1000) {
  if (!ts) return '—'
  const diff = ts - now
  const days = Math.round(diff / DAY)
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  if (Math.abs(diff) < 3600) return rtf.format(Math.round(diff / 60), 'minute')
  if (Math.abs(diff) < DAY) return rtf.format(Math.round(diff / 3600), 'hour')
  if (Math.abs(days) < 45) return rtf.format(days, 'day')
  return rtf.format(Math.round(days / 30), 'month')
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export function describeSchedule(s?: Schedule | null) {
  if (!s || s.cadence === 'off') return 'Not scheduled'
  const time = new Date(2000, 0, 1, s.hour, s.minute).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return (s.cadence === 'daily' ? 'Every day' : 'Every ' + WEEKDAYS[s.weekday % 7]) + ' at ' + time
}

export const GROUPS: { id: Group; label: string; blurb: string }[] = [
  { id: 'removed', label: 'Removed', blurb: 'Deleted, never held you, or opted out' },
  { id: 'waiting', label: 'Waiting', blurb: 'Letter sent; the legal clock is running' },
  { id: 'needs_you', label: 'Needs you', blurb: 'A form, an ID wall or a decision' },
  { id: 'queued', label: 'Queued', blurb: 'Written and waiting to send' },
  { id: 'stuck', label: 'Escalate', blurb: 'Refused twice or address dead' },
  { id: 'off', label: 'Off list', blurb: 'Skipped or no longer a broker' },
]

export const GROUP_COLOR: Record<Group, string> = {
  removed: 'var(--removed)',
  waiting: 'var(--waiting)',
  queued: 'var(--queued)',
  needs_you: 'var(--needs)',
  stuck: 'var(--stuck)',
  off: 'var(--off)',
}

export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('')
}

export function pct(n: number, d: number) {
  return d ? Math.round((n / d) * 100) : 0
}
