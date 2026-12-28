import type { AdminPlaybookCompany, PlaybookFact, PlaybookValue } from '@sepia/contracts'
import { useSession } from '../../auth/session'
import { config } from '../../lib/config'
import { admin } from '../client'
import { approve, dead, Decide, decline, type Choice } from '../Decide'
import { A, companyAt, Fold, Out, Page, Section, siteAt, Timeline, Trouble, useAdmin } from '../parts'
import { companySaid, endedBy, factSays, formSaid, fromWhere, historyLines, reachSaid, seenOnce, waitingHere, watchSaid } from '../playbook-say'
import { Tell } from '../Tell'
import { count } from '../words'
import { MOCK_ADMIN } from './Activity'
import { Approach, Waiting } from './Playbook'

/** How do we reach this one, what is to watch for, and does what we do there work? */
export function Company({ id }: { id: string }) {
  const session = useSession()
  const q = useAdmin(['company', id], () => admin.company(id), { every: 5 * 60_000 })
  const c = q.data
  if (!c) return <Page title="Company" said={null}><Trouble q={q} /></Page>
  const [reach, watch, ended, waiting, once] = [reachSaid(c), watchSaid(c), endedBy(c), waitingHere(c), seenOnce(c)]
  const active = c.approaches.filter((a) => a.status === 'trial' || a.status === 'in_use')
  const counted = c.entry.facts.filter((f) => f.standing === 'trusted' || f.standing === 'doubtful')
  const forms = c.recipes.filter((r) => r.status === 'live')
  const nameOf = (key: string) => (key === c.related?.key ? c.related.name : key.slice(key.indexOf(':') + 1).replace(/-/g, ' '))
  const lines = historyLines(c, config.mock ? MOCK_ADMIN : session.email, nameOf)
  return (
    <Page title={c.name} said={companySaid(c)}>
      <Trouble q={q} />
      {waiting.length ? (
        <Section title="Waits for your word">
          <ul className="needs">{waiting.map((f) => <Waiting key={f.id} f={f} name={c.name} alone />)}</ul>
        </Section>
      ) : null}
      <Section title="How to reach it">
        {reach.length ? null : <p className="text">Nobody knows yet.</p>}
        {reach.map((w) => (
          <p key={w.text} className="text">
            {w.text} {w.link ? <Out href={w.link.url}>{w.link.label}</Out> : null}
          </p>
        ))}
      </Section>
      {watch.length ? (
        <Section title="What to watch for">
          {watch.map((w) => (
            <p key={w} className="text">
              {w}
            </p>
          ))}
        </Section>
      ) : null}
      {ended.length ? (
        <Section title="How requests ended">
          {ended.map((w) => (
            <p key={w} className="text">
              {w}
            </p>
          ))}
        </Section>
      ) : null}
      {active.length ? (
        <Section title="A better way">
          <ul className="needs">{active.map((a) => <Approach key={a.id} a={a} name={c.name} alone />)}</ul>
        </Section>
      ) : null}
      <Section title="Correct or add something">
        <Tell company={c} />
      </Section>
      {counted.length || once.length || forms.length ? (
        <Section title="Where this comes from">
          {counted.length ? (
            <Fold title={count(counted.length, 'fact')}>
              <Facts of={counted} c={c} nameOf={nameOf} />
            </Fold>
          ) : null}
          {once.length ? (
            <Fold title={`${count(once.length, 'thing')} seen in one case only`}>
              <p className="quiet text">The agents do not see these. Each counts by itself once another customer’s case shows it too.</p>
              <Facts of={once} c={c} nameOf={nameOf} />
            </Fold>
          ) : null}
          {forms.length ? (
            <Fold title="The steps of its form">
              <ul className="plain facts">
                {forms.map((r) => (
                  <li key={r.id}>
                    <p>{formSaid(r)}</p>
                    <Decide company={c.key} choices={[decline(c.key, r.id, 'Do not use these steps', 'The next form there is filled in by AI again.')]} />
                  </li>
                ))}
              </ul>
            </Fold>
          ) : null}
        </Section>
      ) : null}
      {lines.length ? (
        <Section title="History">
          <Timeline lines={lines} first={6} />
        </Section>
      ) : null}
      {c.site || c.related ? (
        <p className="quiet">
          {c.site ? <A to={siteAt(c.key)}>How {c.name} does as a site</A> : null}
          {c.site && c.related ? ', ' : null}
          {c.related ? <A to={companyAt(c.related.key)}>{c.related.key.startsWith('ps:') ? `The site we search, ${c.related.name}` : `The broker we write to, ${c.related.name}`}</A> : null}
        </p>
      ) : null}
    </Page>
  )
}

function choicesFor(f: PlaybookFact, c: AdminPlaybookCompany): Choice[] {
  const again = f.standing === 'doubtful' ? [approve(c.key, f.id, 'It is true')] : []
  if (f.standing === 'proposed') return [approve(c.key, f.id, 'It is true'), decline(c.key, f.id, 'Not true')]
  if (f.kind === 'contact_email') {
    const { email } = f.value as PlaybookValue<'contact_email'>
    return [...again, dead(c.key, email, 'Do not write there any more', `No new letter goes to ${email}.`)]
  }
  if (f.kind === 'form_address') {
    const { url } = f.value as PlaybookValue<'form_address'>
    return [...again, dead(c.key, url, 'It is gone', c.key.startsWith('ps:') ? 'Write down the new address too: until then the old one is still tried.' : 'Sepia looks for the form from its website again.')]
  }
  return [...again, decline(c.key, f.id, f.kind === 'dead_address' ? 'It works again' : 'Not true', 'It stays out, whoever says it again.')]
}

const Facts = ({ of, c, nameOf }: { of: readonly PlaybookFact[]; c: AdminPlaybookCompany; nameOf: (key: string) => string }) => {
  const gone = new Set(c.entry.facts.filter((f) => f.kind === 'dead_address' && f.standing === 'trusted').map((f) => (f.value as PlaybookValue<'dead_address'>).address))
  return (
    <ul className="plain facts">
      {of.map((f) => {
        const address = Object.values(f.value).find((v) => typeof v === 'string' && gone.has(v)) !== undefined && f.kind !== 'dead_address'
        return (
          <li key={f.id}>
            <p>{f.standing === 'doubtful' ? 'In doubt: ' : ''}{factSays(f, nameOf)}</p>
            <p className="quiet">
              {fromWhere(f)} {f.page ? <Out href={f.page}>The page</Out> : null}
            </p>
            {address ? null : <Decide company={c.key} choices={choicesFor(f, c)} />}
          </li>
        )
      })}
    </ul>
  )
}
