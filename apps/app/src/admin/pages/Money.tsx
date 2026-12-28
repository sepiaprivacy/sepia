import type { AdminMoney } from '@sepia/contracts'
import { admin } from '../client'
import { A, Copy, Fold, Page, Section, Trouble, useAdmin } from '../parts'
import { caseCostSaid, freeSaid, missingCosts, moneySaid, monthSum, payersSaid } from '../say'
import { capital, listed, SPEND, usd } from '../words'

/** What comes in, what goes out, and what is left? */
export function Money() {
  const q = useAdmin(['money'], () => admin.money())
  const m = q.data
  if (!m) return <Page title="Money" said={null}><Trouble q={q} /></Page>
  const missing = missingCosts(m)
  const free = freeSaid(m)
  const pays = m.paying.customers > 0
  return (
    <Page title="Money" said={moneySaid(m)}>
      <Trouble q={q} />
      <div className="stack">
        {pays ? (
          <Section title="Per month" note="Yearly plans spread over 12 months, at list price, before tax and refunds. AI work is the last 30 days.">
            <dl className="sum">
              {monthSum(m).map((l) => (
                <div key={l.what}>
                  <dt>{l.what}</dt>
                  <dd className={l.what === 'Left' && l.usd < 0 ? 'bad' : undefined}>{usd(l.usd, true)}</dd>
                </div>
              ))}
            </dl>
          </Section>
        ) : null}
        {missing ? (
          <div className="text">
            Not counted yet: {listed(missing.what)}. <Copy text={missing.copy} label="Copy what to set" />
          </div>
        ) : null}
        {m.cases ? <p className="text">{caseCostSaid(m)}</p> : null}
        <Ai m={m} />
      </div>
      {pays ? (
        <Section title="Who pays">
          <ul className="plain">
            {payersSaid(m).map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </Section>
      ) : null}
      {free.length ? (
        <Section title="Who does not pay">
          <ul className="plain">
            {free.map((l) => (
              <li key={l.plan}>
                <A to={`/admin/customers?plan=${l.plan}`}>{l.who}</A> {l.how}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </Page>
  )
}

function Ai({ m }: { m: AdminMoney }) {
  const kinds = m.ai.byKind.filter((k) => k.days30Usd >= 0.005).sort((a, b) => b.days30Usd - a.days30Usd)
  if (!kinds.length) return null
  return (
    <Fold title="What the AI work was for">
      <dl className="sum small">
        {kinds.map((k) => (
          <div key={k.kind}>
            <dt>{capital(SPEND[k.kind])}</dt>
            <dd>{usd(k.days30Usd, true)}</dd>
          </div>
        ))}
      </dl>
    </Fold>
  )
}
