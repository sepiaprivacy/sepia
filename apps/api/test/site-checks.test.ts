// The site check: which site is next, what a look changes, that a look carries nobody's details, and that the operator gets one
// email for all sites. The browser service is a stand-in: no test opens a real site.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSiteVisitor } from '@sepia/agent'
import { peopleSearchSites, publicSearchPage } from '@sepia/broker-data/people-search'
import type { AdminSiteDetail, AdminSites, SiteCheckResult, SiteVisit } from '@sepia/contracts'
import { afterCheck, type SiteCheckRow } from '@sepia/db'
import { loadEnv } from '../src/env.ts'
import { runOpsCheck, type OpsProbes } from '../src/ops.ts'
import { CHECK_EVERY_MS, nextDue, RETRY_OURS_MS } from '../src/site-checks.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const HOUR = 3_600_000
const active = peopleSearchSites.filter((s) => s.active)
const healthy: OpsProbes = { diskPercent: async () => 40, fetch: (async () => new Response('ok')) as typeof fetch, errors: () => ({}) }

describe('SITE_CHECKS', () => {
  it('is off unless switched on, and not for self mode', () => {
    expect(loadEnv({ MODE: 'dev' }).siteChecks).toBe(false)
    expect(loadEnv({ MODE: 'dev', SITE_CHECKS: 'on' }).siteChecks).toBe(true)
    expect(() => loadEnv({ MODE: 'self', SELF_API_TOKEN: 'x', ENCRYPTION_KEY: 'x', SITE_CHECKS: 'on' })).toThrow(/hosted service only/)
  })
})

describe('what a look changes', () => {
  const run = (...looks: SiteCheckResult[]) => looks.reduce<ReturnType<typeof afterCheck> | null>((s, result, i) => afterCheck(s, { result, reason: null }, i + 1), null)!
  it('one failure is not news, the second in a row is, and coming back is', () => {
    expect(run('works')).toMatchObject({ lastGoodAt: 1, lastChangeAt: null, failedInARow: 0, stoppedAt: null })
    expect(run('works', 'turned_away')).toMatchObject({ lastGoodAt: 1, lastChangeAt: 2, failedInARow: 1, stoppedAt: null })
    expect(run('works', 'turned_away', 'human_check')).toMatchObject({ lastChangeAt: 3, failedInARow: 2, failingSince: 2, stoppedAt: 3 })
    expect(run('works', 'turned_away', 'turned_away', 'turned_away')).toMatchObject({ lastChangeAt: 2, failedInARow: 3, stoppedAt: 3 })
    expect(run('works', 'turned_away', 'turned_away', 'works')).toMatchObject({ lastGoodAt: 4, failedInARow: 0, failingSince: null, stoppedAt: null, backAt: 4 })
    expect(run('works', 'turned_away', 'works')).toMatchObject({ stoppedAt: null, backAt: null })
  })
  it('a site that never worked does not stop working', () => {
    expect(run('human_check', 'human_check', 'human_check')).toMatchObject({ stoppedAt: null, failedInARow: 3 })
  })
  it('a failure of ours says nothing about the site', () => {
    expect(run('works', 'our_error')).toMatchObject({ at: 2, result: 'our_error', siteResult: 'works', siteAt: 1, lastGoodAt: 1, lastChangeAt: null, failedInARow: 0 })
    expect(run('works', 'turned_away', 'our_error', 'our_error')).toMatchObject({ siteResult: 'turned_away', siteAt: 2, failingSince: 2, failedInARow: 1, stoppedAt: null })
    expect(run('works', 'our_error', 'works')).toMatchObject({ lastChangeAt: null })
  })
})

describe('whose turn it is', () => {
  const now = 1_000 * HOUR
  const row = (siteId: string, at: number, result: SiteCheckResult = 'works') => ({ siteId, at, result }) as SiteCheckRow
  it('never checked first, then the longest wait, about once a day', () => {
    const rows = active.map((s, i) => row(s.id, now - CHECK_EVERY_MS - i))
    expect(nextDue(peopleSearchSites, rows, now)!.id).toBe(active.at(-1)!.id)
    expect(nextDue(peopleSearchSites, rows.slice(1), now)!.id).toBe(active[0]!.id)
    expect(nextDue(peopleSearchSites, active.map((s) => row(s.id, now - CHECK_EVERY_MS + 1)), now)).toBeNull()
  })
  it('sooner after a failure of ours', () => {
    const rows = active.map((s, i) => row(s.id, now - RETRY_OURS_MS, i === 3 ? 'our_error' : 'works'))
    expect(nextDue(peopleSearchSites, rows, now)!.id).toBe(active[3]!.id)
  })
})

