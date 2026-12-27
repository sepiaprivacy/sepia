import { router, useLocalSearchParams } from 'expo-router'
import { ADMIN_CUSTOMER_SORTS, ADMIN_PLAN_KINDS, ADMIN_WORK_STATES, type AdminCustomer } from '@sepia/contracts'
import { Button } from '../../components/ui'
import { nf } from '../../lib/format'
import { admin } from '../client'
import { Choose, CustomerLink, Find, Head, Loaded, None, State, Table, useAdmin, type Col } from '../parts'
import { month, PLAN, usd, WORK } from '../words'

const SORTS: Record<(typeof ADMIN_CUSTOMER_SORTS)[number], string> = { newest: 'Newest first', oldest: 'Oldest first', ai: 'Most AI cost', stuck: 'Most stuck requests' }
const of = (done: number, all: number) => (all ? `${nf(done)} of ${nf(all)}` : <None />)

const COLS: Col<AdminCustomer>[] = [
  { head: 'Customer', cell: (c) => <CustomerLink n={c.number} /> },
  { head: 'Plan', cell: (c) => <>{PLAN[c.plan]}{c.payer === null ? null : <div className="quiet small">of customer <CustomerLink n={c.payer} /></div>}</> },
  { head: 'People', num: true, cell: (c) => c.people || <None /> },
  { head: 'Joined', cell: (c) => <span className="num">{month(c.joined)}</span> },
  { head: 'Work', cell: (c) => <State is={WORK[c.work]} /> },
  { head: 'Requests done', num: true, cell: (c) => of(c.counts.requestsDone, c.counts.requests) },
  { head: 'Stuck', num: true, cell: (c) => c.counts.requestsStuck || <None /> },
  { head: 'Listings gone', num: true, cell: (c) => of(c.counts.listingsGone, c.counts.listings) },
  { head: 'Open tasks', num: true, cell: (c) => c.counts.openTasks || <None /> },
  { head: 'AI, 30 days', num: true, cell: (c) => usd(c.ai.days30Usd) },
  { head: 'AI, 365 days', num: true, cell: (c) => usd(c.ai.days365Usd) },
]

export function Customers() {
  const f = useLocalSearchParams<{ plan?: string; work?: string; sort?: string; number?: string; page?: string }>()
  const asked = { plan: f.plan, work: f.work, sort: f.sort, number: f.number, page: f.page }
  const set = (v: Partial<typeof asked>) => router.setParams(Object.fromEntries(Object.entries({ page: '', ...v }).map(([k, x]) => [k, x || undefined])))
  const q = useAdmin(['customers', asked], () => admin.customers(asked), { keep: true })
  return (
    <>
      <Head title="Customers" note="By number only. Opening one is written to the admin log." />
      <div className="filters">
        <Find label="Number" value={f.number ?? ''} onChange={(v) => set({ number: v })} digits />
        <Choose label="Plan" value={f.plan ?? ''} all="All plans" options={ADMIN_PLAN_KINDS.map((id) => ({ id, label: PLAN[id] }))} onChange={(v) => set({ plan: v })} />
        <Choose label="Work" value={f.work ?? ''} all="All" options={ADMIN_WORK_STATES.map((id) => ({ id, label: WORK[id].label }))} onChange={(v) => set({ work: v })} />
        <Choose label="Order" value={f.sort ?? 'newest'} options={ADMIN_CUSTOMER_SORTS.map((id) => ({ id, label: SORTS[id] }))} onChange={(v) => set({ sort: v === 'newest' ? '' : v })} />
        {f.plan || f.work || f.number ? <Button label="Clear" variant="ghost" size="sm" onPress={() => set({ plan: '', work: '', number: '' })} /> : null}
      </div>
      <Loaded q={q}>
        {(d) => (
          <div className="list">
            <p className="quiet small" role="status">
              {d.total === 1 ? '1 customer' : `${nf(d.total)} customers`}
              {d.pages > 1 ? `, page ${d.page} of ${d.pages}` : ''}
            </p>
            <Table name="Customers" rows={d.customers} id={(c) => c.number} cols={COLS} empty="No customer fits these filters." />
            {d.pages > 1 ? (
              <div className="actions">
                <Button label="Previous" variant="secondary" size="sm" disabled={d.page <= 1} onPress={() => set({ page: String(d.page - 1) })} />
                <Button label="Next" variant="secondary" size="sm" disabled={d.page >= d.pages} onPress={() => set({ page: String(d.page + 1) })} />
              </div>
            ) : null}
          </div>
        )}
      </Loaded>
    </>
  )
}
