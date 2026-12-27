import type { AdminOverview, AdminSite } from '@sepia/contracts'
import { Button, ErrorState } from '../../components/ui'
import { nf } from '../../lib/format'
import { admin } from '../client'
import { LettersSwitch } from '../Letters'
import { A, Bar, Facts, Head, Loaded, Part, Since, siteAt, State, Table, Trend, useAdmin, When } from '../parts'
import { brokenSince, inTrouble } from '../sites'
import { clock, LETTERS, share, SITE_STATE, SITE_STATES, tries, usd, utc } from '../words'

const MINUTE = 60_000
/** A nightly backup that is older than this was missed. */
const BACKUP_LATE_MS = 26 * 60 * MINUTE
const FIRST = 10

export function Overview() {
  const q = useAdmin(['overview'], () => admin.overview(), { every: MINUTE })
  const sites = useAdmin(['sites'], () => admin.sites(), { every: 5 * MINUTE })
  return (
    <>
      <Head title="Overview" note={q.data ? `As of ${clock(q.data.now)} UTC. Days here are UTC days.` : undefined} right={<Button label="Refresh" variant="secondary" size="sm" loading={q.isFetching || sites.isFetching} onPress={() => (void q.refetch(), void sites.refetch())} />} />
      <div className="cols">
        <div>
          <Part title="Sites that do not work" right={<A to="/admin/sites">All sites</A>}>
            <Loaded q={sites}>{(s) => <Trouble sites={s.sites} counts={s.counts} checksOn={s.checksOn} />}</Loaded>
          </Part>
        </div>
        <div>
          <Loaded q={q}>{(o) => <Now o={o} />}</Loaded>
        </div>
      </div>
    </>
  )
}

function Trouble({ sites, counts, checksOn }: { sites: AdminSite[]; counts: Record<AdminSite['state'], number>; checksOn: boolean }) {
  const bad = sites.filter(inTrouble)
  return (
    <>
      <p>
        {SITE_STATES.map((s, i) => (
          <span key={s}>
            {i ? ' · ' : ''}
            <A to={`/admin/sites?state=${s}`}>
              {SITE_STATE[s].label} {counts[s]}
            </A>
          </span>
        ))}
      </p>
      <Table
        name="Sites that do not work"
        rows={bad.slice(0, FIRST)}
        id={(s) => s.key}
        empty={counts.working ? 'Every site that was tried lately works.' : 'No site was tried lately.'}
        cols={[
          { head: 'Site', cell: (s) => <A to={siteAt(s.key)}>{s.name}</A> },
          { head: 'State', cell: (s) => <State is={SITE_STATE[s.state]} /> },
          { head: 'Since', cell: (s) => <Since is={brokenSince(s)} /> },
          { head: 'Opt-out form', cell: (s) => (s.optOut ? <State is={SITE_STATE[s.optOut.state]} /> : <span className="quiet">Same form</span>) },
          { head: 'Last worked', cell: (s) => <When at={s.lastSuccessAt} /> },
          { head: 'Worked, 7 days', num: true, cell: (s) => tries(s.days7) },
          { head: 'Trend', cell: (s) => <Trend is={s.trend} /> },
        ]}
      />
      {bad.length > FIRST ? <A to="/admin/sites">{bad.length - FIRST} more</A> : null}
      {checksOn ? null : <p className="quiet small">Daily site checks are off (SITE_CHECKS). This is from customers' work only.</p>}
    </>
  )
}

function Now({ o }: { o: AdminOverview }) {
  const { letters, email, backup, ai, today } = o
  const late = !backup.lastGoodAt || o.now - backup.lastGoodAt > BACKUP_LATE_MS
  return (
    <>
      <Part title="Letters" right={<State is={LETTERS[letters.state]} />}>
        {letters.hold ? (
          <p>
            On hold{letters.hold.since ? ` since ${utc(letters.hold.since)} UTC` : ''}
            {letters.hold.reason ? `: ${letters.hold.reason}` : '.'}
          </p>
        ) : letters.state === 'waiting' ? (
          <p>What is left of this month's email is kept for sign-in links. Letters go on next month, or with a bigger plan.</p>
        ) : letters.state === 'refused' ? (
          <p className="bad">The mail provider does not take our email. Sign-in links do not go out either.</p>
        ) : null}
        <p>
          {letters.lastSentAt === null ? 'None sent yet.' : <>{nf(letters.today)} sent today, last <When at={letters.lastSentAt} />.</>}{letters.failedToday ? <span className="bad"> {nf(letters.failedToday)} not sent.</span> : null}
        </p>
        {letters.hold?.environment ? <p className="quiet small">Set with OUTBOUND_PAUSED on the server. It can only be ended there.</p> : <div className="actions"><LettersSwitch held={letters.state === 'held'} /></div>}
      </Part>
      <Part title="Alerts" note={`Health check at ${clock(o.alerts.checkedAt)} UTC`}>
        {o.alerts.list === null ? (
          <ErrorState error={new Error('The health check could not be run. The API log says why.')} />
        ) : o.alerts.list.length ? (
          <ul className="alerts">
            {o.alerts.list.map((a) => (
              <li key={a.id}>
                <strong>{a.title}</strong>
                <p className="quiet small">{a.detail}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="quiet">Nothing is wrong.</p>
        )}
      </Part>
      <Part title="Today">
        <dl className="figures">
          {([['Sign-ups', today.signUps], ['Free audits', today.audits], ['Letters', letters.today], ['Requests done', today.requestsDone], ['Listings gone', today.listingsGone]] as const).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{nf(v)}</dd>
            </div>
          ))}
        </dl>
      </Part>
      <Part title="Limits and backup">
        <Facts
          items={[
            [
              'Email this month',
              email.plan ? (
                <>
                  {nf(email.month)} of {nf(email.plan)} ({share(email.month, email.plan)}%)
                  <Bar used={email.month} of={email.plan} label="Email used this month" />
                </>
              ) : (
                `${nf(email.month)}, no limit set`
              ),
            ],
            [
              'AI today',
              ai.stopUsd ? (
                <>
                  {usd(ai.todayUsd)} of {usd(ai.stopUsd)}, the daily stop
                  <Bar used={ai.todayUsd} of={ai.stopUsd} label="AI spend against the daily stop" />
                </>
              ) : (
                `${usd(ai.todayUsd)}, no daily stop set`
              ),
            ],
            [
              'Last backup',
              <span key="b" className={late || backup.failed ? 'bad' : undefined}>
                <When at={backup.lastGoodAt} never="None on record" />
                {backup.failed ? '. The newest one failed.' : late && backup.lastGoodAt ? '. It is late.' : ''}
              </span>,
            ],
          ]}
        />
      </Part>
    </>
  )
}
