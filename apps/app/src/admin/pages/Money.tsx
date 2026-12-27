import type { AdminMoney } from '@sepia/contracts'
import { nf } from '../../lib/format'
import { admin } from '../client'
import { Facts, Head, Loaded, Part, Table, useAdmin } from '../parts'
import { NOT_SET, SPEND, STORE, usd } from '../words'

export function Money() {
  const q = useAdmin(['money'], () => admin.money())
  return (
    <>
      <Head title="Money" note="An estimate, not the books: list prices, before tax and refunds, less the costs named here." />
      <Loaded q={q}>{(m) => <Sums m={m} />}</Loaded>
    </>
  )
}

function Sums({ m }: { m: AdminMoney }) {
  const { result: r, costs, unpaid, paying } = m
  const missing = [r.saleCostsUsd === null ? 'the cost of sales' : null, r.fixedUsd === null ? 'fixed costs' : null].filter(Boolean).join(' and ')
  return (
    <div className="cols even">
      <div>
        <Part title="A month" note="Estimate">
          <Facts
            items={[
              ['Income', `${usd(r.incomeUsd)}, a twelfth of ${usd(paying.yearUsd)} a year`],
              ['Cost of sales', r.saleCostsUsd === null ? NOT_SET : usd(r.saleCostsUsd)],
              ['Fixed costs', r.fixedUsd === null ? NOT_SET : usd(r.fixedUsd)],
              ['AI, 30 days', usd(r.aiUsd)],
              ['Left', <span key="l" className={r.leftUsd < 0 ? 'bad' : undefined}>{usd(r.leftUsd)}{missing ? `, without ${missing}` : ''}</span>],
            ]}
          />
        </Part>
        <Part title="Paying customers" note={`${nf(paying.customers)} in all${paying.priceUnknown ? `, ${nf(paying.priceUnknown)} of them with a price we do not know and not in the sums` : ''}`}>
          <Table
            name="Paying customers by plan"
            rows={paying.byPlan}
            id={(p) => `${p.people}:${p.store}`}
            empty="Nobody pays yet."
            cols={[
              { head: 'Plan', cell: (p) => (p.people === 1 ? '1 person' : `${p.people} people`) },
              { head: 'Store', cell: (p) => STORE[p.store] },
              { head: 'Customers', num: true, cell: (p) => nf(p.customers) },
              { head: 'A year', num: true, cell: (p) => usd(p.yearUsd) },
            ]}
          />
        </Part>
        <Part title="Customers who pay nothing">
          <Facts
            items={[
              ['Access code', nf(unpaid.code)],
              ['Given', nf(unpaid.given)],
              unpaid.test ? ['Test purchase', nf(unpaid.test)] : null,
              ['On another plan', nf(unpaid.covered)],
              unpaid.open ? ['Open to all', nf(unpaid.open)] : null,
              ['Free audit', nf(m.free)],
            ]}
          />
        </Part>
      </div>
      <div>
        <Part title="AI spend" note={`${usd(m.ai.todayUsd)} today, ${usd(m.ai.days30Usd)} in 30 days, ${usd(m.ai.days365Usd)} in 365 days`}>
          <Table
            name="AI spend by kind"
            rows={m.ai.byKind}
            id={(k) => k.kind}
            empty="No AI work yet."
            cols={[
              { head: 'Kind', cell: (k) => SPEND[k.kind] },
              { head: '30 days', num: true, cell: (k) => usd(k.days30Usd) },
              { head: '365 days', num: true, cell: (k) => usd(k.days365Usd) },
            ]}
          />
        </Part>
        <Part title="Costs you set" note="In the server's environment. One that is not set is in no sum.">
          <Facts
            items={[
              ['Fixed, a month', costs.fixedMonthUsd === null ? `${NOT_SET} (ADMIN_COST_FIXED_MONTH_USD)` : usd(costs.fixedMonthUsd)],
              ['Each sale', costs.perSaleUsd === null ? `${NOT_SET} (ADMIN_COST_PER_SALE_USD)` : usd(costs.perSaleUsd)],
              ['Percent of a sale', costs.perSalePercent === null ? `${NOT_SET} (ADMIN_COST_PER_SALE_PERCENT)` : `${costs.perSalePercent}%`],
            ]}
          />
        </Part>
      </div>
    </div>
  )
}
