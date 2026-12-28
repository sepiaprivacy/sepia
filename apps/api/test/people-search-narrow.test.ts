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
  const start = async (browser: FakeBrowser, env: Record<string, string> = {}, legalName = 'John Smith') => {
    h = await setup('self', { browser, env: { PEOPLE_SEARCH_RETRY_DELAY_MS: '0', ...env } })
    await h.call('POST', '/api/onboarding/profile', { legalName, jurisdiction: 'us-other', city: 'Chicago', region: 'IL', country: 'US' })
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
    expect((await eventsOf(h, 'local', 'ps_ruled_out')).map((e) => e.summary)).toEqual(['Your details ruled out 2 listings that do not fit you. They are no longer shown.'])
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

  const only411 = (candidates: () => SearchCandidate[]) => createFakeBrowser(undefined, (req) => (on411(req.url) ? { outcome: 'found', steps: 0, candidates: candidates() } : { outcome: 'none', steps: 0 }))
  const save = async (hints: Record<string, unknown>) => (await h.call<{ ruledOut: number }>('POST', '/api/people-search/hints', hints)).json.ruledOut
  const year = (age: number) => new Date().getUTCFullYear() - age

  it('saving details keeps a listing that only a sure match ties to the person, and does not call it ruled out', async () => {
    // A is sure. B is in a city nobody mentioned, and shows A's phone: without that link it is one of many strangers.
    // With a name this common, two different details of his make it sure: an earlier city and a relative.
    const a = cand('a', { age: 65, locations: ['Chicago, IL', 'Evanston, IL'], relatives: ['Jordan Brock'], phones: ['(312) 555-0142'] })
    const b = cand('b', { locations: ['Dallas, TX'], phones: ['312-555-0142'] })
    await start(only411(() => [a, b]))
    const hints = { birthYear: year(65), relatives: ['Jordan Brock'], pastCities: [{ city: 'Evanston', region: 'IL' }] }
    await save(hints)
    const verdicts = async () => (await report()).sites.find((s) => s.siteId === '411')!.listings.map((l) => [l.listingUrl.split('/').at(-1), l.verdict])
    await scan()
    expect(await verdicts()).toEqual([['a', 'match'], ['b', 'possible']])

    expect(await save(hints)).toBe(0) // the same details again
    expect(await save({ pastCities: [{ city: 'Evanston', region: 'IL' }, { city: 'Joliet', region: 'IL' }] })).toBe(0) // and one that says nothing about B
    expect(await verdicts()).toEqual([['a', 'match'], ['b', 'possible']])
    expect(await cards()).toHaveLength(2)
    expect(await eventsOf(h, 'local', 'ps_ruled_out')).toEqual([])
  })

  it('saving details does not make a guess sure because the namesakes the scan saw were not kept', async () => {
    const five = [20, 30, 40, 50, 65].map((age) => cand(`p${age}`, { name: 'Zebulon Quackenbush', age }))
    await start(only411(() => five), {}, 'Zebulon Quackenbush')
    const kept = async () => (await report()).sites.find((s) => s.siteId === '411')!.listings.map((l) => [l.age, l.verdict, l.reasons.at(-1)])
    const unsure = [[65, 'possible', 'Several people share this name, so city and age are not enough.']]
    await save({ birthYear: year(65) })
    await scan()
    expect(await kept()).toEqual(unsure)
    await save({ birthYear: year(65) })
    expect(await kept()).toEqual(unsure)
    // Taken out and put back: the new year is a change, and what the scan knew about the name still counts.
    await save({ birthYear: null })
    await save({ birthYear: year(65) })
    expect(await kept()).toEqual(unsure)
  })

  it('a wrong birth year hides listings, and the right one brings them back with their questions', async () => {
    const browser = only411(() => [cand('a', { age: 65 }), cand('b', { age: 64, relatives: ['Mary Smith'] })])
    await start(browser)
    await scan()
    const asked = browser.searches.length
    expect(await save({ birthYear: 1916 })).toBe(2)
    const site = (await report()).sites.find((s) => s.siteId === '411')!
    expect([site.status, site.listings]).toEqual(['not_found', []])
    expect((await report()).totals).toMatchObject({ found: 0, possible: 0 })
    expect(await cards()).toEqual([])
    expect(await save({ relatives: ['Mary Smith'] })).toBe(0) // still hidden, and not counted a second time
    expect(listed(await report())).toEqual([])

    expect(await save({ birthYear: year(65) })).toBe(0)
    expect(listed(await report()).sort()).toEqual(['a', 'b'])
    const back = await cards()
    expect(back).toHaveLength(2)
    expect(back.every((t) => t.body.includes('John Smith'))).toBe(true)
    expect(browser.searches).toHaveLength(asked)
  })

  it('the next scan of the site deletes what the details had hidden, or shows it again when it fits after all', async () => {
    let now = [cand('a', { age: 65 }), cand('b', { age: 65 }), cand('c', { age: 65 })]
    await start(only411(() => now))
    await scan()
    expect(await save({ birthYear: 1916 })).toBe(3)
    expect(await h.deps.store.listListings('local')).toHaveLength(3)
    now = [cand('a', { age: 65 }), cand('b', { age: new Date().getUTCFullYear() - 1916 })] // c is not in the results any more
    expect(listed(await scan())).toEqual(['b'])
    expect((await h.deps.store.listListings('local')).map((l) => l.listingUrl.split('/').at(-1))).toEqual(['b'])
    expect(await cards()).toHaveLength(1)
  })

  it('one that no scan finds again is deleted after the time a guess is kept, a likely one too', async () => {
    await start(only411(() => [cand('a', { age: 65, locations: ['Chicago, IL', 'Evanston, IL'], relatives: ['Jordan Brock'] })]))
    await save({ birthYear: year(65), relatives: ['Jordan Brock'], pastCities: [{ city: 'Evanston', region: 'IL' }] })
    expect((await scan()).sites.find((s) => s.siteId === '411')!.listings[0]!.verdict).toBe('match')
    // Another year, and nothing else that fits any more.
    expect(await save({ birthYear: 1916, relatives: null, pastCities: null })).toBe(1)
    expect(await h.deps.store.expireUnanswered(Date.now() + 1000)).toBe(1)
  })

  it('details given while the sites are being read count in that same scan', async () => {
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    let reading = () => {}
    const started = new Promise<void>((r) => (reading = r))
    const browser = only411(() => [cand('young', { age: 20 }), cand('old', { age: 65 })])
    const search = browser.search!.bind(browser)
    browser.search = async (req) => {
      reading()
      await held
      return search(req)
    }
    await start(browser)
    const done = scan()
    await started
    expect(await save({ birthYear: year(65) })).toBe(0)
    release()
    expect(listed(await done)).toEqual(['old'])
    expect((await h.deps.store.listListings('local')).map((l) => l.age)).toEqual([65])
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
