import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AdminSiteDetail } from '@sepia/contracts'
import { ApiImage } from '../../components/ApiImage'
import { Button, Notice } from '../../components/ui'
import { config } from '../../lib/config'
import { address, admin } from '../client'
import { A, CustomerLink, Exactly, Facts, Head, Loaded, None, Part, State, Table, Trend, useAdmin, When } from '../parts'
import { inTrouble } from '../sites'
import { SiteProof } from '../SiteProof'
import { CHECK_REASON, CHECK_RESULT, KIND, outcome, PAGE, plain, SITE_STATE, tries, utc } from '../words'

/** A visit takes two minutes at most, and a little around it. */
const GIVE_UP_MS = 3 * 60_000

export function Site({ id }: { id: string }) {
  // The time of the check that was there when a new one was asked for. null: none is under way.
  const [asked, setAsked] = useState<{ before: number; at: number } | null>(null)
  const q = useAdmin(['site', id], () => admin.site(id), { every: asked ? 3_000 : 60_000 })
  const at = q.data?.check?.at ?? 0
  const [slow, setSlow] = useState(false)
  const qc = useQueryClient()
  useEffect(() => {
    if (!asked) return
    if (at > asked.before) {
      setAsked(null)
      void qc.invalidateQueries({ queryKey: ['admin', 'sites'] })
      return
    }
    const t = setTimeout(() => (setAsked(null), setSlow(true)), Math.max(0, asked.at + GIVE_UP_MS - Date.now()))
    return () => clearTimeout(t)
  }, [asked, at, qc])
  const check = useMutation({ mutationFn: () => admin.checkSite(id), onMutate: () => (setSlow(false), { before: at }), onSuccess: (_, __, { before }) => setAsked({ before, at: Date.now() }) })
  return (
    <Loaded q={q}>
      {(s) => (
        <>
          <Head
            title={s.name}
            note={<><A to="/admin/sites">Sites</A> / {KIND[s.kind]}{s.domain ? `, ${s.domain}` : ''}</>}
            right={
              <>
                <A to={`/admin/logs?site=${encodeURIComponent(s.key)}`}>Logs of this site</A>
                {s.checkPage ? <Button label={asked ? 'Checking' : 'Check now'} variant="secondary" size="sm" loading={!!asked || check.isPending} onPress={() => check.mutate()} /> : null}
              </>
            }
          >
            <div aria-live="polite" className="live">
            {check.error ? <Notice tone="danger">{check.error.message}</Notice> : slow ? <Notice>The check has no answer yet. Load the page again in a few minutes.</Notice> : asked ? <p className="quiet">One visit is under way. The result shows here by itself.</p> : null}
            </div>
          </Head>
          {s.note ? <Notice>{s.note}</Notice> : null}
          <div className="cols">
            <div>
              <Part title="How it does">
                <Health s={s} />
                {s.outcomes.some((o) => o.page === 'audit') ? <p className="quiet small">Free audits that failed are not counted here. They read without AI, so they say nothing about the site.</p> : null}
              </Part>
              <Part title="Outcomes, 30 days">
                <Table
                  name="Outcomes of the last 30 days"
                  rows={s.outcomes}
                  id={(o) => `${o.page}:${o.outcome}`}
                  empty="No tries in the last 30 days."
                  cols={[
                    { head: 'Outcome', cell: (o) => <State is={outcome(o.outcome)} /> },
                    { head: 'Page', cell: (o) => PAGE[o.page] },
                    { head: '7 days', num: true, cell: (o) => o.days7 },
                    { head: '30 days', num: true, cell: (o) => o.days30 },
                    { head: 'Last', cell: (o) => <When at={o.lastAt} /> },
                  ]}
                />
              </Part>
              <Part title="Newest tries" note="Times are UTC. A customer you open is written to the admin log.">
                <Table
                  name="Newest tries"
                  rows={s.recent}
                  id={(_, i) => i}
                  empty="Nobody's work has touched this site yet."
                  cols={[
                    { head: 'Time', cell: (r) => <Exactly at={r.at} /> },
                    { head: 'Outcome', cell: (r) => <State is={outcome(r.outcome)} /> },
                    { head: 'Page', cell: (r) => PAGE[r.page] },
                    { head: 'Why', cell: (r) => (r.reason ? plain(r.reason) : <None />) },
                    { head: 'Customer', num: true, cell: (r) => <CustomerLink n={r.customer} /> },
                  ]}
                />
                <SiteProof proof={s.proof} />
              </Part>
            </div>
            <div>
              <LastCheck s={s} />
              <Part title="How to opt out there">
                <Route r={s.optOutRoute} people={s.kind === 'people_search'} />
              </Part>
            </div>
          </div>
        </>
      )}
    </Loaded>
  )
}

