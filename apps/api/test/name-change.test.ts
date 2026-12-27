// A changed legal name and people-search: what was found under the old name is not treated as this person's any
// more (approvals dropped, cards closed, asked again), a scan started for the old name is ended and keeps nothing,
// and the search runs again for the new name. With a fake browser; no network.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createFakeBrowser } from '@sepia/agent/testing'
import type { Dashboard, Me, PeopleSearchReport, SearchCandidate, SearchRequest } from '@sepia/contracts'
import { runScan, scanSites, scheduleScans } from '../src/people-search.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const SITE = 'searchpeoplefree'
const LISTING = (slug: string) => `https://www.searchpeoplefree.com/find/${slug}`
const cand = (slug: string, over: Partial<SearchCandidate>): SearchCandidate => ({ listingUrl: LISTING(slug), name: 'Jordan Testperson', age: null, locations: [], relatives: [], phones: [], screenshot: null, ...over })

// Whole scans of 43 sites, several in one test: room for them on a busy machine, as in scan-cost.test.ts.
describe.skipIf(!DATABASE_URL)('a changed legal name and people-search', { timeout: 30_000 }, () => {
  let h: Harness
  let token = ''
  let me = ''
  /** Called at the start of every search, before the fake answers (a test changes the name from here). */
  let onSearch: (req: SearchRequest) => Promise<void> = async () => {}
  // The site lists people called Jordan Testperson, whatever name is searched for.
  const fake = createFakeBrowser(undefined, (req) => {
    if (!req.url.startsWith('https://www.searchpeoplefree.com/')) return { outcome: 'none' }
    return { outcome: 'found', candidates: [cand('jordan-testperson-oakland', { age: 38, locations: ['Oakland, CA'] }), cand('jordan-testperson-fresno', { locations: ['Fresno, CA'] })] }
  })
  const browser = {
    fill: fake.fill,
    search: async (req: SearchRequest) => {
      await onSearch(req)
      return fake.search(req)
    },
  }

  const report = async () => (await h.call<PeopleSearchReport>('GET', '/api/people-search')).json
  const site = async () => (await report()).sites.find((s) => s.siteId === SITE)!
  const cards = async () => (await h.call<Dashboard>('GET', '/api/dashboard')).json.tasks.filter((t) => t.kind === 'confirm_listing')
  const drainScans = async () => {
    for (let i = 0; i < 50; i++) {
      await h.deps.jobs.drain('people-search-scan')
      const r = await report()
      if (r.scan?.status !== 'running') return r
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('scan did not finish')
  }
  const rename = (legalName: string) => h.call<Me>('POST', '/api/onboarding/profile', { legalName, jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })

  beforeAll(async () => {
    h = await setup('dev', { browser, env: { PEOPLE_SEARCH_RETRY_DELAY_MS: '0', PEOPLE_SEARCH_AI: 'on', PEOPLE_SEARCH_MODE: 'approve', NAME_CHANGES_PER_90_DAYS: '5' } })
    token = await h.signIn('jordan@example.com')
    me = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await rename('Jordan Testperson')
    await h.call('POST', '/api/people-search/hints', { birthYear: 1988 })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('listings, approvals and cards found under the old name do not carry over; the new name is searched and asks again', async () => {
    await h.call('POST', '/api/people-search/scan')
    await drainScans()
    const found = (await site()).listings
    expect(found.map((l) => l.verdict).sort()).toEqual(['match', 'possible'])
    expect(await cards()).toHaveLength(2)
    // The person confirms one; the other card stays open.
    const oakland = found.find((l) => l.verdict === 'match')!
    await h.call('POST', `/api/people-search/listings/${oakland.id}/confirm`, { isMe: true })
    expect(await h.deps.store.getListing(me, oakland.id)).toMatchObject({ status: 'confirmed', approved: true })
    // One more, already sent to the site under the old name: history.
    const sent = (await h.deps.store.upsertListing(me, { siteId: SITE, listingUrl: LISTING('jordan-testperson-sent'), verdict: 'match', details: { name: 'Jordan Testperson', age: 38, locations: ['Oakland, CA'], relatives: ['Riley Testperson'], phones: [], reasons: ['Name matches.'] }, screenshot: null, scanId: (await h.deps.store.latestScan(me))!.id, now: Date.now() })).listing
    await h.deps.store.approveListing(me, sent.id, true)
    await h.deps.store.setListingStatus(me, sent.id, 'submitted')

    // The name is corrected to one the site's listings do not match.
    const searchesBefore = fake.searches.length
    expect((await rename('Morgan Elsewhere')).status).toBe(200)
    // At once, before any new scan: nothing found under the old name is approved or asked about.
    expect(await cards()).toEqual([])
    expect(await h.deps.store.getListing(me, oakland.id)).toMatchObject({ status: 'found', approved: false, verdict: 'possible', taskId: null, reasons: ['Found under the name this profile had before.'] })
    expect((await h.deps.store.listListings(me)).filter((l) => l.approved)).toEqual([])
    // What was sent stays on record as sent.
    expect(await h.deps.store.getListing(me, sent.id)).toMatchObject({ status: 'submitted', approved: false })
    expect((await site()).status).toBe('found') // the sent one is still shown, as history
    expect((await h.deps.store.listEvents(me, {})).some((e) => e.kind === 'ps_listings_reset')).toBe(true)

    // The search runs again for the new name, on its own.
    const r = await drainScans()
    expect(r.scan).toMatchObject({ status: 'done' })
    const again = fake.searches.slice(searchesBefore)
    expect(again.length).toBeGreaterThan(0)
    expect(again.every((s) => s.inputs.fullName === 'Morgan Elsewhere')).toBe(true)
    // The site's Jordans are not Morgan: nothing is confirmed, nothing asked, nothing due for the agent.
    expect(await cards()).toEqual([])
    expect((await h.deps.store.listListings(me)).filter((l) => l.approved)).toEqual([])

    // Back to the first name (the "typo" was the other way round): the listings are found again and asked about
    // again. The earlier "that's me" does not stand in for a fresh answer.
    expect((await rename('Jordan Testperson')).status).toBe(200)
    await drainScans()
    const asked = await cards()
    expect(asked).toHaveLength(2)
    expect(await h.deps.store.getListing(me, oakland.id)).toMatchObject({ status: 'found', approved: false, verdict: 'match', taskId: expect.any(String) })
    expect((await h.deps.store.listListings(me)).filter((l) => l.approved)).toEqual([])
    // A later scan does not ask a third time while the card is open.
    await h.call('POST', '/api/people-search/scan')
    await drainScans()
    expect(await cards()).toHaveLength(2)
  })

  it('a listing sent under the old name that comes back is asked about, not sent again', async () => {
    const [sent] = (await h.deps.store.listListings(me)).filter((l) => l.status === 'submitted')
    expect(sent).toMatchObject({ approved: false })
    const before = fake.searchScript
    fake.searchScript = (req, n) => (req.url.startsWith('https://www.searchpeoplefree.com/') && !req.readUrls ? { outcome: 'found', candidates: [cand('jordan-testperson-sent', { age: 38, locations: ['Oakland, CA'] })] } : before(req, n))
    await h.call('POST', '/api/people-search/scan')
    await drainScans()
    fake.searchScript = before
    const back = (await h.deps.store.getListing(me, sent!.id))!
    expect(back).toMatchObject({ status: 'found', approved: false, taskId: expect.any(String) })
    expect((await h.deps.store.listEvents(me, {})).some((e) => e.kind === 'ps_listing_reappeared')).toBe(false)
  })

  it('a scan still running when the name changes is ended and a new one searches the new name', async () => {
    expect((await h.call('POST', '/api/people-search/scan')).status).toBe(200)
    const old = (await h.deps.store.latestScan(me))!
    // Waiting in line or already searching: either way it was started for the old name.
    expect(['queued', 'running']).toContain(old.status)
    const searchesBefore = fake.searches.length

    expect((await rename('Jordan Testpersen')).status).toBe(200)
    expect((await h.deps.store.getScan(me, old.id))?.status).toBe('failed')
    const next = (await h.deps.store.latestScan(me))!
    expect(['queued', 'running']).toContain(next.status)
    expect(next.id).not.toBe(old.id)

    // Both jobs are on the queue. The old one does nothing; the new one searches the new name only.
    for (let i = 0; i < 50 && ['queued', 'running'].includes((await h.deps.store.getScan(me, next.id))?.status ?? ''); i++) {
      await h.deps.jobs.drain('people-search-scan')
      await new Promise((r) => setTimeout(r, 100))
    }
    expect((await h.deps.store.getScan(me, next.id))?.status).toBe('done')
    expect((await h.deps.store.getScan(me, old.id))?.status).toBe('failed')
    const searched = fake.searches.slice(searchesBefore).filter((s) => !s.readUrls)
    expect(searched).toHaveLength(scanSites().length)
    expect(searched.every((s) => s.inputs.fullName === 'Jordan Testpersen')).toBe(true)
  })

  it('a name changed while the agent is paused is searched at the next daily tick after resuming, not a month later', async () => {
    await h.call('POST', '/api/agent/pause')
    const before = (await h.deps.store.latestScan(me))!
    expect((await rename('Jordan Testperson')).status).toBe(200)
    // Paused: nothing is searched now.
    expect((await h.deps.store.latestScan(me))!.id).toBe(before.id)
    expect(await scheduleScans(h.deps)).toBe(0)
    await h.call('POST', '/api/agent/resume')
    expect(await scheduleScans(h.deps)).toBe(1)
    const next = (await h.deps.store.latestScan(me))!
    expect(next.id).not.toBe(before.id)
    await drainScans()
    // Searched once: the tick after that has nothing to do.
    expect(await scheduleScans(h.deps)).toBe(0)
  })

  it('a scan whose name changes while it is searching stops at the next site and keeps nothing', async () => {
    await h.deps.db.$client`delete from people_search_listings`
    await h.deps.db.$client`update tasks set status = 'dismissed' where kind = 'confirm_listing' and status = 'open'`
    const scanId = await h.deps.store.createScan(me, { trigger: 'manual', mode: 'approve', sitesTotal: scanSites().length })
    const searchesBefore = fake.searches.length
    let renamed = false
    onSearch = async () => {
      if (renamed) return
      renamed = true
      // Straight to the store: the scan must notice on its own, whatever changed the name.
      await h.deps.store.updateCustomer(me, { legalName: 'Somebody Else' })
    }
    await runScan(h.deps, { userId: me, scanId })
    onSearch = async () => {}

    expect((await h.deps.store.getScan(me, scanId))?.status).toBe('failed')
    // Only the searches already under way finished (two at a time); the other sites were never asked.
    expect(fake.searches.length - searchesBefore).toBeLessThanOrEqual(2)
    expect(await h.deps.store.listListings(me)).toEqual([])
    expect(await cards()).toEqual([])
  })
})
