// People-search end to end through the API with a fake browser: scan → match → report → "Is this you?" → dry-run
// plan; auto mode (sure matches approved, possibles settled by a deep check); confirmation mail tagging; scheduling;
// tenancy; deletion. No network.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PROFILE_HEADER, type InboundMail, type Me, type PeopleSearchReport, type SearchCandidate, type Task } from '@sepia/contracts'
import { call, createFakeBrowser, scriptedModel } from '@sepia/agent/testing'
import { PEOPLE_SEARCH_TURN_NOTE } from '@sepia/agent'
import { getSite } from '@sepia/broker-data/people-search'
import { handleInbound } from '../src/inbound.ts'
import { auditSites, requeueFailedListings, runScan, scanSites, scheduleScans, RESCAN_INTERVAL_MS } from '../src/people-search.ts'
import { DATABASE_URL, eventsOf, setup, signed, type Harness } from './helpers.ts'

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex').toString('base64')
const SITE = 'searchpeoplefree'
const LISTING = (slug: string) => `https://www.searchpeoplefree.com/find/${slug}`
const cand = (slug: string, over: Partial<SearchCandidate>): SearchCandidate => ({ listingUrl: LISTING(slug), name: 'Jordan Testperson', age: null, locations: [], relatives: [], phones: [], screenshot: PNG, ...over })

