import { useState } from 'react'
import { View } from 'react-native'
import { useMutation } from '@tanstack/react-query'
import type { AdminCustomerDetail } from '@sepia/contracts'
import { Button, Field, Notice } from '../../components/ui'
import { nf } from '../../lib/format'
import { admin } from '../client'
import { LogTable } from '../LogTable'
import { A, Bar, CustomerLink, Facts, Head, Loaded, None, Part, State, Table, useAdmin, When } from '../parts'
import { REASON_HELP, reasonProblem } from '../reason'
import { AI_STOP, month, NOT_SET, plain, PLAN, SPEND, STORE, usd, utc, WORK } from '../words'

export function Customer({ number }: { number: string }) {
  const q = useAdmin(['customer', number], () => admin.customer(number), { once: true })
  return (
    <Loaded q={q}>
      {(c) => (
        <>
          <Head
            title={`Customer ${c.number}`}
            note={<><A to="/admin/customers">Customers</A> / opened just now, written to the admin log</>}
            right={
              <>
                <A to={`/admin/logs?customer=${c.number}`}>Logs of this customer</A>
                <State is={WORK[c.work]} />
              </>
            }
          />
          <div className="cols">
            <div>
              <Part title="Progress">
                <Progress c={c} />
              </Part>
              <Part title="What failed" note="The newest 25 of the last 90 days. Times are UTC.">
                <LogTable name="What failed" rows={c.failures} customer={false} empty="Nothing failed." />
              </Part>
            </div>
            <div>
              <Part title="Plan">
                <Facts
                  items={[
                    ['Plan', c.payer === null ? PLAN[c.plan] : <>On the plan of customer <CustomerLink n={c.payer} /></>],
                    c.people ? ['People', nf(c.people)] : null,
                    ['Joined', month(c.joined)],
                    ['Pays', <Pays key="p" c={c} />],
                    c.pays.endsAt ? [c.pays.renews ? 'Renews' : 'Ends', `${utc(c.pays.endsAt)} UTC`] : null,
                  ]}
                />
              </Part>
              <Part title="Sign-in address">
                <Address c={c} />
              </Part>
              <Part title="AI cost">
                <AiCost c={c} />
              </Part>
              <Part title="What is left" note="An estimate for a year, at list prices.">
                <Result c={c} />
              </Part>
            </div>
          </div>
        </>
      )}
    </Loaded>
  )
}

function Pays({ c }: { c: AdminCustomerDetail }) {
  const { yearUsd, store } = c.pays
  if (yearUsd === 0) return <>Nothing</>
  return <>{yearUsd === null ? 'A plan whose price we do not know' : `${usd(yearUsd)} a year`}{store ? `, ${STORE[store]}` : ''}</>
}

const Counts = ({ name, of, empty }: { name: string; of: Record<string, number>; empty: string }) => {
  const rows = Object.entries(of).sort((a, b) => b[1] - a[1])
  return (
    <div className="counts">
      <h3>{name}</h3>
      {rows.length ? <Facts items={rows.map(([k, n]) => [plain(k), nf(n)] as const)} /> : <p className="quiet">{empty}</p>}
    </div>
  )
}

function Progress({ c }: { c: AdminCustomerDetail }) {
  const { requests, listings, lastRunAt, nextRunAt, lastScan } = c.progress
  return (
    <>
      <Facts
        items={[
          ['Last run', <When key="l" at={lastRunAt} />],
          ['Next run', <When key="n" at={nextRunAt} never="None planned" />],
          ['Last scan', lastScan ? <><When at={lastScan.at} />, {plain(lastScan.status).toLowerCase()}, {nf(lastScan.sitesSearched)} of {nf(lastScan.sitesTotal)} sites searched</> : 'Never'],
        ]}
      />
      <div className="cols even">
        <Counts name="Requests" of={requests} empty="No requests." />
        <Counts name="Listings" of={listings} empty="No listings." />
      </div>
      <Table
        name="Open tasks"
        rows={c.openTasks}
        id={(t) => t.kind}
        empty="No open tasks."
        cols={[
          { head: 'Open tasks', cell: (t) => plain(t.kind) },
          { head: 'Number', num: true, cell: (t) => nf(t.n) },
          { head: 'Oldest', num: true, cell: (t) => <When at={t.oldestAt} /> },
        ]}
      />
    </>
  )
}

