import { isValidElement, useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { router } from 'expo-router'
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type QueryClient, type UseInfiniteQueryResult, type UseQueryResult } from '@tanstack/react-query'
import { ApiError } from '../api/types'
import { Button, Chip, ErrorState, Loading } from '../components/ui'
import { relative } from '../lib/format'
import { useLayout } from '../theme/ThemeProvider'
import { DOOR } from './access'
import type { brokenSince } from './sites'
import { share, TREND, utc, type Said } from './words'

// The panel's own parts. It runs in a browser only, so a table is a table and a link is a link: the browser and a screen reader
// know what to do with them. Colours, type and buttons are the app's (style.ts).

/** A link inside the panel. A plain press stays in this tab; everything else is the browser's. */
export function A({ to, children, className, current, label }: { to: string; children: ReactNode; className?: string; current?: boolean; label?: string }) {
  const press = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    router.push(to as never)
  }
  return (
    <a href={to} onClick={press} className={className} aria-current={current ? 'page' : undefined} aria-label={label}>
      {children}
    </a>
  )
}

export const siteAt = (key: string) => `/admin/sites/${encodeURIComponent(key)}`
export const customerAt = (n: number) => `/admin/customers/${n}`
export const CustomerLink = ({ n }: { n: number | null }) => (n === null ? <None /> : <A to={customerAt(n)} label={`Customer ${n}`}>{n}</A>)

/** Nothing to show here. Read out as "none" and not as a dash. */
export const None = () => (
  <span className="quiet">
    <span aria-hidden>–</span>
    <span className="unseen">none</span>
  </span>
)

/** How long ago, with the time in UTC when it is pointed at. */
export function When({ at, never = 'Never' }: { at: number | null; never?: string }) {
  if (at === null) return <span className="quiet">{never}</span>
  return (
    <time dateTime={new Date(at).toISOString()} title={`${utc(at)} UTC`}>
      {relative(at)}
    </time>
  )
}
export const Exactly = ({ at }: { at: number }) => <time dateTime={new Date(at).toISOString()} className="num">{utc(at)}</time>

export const State = ({ is }: { is: Said }) => (
  <div className="state">
    <Chip label={is.label} tone={is.tone} />
  </div>
)
/** Since when a site is broken (sites.ts `brokenSince`). */
export const Since = ({ is }: { is: ReturnType<typeof brokenSince> }) =>
  is ? (
    <>
      <When at={is.at} never="On and off" />
      {is.optOut ? <div className="quiet small">Opt-out form</div> : null}
    </>
  ) : (
    <None />
  )
export const Trend = ({ is }: { is: keyof typeof TREND | null }) => (is ? <span className="num">{TREND[is]}</span> : <None />)

/** The head of a page: its name, what belongs beside it, and one quiet line. */
export function Head({ title, note, right, children }: { title: string; note?: ReactNode; right?: ReactNode; children?: ReactNode }) {
  useEffect(() => {
    // After the router, which puts the route's own title there.
    const t = setTimeout(() => {
      document.title = `${title} · Sepia admin`
    }, 0)
    return () => clearTimeout(t)
  }, [title])
  return (
    <header className="head">
      <div>
        <h1>{title}</h1>
        {note ? <p className="quiet">{note}</p> : null}
        {children}
      </div>
      {right ? <div className="actions">{right}</div> : null}
    </header>
  )
}

export function Part({ title, note, right, children }: { title: string; note?: ReactNode; right?: ReactNode; children: ReactNode }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="part">
      <div className="part-head">
        <h2 id={id}>{title}</h2>
        {right}
      </div>
      {note ? <p className="quiet small">{note}</p> : null}
      {children}
    </section>
  )
}

export interface Col<T> {
  head: string
  cell: (row: T) => ReactNode
  /** Set to the right, in figures of one width. */
  num?: boolean
}

