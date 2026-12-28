import type { AdminCases } from '@sepia/contracts'
import { nf } from '../../lib/format'
import { admin } from '../client'
import { Facts, Head, Loaded, Part, Table, useAdmin, When } from '../parts'
import { CASE_JOB, CASE_MODE, HAND_OVER, plain, share, usd } from '../words'

/** The investigator over all customers: does it get things done, what stops it, and what does it cost. */
export function Cases() {
  const q = useAdmin(['cases'], () => admin.cases(), { every: 5 * 60_000 })
  return (
    <>
      <Head title="Investigator" note={q.data ? `${CASE_MODE[q.data.mode]}${q.data.mode !== 'on' && q.data.allowed ? ` It is on for ${nf(q.data.allowed)} listed ${q.data.allowed === 1 ? 'address' : 'addresses'}.` : ''} The last ${q.data.days} days.` : undefined} />
      <Loaded q={q}>{(c) => <Page c={c} />}</Loaded>
    </>
  )
}

function Page({ c }: { c: AdminCases }) {
  const waiting = c.handOvers.reduce((n, h) => n + h.waiting, 0)
  return (
    <div className="cols">
      <div>
        <Part title="Work">
          <Table
            name="Work by kind"
            rows={c.jobs}
            id={(j) => j.kind}
            empty="Nothing was handed out."
            cols={[
              { head: 'Step', cell: (j) => CASE_JOB[j.kind] ?? plain(j.kind) },
              { head: 'Done', num: true, cell: (j) => `${nf(j.worked)} of ${nf(j.n)} (${share(j.worked, j.n)}%)` },
              { head: 'Waiting', num: true, cell: (j) => nf(j.waiting) },
              { head: 'How it ended', cell: (j) => <span className="small">{j.outcomes.slice(0, 5).map((o) => `${plain(o.outcome)} ${nf(o.n)}`).join(' · ') || 'Not yet'}</span> },
              { head: 'Cost', num: true, cell: (j) => usd(j.usd) },
            ]}
          />
        </Part>
        <Part title="Refused by code" note="What the lead asked for and a rule did not allow.">
          <Table name="Refused by code" rows={c.refused} id={(r) => r.why} empty="Nothing was refused." cols={[{ head: 'Rule', cell: (r) => plain(r.why) }, { head: 'Times', num: true, cell: (r) => nf(r.n) }]} />
        </Part>
      </div>
      <div>
        <Part title="Waiting for customers">
          {waiting ? <Facts items={c.handOvers.map((h) => [HAND_OVER[h.kind], h.waiting ? <span key={h.kind}>{nf(h.waiting)}, oldest <When at={h.oldestAt} /></span> : 'None'])} /> : <p className="quiet">No card waits.</p>}
        </Part>
        <Part title="Sent, not shown to have arrived" note="Nothing more is sent for these listings until a look settles it.">
          <p>{c.unsettled.n ? <>{nf(c.unsettled.n)}, oldest <When at={c.unsettled.oldestAt} /></> : 'None'}</p>
        </Part>
        <Part title="Cost" note="AI work for the customers it worked for: searching, choosing, checking and opt-outs.">
          <Facts items={[['Per customer', c.cost.perCaseUsd === null ? 'No customer yet' : usd(c.cost.perCaseUsd)], ['Customers', nf(c.cost.cases)], ['In all', usd(c.cost.usd)], ['Of that, the lead', usd(c.cost.leadUsd)], ['Web search', c.webSearch ? 'On' : 'Off']]} />
        </Part>
      </div>
    </div>
  )
}