describe('the client of the browser service', () => {
  const page = { url: 'https://people.example/', domains: ['people.example'], timeoutSeconds: 60 }
  const visitor = (answer: () => Response | Promise<Response>, sent: string[] = []) =>
    createSiteVisitor({ BROWSER_URL: 'http://browser.test' }, { cloudCredentials: null, fetch: (async (_url: string, init: RequestInit) => (sent.push(String(init.body)), answer())) as unknown as typeof fetch })
  it('gives what the service saw, `busy`, or an error of ours', async () => {
    const seen = { result: 'turned_away', reason: 'refused', status: 403, screenshot: null, seconds: 3 }
    expect(await visitor(() => Response.json(seen))(page)).toEqual(seen)
    expect(await visitor(() => new Response('', { status: 503 }))(page)).toBe('busy')
    for (const bad of [() => new Response('', { status: 500 }), () => Response.json({ result: 'fine' }), () => Promise.reject(new Error('refused'))]) expect(await visitor(bad)(page)).toMatchObject({ result: 'our_error', reason: 'service_down' })
  })
  it('refuses anything but a plain page address before it is sent', async () => {
    const sent: string[] = []
    const visit = visitor(() => Response.json({}), sent)
    for (const bad of [{ url: 'https://people.example/?name=ada' }, { url: 'https://people.example/{first}' }, { url: 'unknown' }, { inputs: { fullName: 'Ada Lee' } }]) await expect(visit({ ...page, ...bad } as typeof page)).rejects.toThrow()
    expect(sent).toEqual([])
  })
})

