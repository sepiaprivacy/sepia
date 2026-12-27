import { admin } from '../client'
import { A, CustomerLink, Exactly, Head, LoadedPages, More, None, siteAt, State, Table, useAdmin, usePages } from '../parts'
import { ACTION, ACTION_OUTCOME } from '../words'

export function AdminLog() {
  const q = usePages(['admin-log'], (cursor) => admin.adminLog(cursor))
  const sites = useAdmin(['sites'], () => admin.sites())
  const names = new Map(sites.data?.sites.map((s) => [s.key, s.name]))
  return (
    <>
      <Head title="Admin log" note="Every customer opened, every address asked for and every button pressed. It is kept for good, and nobody can change it. Times are UTC." />
      <LoadedPages q={q}>
        {(pages) => (
          <>
            <Table
              name="Admin log"
              rows={pages.flatMap((p) => p.rows)}
              id={(r) => r.id}
              empty="Nothing yet."
              cols={[
                { head: 'Time', cell: (r) => <Exactly at={r.at} /> },
                { head: 'What', cell: (r) => ACTION[r.action] },
                { head: 'About', cell: (r) => (r.customer !== null ? <>Customer <CustomerLink n={r.customer} /></> : r.site ? <A to={siteAt(r.site)}>{names.get(r.site) ?? r.site}</A> : <None />) },
                { head: 'How it ended', cell: (r) => <State is={ACTION_OUTCOME[r.outcome]} /> },
                { head: 'Reason', cell: (r) => r.reason ?? <None /> },
                { head: 'Who', cell: (r) => r.who },
              ]}
            />
            {q.hasNextPage ? <More busy={q.isFetchingNextPage} onPress={() => void q.fetchNextPage()} /> : null}
          </>
        )}
      </LoadedPages>
    </>
  )
}
