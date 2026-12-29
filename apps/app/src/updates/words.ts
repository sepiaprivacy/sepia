import type { Me, RequestRow, UpdatePace } from '@sepia/contracts'

/** How often Sepia writes, in the order they are offered. docs/customer-updates.md "What the person chooses". */
export const PACES: { id: UpdatePace; label: string; detail: string }[] = [
  { id: 'right', label: 'At the right pace', detail: 'Mornings in the first two weeks when there is news, then once a week, and once a month after 90 days.' },
  { id: 'everything', label: 'Everything as it happens', detail: 'Up to three emails a day, between 8:00 and 21:00.' },
  { id: 'daily', label: 'One daily note', detail: 'On weekday mornings, only when there is news.' },
  { id: 'weekly', label: 'Once a week', detail: 'Always, on the same day.' },
  { id: 'needs_me', label: 'Only what needs me', detail: 'Questions only you can answer. Everything else waits in the app.' },
]
export const paceLabel = (id: UpdatePace | undefined): string => PACES.find((p) => p.id === (id ?? 'right'))!.label

const PACE_SAID: Record<UpdatePace, string> = {
  right: 'You get an email when there is news: in the first weeks on the day, then once a week, later once a month',
  everything: 'You get an email as things happen, up to three a day',
  daily: 'You get one email a day when there is news',
  weekly: 'You get one email a week',
  needs_me: 'You get an email only when something needs you',
}
/** What this login really gets, in a sentence: from the choices that are saved. */
export function paceSaid(n: Me['notifications'] | undefined, alerts: boolean): string {
  if (!n) return ''
  if (n.trouble) return 'Our email does not reach you right now. Everything is here.'
  if (n.email === false) return 'You get no email about the work. Everything is here.'
  const mail = n.updates === false ? PACE_SAID.needs_me : PACE_SAID[n.pace ?? 'right']
  return `${mail}${alerts && n.push?.needsYou && !n.discreet ? ', and an alert when something needs you' : ''}.`
}

/** While updates about the work are not switched on for this login (NotificationChoices.updates): all that is written, and where the rest is. */
export const ONLY_NEEDS = 'For now Sepia emails you only when something needs you. The rest is under What’s new.'
export const ALWAYS = 'Email about signing in, security and your plan always comes.'
/** What discreet mode does, and right after it what it cannot do. */
export const DISCREET = 'The sender is "Account updates", and the text says only that there is something to read. No logo, no numbers, no link, and alerts are off.'
const SHOWN = 'The sending address still contains our name, and so does the app on a phone. If somebody reads your email, '
export const NOT_HIDDEN = `${SHOWN}choose "Only what needs me", or use an address only you can open.`
/** The same where no pace is offered (NotificationChoices.updates). */
export const NOT_HIDDEN_ONLY_NEEDS = `${SHOWN}use an address only you can open.`

const day = (iso: string) => new Date(`${iso}T12:00:00Z`)
/** "March 20", and the year when it is not this one. `iso` is a day where the person lives, so no zone may move it. */
export const dayText = (iso: string, now = Date.now()): string => day(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC', ...(iso.slice(0, 4) === new Date(now).toISOString().slice(0, 4) ? {} : { year: 'numeric' }) })
export const monthText = (iso: string): string => day(`${iso}-01`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })

type MarkKind = 'open' | 'struck' | 'gone' | 'faint'
/** Which mark a request has in the drawing, by the same rule the API counts with (apps/api notice-facts.ts `markOf`). */
export function markOfRow(r: Pick<RequestRow, 'standing' | 'sentAt'>): MarkKind | null {
  if (!r.standing || r.standing === 'off') return null
  if (r.standing === 'deleted') return 'gone'
  if (r.standing === 'queued' || (r.standing === 'with_sepia' && r.sentAt == null)) return 'open'
  return r.standing === 'waiting' || r.standing === 'with_sepia' ? 'struck' : 'faint'
}
