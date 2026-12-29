// Home for several people at once: one sentence for all, and one line for each with what waits for an answer there. Nothing is said of an
// adult with a sign-in of their own.

import type { HouseholdMember } from '@sepia/contracts'
import { many, Num, num } from './say'

export interface PersonLine {
  profileId: string
  title: string
  said: string
  /** What waits for an answer about them. Null: nothing. */
  waits: string | null
  /** It opens their page. */
  open: boolean
  invited: boolean
}

const first = (m: HouseholdMember) => m.name?.trim().split(/\s+/)[0] ?? (m.kind === 'dependent' ? 'Somebody you look after' : (m.inviteEmail ?? 'Somebody'))

export function everyoneSaid(members: readonly HouseholdMember[]): { said: string; lines: PersonLine[] } {
  const known = members.filter((m) => m.status === 'active' && m.canManage && m.pages)
  const up = known.filter((m) => m.pages!.up)
  const n = up.reduce((k, m) => k + m.pages!.up, 0)
  const [only] = up
  // The lines below say how many are whose. "Not gone yet" is all that is known: some were asked for and not opened since.
  const said = !known.length
    ? 'We have not looked for anybody yet.'
    : !only
      ? known.some((m) => m.pages!.gone) ? 'Every page we found is gone.' : 'No site that answered shows anybody here.'
      : `${Num(n)} ${many(n, 'page is', 'pages are')} not gone yet${up.length > 1 ? `, for ${num(up.length)} people` : known.length > 1 ? `, ${n === 1 ? 'about' : n === 2 ? 'both about' : 'all about'} ${only.isMe ? 'you' : first(only)}` : ''}.`
  const line = (m: HouseholdMember): PersonLine => {
    const base = { profileId: m.profileId, title: m.isMe ? 'You' : first(m), waits: null, invited: false }
    if (m.status === 'invited') return { ...base, title: `${m.inviteEmail ?? 'Somebody'} has not joined yet.`, said: 'They get an email with a link.', open: false, invited: true }
    if (!m.canManage || !m.pages) return { ...base, said: 'Has a sign-in of their own. What we find is shown only to them.', open: false }
    const { up: u, gone: g, maybe } = m.pages
    const waits = m.asks ? `${m.asks.title}${m.asks.n > 1 ? ` And ${num(m.asks.n - 1)} more ${many(m.asks.n - 1, 'question')}.` : ''}` : null
    const all = u + g
    const may = maybe ? ` ${Num(maybe)} more may be ${m.isMe ? 'yours' : 'theirs'}.` : ''
    if (m.onboardingStep && m.onboardingStep !== 'done') return { ...base, waits, said: `Not set up yet.${all ? ` ${Num(all)} ${many(all, 'page shows', 'pages show')} them.` : ''}`, open: true }
    if (!all) return { ...base, waits, said: `No page that is surely ${m.isMe ? 'yours' : 'theirs'}.${may}`, open: true }
    return { ...base, waits, said: `${u ? (g ? `${Num(g)} of ${num(all)} ${many(g, 'is', 'are')} gone.` : `${all === 1 ? 'The page' : `The ${num(all)} pages`} we found ${many(all, 'is', 'are')} not gone yet.`) : all === 1 ? 'The page we found is gone.' : `All ${num(all)} pages are gone.`}${may}`, open: true }
  }
  return { said, lines: members.map(line) }
}