describe.skipIf(!DATABASE_URL)('site checks', () => {
  let h: Harness
  let answer: (url: string) => Promise<Partial<SiteVisit>> | Partial<SiteVisit>
  let sent: Record<string, unknown>[]
  const PNG = Buffer.from('a picture')
  beforeEach(async () => {
    sent = []
    answer = () => ({ result: 'works', reason: null })
    const fetchFake = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      sent.push(body)
      const a = await answer(String(body.url))
      return (a as { busy?: true }).busy ? new Response('', { status: 503 }) : Response.json({ status: 200, screenshot: PNG.toString('base64'), seconds: 1, ...a })
    }) as unknown as typeof fetch
    h = await setup('dev', { env: { SITE_CHECKS: 'on', ADMIN_EMAILS: 'boss@example.org', OPERATOR_EMAIL: 'ops@example.org' }, visitSite: createSiteVisitor({ BROWSER_URL: 'http://browser.test' }, { cloudCredentials: null, fetch: fetchFake }) })
  })
  afterEach(() => h?.close())
  const key = (id: string) => encodeURIComponent(`ps:${id}`)
  const until = async (ok: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {
      if (await ok()) return
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('did not happen')
  }

  it('goes round every active site once, with page addresses of the catalog and nothing of a customer', async () => {
    await h.signIn('ada.lee@example.com')
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Ada Quillon Lee', city: 'Oakland', jurisdiction: 'us-ca' })
    const seen: string[] = []
    for (let id = await h.deps.siteChecks!.checkNext(); id; id = await h.deps.siteChecks!.checkNext()) seen.push(id)
    expect(seen.sort()).toEqual(active.map((s) => s.id).sort())
    expect(sent.map((b) => Object.keys(b).sort().join())).toEqual(active.map(() => 'domains,timeoutSeconds,url'))
    expect(sent.map((b) => b.url).sort()).toEqual(active.map(publicSearchPage).sort())
    expect(sent.map((b) => (b.domains as string[]).join()).sort()).toEqual(active.map((s) => s.domains.join()).sort())
    expect(JSON.stringify(sent)).not.toMatch(/quillon|oakland|example\.com/i)
  })

  it('one visit at a time, also with "check now", and a busy browser leaves the site due', async () => {
    let open = () => {}
    answer = () => new Promise((r) => (open = () => r({ result: 'works', reason: null })))
    expect(await h.deps.siteChecks!.checkNow('ps:spokeo')).toBe('started')
    await until(async () => sent.length === 1)
    expect(await h.deps.siteChecks!.checkNow('ps:whitepages')).toBe('busy')
    expect(await h.deps.siteChecks!.checkNext()).toBeNull()
    expect(sent.length).toBe(1)
    open()
    await until(async () => (await h.deps.siteChecks!.latest()).size === 1)
    expect(await h.deps.siteChecks!.checkNow('ps:nowhere')).toBe('unknown')
    expect(await h.deps.siteChecks!.checkNow('broker:spokeo')).toBe('unknown')

    answer = () => ({ busy: true }) as Partial<SiteVisit>
    let first: string | null = null
    await until(async () => (first = await h.deps.siteChecks!.checkNext()) !== null)
    expect(await h.deps.siteChecks!.checkNext()).toBe(first)
    expect((await h.deps.siteChecks!.latest()).size).toBe(1)
  })

  it('the panel: check now, the state, the picture of the latest check only', async () => {
    await h.signIn('boss@example.org')
    const path = `/api/admin/sites/${key('spokeo')}`
    const detail = async () => (await h.call<AdminSiteDetail>('GET', path)).json
    expect(await detail()).toMatchObject({ state: 'not_checked', check: null, checkPage: 'https://www.spokeo.com/' })
    const check = async (a: Partial<SiteVisit>) => {
      const before = (await detail()).check?.at ?? 0
      answer = () => a
      await until(async () => (await h.call('POST', `${path}/check`)).status === 202)
      await until(async () => ((await detail()).check?.at ?? 0) > before)
    }
    await check({ result: 'works', reason: null })
    expect(await detail()).toMatchObject({ state: 'working', check: { result: 'works', reason: null, failedInARow: 0, screenshot: true } })
    const png = await h.app.request(`${path}/check.png`, { headers: { authorization: `Bearer ${await h.signIn('boss@example.org')}` } })
    expect(Buffer.from(await png.arrayBuffer()).equals(PNG)).toBe(true)
    await check({ result: 'turned_away', reason: 'refused' })
    expect(await detail()).toMatchObject({ state: 'turns_away', check: { reason: 'refused', failedInARow: 1 } })
    await check({ result: 'our_error', reason: 'browser_error', screenshot: null })
    // A failure of ours takes nothing away: the state, since when and the picture stay.
    const after = await detail()
    expect(after).toMatchObject({ state: 'turns_away', check: { result: 'our_error', reason: 'browser_error', site: { result: 'turned_away', reason: 'refused' }, failedInARow: 1, screenshot: true } })
    expect([after.since, after.lastSuccessAt]).toEqual([after.check!.failingSince, after.check!.lastGoodAt])
    expect(after.since).toBe(after.check!.site!.at)
    expect((await h.call('GET', `${path}/check.png`)).status).toBe(200)
    // Turned away because customers are being searched: said at once, and nothing is written.
    answer = () => ({ busy: true }) as Partial<SiteVisit>
    let busy = await h.call('POST', `${path}/check`)
    await until(async () => (busy.json.error === 'site_check_busy' ? ((busy = await h.call('POST', `${path}/check`)), false) : true))
    expect([busy.status, busy.json.error]).toEqual([409, 'browsers_busy'])
    expect(await detail()).toEqual(after)
    await check({ result: 'turned_away', reason: 'refused', screenshot: null })
    expect((await h.call('GET', `${path}/check.png`)).status).toBe(404)
    const list = (await h.call<AdminSites>('GET', '/api/admin/sites')).json
    expect([list.checksOn, list.sites.find((s) => s.key === 'ps:spokeo')!.check!.result]).toEqual([true, 'turned_away'])
    // A broker's form is not checked.
    const broker = list.sites.find((s) => s.kind === 'broker_form')!
    expect((await h.call('POST', `/api/admin/sites/${encodeURIComponent(broker.key)}/check`)).status).toBe(404)
  })

  it('one email for all sites, at most one a day and only with something new, and no "all clear" for it', async () => {
    const t0 = Date.now()
    const mails = () => h.mail.outbox.filter((m) => m.to === 'ops@example.org')
    const set = (id: string, stopped: number | null, back: number | null, result: string) =>
      h.deps.db.$client`insert into site_checks (site_id, at, result, site_result, last_good_at, stopped_at, back_at) values (${id}, ${t0}, ${result}, ${result}, ${t0 - 90 * HOUR}, ${stopped}, ${back})
        on conflict (site_id) do update set result = excluded.result, site_result = excluded.site_result, stopped_at = excluded.stopped_at, back_at = excluded.back_at`
    const ops = (at: number) => runOpsCheck(h.deps, at, healthy)
    // The daily run has not happened in this empty install; that alert is not what is tested.
    const other = async (at: number) => h.deps.db.$client`update ops_state set value = ${JSON.stringify({ at })}::jsonb where key = 'ops_watch_started'`

    expect((await ops(t0)).alerts).toEqual([])
    await set('spokeo', t0, null, 'human_check')
    await set('whitepages', t0, null, 'turned_away')
    await set('radaris', null, t0, 'works')
    expect((await ops(t0 + 1000)).emailed).toBe(true)
    expect(mails()).toHaveLength(1)
    expect(mails()[0]!.subject).toBe('Sepia needs attention: 2 people-search sites stopped working')
    expect(mails()[0]!.text).toContain('Spokeo (asks for a human check), Whitepages (turns us away)')
    expect(mails()[0]!.text).toContain('Works again: Radaris')

    // Later the same day another one stops: it waits for the next day's email.
    await set('thatsthem', t0 + 5 * HOUR, null, 'unreadable')
    expect(await ops(t0 + 6 * HOUR)).toMatchObject({ emailed: false, alerts: [{ id: 'sites_changed' }] })
    await other(t0 + 24 * HOUR)
    expect((await ops(t0 + 24 * HOUR + 1000)).emailed).toBe(true)
    expect(mails()).toHaveLength(2)
    expect(mails()[1]!.text).toContain('(its search form cannot be read)')

    // Nothing new: no more email, and no "all clear" when the news has passed, for the sites still do not work.
    await other(t0 + 48 * HOUR)
    expect((await ops(t0 + 30 * HOUR - 1000)).emailed).toBe(false)
    expect(await ops(t0 + 49 * HOUR)).toEqual({ emailed: false, alerts: [] })
    expect(mails()).toHaveLength(2)
  })
})
