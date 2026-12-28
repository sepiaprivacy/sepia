import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AdminSiteDetail } from '@sepia/contracts'
import { ApiImage } from '../../components/ApiImage'
import { config } from '../../lib/config'
import { address, admin } from '../client'
import { A, Button, companyAt, Out, Page, Section, Timeline, Trouble, useAdmin } from '../parts'
import { removalSaid, siteSaid } from '../say'
import { SiteProof } from '../SiteProof'
import { isGood, siteLines } from '../timeline'
import { clock, day } from '../words'

/** A visit takes two minutes at most, and a little around it. */
const GIVE_UP_MS = 3 * 60_000

/** Does this one work, and how do we know? */
export function Site({ id }: { id: string }) {
  // The time of the check that was there when a new one was asked for. null: none is under way.
  const [asked, setAsked] = useState<{ before: number; at: number } | null>(null)
  const q = useAdmin(['site', id], () => admin.site(id), { every: asked ? 3_000 : 60_000 })
  const at = q.data?.check?.at ?? 0
  const [ended, setEnded] = useState<'seen' | 'slow' | null>(null)
  const qc = useQueryClient()
  useEffect(() => {
    if (!asked) return
    if (at > asked.before) {
      setAsked(null)
      setEnded('seen')
      void qc.invalidateQueries({ queryKey: ['admin', 'sites'] })
      return
    }
    const t = setTimeout(() => (setAsked(null), setEnded('slow')), Math.max(0, asked.at + GIVE_UP_MS - Date.now()))
    return () => clearTimeout(t)
  }, [asked, at, qc])
  const check = useMutation({ mutationFn: () => admin.checkSite(id), onMutate: () => (setEnded(null), { before: at }), onSuccess: (_, __, { before }) => setAsked({ before, at: Date.now() }) })
  const s = q.data
  if (!s) return <Page title="Site" said={null}><Trouble q={q} /></Page>
  const lines = siteLines(s)
  const said = siteSaid(s)
  const failed = !!s.lastFailureAt || !!s.optOut?.lastFailureAt || s.recent.some((r) => !isGood(r.outcome))
  /** The visit the picture is of: the last one that reached the site. */
  const seen = s.check?.screenshot ? s.check.site : null
  return (
    <Page
      title={s.name}
      said={said}
      actions={
        s.checkPage ? (
          <>
            <Button busy={!!asked || check.isPending} onPress={() => check.mutate()}>
              {asked || check.isPending ? 'Checking' : 'Check now'}
            </Button>
            <span role="status">{check.error ? check.error.message : asked ? 'We are opening the page. This takes up to two minutes.' : ended === 'slow' ? 'No answer yet. Look again in a few minutes.' : ended ? <>Checked.<span className="unseen"> {said.lead}</span></> : ''}</span>
          </>
        ) : null
      }
    >
      <Trouble q={q} />
      {seen ? (
        <figure className="shot">
          <Picture s={s} at={seen.at} />
          <figcaption>
            The search page as we saw it, {day(seen.at).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase())} at {clock(seen.at)}. {s.checkPage ? <Out href={s.checkPage}>Open it yourself</Out> : null}
          </figcaption>
        </figure>
      ) : null}
      {lines.length ? (
        <Section title="What happened">
          <Timeline lines={lines} first={6} />
          <SiteProof proof={s.proof} />
        </Section>
      ) : null}
      <Section title="How removal works">
        <p className="text">{removalSaid(s)}</p>
        {s.optOutRoute.url ? (
          <p className="text">
            <Out href={s.optOutRoute.url}>{s.kind === 'broker_form' ? 'Open the form' : 'Open the opt-out page'}</Out>
          </p>
        ) : null}
      </Section>
      <p className="quiet">
        <A to={companyAt(s.key)}>What we know about {s.name}</A>
      </p>
      {failed ? (
        <p className="quiet">
          <A to={`/admin/activity?q=${encodeURIComponent(s.name)}`}>All problems with {s.name}</A>
        </p>
      ) : null}
    </Page>
  )
}

function Picture({ s, at }: { s: AdminSiteDetail; at: number }) {
  // `at` asks for the new picture after a new check.
  const path = `${address('siteScreenshot', { key: s.key }).path}?at=${at}`
  const [drawn, setDrawn] = useState<string | null>(null)
  useEffect(() => {
    if (config.mock) void import('../mock').then((m) => setDrawn(m.mockPicture(s.name, s.check?.site?.result ?? 'works')))
  }, [s.name, s.check?.site?.result])
  const fallback = useMemo(() => (drawn ? { uri: drawn } : undefined), [drawn])
  if (config.mock && !fallback) return null
  return <ApiImage key={path} path={path} fallback={fallback} accessibilityLabel={`${s.name}’s own page, as the check saw it`} style={{ width: '100%', aspectRatio: 1280 / 900 }} />
}
