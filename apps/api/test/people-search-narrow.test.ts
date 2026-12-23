// A common name brings back a wall of possible listings. What makes it passable without a model: the strongest first
// with the reason, details that rule listings out at once, and a scan that takes back what it no longer believes.
// And a self-hosted install with a model for letters but none for the browser: plain code reads what it can. No network.

import { afterEach, describe, expect, it } from 'vitest'
import type { Dashboard, Me, PeopleSearchReport, SearchCandidate } from '@sepia/contracts'
import { createFakeBrowser, type FakeBrowser } from '@sepia/agent/testing'
import { auditSites } from '../src/people-search.ts'
import { DATABASE_URL, eventsOf, setup, type Harness } from './helpers.ts'

const on411 = (url: string) => url.startsWith('https://www.411.com/')
const cand = (slug: string, over: Partial<SearchCandidate>): SearchCandidate => ({ listingUrl: `https://www.411.com/person-search/${slug}`, name: 'John Smith', age: null, locations: ['Chicago, IL'], relatives: [], phones: [], screenshot: null, ...over })

describe.skipIf(!DATABASE_URL)('many possible listings', { timeout: 30_000 }, () => {
  let h: Harness
  afterEach(async () => {
    await h?.close()
  })
  const start = async (browser: FakeBrowser, env: Record<string, string> = {}) => {
    h = await setup('self', { browser, env: { PEOPLE_SEARCH_RETRY_DELAY_MS: '0', ...env } })
    await h.call('POST', '/api/onboarding/profile', { legalName: 'John Smith', jurisdiction: 'us-other', city: 'Chicago', region: 'IL', country: 'US' })
  }
  const report = async () => (await h.call<PeopleSearchReport>('GET', '/api/people-search')).json
  const scan = async () => {
    expect((await h.call('POST', '/api/people-search/scan')).status).toBe(200)
    for (let i = 0; i < 100; i++) {
      await h.deps.jobs.drain('people-search-scan')
      const r = await report()
      if (r.scan?.status !== 'running') return r
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('scan did not finish')
  }
  const listed = (r: PeopleSearchReport) => r.sites.find((s) => s.siteId === '411')!.listings.map((l) => l.listingUrl.split('/').at(-1))

  const cards = async () => (await h.call<Dashboard>('GET', '/api/dashboard')).json.tasks.filter((t) => t.kind === 'confirm_listing')

  // In the order the site shows them: the one that is really his is last.
  const people = [cand('a', { age: 30 }), cand('b', { age: 88 }), cand('c', {}), cand('d', { age: 65, locations: ['Chicago, IL', 'Evanston, IL'], relatives: ['Mary Smith'] })]

  it('shows the strongest first, and new details re-order and rule out at once, without asking a site again', async () => {
    const browser = createFakeBrowser(undefined, (req) => (on411(req.url) ? { outcome: 'found', steps: 0, candidates: people } : { outcome: 'none', steps: 0 }))
    await start(browser)
    expect(listed(await scan())).toEqual(['a', 'b', 'c', 'd']) // nothing tells them apart yet
    const asked = browser.searches.length
    expect(await cards()).toHaveLength(4)

    // A past city: his own listing comes first, with the reason, and nobody is ruled out by it.
    expect((await h.call('POST', '/api/people-search/hints', { pastCities: [{ city: 'Evanston', region: 'IL' }] })).json).toEqual({ ok: true, ruledOut: 0 })
    let r = await report()
    expect(listed(r)).toEqual(['d', 'a', 'b', 'c'])
    expect(r.sites.find((s) => s.siteId === '411')!.listings[0]!.reasons).toContain('Lists a city you lived in (Evanston, IL).')

    // A birth year: the ages that do not fit are gone, with their questions. The one that shows no age stays.
    expect((await h.call('POST', '/api/people-search/hints', { birthYear: new Date().getUTCFullYear() - 65 })).json).toEqual({ ok: true, ruledOut: 2 })
    r = await report()
    expect(listed(r)).toEqual(['d', 'c'])
    expect(await cards()).toHaveLength(2)
    expect((await eventsOf(h, 'local', 'ps_ruled_out')).map((e) => e.summary)).toEqual(['Your details ruled out 2 listings that do not fit you. They were deleted here.'])
    expect(browser.searches).toHaveLength(asked)
  })

  it('details never touch a listing the person already answered', async () => {
    await start(createFakeBrowser(undefined, (req) => (on411(req.url) ? { outcome: 'found', steps: 0, candidates: people } : { outcome: 'none', steps: 0 })))
    const mine = (await scan()).sites.find((s) => s.siteId === '411')!.listings.find((l) => l.listingUrl.endsWith('/a'))!
    await h.call('POST', `/api/people-search/listings/${mine.id}/confirm`, { isMe: true })
    await h.call('POST', '/api/people-search/hints', { birthYear: new Date().getUTCFullYear() - 65 })
    expect(listed(await report())).toEqual(['a', 'd', 'c'])
  })

  it('a listing an earlier scan kept is taken back when the site now shows it is somebody else', async () => {
    let now = [cand('a', {}), cand('b', {})]
    await start(createFakeBrowser(undefined, (req) => (on411(req.url) ? { outcome: 'found', steps: 0, candidates: now } : { outcome: 'none', steps: 0 })))
    await h.call('POST', '/api/people-search/hints', { birthYear: 1961 })
    expect(listed(await scan())).toEqual(['a', 'b'])
    now = [cand('a', {}), cand('b', { age: 20 })]
    expect(listed(await scan())).toEqual(['a'])
  })

  it('with a model for letters and none for the browser, only the sites plain code reads are searched, once each', async () => {
    const browser = createFakeBrowser(undefined, () => ({ outcome: 'failed', steps: 0 }))
    await start(browser, { MODEL_BASE_URL: 'http://127.0.0.1:9/v1', AGENT_MODEL: 'local' })
    const r = await scan()
    expect(r.scan).toMatchObject({ trigger: 'audit', sitesTotal: auditSites().length })
    expect(browser.searches).toHaveLength(auditSites().length)
    expect(browser.searches.every((s) => s.useAi === false)).toBe(true)
  })

  it('does not search a site again when the browser service itself says it has no model', async () => {
    const browser = createFakeBrowser(undefined, () => ({ outcome: 'failed', reason: 'no_model_key', steps: 0 }))
    await start(browser, { PEOPLE_SEARCH_AI: 'on' })
    const r = await scan()
    expect(r.scan!.trigger).toBe('manual')
    expect(browser.searches).toHaveLength(r.scan!.sitesTotal)
    expect((await h.call<Me>('GET', '/api/me')).status).toBe(200)
  })
})
