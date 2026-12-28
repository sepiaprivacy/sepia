import { useState } from 'react'
import { router, useLocalSearchParams } from 'expo-router'
import { useSession } from '../../auth/session'
import { config } from '../../lib/config'
import { admin } from '../client'
import { Button, Find, Fold, Page, Timeline, Trouble, useAdmin, usePages } from '../parts'
import { activityLines, lookUp, SUGGESTED } from '../timeline'
import { count, date, startOfDay } from '../words'

/** Who is signed in on made-up data (mock.ts). */
export const MOCK_ADMIN = 'staff@example.com'
const DAY = 86_400_000
/** The start and the end of a day written "2026-12-24", where the reader is. */
function dayOf(v: string | undefined): { from: string; until: string } | null {
  const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v ?? '') ?? []
  if (!y) return null
  const from = new Date(Number(y), Number(m) - 1, Number(d)).getTime()
  // The next day by the calendar: one of 23 or 25 hours is whole too.
  return { from: String(from), until: String(startOfDay(from + 1.5 * DAY)) }
}

/** What happened? For looking something up: what went wrong, and what we did here. */
export function Activity() {
  const session = useSession()
  const [pick, setPick] = useState(false)
  const { q = '', day } = useLocalSearchParams<{ q?: string; day?: string }>()
  const sites = useAdmin(['sites'], () => admin.sites())
  const list = sites.data?.sites ?? []
  const names = new Map(list.map((s) => [s.key, s.name]))
  const asked = lookUp(q, list)
  const on = dayOf(day)
  const ready = !!sites.data || !!sites.error
  const pages = usePages(['activity', asked, on], (cursor) => admin.activity({ ...asked, ...on, cursor }), ready && asked !== null)
  const lines = asked ? activityLines(pages.data?.pages.flatMap((p) => p.rows) ?? [], (key) => names.get(key) ?? key, config.mock ? MOCK_ADMIN : session.email) : []
  const errors = q || day ? [] : (pages.data?.pages[0]?.errors ?? [])
  const known = !asked ? ready : !!pages.data
  const about = [q ? `“${q.trim()}”` : '', on ? date(Number(on.from)) : ''].filter(Boolean).join(' on ')
  const lead = !about ? 'Look something up.' : known && !lines.length ? `Nothing for ${about}.` : `Everything for ${about}.`
  return (
    <Page title="Activity" said={{ lead, more: !about ? 'Problems from the last 90 days, and everything done in this panel.' : asked ? '' : 'Look for a site, a customer’s number, or a word such as letters or replies.' }}>
      <div>
        <div className="row">
          <Find label="Look something up" placeholder="A site, a customer number, a word" value={q} onChange={(v) => router.setParams({ q: v || undefined })} />
          {day || pick ? <input type="date" className="find" aria-label="On a day" autoFocus={pick} value={day ?? ''} onChange={(e) => router.setParams({ day: e.target.value || undefined })} /> : null}
        </div>
        <div className="views" role="group" aria-label="Look for">
          {SUGGESTED.map((w) => (
            <button key={w} type="button" aria-pressed={q === w} onClick={() => router.setParams({ q: q === w ? undefined : w })}>
              {w.charAt(0).toUpperCase() + w.slice(1)}
            </button>
          ))}
          {day || pick ? null : (
            <button type="button" onClick={() => setPick(true)}>
              Pick a day
            </button>
          )}
        </div>
      </div>
      <Trouble q={pages} />
      {lines.length ? (
        <div>
          <Timeline lines={lines} />
          {pages.hasNextPage ? <Button busy={pages.isFetchingNextPage} onPress={() => void pages.fetchNextPage()}>Show older</Button> : null}
        </div>
      ) : null}
      {errors.length ? (
        <Fold title={`${count(errors.reduce((n, e) => n + e.n, 0), 'error')} in the server’s own log in the last hour`}>
          <ul className="plain">
            {errors.map((e) => (
              <li key={e.message}>
                {e.message}
                {e.n > 1 ? <span className="quiet"> {e.n} times</span> : null}
              </li>
            ))}
          </ul>
        </Fold>
      ) : null}
    </Page>
  )
}
