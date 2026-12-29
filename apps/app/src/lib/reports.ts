// How a request stands, in one line of a list: what came of it first, then the day.

import type { CompanyRow, PageToday } from '@sepia/contracts'
import { Day, day, onDay } from './say'

/** One line about a company: how it stands first, then the day it came to that, or the day it has to answer by. */
export function companyLine(r: CompanyRow, now = Date.now()): string {
  const due = r.dueAt && (r.part === 'in_time' || r.part === 'late') ? new Date(r.dueAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }) : null
  const said = r.said.replace(/\.$/, '')
  if (due && r.part === 'in_time' && said === 'Still has time to answer') return `Has until ${due}.`
  // A reminder gives a new date, which can still be ahead.
  if (due && r.part === 'late') return r.dueAt! > now ? `${r.said} It now has until ${due}.` : `${r.said} The date was ${due}.`
  if (/question for you/.test(said)) return r.said
  return r.at ? `${said.includes('. ') ? `${said}. ${Day(r.at, now)}.` : `${said}, ${day(r.at, now)}.`}` : r.said
}

/** The same about a page of a site. "Gone" only with the day we looked. */
export function pageLine(x: { today: PageToday; askedAt?: number | null }, now = Date.now()): string {
  const { standing, at, said } = x.today
  if (standing === 'gone' && at) return `Gone. We checked ${onDay(at, now)}.`
  if (standing === 'back') return `Back${at ? ` since ${day(at, now)}` : ''}. ${said.replace(/^It was gone and came back\.\s*/, '')}`.trim()
  if (standing === 'asked' && at) return `Asked ${onDay(at, now)}. ${said.replace(/^We asked the site to take it down\.\s*/, '') || 'We have not opened it since.'}`
  if (standing === 'not_seen') return `Asked${x.askedAt ? ` ${onDay(x.askedAt, now)}` : ''}. The site has not let us look since.`
  return said
}
