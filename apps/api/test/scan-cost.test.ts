// What people-search scans cost, and what stops them costing more: every search that used a model goes into the spend
// ledger, the caps turn a scan into a code-only one, failed sites are retried a few times and then left, free accounts
// are not searched for on a schedule, and a scan that is only waiting in line is not shown as failed. No network.

import { afterEach, describe, expect, it } from 'vitest'
import type { Me, PeopleSearchReport, SearchCandidate } from '@sepia/contracts'
import { call, createFakeBrowser, scriptedModel, type FakeBrowser } from '@sepia/agent/testing'
import { checkBudget, createBrokerDirectory, readConfig } from '@sepia/agent'
import { newRef, newRequest } from '@sepia/core'
import { auditSites, MAX_RETRY_SCANS, NOT_SEARCHABLE, POSTPONED, FRESH_AUDIT_MS, rescanOnVisit, scanOrder, scanSites, searchAgainAt, scheduleScans, startScan, worthAnotherTry } from '../src/people-search.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const DAY = 86_400_000
const HOUR = 3_600_000
const BAD = 'searchpeoplefree'
const onBad = (url: string) => url.startsWith('https://www.searchpeoplefree.com/')
const cand = (slug: string, over: Partial<SearchCandidate>): SearchCandidate => ({ listingUrl: `https://www.searchpeoplefree.com/find/${slug}`, name: 'Jordan Testperson', age: null, locations: [], relatives: [], phones: [], screenshot: null, ...over })

describe('when a site is searched again', () => {
  const T = Date.UTC(2027, 0, 4)
  const l = (over: Partial<Parameters<typeof searchAgainAt>[1][number]>) => ({ status: 'opted_out' as const, name: 'Jordan Testperson', submittedAt: null, approvedAt: null, removedAt: null, returnedAt: null, ...over })
  const days = (tried: number, ...listings: Parameters<typeof searchAgainAt>[1]) => (searchAgainAt(T + tried * DAY, listings) - T) / DAY

  it('about every three months, also where a listing is somebody else\'s or waits for an answer', () => {
    expect(days(0)).toBe(90)
    expect(days(0, l({ status: 'rejected' }), l({ status: 'found' }), l({ status: 'confirmed' }))).toBe(90)
  })

  it('30 days after an opt-out was sent, three times, then as usual', () => {
    const sent = l({ status: 'submitted', submittedAt: T + 5 * DAY })
    expect([days(0, sent), days(35, sent), days(65, sent), days(95, sent)]).toEqual([35, 65, 95, 185])
  })

  it('30 days after a listing was removed, once, then as usual', () => {
    const gone = l({ status: 'removed', removedAt: T })
    expect([days(0, gone), days(30, gone)]).toEqual([30, 120])
  })

  it('every 30 days for a year where a listing came back, whatever became of it since', () => {
    for (const status of ['confirmed', 'removed', 'failed'] as const) expect(days(10, l({ status, removedAt: T - 100 * DAY, returnedAt: T })), status).toBe(40)
    expect(days(366, l({ status: 'removed', removedAt: T, returnedAt: T }))).toBe(456)
  })

  it('soon after a "Not me" was taken back: its details were deleted and have to be read again', () => {
    expect(days(0, l({ status: 'found', name: '' }))).toBe(30)
  })
})

describe('the order a scan searches sites in', () => {
  it('a human check that comes and goes is worth one more try on another day; any other check is not', () => {
    const now = Date.now()
    const check = (days: number) => ({ outcome: 'captcha_failed', at: now - days * DAY })
    expect(worthAnotherTry({ humanCheck: 'sometimes' }, check(1), now)).toBe(false)
    expect(worthAnotherTry({ humanCheck: 'sometimes' }, check(3), now)).toBe(true)
    expect(worthAnotherTry({}, check(3), now)).toBe(false)
    expect(worthAnotherTry({ humanCheck: 'sometimes' }, { outcome: 'blocked', at: now - 3 * DAY }, now)).toBe(false)
    expect(worthAnotherTry({}, { outcome: 'failed', at: now - DAY }, now)).toBe(true)
  })

  it('searches the sites with an open or opted-out listing first, then the ones not searched for longest', () => {
    const [a, b, c, d, e] = scanSites()
    const order = scanOrder(
      [a!, b!, c!, d!, e!],
      [
        { siteId: d!.id, status: 'opted_out' },
        { siteId: e!.id, status: 'confirmed' },
        { siteId: a!.id, status: 'rejected' }, // not them: nothing to keep checking
        { siteId: b!.id, status: 'removed' },
      ],
      new Map([[a!.id, 500], [b!.id, 200], [d!.id, 900]]), // c was never really searched (postponed does not count)
    )
    expect(order.map((s) => s.id)).toEqual([d!.id, e!.id, c!.id, b!.id, a!.id])
  })
})

