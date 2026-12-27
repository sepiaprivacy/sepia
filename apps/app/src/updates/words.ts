import type { RequestRow, UpdatePace } from '@sepia/contracts'

/** How often Sepia writes, in the order they are offered. docs/customer-updates.md "What the person chooses". */
export const PACES: { id: UpdatePace; label: string; detail: string }[] = [
  { id: 'right', label: 'At the right pace', detail: 'Mornings in the first two weeks when there is news, then once a week, and once a month after 90 days.' },
  { id: 'everything', label: 'Everything as it happens', detail: 'Up to three emails a day, between 8:00 and 21:00.' },
  { id: 'daily', label: 'One daily note', detail: 'On weekday mornings, only when there is news.' },
  { id: 'weekly', label: 'Once a week', detail: 'Always, on the same day.' },
  { id: 'needs_me', label: 'Only what needs me', detail: 'Questions only you can answer. Everything else waits in the app.' },
]
export const paceLabel = (id: UpdatePace | undefined): string => PACES.find((p) => p.id === (id ?? 'right'))!.label

/** While updates about the work are not switched on for this login (NotificationChoices.updates): all that is written, and where the rest is. */
export const ONLY_NEEDS = 'For now Sepia emails you only when something needs you. The rest is on your Progress page.'
export const ALWAYS = 'Email about signing in, security and your plan always comes.'
/** What discreet mode does, and right after it what it cannot do. */
export const DISCREET = 'For anybody who shares a phone, a screen or an inbox. The sender is "Account updates", and the text says only that there is something to read. No logo, no numbers, no link, and alerts are off.'
const SHOWN = 'The sending address still contains our name, and so does the app on a phone. If somebody reads your email, '
export const NOT_HIDDEN = `${SHOWN}choose "Only what needs me", or use an address only you can open.`
/** The same where no pace is offered (NotificationChoices.updates). */
export const NOT_HIDDEN_ONLY_NEEDS = `${SHOWN}use an address only you can open.`

const day = (iso: string) => new Date(`${iso}T12:00:00Z`)
/** "March 20", and the year when it is not this one. `iso` is a day where the person lives, so no zone may move it. */
export const dayText = (iso: string, now = Date.now()): string => day(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC', ...(iso.slice(0, 4) === new Date(now).toISOString().slice(0, 4) ? {} : { year: 'numeric' }) })
export const monthText = (iso: string): string => day(`${iso}-01`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })

/** One bar for each day from the first to the last date somebody has to answer by, days with none included. */
export function dayBars(dates: readonly { day: string; count: number }[]): { day: string; count: number }[] {
  const [first, last] = [dates[0], dates.at(-1)]
  if (!first || !last) return []
  const by = new Map(dates.map((d) => [d.day, d.count]))
  const out: { day: string; count: number }[] = []
  for (let at = day(first.day).getTime(); at <= day(last.day).getTime() && out.length < 120; at += 86_400_000) {
    const iso = new Date(at).toISOString().slice(0, 10)
    out.push({ day: iso, count: by.get(iso) ?? 0 })
  }
  return out
}

type MarkKind = 'open' | 'struck' | 'gone' | 'faint'
/** Which mark a request has in the drawing, by the same rule the API counts with (apps/api notice-facts.ts `markOf`). */
export function markOfRow(r: Pick<RequestRow, 'standing' | 'sentAt'>): MarkKind | null {
  if (!r.standing || r.standing === 'off') return null
  if (r.standing === 'deleted') return 'gone'
  if (r.standing === 'queued' || (r.standing === 'with_sepia' && r.sentAt == null)) return 'open'
  return r.standing === 'waiting' || r.standing === 'with_sepia' ? 'struck' : 'faint'
}
export const MARK_LABEL: Record<MarkKind, string> = { open: 'Not written to yet', struck: 'Written to, still open', gone: 'Say they deleted', faint: 'Closed without a deletion, or stuck' }
/** The list of requests, showing one kind of mark: a number under the drawing opens exactly the companies it counted. */
export const markFilter = (m: MarkKind) => `mark:${m}` as const
export type MarkFilter = ReturnType<typeof markFilter>
export const markOfFilter = (f: string): MarkKind | null => (/^mark:(open|struck|gone|faint)$/.exec(f)?.[1] as MarkKind | undefined) ?? null