function Health({ s }: { s: AdminSiteDetail }) {
  const pages = [{ name: s.kind === 'people_search' ? 'Search' : 'Form', h: s }, ...(s.optOut ? [{ name: 'Opt-out form', h: s.optOut }] : [])]
  return (
    <Table
      name="How it does"
      rows={pages}
      id={(p) => p.name}
      empty=""
      cols={[
        { head: 'Page', cell: (p) => p.name },
        { head: 'State', cell: (p) => <State is={SITE_STATE[p.h.state]} /> },
        { head: 'Since', cell: (p) => (inTrouble(p.h) ? <When at={p.h.since} never="On and off" /> : <None />) },
        { head: 'Last worked', cell: (p) => <When at={p.h.lastSuccessAt} /> },
        { head: 'Last failed', cell: (p) => <When at={p.h.lastFailureAt} /> },
        { head: '7 days', num: true, cell: (p) => tries(p.h.days7) },
        { head: '30 days', num: true, cell: (p) => tries(p.h.days30) },
        { head: 'Trend', cell: (p) => <Trend is={p.h.trend} /> },
      ]}
    />
  )
}

function LastCheck({ s }: { s: AdminSiteDetail }) {
  const { check, checkPage } = s
  /** The visit that is shown: the last one that reached the site. */
  const looked = check?.site ?? check
  return (
    <Part title="Last check" right={check ? <State is={CHECK_RESULT[check.site?.result ?? check.result]} /> : undefined}>
      {check && looked ? (
        <>
          {check.result === 'our_error' && check.site ? <Notice>{`Our last visit failed (${utc(check.at)} UTC). ${check.reason ? `${CHECK_REASON[check.reason]}. ` : ''}Below is the last visit that reached the site.`}</Notice> : null}
          <Facts
            items={[
              ['Checked', <When key="at" at={looked.at} />],
              looked.reason ? ['Why', CHECK_REASON[looked.reason]] : null,
              ['Last good', <When key="good" at={check.lastGoodAt} />],
              ['Last changed', <When key="change" at={check.lastChangeAt} />],
              check.failingSince ? ['Failing since', <When key="since" at={check.failingSince} />] : null,
              check.failedInARow ? ['Failed in a row', String(check.failedInARow)] : null,
              checkPage ? ['Page opened', <Outside key="page" url={checkPage} />] : null,
            ]}
          />
          {check.screenshot ? <Picture s={s} at={looked.at} /> : <p className="quiet small">There is no picture of this check.</p>}
        </>
      ) : (
        <p className="quiet">{checkPage ? 'Not checked yet.' : s.kind === 'broker_form' ? 'Broker forms are not checked. Their state is from the work done for customers.' : 'This site is not checked, or site checks are off on the server.'}</p>
      )}
    </Part>
  )
}

function Picture({ s, at }: { s: AdminSiteDetail; at: number }) {
  // `at` asks for the new picture after a new check.
  const path = `${address('siteScreenshot', { key: s.key }).path}?at=${at}`
  const [drawn, setDrawn] = useState<string | null>(null)
  useEffect(() => {
    if (config.mock) void import('../mock').then((m) => setDrawn(m.mockPicture(s.name)))
  }, [s.name])
  const fallback = useMemo(() => (drawn ? { uri: drawn } : undefined), [drawn])
  if (config.mock && !fallback) return null
  return <ApiImage key={path} path={path} fallback={fallback} accessibilityLabel={`${s.name}'s own page, as the check saw it`} style={{ width: '100%', aspectRatio: 1280 / 900, borderWidth: 1, borderColor: 'var(--line)' as string }} />
}

const yes = (v: boolean | null) => (v === null ? 'Not known' : v ? 'Yes' : 'No')
const CONFIRMS = { email_link: 'By a link in an email', phone: 'By phone', none: 'Not needed' } as const

function Route({ r, people }: { r: AdminSiteDetail['optOutRoute']; people: boolean }) {
  return (
    <Facts
      items={[
        ['Starts at', r.url ? <Outside key="url" url={r.url} /> : 'Not known'],
        people ? ['Needs the listing', yes(r.needsListingUrl)] : null,
        people ? ['Needs an account', yes(r.needsAccount)] : null,
        people ? ['Confirmation', r.confirmation ? CONFIRMS[r.confirmation] : 'Not known'] : null,
        r.requires.length ? ['Also asks for', r.requires.map((x) => plain(x.replace(/([A-Z])/g, '_$1').toLowerCase())).join(', ')] : null,
        people ? ['Last read by us', r.readAt ?? 'Never'] : null,
      ]}
    />
  )
}

/** The site itself, in a tab of its own that is not told where it was opened from. */
const Outside = ({ url }: { url: string }) => (/^https?:\/\//.test(url) ? <a href={url} target="_blank" rel="noopener noreferrer">{url.replace(/^https?:\/\//, '').replace(/\/$/, '')}<span className="unseen"> (opens in a new tab)</span></a> : <>{url}</>)
