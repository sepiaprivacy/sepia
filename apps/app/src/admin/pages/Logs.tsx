import { router, useLocalSearchParams } from 'expo-router'
import { ADMIN_LOG_KINDS } from '@sepia/contracts'
import { Button } from '../../components/ui'
import { nf } from '../../lib/format'
import { admin } from '../client'
import { LogTable } from '../LogTable'
import { Choose, Find, Head, LoadedPages, More, Part, Table, useAdmin, usePages } from '../parts'
import { LOG_KIND } from '../words'

export function Logs() {
  const p = useLocalSearchParams<{ kind?: string; site?: string; customer?: string; day?: string }>()
  const f = { kind: p.kind, site: p.site, customer: p.customer, day: p.day }
  const set = (v: Partial<typeof f>) => router.setParams(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x || undefined])))
  const q = usePages(['logs', f], (cursor) => admin.logs({ ...f, cursor }))
  const sites = useAdmin(['sites'], () => admin.sites())
  const names = [...(sites.data?.sites ?? [])].sort((a, b) => a.name.localeCompare(b.name)).map((s) => ({ id: s.key, label: s.name }))
  if (f.site && !names.some((n) => n.id === f.site)) names.unshift({ id: f.site, label: f.site })
  const errors = q.data?.pages[0]?.errors ?? []
  return (
    <>
      <Head title="Logs" note={`What did not go to plan${f.day ? '' : ', the last 90 days'}. Times are UTC. Texts are not shown: they can hold a customer's details.`} />
      <div className="filters">
        <Choose label="Kind" value={f.kind ?? ''} all="All kinds" options={ADMIN_LOG_KINDS.map((id) => ({ id, label: LOG_KIND[id] }))} onChange={(v) => set({ kind: v })} />
        <Choose label="Site" value={f.site ?? ''} all="All sites" options={names} onChange={(v) => set({ site: v })} />
        <Find label="Customer number" value={f.customer ?? ''} onChange={(v) => set({ customer: v })} digits />
        <Find label="Day (UTC)" type="date" value={f.day ?? ''} onChange={(v) => set({ day: v })} />
        {f.kind || f.site || f.customer || f.day ? <Button label="Clear" variant="ghost" size="sm" onPress={() => set({ kind: '', site: '', customer: '', day: '' })} /> : null}
      </div>
      <LoadedPages q={q}>
        {(pages) => (
          <>
            <LogTable name="Logs" rows={pages.flatMap((x) => x.rows)} empty={f.kind || f.site || f.customer || f.day ? 'Nothing fits these filters.' : 'Nothing went wrong.'} />
            {q.hasNextPage ? <More busy={q.isFetchingNextPage} onPress={() => void q.fetchNextPage()} /> : null}
            <Part title="Errors of the API, last hour" note="Since its last start at most. The server's own log has the rest.">
              <Table name="Errors of the last hour" rows={errors} id={(e) => e.message} empty="None." cols={[{ head: 'Message', cell: (e) => e.message }, { head: 'Times', num: true, cell: (e) => nf(e.n) }]} />
            </Part>
          </>
        )}
      </LoadedPages>
    </>
  )
}