/** The one personal thing in the panel. Asked for with a reason, shown on this page only, and gone when it is left. */
function Address({ c }: { c: AdminCustomerDetail }) {
  const [reason, setReason] = useState('')
  const show = useMutation({ mutationFn: () => admin.email(String(c.number), reason.trim()), gcTime: 0 })
  if (c.kind === 'dependent') return <p className="quiet">None. Somebody else manages this person, and they have no sign-in.</p>
  if (show.data) {
    return (
      <div className="actions" aria-live="polite">
        <span>{show.data.email}</span>
        <Button label="Hide" variant="secondary" size="sm" onPress={() => (show.reset(), setReason(''))} />
      </div>
    )
  }
  return (
    <View style={{ gap: 12 }}>
      <Field label="Reason to see it" value={reason} onChangeText={setReason} maxLength={200} help={REASON_HELP} autoComplete="off" />
      {show.error ? <Notice tone="danger">{show.error.message}</Notice> : null}
      <Button label="Show the address" variant="secondary" size="sm" disabled={reasonProblem(reason)} loading={show.isPending} onPress={() => show.mutate()} style={{ alignSelf: 'flex-start' }} />
    </View>
  )
}

function Limit({ used, of, label }: { used: number; of: number | null; label: string }) {
  if (of === null) return <>{usd(used)}, no limit</>
  return (
    <>
      {usd(used)} of {usd(of)}
      <Bar used={used} of={of} label={label} />
    </>
  )
}

function AiCost({ c }: { c: AdminCustomerDetail }) {
  const { limits, ai } = c
  const { shared } = limits
  return (
    <>
      {limits.stop ? <Notice>AI work waits: {AI_STOP[limits.stop]}. Letters go on.</Notice> : null}
      <Facts
        items={[
          ['30 days', <Limit key="m" used={ai.days30Usd} of={limits.days30Usd} label="AI cost of 30 days against the limit" />],
          ['365 days', <Limit key="y" used={ai.days365Usd} of={limits.days365Usd} label="AI cost of 365 days against the limit" />],
          shared ? [`${shared.people} people, 30 days`, <Limit key="sm" used={shared.days30Usd} of={shared.days30LimitUsd} label="AI cost of everybody on the plan in 30 days" />] : null,
          shared ? [`${shared.people} people, 365 days`, <Limit key="sy" used={shared.days365Usd} of={shared.days365LimitUsd} label="AI cost of everybody on the plan in 365 days" />] : null,
        ]}
      />
      <Table
        name="AI cost by kind"
        rows={c.aiByKind}
        id={(k) => k.kind}
        empty="No AI work yet."
        cols={[
          { head: 'Kind', cell: (k) => SPEND[k.kind] },
          { head: '30 days', num: true, cell: (k) => usd(k.days30Usd) },
          { head: '365 days', num: true, cell: (k) => usd(k.days365Usd) },
          { head: 'Runs', num: true, cell: (k) => nf(k.runs365) },
        ]}
      />
    </>
  )
}

function Result({ c }: { c: AdminCustomerDetail }) {
  const r = c.result
  if (!r) return <p className="quiet">{c.pays.yearUsd === null ? 'Not known: this plan has no price here.' : c.payer !== null ? <>Counted with customer <CustomerLink n={c.payer} />, who pays for this one.</> : 'Counted with the customer whose plan pays for this one.'}</p>
  return (
    <Facts
      items={[
        ['Pays', usd(r.incomeUsd)],
        ['Cost of the sale', r.saleCostsUsd === null ? NOT_SET : usd(r.saleCostsUsd)],
        ['AI, 365 days', usd(r.aiUsd)],
        ['Left', <span key="l" className={r.leftUsd < 0 ? 'bad' : undefined}>{usd(r.leftUsd)}{r.saleCostsUsd === null ? ', without the cost of the sale' : ''}</span>],
      ]}
    />
  )
}
