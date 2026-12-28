import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { router } from 'expo-router'
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type QueryClient, type UseInfiniteQueryResult, type UseQueryResult } from '@tanstack/react-query'
import { ApiError } from '../api/types'
import { DOOR } from './access'
import { admin } from './client'
import type { Said } from './say'
import { byDay, type Line, type Piece } from './timeline'
import { ago, clock, day, nf, startOfDay } from './words'

// The panel's own parts. It runs in a browser only, so a link is a link, a button a button and a dialog a dialog. Colours and
// type are the app's (style.ts).

/** A link inside the panel. A plain press stays in this tab; everything else is the browser's. */
export function A({ to, children, className, current }: { to: string; children: ReactNode; className?: string; current?: boolean }) {
  const press = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    router.push(to as never)
  }
  return (
    <a href={to} onClick={press} className={className} aria-current={current ? 'page' : undefined}>
      {children}
    </a>
  )
}
/** Another site, in a tab of its own that is not told where it was opened from. */
export const Out = ({ href, children }: { href: string; children?: ReactNode }) =>
  /^https?:\/\//.test(href) ? (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children ?? href.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}
      <span className="unseen"> (opens in a new tab)</span>
    </a>
  ) : (
    <>{children ?? href}</>
  )

export const siteAt = (key: string) => `/admin/sites/${encodeURIComponent(key)}`
/** What is known about a company, whether it is a site we search or a broker we write to. */
export const companyAt = (key: string) => `/admin/playbook/${encodeURIComponent(key)}`
export const customerAt = (n: number) => `/admin/customers/${n}`

export function Button({ children, onPress, kind = 'plain', busy, disabled, type = 'button' }: { children: ReactNode; onPress?: () => void; /** `main`: filled. `plain`: outlined. `text`: a quiet one among text. */ kind?: 'main' | 'plain' | 'text'; busy?: boolean; disabled?: boolean; type?: 'button' | 'submit' }) {
  return (
    <button type={type} className={`btn ${kind}`} onClick={busy ? undefined : onPress} disabled={disabled} aria-disabled={busy || undefined} aria-busy={busy || undefined}>
      {children}
    </button>
  )
}

/** Copies instructions, for whoever, or whatever, looks after the server. */
export function Copy({ text, label }: { text: string; label: string }) {
  const [said, setSaid] = useState('')
  const copy = () => navigator.clipboard.writeText(text).then(() => setSaid('Copied. Paste it to Claude, or to whoever runs the server.'), () => setSaid(text))
  return (
    <>
      <Button kind="text" onPress={() => void copy()}>
        {label}
      </Button>{' '}
      <span role="status" className="quiet copied">
        {said}
      </span>
    </>
  )
}

/** The answer on ink, and below it on paper what supports it. `title` names the tab. */
export function Page({ title, said, actions, children }: { title: string; /** null: not known yet. */ said: Said | null; actions?: ReactNode; children?: ReactNode }) {
  useEffect(() => {
    // After the router, which puts the route's own title there.
    const t = setTimeout(() => {
      document.title = `${title} · Sepia admin`
    }, 0)
    return () => clearTimeout(t)
  }, [title])
  return (
    <>
      <header className="top">
        <div className="wrap">
          <h1 tabIndex={-1} className={said ? undefined : 'waiting'}>{said ? said.lead : title}</h1>
          {said?.more ? <p>{said.more}</p> : null}
          {actions ? <div className="row">{actions}</div> : null}
        </div>
      </header>
      <div className="wrap body">{children}</div>
    </>
  )
}

export function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  const id = useId()
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {note ? <p className="quiet note">{note}</p> : null}
      {children}
    </section>
  )
}

/** Something there is little reason to look at, closed until it is asked for. */
export const Fold = ({ title, open, children }: { title: string; open?: boolean; children: ReactNode }) => (
  <details open={open}>
    <summary>{title}</summary>
    <div>{children}</div>
  </details>
)

/** Text with its links in it. */
export const Say = ({ of }: { of: readonly Piece[] }) => (
  <>{of.map((p, i) => (typeof p === 'string' ? p : 'customer' in p ? <A key={i} to={customerAt(p.customer)}>{p.bare ? p.customer : `customer ${p.customer}`}</A> : 'company' in p ? <A key={i} to={companyAt(p.company)}>{p.name}</A> : <A key={i} to={siteAt(p.site)}>{p.name}</A>))}</>
)