// Each test runs whole scans (43 sites, each a few database writes): give them room on a busy machine.
describe.skipIf(!DATABASE_URL)('what scans cost', { timeout: 30_000 }, () => {
  let h: Harness
  let me = ''
  afterEach(async () => {
    await h?.close()
  })

  async function start(browser: FakeBrowser, env: Record<string, string> = {}, profile: Record<string, string> = { city: 'Oakland', region: 'CA' }) {
    h = await setup('dev', { browser, env: { PEOPLE_SEARCH_RETRY_DELAY_MS: '0', PEOPLE_SEARCH_CONCURRENCY: '1', ...env } })
    h.setToken(await h.signIn('jordan@example.com'))
    me = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Testperson', jurisdiction: 'us-ca', ...profile })
    await h.deps.store.updateCustomer(me, { status: 'active', firstLettersApprovedAt: Date.now() })
  }
  const report = async () => (await h.call<PeopleSearchReport>('GET', '/api/people-search')).json
  const drain = async () => {
    for (let i = 0; i < 100; i++) {
      await h.deps.jobs.drain('people-search-scan')
      const s = await h.deps.store.latestScan(me)
      if (s && s.status !== 'queued' && s.status !== 'running') return s
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('scan did not finish')
  }
  const spend = () => h.deps.db.$client<{ kind: string; model: string; micro_usd: string; estimated: boolean; target: string | null; ref: string | null; outcome: string | null }[]>`select kind, model, micro_usd, estimated, target, ref, outcome from spend where user_id = ${me} order by at`

  it('a paid scan puts each model search in the ledger, with the site and the scan', async () => {
    const browser = createFakeBrowser(undefined, (req) => (onBad(req.url) ? { outcome: 'found', candidates: [cand('jordan-testperson-oakland', { age: 38, locations: ['Oakland, CA'] })], costUsd: 0.06, model: 'vision', steps: 14 } : { outcome: 'none', model: '', steps: 0 }))
    await start(browser, { PEOPLE_SEARCH_AI: 'on' })
    const scanId = (await startScan(h.deps, me, 'manual'))!
    await drain()
    const rows = await spend()
    // One row: the site a model searched. Sites read by plain code cost no model money and get no row.
    expect(rows).toEqual([{ kind: 'scan', model: 'vision', micro_usd: '60000', estimated: false, target: `ps:${BAD}`, ref: scanId, outcome: 'found' }])
    expect(await h.deps.store.spentSince(me, 0)).toBeCloseTo(0.06, 6)
  })

  it('a search that reports no cost is estimated from its steps and marked as an estimate', async () => {
    const browser = createFakeBrowser(undefined, (req) => (onBad(req.url) ? { outcome: 'none', model: 'vision', steps: 10 } : { outcome: 'none', model: '', steps: 0 }))
    await start(browser, { PEOPLE_SEARCH_AI: 'on', BROWSER_STEP_COST_USD: '0.02' })
    await startScan(h.deps, me, 'manual')
    await drain()
    expect(await spend()).toMatchObject([{ kind: 'scan', micro_usd: '200000', estimated: true }])
  })

  it('once the cap is reached mid-scan, the rest of the sites are read by code only', async () => {
    const browser = createFakeBrowser(undefined, () => ({ outcome: 'none', costUsd: 0.06, model: 'vision', steps: 9 }))
    // Scans may use the whole cap here; their own share of it is the next test.
    await start(browser, { PEOPLE_SEARCH_AI: 'on', SPEND_CAP_MONTH_USD: '0.1', SPEND_CAP_SCAN_SHARE: '1' })
    await startScan(h.deps, me, 'manual')
    await drain()
    const withModel = browser.searches.filter((s) => s.useAi !== false)
    expect(withModel).toHaveLength(2) // the second one passes the cap
    // After that: the sites plain code can read are read by code; the rest wait. Nothing is marked as failed.
    const results = await h.deps.store.latestSiteResults(me)
    const postponed = results.filter((r) => r.outcome === POSTPONED)
    expect(postponed.length).toBeGreaterThan(20)
    expect(results.every((r) => r.outcome === 'none' || r.outcome === POSTPONED)).toBe(true)
    expect(browser.searches).toHaveLength(scanSites().length - postponed.length)
    expect(browser.searches.slice(2).every((s) => s.useAi === false)).toBe(true)
    expect((await report()).sites.find((x) => x.siteId === postponed[0]!.siteId)).toMatchObject({ status: 'pending', note: 'Not scanned this time. It goes near the front of the next scan.' })
    // Waiting is not failing: four in a row say nothing against the site for everyone else.
    for (let i = 0; i < 4; i++) await h.deps.store.addSiteResult(me, `scan${i}`, postponed[0]!.siteId, { outcome: POSTPONED, candidates: 0, notes: '', finalUrl: null, screenshot: null })
    expect([...(await h.deps.store.deadEnds()).sites]).toEqual([])
    // The person is told once.
    const events = await h.deps.store.listEvents(me, { limit: 200 })
    expect(events.filter((e) => e.kind === 'spend_cap')).toHaveLength(1)
    // Still over the cap the next day: nothing a model would have to read is retried.
    expect(await scheduleScans(h.deps, Date.now() + DAY)).toBe(0)
    // Room under the cap again: the sites that waited get their search.
    await h.deps.db.$client`delete from spend where user_id = ${me}`
    browser.searches.length = 0
    browser.searchScript = () => ({ outcome: 'none', model: '', steps: 0 })
    expect(await scheduleScans(h.deps, Date.now() + DAY)).toBe(1)
    expect((await drain()).trigger).toBe('retry')
    expect(browser.searches).toHaveLength(postponed.length)
    expect((await h.deps.store.latestSiteResults(me)).every((r) => r.outcome === 'none')).toBe(true)
    // Over the cap before a scan even starts: it runs as the code-only audit.
    await h.deps.store.addSpend(me, { kind: 'form', model: 'vision', usd: 0.2 })
    await startScan(h.deps, me, 'manual')
    expect((await drain()).trigger).toBe('audit')
  })

  // This fake browser charges for a search whenever a model may be used; a code-only read is free.
  const paidSearches = () => createFakeBrowser(undefined, (req) => (req.useAi === false ? { outcome: 'none', model: '', steps: 0 } : { outcome: 'none', costUsd: 0.06, model: 'vision', steps: 9 }))
  const scanTargets = async (scanId: string) => (await h.deps.db.$client<{ target: string }[]>`select target from spend where user_id = ${me} and kind = 'scan' and ref = ${scanId}`).map((r) => r.target.replace('ps:', ''))
  /** A month passes: the spend leaves the 30-day window, and every result is a month older. */
  const aMonthLater = async () => {
    await h.deps.db.$client`update spend set at = at - ${31 * DAY} where user_id = ${me}`
    await h.deps.db.$client`update people_search_results set at = at - ${31 * DAY} where user_id = ${me}`
    await h.deps.db.$client`update people_search_scans set started_at = started_at - ${31 * DAY}, finished_at = finished_at - ${31 * DAY} where user_id = ${me}`
  }

  it('a scan stops at the scans\' share of the cap, and the rest of the cap stays for reading replies and web forms', async () => {
    const browser = paidSearches()
    await start(browser, { PEOPLE_SEARCH_AI: 'on', SPEND_CAP_MONTH_USD: '1', SPEND_CAP_SCAN_SHARE: '0.5' })
    const scanId = (await startScan(h.deps, me, 'manual'))!
    await drain()
    // 9 of these searches reach the scans' half of the dollar, and a whole scan is many more.
    expect(await scanTargets(scanId)).toHaveLength(9)
    expect(await h.deps.store.spentSince(me, 0)).toBeCloseTo(0.54, 6)
    // The profile is not over its cap: the agent's turns, forms and opt-outs have the other half.
    const caps = readConfig(h.deps.env.raw).caps
    expect(await checkBudget(h.deps.store, caps, me, Date.now())).toMatchObject({ stop: null })
    const results = await h.deps.store.latestSiteResults(me)
    expect(results.filter((r) => r.outcome === POSTPONED).length).toBeGreaterThan(20)
    // The person is told scans wait, once, and is not told that reading replies stopped (it did not).
    const events = await h.deps.store.listEvents(me, { limit: 200 })
    expect(events.filter((e) => e.kind === 'scan_cap')).toHaveLength(1)
    expect(events.find((e) => e.kind === 'scan_cap')!.summary).toContain('Reading replies, web forms and opt-outs are not affected')
    expect(events.filter((e) => e.kind === 'spend_cap')).toHaveLength(0)
    // The daily tick asks about room every day without telling the person again.
    expect(await scheduleScans(h.deps, Date.now() + DAY)).toBe(0)
    expect((await h.deps.store.listEvents(me, { limit: 200 })).filter((e) => e.kind === 'scan_cap')).toHaveLength(1)
    // Money spent on removal does not count against the scans' share, and scans cannot take removal's half.
    await h.deps.db.$client`delete from spend where user_id = ${me}`
    await h.deps.store.addSpend(me, { kind: 'form', model: 'vision', usd: 0.45 })
    const second = (await startScan(h.deps, me, 'manual'))!
    await drain()
    expect(await scanTargets(second)).toHaveLength(9)
  })

  it('capped scans take turns: a site left out of one scan is searched in the next, and none is left out for ever', async () => {
    const browser = paidSearches()
    await start(browser, { PEOPLE_SEARCH_AI: 'on', SPEND_CAP_MONTH_USD: '1', SPEND_CAP_SCAN_SHARE: '0.5' })
    const first = (await startScan(h.deps, me, 'manual'))!
    await drain()
    const firstSites = await scanTargets(first)
    const waited = (await h.deps.store.latestSiteResults(me)).filter((r) => r.outcome === POSTPONED).map((r) => r.siteId)
    expect(waited.length).toBeGreaterThan(9)

    await aMonthLater()
    const second = (await startScan(h.deps, me, 'manual'))!
    await drain()
    const secondSites = await scanTargets(second)
    // In catalog order the second scan would pay for the same nine sites again and leave the same ones out.
    expect(secondSites).toHaveLength(9)
    expect(secondSites.every((id) => waited.includes(id))).toBe(true)
    expect(secondSites.some((id) => firstSites.includes(id))).toBe(false)

    // Month after month, every site that needs a model gets its search.
    const everPaid = new Set([...firstSites, ...secondSites])
    for (let month = 0; month < 6 && waited.some((id) => !everPaid.has(id)); month++) {
      await aMonthLater()
      const scanId = (await startScan(h.deps, me, 'manual'))!
      await drain()
      for (const id of await scanTargets(scanId)) everPaid.add(id)
    }
    expect(waited.filter((id) => !everPaid.has(id))).toEqual([])
  })

  /** The sites searched by a model since a time, from the ledger. */
  const paidSince = async (t: number) => (await h.deps.db.$client<{ target: string }[]>`select target from spend where user_id = ${me} and kind = 'scan' and at >= ${t}`).map((r) => r.target.replace('ps:', ''))
  /** So many days pass: what was spent, searched and seen is that much older. */
  const later = async (days: number) => {
    const ms = days * DAY
    await h.deps.db.$client`update spend set at = at - ${ms} where user_id = ${me}`
    await h.deps.db.$client`update people_search_results set at = at - ${ms} where user_id = ${me}`
    await h.deps.db.$client`update people_search_scans set started_at = started_at - ${ms}, finished_at = finished_at - ${ms} where user_id = ${me}`
    await h.deps.db.$client`update people_search_listings set submitted_at = submitted_at - ${ms}, approved_at = approved_at - ${ms}, removed_at = removed_at - ${ms}, returned_at = returned_at - ${ms}, last_seen_at = last_seen_at - ${ms} where user_id = ${me}`
  }

  it('at the default limits the first scan reaches every site, and the next one comes three months later', async () => {
    const browser = paidSearches()
    await start(browser, { PEOPLE_SEARCH_AI: 'on' })
    expect(await scheduleScans(h.deps)).toBe(1)
    await drain()
    expect((await paidSince(0)).length).toBe(scanSites().length)
    expect((await h.deps.store.latestSiteResults(me)).filter((r) => r.outcome === POSTPONED)).toEqual([])
    await later(30)
    expect(await scheduleScans(h.deps)).toBe(0)
    await later(50)
    expect(await scheduleScans(h.deps)).toBe(0)
    await later(10)
    const t = Date.now()
    expect(await scheduleScans(h.deps)).toBe(1)
    expect((await drain()).trigger).toBe('scheduled')
    expect((await paidSince(t)).length).toBe(scanSites().length)
  })

  it('a site where a listing was just removed is searched again after 30 days, once, and the others are left alone', async () => {
    const browser = paidSearches()
    await start(browser, { PEOPLE_SEARCH_AI: 'on' })
    await startScan(h.deps, me, 'manual')
    await drain()
    const { listing } = await h.deps.store.upsertListing(me, { siteId: BAD, listingUrl: cand('one', {}).listingUrl, verdict: 'match', details: { name: 'Jordan Testperson', age: null, locations: [], relatives: [], phones: [], reasons: [] }, screenshot: null, scanId: 'x', now: Date.now() })
    await h.deps.store.approveListing(me, listing.id, true)
    await h.deps.store.setListingStatus(me, listing.id, 'removed')
    await later(20)
    expect(await scheduleScans(h.deps)).toBe(0)
    await later(10)
    const t = Date.now()
    expect(await scheduleScans(h.deps)).toBe(1)
    await drain()
    expect(await paidSince(t)).toEqual([BAD])
    // Looked at once more, it goes back to its usual turn.
    await later(30)
    expect(await scheduleScans(h.deps)).toBe(0)
  })

  it('while web forms wait for the money, no site is searched again; the forms come first and the search follows', async () => {
    const browser = paidSearches()
    await start(browser, { PEOPLE_SEARCH_AI: 'on', SPEND_CAP_MONTH_USD: '5', SPEND_CAP_SCAN_SHARE: '0.6' })
    await startScan(h.deps, me, 'manual')
    await drain()
    await later(91)
    // Thirty forms are due: more is set aside for them than the 30 days hold.
    const brokers = createBrokerDirectory().emailable('us-ca').filter((b) => b.website || b.privacyUrl).slice(0, 30)
    for (const b of brokers) await h.deps.store.saveRequest(me, { ...newRequest(newRef(), b.id, 'us-ca', 'form'), state: 'form_needed' })
    const t = Date.now()
    // Only what plain code reads is searched. Nothing is paid for, and the person is not told of a scan that waits every day.
    expect(await scheduleScans(h.deps)).toBe(1)
    expect((await drain()).trigger).toBe('audit')
    expect(await paidSince(t)).toEqual([])
    await later(8)
    expect(await scheduleScans(h.deps)).toBe(0)
    // The forms are done: the sites get their turn.
    await h.deps.db.$client`update requests set state = 'sent' where user_id = ${me}`
    expect(await scheduleScans(h.deps)).toBe(1)
    await drain()
    expect((await paidSince(t)).length).toBe(scanSites().length - auditSites().length)
  })

  it('on the hosted service, asking for a scan early reads what plain code can and pays for no site before its turn', async () => {
    const browser = paidSearches()
    await start(browser, { PEOPLE_SEARCH_AI: 'on' })
    await startScan(h.deps, me, 'manual')
    await drain()
    await later(2)
    h.deps.env = { ...h.deps.env, mode: 'cloud' }
    const t = Date.now()
    browser.searches.length = 0
    expect(await startScan(h.deps, me, 'manual')).not.toBeNull()
    const done = await drain()
    expect(done.sitesTotal).toBe(auditSites().length)
    expect(await paidSince(t)).toEqual([])
    expect(browser.searches.every((s) => s.useAi === false)).toBe(true)
    expect((await h.deps.store.listEvents(me, { limit: 20 })).find((e) => e.kind === 'ps_scan_queued')!.summary).toBe(`You started a people-search scan. ${scanSites().length - auditSites().length} other sites are searched when their turn comes.`)
  })

  it('a site plain code could not read before its turn keeps its last result, is not retried with a model and has its turn as before', async () => {
    const browser = paidSearches()
    await start(browser, { PEOPLE_SEARCH_AI: 'on' })
    await startScan(h.deps, me, 'manual')
    await drain()
    await later(60)
    h.deps.env = { ...h.deps.env, mode: 'cloud' }
    browser.searchScript = (req) => (req.useAi === false ? { outcome: 'failed', model: '', steps: 0 } : { outcome: 'none', costUsd: 0.06, model: 'vision', steps: 9 })
    const t = Date.now()
    await startScan(h.deps, me, 'manual')
    await drain()
    expect((await h.deps.store.latestSiteResults(me)).every((r) => r.outcome === 'none')).toBe(true)
    expect(await scheduleScans(h.deps, Date.now() + DAY)).toBe(0)
    await later(30)
    expect(await scheduleScans(h.deps)).toBe(1)
    await drain()
    expect((await paidSince(t)).length).toBe(scanSites().length)
  })

  it('a changed name starts every site again', async () => {
    const browser = paidSearches()
    await start(browser, { PEOPLE_SEARCH_AI: 'on' })
    await startScan(h.deps, me, 'manual')
    await drain()
    await later(1)
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Newname', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
    expect((await drain()).sitesTotal).toBe(scanSites().length)
  })

  it('a site that waited for room is searched when there is room, however long after the scan', async () => {
    const browser = paidSearches()
    await start(browser, { PEOPLE_SEARCH_AI: 'on', SPEND_CAP_MONTH_USD: '0.9', SPEND_CAP_SCAN_SHARE: '0.5' })
    await startScan(h.deps, me, 'manual')
    await drain()
    const waited = (await h.deps.store.latestSiteResults(me)).filter((r) => r.outcome === POSTPONED).map((r) => r.siteId)
    // Six days on, outside the few days in which a failed search is retried, the cap has room (say it was raised).
    await h.deps.db.$client`delete from spend where user_id = ${me}`
    expect(await scheduleScans(h.deps, Date.now() + 6 * DAY)).toBe(1)
    expect((await drain()).trigger).toBe('retry')
    const after = await h.deps.store.latestSiteResults(me)
    expect(after.filter((r) => waited.includes(r.siteId) && r.outcome !== POSTPONED)).toHaveLength(8)
    // Still bounded: a few retry scans per full scan, as for failed sites.
    let retries = 1
    for (const days of [6.2, 6.4, 6.6, 6.8]) {
      await h.deps.db.$client`delete from spend where user_id = ${me}`
      await h.deps.db.$client`update people_search_results set at = at - ${DAY} where user_id = ${me}`
      const queued = await scheduleScans(h.deps, Date.now() + days * DAY)
      retries += queued
      if (queued) await drain()
    }
    expect(retries).toBe(MAX_RETRY_SCANS)
    // A week after the scan the sites still waiting get a scan of their own.
    await h.deps.db.$client`delete from spend where user_id = ${me}`
    expect(await scheduleScans(h.deps, Date.now() + 7 * DAY)).toBe(1)
    expect((await drain()).trigger).toBe('scheduled')
  })

  it('the free audit never calls a model, even when listings are unclear', async () => {
    // Spokeo is one of the sites plain code reads. Two namesakes elsewhere in the state: unclear.
    const spokeo = (slug: string, city: string): SearchCandidate => ({ ...cand(slug, { locations: [`${city}, CA`] }), listingUrl: `https://www.spokeo.com/Jordan-Testperson/California/${slug}` })
    const browser = createFakeBrowser(undefined, (req) => (req.url.startsWith('https://www.spokeo.com/') ? { outcome: 'found', steps: 0, candidates: [spokeo('p1', 'Fresno'), spokeo('p2', 'Chico')] } : { outcome: 'none', steps: 0 })) // code read them: no model steps
    await start(browser, { OPENROUTER_API_KEY: 'x' }) // beta: nobody has bought a plan, so this is the free audit
    const model = scriptedModel()
    model.queue(call('open_listings', { ids: ['L1'] }))
    h.deps.harness = model.harness
    await startScan(h.deps, me, 'manual')
    expect((await drain()).trigger).toBe('audit')
    expect((await h.deps.store.listListings(me)).some((l) => l.verdict === 'possible')).toBe(true)
    expect(model.requests).toHaveLength(0)
    expect(await spend()).toEqual([])
  })

  it('listing research on a paid scan is in the ledger as research', async () => {
    const browser = createFakeBrowser(undefined, (req) => (onBad(req.url) ? { outcome: 'found', model: '', steps: 0, candidates: [cand('a', { locations: ['Fresno, CA'] })] } : { outcome: 'none', model: '', steps: 0 }))
    await start(browser, { PEOPLE_SEARCH_AI: 'on' })
    const model = scriptedModel()
    model.queue({ text: 'done', costUsd: 0.004 })
    h.deps.harness = model.harness
    const scanId = (await startScan(h.deps, me, 'manual'))!
    await drain()
    expect(await spend()).toMatchObject([{ kind: 'research', micro_usd: '4000', ref: scanId }])
  })

  it('a failed site is retried a few times after the full scan, then left until the next one', async () => {
    const browser = createFakeBrowser(undefined, (req) => (onBad(req.url) ? { outcome: 'failed' } : { outcome: 'none' }))
    await start(browser, { PEOPLE_SEARCH_AI: 'on' })
    await startScan(h.deps, me, 'manual')
    await drain()
    const now = Date.now()
    let retries = 0
    // Four daily ticks inside the window: the old rule would retry on each of them.
    for (const at of [1 * DAY, 2 * DAY, 3 * DAY, 3.9 * DAY]) {
      const queued = await scheduleScans(h.deps, now + at)
      retries += queued
      if (queued) expect((await drain()).trigger).toBe('retry')
    }
    expect(retries).toBe(MAX_RETRY_SCANS)
    expect(MAX_RETRY_SCANS).toBe(3)
  })

  it('the page of their city is asked however few people the page of the whole country showed, unless that one said nobody', async () => {
    const other = (n: number): SearchCandidate => ({ listingUrl: `https://www.spokeo.com/p/${n}`, name: 'Sam Other', age: 50, locations: ['Reno, NV'], relatives: [], phones: [], screenshot: null })
    for (const [listed, pages] of [[1, 2], [5, 2], [30, 2], [0, 1]] as const) {
      const browser = createFakeBrowser(undefined, () => (listed ? { outcome: 'found', steps: 0, candidates: Array.from({ length: listed }, (_, i) => other(i)) } : { outcome: 'none', steps: 0 }))
      await start(browser, { PEOPLE_SEARCH_AI: 'on' })
      await startScan(h.deps, me, 'manual', ['spokeo'])
      await drain()
      expect(browser.searches.filter((s) => !s.readUrls).length, `${listed} listed`).toBe(pages)
      if (listed) await h.close()
    }
  })

  it('a page of their city that could not be read is said, and the site does not count as one without a match', async () => {
    const cityPage = (url: string) => new URL(url).pathname.split('/').length > 2
    const browser = createFakeBrowser(undefined, (req) => (cityPage(req.url) ? { outcome: 'failed', why: 'no_answer', steps: 0 } : { outcome: 'found', steps: 0, candidates: [{ listingUrl: 'https://www.spokeo.com/p/1', name: 'Sam Other', age: 50, locations: ['Reno, NV'], relatives: [], phones: [], screenshot: null }] }))
    await start(browser, { PEOPLE_SEARCH_AI: 'on' })
    await startScan(h.deps, me, 'manual', ['spokeo'])
    await drain()
    const r = (await h.call('GET', '/api/people-search')).json as PeopleSearchReport
    const row = r.sites.find((s) => s.siteId === 'spokeo')!
    const city = browser.searches.find((s) => cityPage(s.url))!.inputs
    const label = `${city.fullName} in ${city.city}, ${city.state}`
    expect(row).toMatchObject({ status: 'not_found', unanswered: [label], searched: [city.fullName] })
    expect(row.note).toBe(`No match for ${city.fullName}. No answer for ${label}. So this site is only partly searched.`)
    expect(r.totals.notFound).toBe(0)
  })

  it('the retry window is counted from the full scan and ends', async () => {
    const browser = createFakeBrowser(undefined, (req) => (onBad(req.url) ? { outcome: 'failed' } : { outcome: 'none' }))
    await start(browser, { PEOPLE_SEARCH_AI: 'on' })
    await startScan(h.deps, me, 'manual')
    await drain()
    expect(await scheduleScans(h.deps, Date.now() + 5 * DAY)).toBe(0)
  })

  it('a site that cannot be searched with the profile is not a failure: no retry, no mark against the site, and the report says why', async () => {
    const browser = createFakeBrowser(undefined, () => ({ outcome: 'none' }))
    await start(browser, { PEOPLE_SEARCH_AI: 'on' }, {}) // no city or state on file
    await startScan(h.deps, me, 'manual')
    await drain()
    const results = await h.deps.store.latestSiteResults(me)
    const skipped = results.filter((r) => r.outcome === NOT_SEARCHABLE)
    expect(skipped.length).toBeGreaterThan(0)
    expect(results.every((r) => r.outcome === 'none' || r.outcome === NOT_SEARCHABLE)).toBe(true)
    expect(browser.searches).toHaveLength(scanSites().length - skipped.length)
    const row = (await report()).sites.find((s) => s.siteId === skipped[0]!.siteId)!
    expect(row).toMatchObject({ status: 'skipped' })
    expect(row.note).toContain('needs a detail your profile does not have')
    expect(await scheduleScans(h.deps, Date.now() + DAY)).toBe(0)
    // Even four in a row for one person say nothing about the site.
    for (let i = 0; i < 4; i++) await h.deps.store.addSiteResult(me, `scan${i}`, 'some-site', { outcome: NOT_SEARCHABLE, candidates: 0, notes: '', finalUrl: null, screenshot: null })
    expect([...(await h.deps.store.deadEnds()).sites]).toEqual([])
  })

  it('a free account is not re-scanned on a schedule; it is when the person comes back a month later', async () => {
    const browser = createFakeBrowser(undefined, () => ({ outcome: 'none' }))
    await start(browser, { BILLING_MODE: 'live', REVENUECAT_WEBHOOK_AUTH: 'Bearer x' })
    await startScan(h.deps, me, 'manual')
    expect((await drain()).trigger).toBe('audit')
    const later = Date.now() + FRESH_AUDIT_MS + HOUR
    expect(await scheduleScans(h.deps, later)).toBe(0)
    // Back within the month: nothing. Back after it: one fresh audit, and only one.
    expect(await rescanOnVisit(h.deps, me, Date.now() + 29 * DAY)).toBe(false)
    expect(await rescanOnVisit(h.deps, me, later)).toBe(true)
    expect(await rescanOnVisit(h.deps, me)).toBe(false) // it is queued: opening the page again starts nothing
    expect((await drain()).trigger).toBe('audit')
  })

  it('a plan that includes removal gets its next scan three months after the last', async () => {
    const browser = createFakeBrowser(undefined, () => ({ outcome: 'none' }))
    await start(browser) // beta: everyone has removal
    await startScan(h.deps, me, 'manual')
    await drain()
    expect((await report()).nextScanAt! - Date.now()).toBeGreaterThan(88 * DAY)
    expect(await scheduleScans(h.deps, Date.now() + 80 * DAY)).toBe(0)
    const later = Date.now() + 90 * DAY + HOUR
    expect(await rescanOnVisit(h.deps, me, later)).toBe(false) // the daily tick does it
    expect(await scheduleScans(h.deps, later)).toBe(1)
  })

  it('a scan waiting in line is shown as running, never as failed; one that ran too long is failed', async () => {
    const browser = createFakeBrowser(undefined, () => ({ outcome: 'none' }))
    await start(browser)
    const scanId = (await startScan(h.deps, me, 'manual'))!
    expect((await h.deps.store.latestScan(me))!.status).toBe('queued')
    expect((await report()).scan).toMatchObject({ id: scanId, status: 'running' })
    // Three hours in the queue behind other people's scans.
    await h.deps.store.updateScan(me, scanId, { startedAt: Date.now() - 3 * HOUR })
    expect((await report()).scan).toMatchObject({ status: 'running' })
    expect((await h.call('POST', '/api/people-search/scan')).status).toBe(409)
    expect(await scheduleScans(h.deps)).toBe(0)
    // The job begins: the clock starts again from here.
    const done = await drain()
    expect(done.status).toBe('done')
    expect(done.startedAt).toBeGreaterThan(Date.now() - HOUR)
    // A scan that really ran for three hours is dead.
    await h.deps.store.updateScan(me, scanId, { startedAt: Date.now() - 5 * HOUR })
    const stuck = await h.deps.store.createScan(me, { trigger: 'manual', mode: 'dry_run', sitesTotal: 1 })
    await h.deps.store.updateScan(me, stuck, { status: 'running', startedAt: Date.now() - 3 * HOUR })
    expect((await report()).scan).toMatchObject({ id: stuck, status: 'failed' })
  })
})