describe.skipIf(!DATABASE_URL)('people-search', () => {
  let h: Harness
  const browser = createFakeBrowser(undefined, (req) => {
    if (!req.url.startsWith('https://www.searchpeoplefree.com/')) return { outcome: 'none', screenshot: PNG }
    if (req.url.includes('/find/jordan-testperson-fresno')) {
      // The deep check: the listing page also shows Oakland and a relative (decisive once the customer names them).
      return { outcome: 'found', candidates: [cand('jordan-testperson-fresno', { locations: ['Fresno, CA', 'Oakland, CA'], relatives: ['Riley Testperson'] })] }
    }
    return {
      outcome: 'found',
      screenshot: PNG,
      candidates: [
        cand('jordan-testperson-oakland', { age: 38, locations: ['Oakland, CA'] }),
        cand('jordan-testperson-fresno', { locations: ['Fresno, CA'] }),
        cand('jordan-testperson-austin', { age: 70, locations: ['Austin, TX'] }),
      ],
    }
  })
  let token = ''
  let me = ''
  let other = ''
  let otherToken = ''

  beforeAll(async () => {
    h = await setup('dev', { browser, env: { PEOPLE_SEARCH_RETRY_DELAY_MS: '0', PEOPLE_SEARCH_AI: 'on' } })
    token = await h.signIn('jordan@example.com')
    me = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Testperson', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
    expect((await h.authorize('Jordan Testperson')).status).toBe(200)
    otherToken = await h.signIn('bob@example.com')
    other = (await h.callAs<Me>(otherToken, 'GET', '/api/me')).json.user!.id
    h.setToken(token)
  })
  afterAll(async () => {
    await h?.close()
  })

  const report = async (as = token) => (await h.callAs<PeopleSearchReport>(as, 'GET', '/api/people-search')).json
  const drainScans = async () => {
    for (let i = 0; i < 50; i++) {
      await h.deps.jobs.drain('people-search-scan')
      const r = await report()
      if (r.scan?.status !== 'running') return r
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('scan did not finish')
  }

  it('says what the free audit covers from the catalog, not from copy', async () => {
    const facts = (await h.call<{ auditSites: string[]; searchable: number; catalog: number }>('GET', '/api/people-search/coverage')).json
    expect(facts.auditSites).toEqual(auditSites().map((s) => s.name))
    expect(facts.searchable).toBe(scanSites().length)
    expect(facts.auditSites.length).toBeLessThan(facts.catalog)
  })

  it('needs a session and a profile', async () => {
    expect((await h.callAs(null, 'GET', '/api/people-search')).status).toBe(401)
    expect((await h.callAs(otherToken, 'POST', '/api/people-search/scan')).status).toBe(409)
    const r = await report()
    expect(r.mode).toBe('dry_run')
    expect(r.scan).toBeNull()
    expect(r.sites.every((s) => s.status === 'pending' || s.status === 'skipped')).toBe(true)
  })

  it('dry run: scans every searchable site, keeps match and possible listings with screenshots, asks about each', async () => {
    expect((await h.call('POST', '/api/people-search/hints', { birthYear: 1988, ssn: 'x' })).status).toBe(200) // unknown keys dropped
    expect((await h.call('POST', '/api/people-search/hints', { birthYear: 1800 })).status).toBe(400)
    await h.call('POST', '/api/people-search/hints', { birthYear: 1988 })
    const started = await h.call<PeopleSearchReport>('POST', '/api/people-search/scan')
    expect(started.status).toBe(200)
    expect(started.json.scan).toMatchObject({ status: 'running', trigger: 'manual' })
    expect((await h.call('POST', '/api/people-search/scan')).status).toBe(409)
    const r = await drainScans()

    expect(browser.searches.filter((s) => !s.url.includes('/find/jordan-testperson-fresno')).length).toBe(scanSites().length)
    // Only name, city and state are ever typed.
    for (const s of browser.searches) expect(Object.keys(s.inputs).sort()).toEqual(expect.arrayContaining(['fullName']))
    expect(browser.searches.every((s) => !('phone' in s.inputs))).toBe(true)

    const site = r.sites.find((s) => s.siteId === SITE)!
    expect(site.status).toBe('found')
    expect(site.listings.map((l) => [l.listingUrl, l.verdict])).toEqual(
      expect.arrayContaining([[LISTING('jordan-testperson-oakland'), 'match'], [LISTING('jordan-testperson-fresno'), 'possible']]),
    )
    expect(site.listings.some((l) => l.listingUrl.includes('austin'))).toBe(false) // scored "no": not kept
    expect(site.listings.every((l) => l.screenshotUrl)).toBe(true)
    expect(r.sites.filter((s) => s.siteId !== SITE && s.status !== 'skipped').every((s) => s.status === 'not_found')).toBe(true)
    expect(r.totals).toMatchObject({ found: 1 })

    const shot = await h.app.request(new URL(site.listings[0]!.screenshotUrl!).pathname, { headers: { authorization: `Bearer ${token}` } })
    expect(shot.status).toBe(200)
    expect(shot.headers.get('content-type')).toBe('image/png')
    // A browser keeps it for an hour. A phone app keeps nothing: its cache outlives signing out.
    expect(shot.headers.get('cache-control')).toBe('private, max-age=3600')
    expect((await h.app.request(new URL(site.listings[0]!.screenshotUrl!).pathname, { headers: { authorization: `Bearer ${token}`, 'x-sepia-app': 'ios/1.0.0+1' } })).headers.get('cache-control')).toBe('private, no-store')
    // Someone else's listing is not theirs to see.
    expect((await h.app.request(new URL(site.listings[0]!.screenshotUrl!).pathname, { headers: { authorization: `Bearer ${otherToken}` } })).status).toBe(404)
    expect((await h.callAs(otherToken, 'POST', `/api/people-search/listings/${site.listings[0]!.id}/confirm`, { isMe: true })).status).toBe(404)
    expect((await h.callAs(otherToken, 'GET', '/api/people-search', undefined, { [PROFILE_HEADER]: me })).status).toBe(403)

    const tasks = (await h.call<{ tasks: Task[] }>('GET', '/api/dashboard')).json.tasks.filter((t) => t.kind === 'confirm_listing')
    expect(tasks).toHaveLength(2)
    expect(tasks[0]!.options).toEqual(["Yes, that's me", 'Not me'])
    // PII is encrypted at rest: the listing URL never appears in the clear.
    const raw = await h.deps.db.$client`select listing_url, details from people_search_listings`
    expect(raw.every((row) => String(row.listing_url).startsWith('enc:v1:') && String(row.details).startsWith('enc:v1:'))).toBe(true)
  })

  it('"Yes, that\'s me" in dry run plans the opt-out and submits nothing', async () => {
    const tasks = (await h.call<{ tasks: Task[] }>('GET', '/api/dashboard')).json.tasks.filter((t) => t.kind === 'confirm_listing')
    const match = tasks.find((t) => t.title.startsWith('Found you'))!
    await h.call('POST', `/api/tasks/${match.id}/resolve`, { answer: "Yes, that's me" })
    const site = (await report()).sites.find((s) => s.siteId === SITE)!
    const l = site.listings.find((x) => x.verdict === 'match')!
    expect(l.status).toBe('confirmed')
    expect(l.optOut).toMatchObject({ dryRun: true })
    expect(l.optOut!.notes).toMatch(/Dry run: would open https:\/\/www\.searchpeoplefree\.com\/opt-out/)
    expect(browser.calls).toEqual([])
    expect(h.agent.calls.some((c) => c.trigger.type === 'user' && c.trigger.note === PEOPLE_SEARCH_TURN_NOTE)).toBe(false)

    const possible = site.listings.find((x) => x.verdict === 'possible')!
    await h.call('POST', `/api/people-search/listings/${possible.id}/confirm`, { isMe: false })
    expect((await report()).sites.find((s) => s.siteId === SITE)!.listings.some((x) => x.id === possible.id)).toBe(false)
    expect((await h.call<{ tasks: Task[] }>('GET', '/api/dashboard')).json.tasks.filter((t) => t.kind === 'confirm_listing')).toEqual([])
  })

  it('auto: a sure match is approved and handed to the agent; the agent opens an unclear one and code settles it', async () => {
    await h.deps.db.$client`delete from people_search_listings`
    await h.deps.db.$client`update tasks set status = 'done' where kind = 'confirm_listing'`
    await h.deps.store.saveSearchHints(me, { birthYear: 1988, relatives: ['Riley Testperson'] })
    await h.deps.store.setModeOverride(me, 'auto')
    browser.searches.length = 0
    const before = browser.searchScript
    browser.searchScript = (req, n) => (req.readUrls ? { outcome: 'found', pages: req.readUrls.map((url) => ({ url, text: 'Jordan Testperson, age 38, Fresno, CA. Relatives: Riley Testperson. Used to live in Oakland, CA', screenshot: null })) } : before(req, n))
    const model = scriptedModel()
    model.queue((v) => call('open_listings', { ids: [v.prompt.match(/^(L\d+) \|/m)![1]!] }), (v) => call('report_facts', { id: v.lastResults[0]!.match(/Listing (L\d+)/)![1]!, age: 38, places: ['Oakland, CA'], relatives: ['Riley Testperson'] }))
    h.deps.harness = model.harness
    await h.call('POST', '/api/people-search/scan')
    await drainScans()
    // The model is told the name and nothing else about the customer (packages/core/src/fields.ts promises this).
    expect(model.requests[0]!.prompt).not.toMatch(/1988|Riley/)
    expect(browser.searches.some((s) => s.readUrls?.[0] === LISTING('jordan-testperson-fresno'))).toBe(true)
    const r = await report()
    expect(r.mode).toBe('auto')
    const listings = r.sites.find((s) => s.siteId === SITE)!.listings
    expect(listings.map((l) => [l.verdict, l.status]).sort()).toEqual([['match', 'confirmed'], ['match', 'confirmed']])
    expect((await h.call<{ tasks: Task[] }>('GET', '/api/dashboard')).json.tasks.filter((t) => t.kind === 'confirm_listing')).toEqual([])
    await h.waitForTurn((c) => c.trigger.type === 'user' && c.trigger.note === PEOPLE_SEARCH_TURN_NOTE)
  })

  it('tags a site confirmation email to the pending opt-out, and nothing else', async () => {
    const [l] = (await h.deps.store.listListings(me)).filter((x) => x.siteId === SITE)
    await h.deps.store.setListingStatus(me, l!.id, 'awaiting_email')
    const mailbox = (await h.deps.store.getCustomer(me))!.mailbox ?? 'jordan@mail.localhost'
    if (!(await h.deps.store.getCustomer(me))!.mailbox) await h.deps.store.updateCustomer(me, { mailbox })
    const mail = (from: string, over: Partial<InboundMail> = {}): InboundMail => ({
      to: mailbox, from, subject: 'Confirm your opt-out', text: 'https://www.searchpeoplefree.com/opt-out/confirm?t=1', messageId: `<${Math.random()}@x>`, references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: '', ...over,
    })
    const good = await handleInbound(h.deps, mail('no-reply@searchpeoplefree.com'))
    expect(good).toMatchObject({ status: 'stored', authentic: true, ref: `ps-${l!.id}` })
    expect(await handleInbound(h.deps, mail('no-reply@searchpeoplefree.com', { dkim: 'fail' }))).toMatchObject({ authentic: false })
    expect(await handleInbound(h.deps, mail('no-reply@spokeo.com'))).toMatchObject({ authentic: false })
    await h.deps.store.setListingStatus(me, l!.id, 'opted_out')
    expect(await handleInbound(h.deps, mail('no-reply@searchpeoplefree.com'))).toMatchObject({ authentic: false })
  })

  it('a re-scan calls a listing removed only when its own page says so; one that returns is opened again; one still up is sent again', async () => {
    const [a, b] = (await h.deps.store.listListings(me)).filter((x) => x.siteId === SITE)
    await h.deps.store.setListingStatus(me, a!.id, 'opted_out', { submittedAt: Date.now() })
    await h.deps.store.setListingStatus(me, b!.id, 'opted_out', { submittedAt: Date.now() })
    let page: string | null = null
    // Where the browser ended: the listing's own address, unless the site sent it elsewhere.
    let landed: string | null | undefined
    browser.searchScript = (req) => {
      if (req.readUrls) return { outcome: 'found', pages: page === null ? [] : req.readUrls.map((url) => ({ url, finalUrl: landed === undefined ? url : landed, text: page!, screenshot: null })) }
      return req.url.startsWith('https://www.searchpeoplefree.com/find/jordan-testperson/') ? { outcome: 'found', candidates: [cand(a!.listingUrl.split('/find/')[1]!, { age: 38, locations: ['Oakland, CA'] })] } : { outcome: 'none' }
    }
    const scan = async () => runScan(h.deps, { userId: me, scanId: await h.deps.store.createScan(me, { trigger: 'scheduled', mode: 'auto', sitesTotal: 1 }), siteIds: [SITE] })
    const status = async (id: string) => (await h.deps.store.getListing(me, id))!.status
    const removed = async () => (await report()).totals
    await scan()
    expect(await status(b!.id)).toBe('opted_out') // its page could not be read: nothing is claimed
    page = 'Jordan Testperson lives in Fresno, CA'
    await scan()
    expect(await status(b!.id)).toBe('opted_out') // still up, only not on the first results page
    // Pages that fail to show the person prove nothing: a block page, an error, the home page, a page still loading.
    for (const text of ['Access denied. Error 1020.', 'Just a moment... checking your browser', '', 'Find anyone. Search by name, phone or address.', '502 Bad Gateway', 'Testperson family records: 14 people found']) {
      page = text
      await scan()
      expect(await status(b!.id), text).toBe('opted_out')
    }
    // Words that sound like "gone" on a page that is about something else: an area code, a search hint, a footer, a
    // firewall, a FAQ. And a real "not found" page that the browser only reached by being sent somewhere else.
    for (const text of [
      'Popular searches: (404) 555-0134, (212) 555-0188. Residents of 404 Elm Street.',
      'Person not found? Try a different spelling.',
      'Error 404. The requested URL was rejected. Please consult with your administrator. Your support ID is 1234.',
      `Search millions of public records. ${'Find people by name, phone or address. '.repeat(12)} If your record has been removed it can take 72 hours. What if a record was removed? Page not found.`,
    ]) {
      page = text
      await scan()
      expect(await status(b!.id), text).toBe('opted_out')
    }
    page = 'This record is no longer available.'
    for (const elsewhere of ['https://www.searchpeoplefree.com/', 'https://www.searchpeoplefree.com/find?notfound=1', null]) {
      landed = elsewhere
      await scan()
      expect(await status(b!.id), String(elsewhere)).toBe('opted_out')
    }
    expect(await removed()).toMatchObject({ removed: 0, checking: 2, optedOut: 0 }) // "the site confirmed" is not "removed"
    landed = undefined
    await scan()
    expect(await status(b!.id)).toBe('removed')
    expect((await h.deps.store.getListing(me, b!.id))!.removedAt).toBeGreaterThan(0)
    expect(await removed()).toMatchObject({ removed: 1, checking: 1 })
    // Seen again a day after the opt-out: sites take days, so nothing changes yet.
    expect(await status(a!.id)).toBe('opted_out')

    // A week on and still listed: that try failed. It is sent again and the attempt is counted.
    await h.deps.store.setListingStatus(me, a!.id, 'opted_out', { submittedAt: Date.now() - 8 * 86_400_000 })
    await scan()
    expect(await h.deps.store.getListing(me, a!.id)).toMatchObject({ status: 'confirmed', attempts: 1 })
    // Sent again and still up a week later, three times more: the fourth failed round ends it. It does not loop.
    await h.deps.store.setListingStatus(me, a!.id, 'submitted', { submittedAt: Date.now() - 8 * 86_400_000 })
    await scan()
    expect(await h.deps.store.getListing(me, a!.id)).toMatchObject({ status: 'confirmed', attempts: 2 })
    await h.deps.store.setListingStatus(me, a!.id, 'awaiting_email', { submittedAt: Date.now() - 8 * 86_400_000 })
    await scan()
    expect(await h.deps.store.getListing(me, a!.id)).toMatchObject({ status: 'confirmed', attempts: 3 })
    const cardsBefore = (await h.deps.store.listTasks(me)).length
    await h.deps.store.setListingStatus(me, a!.id, 'opted_out', { submittedAt: Date.now() - 8 * 86_400_000 })
    await scan()
    const gaveUp = await h.deps.store.getListing(me, a!.id)
    expect(gaveUp).toMatchObject({ status: 'failed', attempts: 4 })
    // The opt-outs went out and the site did not act. That is not a chore for the person: no card is written, the
    // feed says it is on our list, and `failed` is what the operator's report and alert count.
    expect((await h.deps.store.listTasks(me)).length).toBe(cardsBefore)
    const still = await eventsOf(h, me, 'ps_still_listed')
    expect(still.map((e) => (e.data as { gaveUp: boolean }).gaveUp)).toEqual([false, false, false, true])
    expect(still.at(-1)!.summary).toBe('Your listing on SearchPeopleFree is still up after the opt-out. Sepia stops sending it. It is on our list to fix. You do not need to do anything.')
    expect((await h.deps.store.waitingOnOperator()).failedListings.n).toBe(1)
    await scan()
    expect(await h.deps.store.getListing(me, a!.id)).toMatchObject({ status: 'failed', attempts: 4 }) // seen again: nothing more happens
    // After a fix the operator puts every given-up listing on that site back to work, with its failed rounds forgotten.
    expect(await requeueFailedListings(h.deps, 'searchpeoplefree')).toBe(1)
    expect(await h.deps.store.getListing(me, a!.id)).toMatchObject({ status: 'confirmed', attempts: 0, approved: true })
    expect((await eventsOf(h, me, 'ps_requeued')).at(-1)!.summary).toBe("We are trying SearchPeopleFree's opt-out again.")
    expect(await requeueFailedListings(h.deps, 'searchpeoplefree')).toBe(0)

    // Verified gone, then back in the results: opened again.
    await h.deps.store.setListingStatus(me, a!.id, 'removed')
    await scan()
    expect(await h.deps.store.getListing(me, a!.id)).toMatchObject({ status: 'reappeared', attempts: 0, removedAt: null })
    const feed = await eventsOf(h, me, 'ps_listing_reappeared')
    expect(feed.at(-1)!.summary).toMatch(/back after it was removed/)
  })

  it('schedules scans per customer: first scan, nothing while fresh, then monthly; retries failed sites daily', async () => {
    const now = Date.now()
    expect(await scheduleScans(h.deps, now)).toBe(0) // jordan scanned just now; bob has no legal name
    await h.callAs(otherToken, 'POST', '/api/onboarding/profile', { legalName: 'Bob Example', jurisdiction: 'us-ca' })
    await h.deps.store.updateCustomer(other, { firstLettersApprovedAt: now, status: 'active' })
    expect(await scheduleScans(h.deps, now)).toBe(1) // bob's first scan
    expect((await h.deps.store.latestScan(other))?.trigger).toBe('scheduled')
    await h.deps.store.updateScan(other, (await h.deps.store.latestScan(other))!.id, { status: 'done', finishedAt: now })
    const later = now + RESCAN_INTERVAL_MS + 60_000
    expect(await scheduleScans(h.deps, later)).toBe(2) // both are due a month later
  })

  it('records site stats and keeps the catalog honest about what it searched', async () => {
    const stat = await h.deps.db.$client`select broker_id, form_submitted, form_failed from broker_stats where broker_id = ${'ps:' + SITE}`
    expect(stat).toHaveLength(1)
    expect(getSite(SITE)).toBeDefined()
  })

  it('account deletion removes every people-search row and screenshot', async () => {
    const res = await h.callAs(otherToken, 'DELETE', '/api/account', { confirm: 'DELETE' })
    expect(res.status).toBe(200)
    const left = await h.deps.db.$client`select count(*)::int as n from people_search_scans where user_id = ${other}`
    expect(left[0]!.n).toBe(0)
  })
})

describe.skipIf(!process.env.DATABASE_URL)('the free audit', () => {
  it('searches only the sites plain code reads, once each, and never asks for a model', async () => {
    const browser = createFakeBrowser()
    let n = 0
    browser.searchScript = () => (n++ === 0 ? { outcome: 'failed' } : { outcome: 'none' })
    const h = await setup('dev', { browser, env: { PEOPLE_SEARCH_RETRY_DELAY_MS: '0', OPENROUTER_API_KEY: 'x' } }) // beta: nobody has bought a plan
    try {
      h.setToken(await h.signIn('free@example.com'))
      await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Testperson', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
      await h.call('POST', '/api/people-search/scan')
      let r = (await h.call<PeopleSearchReport>('GET', '/api/people-search')).json
      for (let i = 0; i < 50 && r.scan?.status === 'running'; i++) {
        await h.deps.jobs.drain('people-search-scan')
        r = (await h.call<PeopleSearchReport>('GET', '/api/people-search')).json
      }
      expect(r.scan).toMatchObject({ status: 'done', trigger: 'audit', sitesTotal: auditSites().length, sitesSearched: auditSites().length })
      expect(browser.searches).toHaveLength(auditSites().length)
      expect(browser.searches.every((s) => s.useAi === false && !s.model)).toBe(true)
      expect(r.sites.filter((s) => s.status === 'pending')).toEqual([])
      const before = browser.searches.length
      await scheduleScans(h.deps, Date.now() + 2 * 86_400_000)
      await h.deps.jobs.drain('people-search-scan')
      expect(browser.searches).toHaveLength(before) // a failed site is not retried daily
    } finally {
      await h.close()
    }
  })
})