/** What happened, by day in the reader's own time, the newest first. */
export function Timeline({ lines, first = Infinity }: { lines: readonly Line[]; /** Show so many, and the rest on a press. */ first?: number }) {
  const [all, setAll] = useState(false)
  // Two more are not worth a press.
  const shown = all || lines.length <= first + 2 ? lines : lines.slice(0, first)
  return (
    <>
      <ol className="days">
        {byDay(shown).map((d) => (
          <li key={d.day}>
            <h3>{day(d.day)}</h3>
            <ul>
              {d.lines.map((l, i) => (
                <li key={i}>
                  <time dateTime={new Date(l.at).toISOString()} title={ago(l.at)}>
                    {clock(l.at)}
                  </time>
                  <p>
                    <Say of={l.say} />
                    {l.note ? <span className="quiet"> {l.note}</span> : null}
                  </p>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
      {shown.length < lines.length ? <Button kind="text" onPress={() => setAll(true)}>Show {nf(lines.length - shown.length)} more</Button> : null}
    </>
  )
}

/** A field that searches while somebody types, a moment after the last key. */
export function Find({ label, value, onChange, placeholder, digits }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; /** A customer's number. */ digits?: boolean }) {
  const [text, setText] = useState(value)
  const said = useRef(value)
  useEffect(() => {
    // Changed from outside: a link, or the browser's way back.
    if (value !== said.current) {
      said.current = value
      setText(value)
    }
  }, [value])
  const change = useRef(onChange)
  change.current = onChange
  useEffect(() => {
    if (text === said.current) return
    const t = setTimeout(() => {
      said.current = text
      change.current(text)
    }, 250)
    return () => clearTimeout(t)
  }, [text])
  return <input className="find" type="search" aria-label={label} placeholder={placeholder ?? label} value={text} inputMode={digits ? 'numeric' : undefined} autoComplete="off" maxLength={digits ? 9 : 100} onChange={(e) => setText(digits ? e.target.value.replace(/\D/g, '').replace(/^0+/, '') : e.target.value)} />
}

/** One of a few ways to look at a list. */
export const Views = ({ label, now, views, onPick }: { label: string; now: string; views: readonly { id: string; label: string }[]; onPick: (id: string) => void }) => (
  <div className="views" role="group" aria-label={label}>
    {views.map((v) => (
      <button key={v.id} type="button" aria-pressed={v.id === now} onClick={() => onPick(v.id)}>
        {v.label}
      </button>
    ))}
  </div>
)

/** When the server says the panel is closed to this person, the door is asked again (Entry.web.tsx). */
const asking = <T,>(qc: QueryClient, ask: () => Promise<T>): Promise<T> =>
  ask().catch((e: unknown) => {
    if (e instanceof ApiError && (e.status === 401 || e.status === 404)) void qc.invalidateQueries({ queryKey: DOOR })
    throw e
  })

/** One question to the server. */
export function useAdmin<T>(key: readonly unknown[], ask: () => Promise<T>, opts: { every?: number | false; once?: boolean; /** Show the last answer while a filter's new one is on its way. */ keep?: boolean } = {}): UseQueryResult<T> {
  const qc = useQueryClient()
  return useQuery({
    queryKey: ['admin', ...key],
    queryFn: () => asking(qc, ask),
    refetchInterval: opts.every ?? false,
    ...(opts.keep ? { placeholderData: keepPreviousData } : {}),
    // Asked exactly once for each time it is opened: every answer is a line in the admin log.
    ...(opts.once ? { staleTime: Infinity, gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } : {}),
  })
}

/** Today's figures and the health check. Sites asks too, whether our browser is up. */
export const useOverview = () => useAdmin(['overview'], () => admin.overview(startOfDay(Date.now())), { every: 60_000 })

type Pages<T> = UseInfiniteQueryResult<InfiniteData<T, string | undefined>>
/** A page of lines at a time, the older ones when asked for. */
export function usePages<T extends { next: string | null }>(key: readonly unknown[], ask: (cursor?: string) => Promise<T>, enabled: boolean): Pages<T> {
  const qc = useQueryClient()
  return useInfiniteQuery({ queryKey: ['admin', ...key], queryFn: ({ pageParam }) => asking(qc, () => ask(pageParam)), initialPageParam: undefined as string | undefined, getNextPageParam: (last) => last.next ?? undefined, placeholderData: keepPreviousData, enabled })
}

/** What went wrong, and a way to try again. Empty while nothing did. */
export const Trouble = ({ q }: { q: Pick<UseQueryResult, 'error' | 'refetch' | 'isFetching'> }) =>
  q.error ? (
    <div className="row" role="alert">
      <p className="bad">{q.error.message || 'The server did not answer.'}</p>
      <Button busy={q.isFetching} onPress={() => void q.refetch()}>
        Try again
      </Button>
    </div>
  ) : null