/** A table where there is room for one, and below that a list with every value beside its name. The first column names the row. */
export function Table<T>({ name, cols, rows, id, empty }: { name: string; cols: readonly Col<T>[]; rows: readonly T[]; id: (row: T, i: number) => string | number; empty: string }) {
  const { wide } = useLayout()
  if (!rows.length) return <p className="quiet">{empty}</p>
  const [first, ...rest] = cols
  if (!wide) {
    return (
      <ul className="stack" aria-label={name}>
        {rows.map((r, i) => (
          <li key={id(r, i)}>
            <div className="stack-name">{first!.cell(r)}</div>
            <dl>
              {rest.map((c) => {
                const v = c.cell(r)
                // Without columns to keep in line, a value that is not there needs no place.
                return isValidElement(v) && v.type === None ? null : (
                  <div key={c.head}>
                    <dt>{c.head}</dt>
                    <dd>{v}</dd>
                  </div>
                )
              })}
            </dl>
          </li>
        ))}
      </ul>
    )
  }
  return (
    <div className="table">
      <table>
        <caption className="unseen">{name}</caption>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.head} scope="col" className={c.num ? 'num' : undefined}>
                {c.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={id(r, i)}>
              <th scope="row">{first!.cell(r)}</th>
              {rest.map((c) => (
                <td key={c.head} className={c.num ? 'num' : undefined}>
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Facts({ items }: { items: readonly (readonly [string, ReactNode] | null)[] }) {
  return (
    <dl className="facts">
      {items.map((x) =>
        x ? (
          <div key={x[0]}>
            <dt>{x[0]}</dt>
            <dd>{x[1]}</dd>
          </div>
        ) : null,
      )}
    </dl>
  )
}

/** How much of a limit is used. The words beside it say the same. */
export function Bar({ used, of, label }: { used: number; of: number; label: string }) {
  const pct = share(used, of)
  return (
    <div className="bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-valuetext={`${pct}%`}>
      <div style={{ width: `${pct}%` }} data-full={pct >= 80 || undefined} />
    </div>
  )
}

export function Choose<T extends string>({ label, value, options, all, onChange }: { label: string; value: string; options: readonly { id: T; label: string }[]; /** The words for "no filter". */ all?: string; onChange: (v: string) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {all ? <option value="">{all}</option> : null}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

/** A field that filters while somebody types, a moment after the last key. */
export function Find({ label, value, onChange, type = 'search', placeholder, digits }: { label: string; value: string; onChange: (v: string) => void; type?: 'search' | 'date'; placeholder?: string; /** A customer's number. */ digits?: boolean }) {
  const [text, setText] = useState(value)
  const said = useRef(value)
  useEffect(() => {
    // Changed from outside: a filter was cleared, or the browser's way back.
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
  return (
    <label className="field">
      <span>{label}</span>
      <input type={type} value={text} placeholder={placeholder} inputMode={digits ? 'numeric' : undefined} autoComplete="off" maxLength={digits ? 9 : 100} onChange={(e) => setText(digits ? e.target.value.replace(/\D/g, '').replace(/^0+/, '') : e.target.value)} />
    </label>
  )
}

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

type Pages<T> = UseInfiniteQueryResult<InfiniteData<T, string | undefined>>
/** A log: a page of lines at a time, the older ones when asked for. */
export function usePages<T extends { next: string | null }>(key: readonly unknown[], ask: (cursor?: string) => Promise<T>): Pages<T> {
  const qc = useQueryClient()
  return useInfiniteQuery({ queryKey: ['admin', ...key], queryFn: ({ pageParam }) => asking(qc, () => ask(pageParam)), initialPageParam: undefined as string | undefined, getNextPageParam: (last) => last.next ?? undefined, placeholderData: keepPreviousData })
}
export const LoadedPages = <T,>({ q, children }: { q: Pages<T>; children: (pages: T[]) => ReactNode }) => <Loaded q={q}>{(d) => children(d.pages)}</Loaded>

/** What stands in for a page until its answer is there. */
export function Loaded<T>({ q, children }: { q: Pick<UseQueryResult<T>, 'data' | 'error' | 'refetch'>; children: (data: T) => ReactNode }) {
  if (q.data !== undefined) {
    return (
      <>
        {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
        {children(q.data)}
      </>
    )
  }
  return q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <Loading />
}

export const More = ({ label = 'Show older', busy, onPress }: { label?: string; busy: boolean; onPress: () => void }) => <Button label={label} variant="secondary" size="sm" loading={busy} onPress={onPress} style={{ alignSelf: 'flex-start' }} />
