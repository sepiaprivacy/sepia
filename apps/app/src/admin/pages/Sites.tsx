import { router, useLocalSearchParams } from 'expo-router'
import type { AdminPageHealth, AdminSite, AdminSites } from '@sepia/contracts'
import { admin } from '../client'
import { A, Find, Fold, Out, Page, Section, siteAt, Trouble, useAdmin, useOverview } from '../parts'
import { formsSaid, sitesSaid } from '../say'
import { answer, findUnknown, fineLine, groupSites, isKnown, neverTried, why } from '../sites'
import { count, times } from '../words'

/** Unknown sites shown before the rest is asked for. */
const FEW = 5
const HUMAN = 'Sites that ask for a human check wait until they drop it.'

/** Which sites can we search and remove from, and which not, since when, and why? */
export function Sites() {
  const { q = '' } = useLocalSearchParams<{ q?: string }>()
  const all = useAdmin(['sites'], () => admin.sites(), { every: 5 * 60_000 })
  const overview = useOverview()
  if (!all.data) return <Page title="Sites" said={null}><Trouble q={all} /></Page>
  const { sites, checksOn } = all.data
  const of = (kind: AdminSite['kind']) => sites.filter((s) => s.kind === kind)
  const [people, forms] = [of('people_search'), of('broker_form')]
  const [p, f] = [groupSites(people, q), groupSites(forms, q)]
  const fine = [...f.good, ...f.opens]
  const unknown = findUnknown(all.data.unknown, q)
  const none = !unknown.length && [p, f].every((g) => !g.bad.length && !g.good.length && !g.opens.length && !g.untried.length)
  // Where nobody needed a removal yet, the head of the page says so once.
  const removals = people.some((s) => isKnown(s.optOut))
  const human = p.bad.some((s) => s.state === 'human_check' || s.optOut?.state === 'human_check')
  return (
    <Page title="Sites" said={sitesSaid(all.data, Date.now(), !!overview.data?.alerts.list?.some((a) => a.id === 'browser_down'))}>
      <Trouble q={all} />
      <Find label="Find a site" value={q} onChange={(v) => router.setParams({ q: v || undefined })} />
      {none ? <p role="status">No site is called that.</p> : null}
      {p.bad.length ? (
        <Section title="With a problem" note={[human ? HUMAN : '', checksOn ? 'Sepia looks at every site again each day.' : ''].filter(Boolean).join(' ')}>
          <Troubled sites={p.bad} removals={removals} />
        </Section>
      ) : null}
      {p.good.length ? (
        <Section title="Working">
          <Fine sites={p.good} removals={removals} />
        </Section>
      ) : null}
      {p.opens.length ? (
        <Section title="Open for us, not searched yet">
          <Fine sites={p.opens} />
        </Section>
      ) : null}
      {p.untried.length ? <Untried sites={p.untried} open={!!q} /> : null}
      {f.bad.length || fine.length || f.untried.length ? (
        <Section title="Broker forms" note={formsSaid(forms)}>
          {f.bad.length ? <Troubled sites={f.bad} /> : null}
          {fine.length ? <Fine sites={fine} /> : null}
          {f.untried.length ? <Untried sites={f.untried} open={!!q} forms /> : null}
        </Section>
      ) : null}
      {unknown.length ? (
        <Section title="Not on our list yet" note="They turned up in web searches and look like people-search sites. Have a look whether to add them.">
          <Unknown sites={unknown.slice(0, FEW)} />
          {unknown.length > FEW ? (
            <Fold key={String(!!q)} title={`${unknown.length - FEW} more`} open={!!q}>
              <Unknown sites={unknown.slice(FEW)} />
            </Fold>
          ) : null}
        </Section>
      ) : null}
    </Page>
  )
}

const Name = ({ s }: { s: AdminSite }) => (
  <h3>
    <A to={siteAt(s.key)}>{s.name}</A>
  </h3>
)

/** Name, then an answer each for search and remove. A broker's form has one. */
function Troubled({ sites, removals }: { sites: readonly AdminSite[]; removals?: boolean }) {
  return (
    <ul className={`sites${removals ? '' : ' one'}`}>
      {removals ? (
        <li className="cap" aria-hidden>
          <span />
          <span>Search</span>
          <span>Remove</span>
        </li>
      ) : null}
      {sites.map((s) => (
        <li key={s.key}>
          <div>
            <Name s={s} />
            {why(s) ? <p className="quiet">{why(s)}</p> : null}
          </div>
          <Answer ask={s.kind === 'broker_form' ? 'Form' : 'Search'} h={s} none={s.note ? 'Has no search' : undefined} />
          {removals && s.optOut ? <Answer ask="Remove" h={s.optOut} /> : null}
        </li>
      ))}
    </ul>
  )
}

function Answer({ ask, h, none }: { ask: string; h: AdminPageHealth; none?: string | undefined }) {
  const a = answer(h)
  return (
    <div className="answer">
      <span className="ask">{ask} </span>
      <div>
        <span className={a.bad ? 'bad' : h.state === 'not_checked' ? 'quiet' : undefined}>{h.state === 'not_checked' && none ? none : a.word}</span>
        {a.time ? <span className="when"> {a.time}</span> : null}
      </div>
    </div>
  )
}

/** A line each: the heading above says how they do. */
const Fine = ({ sites, removals = false }: { sites: readonly AdminSite[]; removals?: boolean }) => (
  <ul className="fine">
    {sites.map((s) => (
      <li key={s.key}>
        <Name s={s} />
        <span className="quiet">{fineLine(s, removals)}</span>
      </li>
    ))}
  </ul>
)

const Unknown = ({ sites }: { sites: AdminSites['unknown'] }) => (
  <ul className="fine">
    {sites.map((s) => (
      <li key={s.domain}>
        <h3>
          <Out href={`https://${s.domain}`} />
        </h3>
        <span className="quiet">
          seen {times(s.seen)}
        </span>
      </li>
    ))}
  </ul>
)

const Untried = ({ sites, open, forms }: { sites: readonly AdminSite[]; open: boolean; forms?: boolean }) => {
  const never = sites.every((s) => neverTried(s))
  return (
    <Fold key={String(open)} title={`${count(sites.length, forms ? 'form' : 'site')} not tried ${never ? 'yet' : 'lately'}`} open={open}>
      <p className="names">
        {sites.map((s, i) => (
          <span key={s.key}>
            {i ? ', ' : ''}
            <A to={siteAt(s.key)}>{s.name}</A>
          </span>
        ))}
      </p>
    </Fold>
  )
}
