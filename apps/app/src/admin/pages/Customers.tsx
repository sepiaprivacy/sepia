import { router, useLocalSearchParams } from 'expo-router'
import { ADMIN_PLAN_KINDS, type AdminCustomer, type AdminPlanKind } from '@sepia/contracts'
import { useLayout } from '../../theme/ThemeProvider'
import { admin } from '../client'
import { A, Button, customerAt, Find, Page, Section, Trouble, useAdmin, Views } from '../parts'
import { agentSaid, customerInShort, customersSaid, planSaid, progressSaid, troubleSaid } from '../say'
import { nf, usd } from '../words'

type Asked = { number?: string; show?: string; sort?: string; plan?: string; work?: string; page?: string }

/** Below this many a line each says more than columns do. */
const FEW = 5
const BY_PLAN: Record<AdminPlanKind, string> = { bought: 'on a paid plan', code: 'on an access code', given: 'on a plan we gave them', test: 'on a test purchase', covered: 'on somebody else’s plan', open: 'without a plan while it is open to all', free: 'with the free audit only' }
/** The words of a filter that came with a link. null: none is on. */
function filterSaid(f: Asked): string | null {
  if (f.number) return `with the number ${f.number}`
  if (f.plan) return (ADMIN_PLAN_KINDS as readonly string[]).includes(f.plan) ? BY_PLAN[f.plan as AdminPlanKind] : 'on such a plan'
  if (f.show === 'trouble') return 'in need of a look'
  if (f.show === 'stuck') return 'with a stuck request'
  if (f.show === 'gave_up') return 'with a removal that Sepia gave up on'
  if (f.work === 'ai_waits') return 'at their AI limit'
  return f.work ? 'at that point' : null
}

/** What does each one pay, cost and leave, and are they being served? */
export function Customers() {
  const p = useLocalSearchParams<Asked>()
  const f: Asked = { number: p.number, show: p.show, sort: p.sort, plan: p.plan, work: p.work, page: p.page }
  const { wide } = useLayout()
  /** What is not named is taken away. */
  const go = (v: Asked) => router.setParams({ number: undefined, show: undefined, sort: undefined, plan: undefined, work: undefined, page: undefined, ...v })
  const q = useAdmin(['customers', f], () => admin.customers(f), { keep: true })
  const d = q.data
  if (!d) return <Page title="Customers" said={null}><Trouble q={q} /></Page>
  const filtered = filterSaid(f)
  const view = f.show ?? f.sort ?? (filtered ? '' : 'all')
  // Among everybody, those that need a look come first (apps/api/src/admin-customers.ts).
  const look = view === 'all' ? d.customers.filter((c) => c.trouble.length) : []
  const rest = d.customers.filter((c) => !look.includes(c))
  return (
    <Page title="Customers" said={customersSaid(d, filtered)}>
      <Trouble q={q} />
      {d.all.customers > FEW ? (
        <div>
          <div className="row">
          <Find label="Customer number" value={f.number ?? ''} onChange={(v) => go({ number: v || undefined })} digits />
          <Views
            label="Which customers"
            now={view}
            views={[{ id: 'all', label: 'Everybody' }, ...(d.all.paying && d.all.paying < d.all.customers ? [{ id: 'paying', label: 'Paying' }] : []), { id: 'ai', label: 'Costliest' }]}
            onPick={(id) => go(id === 'all' ? {} : id === 'ai' ? { sort: 'ai' } : { show: id })}
            />
          </div>
          {d.all.paying ? <p className="quiet under">{d.feesSet ? 'Costs are AI work and the store and card fees.' : 'Costs are AI work only. Store and card fees are not set yet.'}</p> : null}
        </div>
      ) : null}
      {d.agent && view === 'all' && d.page === 1 ? (
        <Section title="How the agent gets on">
          <ul className="plain">
            {agentSaid(d.agent).map((l) => (
              <li key={l.text} className={l.bad ? 'bad' : undefined}>
                {l.text}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {look.length ? (
        <Section title="Need a look">
          <Rows rows={look} wide={wide} />
        </Section>
      ) : null}
      {rest.length && look.length ? (
        <Section title="Everybody else">
          <Rows rows={rest} wide={wide} />
        </Section>
      ) : rest.length ? (
        <Rows rows={rest} wide={wide} />
      ) : null}
      {d.customers.length ? <div><Pager page={d.page} pages={d.pages} total={d.total} go={(page) => go({ ...f, page: String(page) })} /></div> : null}
    </Page>
  )
}

const Name = ({ c }: { c: AdminCustomer }) => <A to={customerAt(c.number)}>Customer {c.number}</A>
const Wrong = ({ c }: { c: AdminCustomer }) => (c.trouble.length ? <div className="bad">{troubleSaid(c).join(', ').replace(/^./, (x) => x.toUpperCase())}</div> : null)

const List = ({ rows }: { rows: readonly AdminCustomer[] }) => (
  <ul className="people">
    {rows.map((c) => (
      <li key={c.number}>
        <h3>
          <Name c={c} />
        </h3>
        <p>{customerInShort(c)}</p>
        <Wrong c={c} />
      </li>
    ))}
  </ul>
)

const Rows = ({ rows, wide }: { rows: readonly AdminCustomer[]; wide: boolean }) => (wide && rows.length >= FEW ? <Table rows={rows} /> : <List rows={rows} />)

function Table({ rows }: { rows: readonly AdminCustomer[] }) {
  return (
    <table>
      <caption className="unseen">Customers</caption>
      <thead>
        <tr>
          <th scope="col">Customer</th>
          <th scope="col">Plan</th>
          <th scope="col">Removed</th>
          <th scope="col" className="num">Pays a year</th>
          <th scope="col" className="num">Cost so far</th>
          <th scope="col" className="num">Left so far</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((c) => (
          <tr key={c.number}>
            <th scope="row">
              <A to={customerAt(c.number)}>{c.number}</A>
            </th>
            <td>
              {planSaid(c)}
              <Wrong c={c} />
            </td>
            <td>{progressSaid(c).replace(' removed', '')}</td>
            <td className="num">{c.money?.paysUsd ? usd(c.money.paysUsd) : c.money?.paysUsd === null ? 'not known' : ''}</td>
            <td className="num">{c.money?.costUsd ? usd(c.money.costUsd) : ''}</td>
            <td className={`num${(c.money?.leftUsd ?? 0) < 0 && c.money?.paysUsd ? ' bad' : ''}`}>{c.money?.paysUsd && c.money.leftUsd !== null ? usd(c.money.leftUsd) : ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Pager({ page, pages, total, go }: { page: number; pages: number; total: number; go: (page: number) => void }) {
  if (pages < 2) return null
  return (
    <div className="row pager">
      {page > 1 ? <Button onPress={() => go(page - 1)}>Back</Button> : null}
      {page < pages ? <Button onPress={() => go(page + 1)}>Next</Button> : null}
      <span className="quiet" role="status">
        Page {nf(page)} of {nf(pages)}, {nf(total)} in all
      </span>
    </div>
  )
}
