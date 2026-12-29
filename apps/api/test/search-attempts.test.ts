// The record of every people-search search: each name, place and second try keeps its proof, encrypted, for the person
// it is about and nobody else, in the export and gone with the account. And what the outcomes lead to: a human check is
// not asked again, and "no results" never proves a removal. Fake browser, made-up people, no network.

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PROFILE_HEADER, type Me, type PeopleSearchReport, type SearchReport, type SearchProof, type SearchRequest } from '@sepia/contracts'
import { createFakeBrowser, type FakeBrowser, type SearchScript } from '@sepia/agent/testing'
import { NOT_SEARCHABLE, runScan, scheduleScans, startScan } from '../src/people-search.ts'
import { runRetention } from '../src/retention.ts'
import { unzip } from '../src/zip.ts'
import { DATABASE_URL, eventsOf, setup, type Harness } from './helpers.ts'

const DAY = 86_400_000
const SITE = 'spokeo'
const START = 'https://www.spokeo.com/'
let n = 0
/** A different picture every time, so that a hash can only belong to one of them. */
const picture = () => Buffer.from(`made-up picture ${++n}`).toString('base64')
const sha = (b64: string) => createHash('sha256').update(Buffer.from(b64, 'base64')).digest('hex')
const proof = (req: SearchRequest, over: Partial<SearchProof> = {}): SearchProof => ({
  startUrl: req.url,
  finalUrl: `${START}search?q=${encodeURIComponent(req.inputs.fullName)}`,
  pageTitle: `People named ${req.inputs.fullName}`,
  searchedName: req.inputs.fullName,
  searchedPlace: null,
  startedAt: 1_800_000_000_000,
  finishedAt: 1_800_000_009_000,
  answer: null,
  browser: 'agentcore',
  ...over,
})

describe.skipIf(!DATABASE_URL)('the record of every search', { timeout: 30_000 }, () => {
  let h: Harness
  let me = ''
  let token = ''
  let browser: FakeBrowser
  afterEach(async () => {
    await h?.close()
  })

  async function start(script: SearchScript, env: Record<string, string> = {}) {
    browser = createFakeBrowser(undefined, script)
    h = await setup('dev', { browser, env: { PEOPLE_SEARCH_RETRY_DELAY_MS: '0', PEOPLE_SEARCH_AI: 'on', ...env } })
    token = await h.signIn('jordan@example.com')
    me = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Avery Sample', jurisdiction: 'us-ca', city: 'Canton', region: 'OH' })
    await h.deps.store.updateCustomer(me, { status: 'active', firstLettersApprovedAt: Date.now() })
  }
  const scan = async (siteIds = [SITE], audit = false) => {
    const scanId = await h.deps.store.createScan(me, { trigger: audit ? 'audit' : 'scheduled', mode: 'approve', sitesTotal: siteIds.length })
    await runScan(h.deps, { userId: me, scanId, siteIds, ...(audit ? { audit } : {}) })
    return scanId
  }
  const report = async () => (await h.call<PeopleSearchReport>('GET', '/api/people-search')).json
  const row = async (id = SITE) => (await report()).sites.find((s) => s.siteId === id)!
  const get = (url: string, as: string | null = token, headers: Record<string, string> = {}) => h.app.request(new URL(url).pathname, { headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), ...headers } })
  const onDisk = (key: string) => existsSync(join(h.deps.env.filesDir, key))
  const keys = async () => (await h.deps.db.$client<{ k: string | null }[]>`select screenshot_key as k from people_search_attempts where user_id = ${me} order by seq`).map((r) => r.k)

  it('keeps each name and each second try with its own proof and picture, in the order they ran', async () => {
    const shots: string[] = []
    await start((req, call) => {
      shots.push(picture())
      const said = call === 1 ? null : `We didn't find ${req.inputs.fullName}.`
      return { outcome: call === 1 ? 'failed' : 'none', screenshot: shots.at(-1)!, notes: 'internal words', proof: proof(req, { answer: said }) }
    })
    await h.deps.store.saveSearchHints(me, { otherNames: ['Jordan Quillfeather'] })
    await scan()

    const site = await row()
    expect(site).toMatchObject({ outcome: 'none', status: 'not_found' })
    expect(site.note).toBe('The site showed no match for this search. That does not prove you are not listed.')
    expect(site.attempts!.map((a) => [a.outcome, a.searchedName, a.answer])).toEqual([
      ['failed', 'Jordan Sample', null],
      ['none', 'Jordan Sample', "We didn't find Jordan Sample."],
      ['none', 'Jordan Quillfeather', "We didn't find Jordan Quillfeather."],
    ])
    expect(site.attempts![0]).toMatchObject({ reached: true, ours: false, startUrl: expect.stringMatching(/^https:\/\/www\.spokeo\.com\//), finalUrl: 'https://www.spokeo.com/search?q=Jordan%20Sample', pageTitle: 'People named Jordan Sample', startedAt: 1_800_000_000_000, finishedAt: 1_800_000_009_000, browser: 'agentcore' })
    expect(JSON.stringify(site)).not.toContain('internal words')
    // Each picture is the one that was taken, and the hash says so.
    for (const [i, a] of site.attempts!.entries()) {
      const res = await get(a.screenshotUrl!)
      expect(res.headers.get('content-type')).toBe('image/png')
      expect(Buffer.from(await res.arrayBuffer()).toString('base64')).toBe(shots[i])
      expect(a.screenshotSha256).toBe(sha(shots[i]!))
    }
    // The site's own picture is that of the search that decided, not a second copy of it.
    expect(Buffer.from(await (await get(site.resultsScreenshotUrl!)).arrayBuffer()).toString('base64')).toBe(shots[1])
    expect((await h.deps.store.latestSiteResults(me))[0]!.screenshotKey).toBe((await keys())[1])
  })

  it('shows the page that found people when only another name did', async () => {
    await start((req) => (req.inputs.lastName === 'Quillfeather' ? { outcome: 'found', screenshot: picture(), proof: proof(req, { answer: '3 results' }) } : { outcome: 'none', screenshot: picture(), proof: proof(req) }))
    await h.deps.store.saveSearchHints(me, { otherNames: ['Jordan Quillfeather'] })
    await scan()
    const site = await row()
    expect(site.outcome).toBe('found')
    const k = await keys()
    expect((await h.deps.store.latestSiteResults(me))[0]).toMatchObject({ screenshotKey: k[1], finalUrl: expect.stringContaining('/') })
  })

  it('is encrypted at rest, and nobody else can read it', async () => {
    await start((req) => ({ outcome: 'none', screenshot: picture(), notes: 'n', proof: proof(req, { answer: 'No results for Jordan Sample' }) }))
    await scan()
    const [raw] = await h.deps.db.$client`select * from people_search_attempts where user_id = ${me}`
    expect(String(raw!.details)).toMatch(/^enc:v1:/)
    expect(String(raw!.page)).toMatch(/^enc:v1:/)
    expect(JSON.stringify(raw)).not.toMatch(/Jordan|Sample|spokeo\.com/i)

    const attempt = (await row()).attempts![0]!
    const other = await h.signIn('riley@example.com')
    const riley = (await h.callAs<Me>(other, 'GET', '/api/me')).json.user!.id
    expect((await get(attempt.screenshotUrl!, other)).status).toBe(404)
    expect((await get(attempt.screenshotUrl!, other, { [PROFILE_HEADER]: me })).status).toBe(403)
    expect((await get(attempt.screenshotUrl!, null)).status).toBe(401)
    const theirs = await h.callAs<PeopleSearchReport>(other, 'GET', '/api/people-search')
    expect(theirs.json.sites.flatMap((s) => s.attempts!)).toEqual([])
    expect(await h.deps.store.getAttempt(riley, attempt.id)).toBeNull()
    expect(await h.deps.store.latestAttempts(riley)).toEqual([])
    expect((await get(attempt.screenshotUrl!)).status).toBe(200)
  })

  it('a service that sends no proof, or does not answer, still leaves a record that claims nothing it does not know', async () => {
    let down = false
    await start((req) => {
      if (down) throw new Error('connect ECONNREFUSED')
      return { outcome: 'failed', finalUrl: req.url }
    }, { PEOPLE_SEARCH_AI: 'off' })
    await scan()
    expect((await row()).attempts).toEqual([expect.objectContaining({ outcome: 'failed', reached: true, ours: false, searchedName: 'Jordan Sample', searchedPlace: null, pageTitle: null, answer: null, browser: null, screenshotUrl: null, screenshotSha256: null })])
    down = true
    await scan()
    const site = await row()
    expect(site.attempts!.at(-1)).toMatchObject({ outcome: 'failed', reached: false, ours: true, finalUrl: null })
    expect(site).toMatchObject({ ours: true, note: expect.stringContaining('was not searched') })
    expect((await report()).totals).toMatchObject({ couldNotRead: 0, notSearched: 1 })
    expect(JSON.stringify(site)).not.toContain('ECONNREFUSED')
  })

  it('a page on another domain was not the site', async () => {
    await start((req) => ({ outcome: 'failed', proof: proof(req, { finalUrl: 'https://spokeo.com.elsewhere.example/' }) }), { PEOPLE_SEARCH_AI: 'off' })
    await scan()
    expect((await row()).attempts![0]!.reached).toBe(false)
  })

  it('counts how the sites answered, and says it in the feed', async () => {
    const how: Record<string, 'none' | 'captcha_failed' | 'blocked' | 'failed'> = { 'spokeo.com': 'none', 'mylife.com': 'captcha_failed', 'usphonebook.com': 'blocked', '411.com': 'failed', 'clustal.org': 'blocked' }
    await start((req) => ({ outcome: how[req.domains[0]!]!, proof: proof(req), ...(req.domains[0] === 'clustal.org' ? { why: 'wants_email' as const } : {}) }), { PEOPLE_SEARCH_AI: 'off' })
    await scan(['spokeo', 'mylife', 'usphonebook', '411', 'clustal'], true)
    const r = await report()
    expect(r.totals).toMatchObject({ answered: 1, humanCheck: 1, wantsFirst: 1, turnedAway: 1, couldNotRead: 1 })
    expect(r.sites.filter((s) => s.outcome).map((s) => [s.siteId, s.outcome]).sort()).toEqual([['411', 'failed'], ['clustal', 'blocked'], ['mylife', 'captcha_failed'], ['spokeo', 'none'], ['usphonebook', 'blocked']])
    expect((await eventsOf(h, me, 'ps_scan_done')).at(-1)!.summary).toContain('People-search scan of 5 sites (1 answered, 1 asked for a human check, 1 wants something first, 1 refused, 1 could not be read): 0 likely listings')
    // Each is named as what it did, on its own line and in the report of that search.
    expect(await row('clustal')).toMatchObject({ wants: 'wants_email', note: 'The site wants an email address before it shows anything. We do not give it yours.' })
    expect(await row('usphonebook')).toMatchObject({ wants: null, note: expect.stringMatching(/^The site refused/) })
    const one = (await h.callAs<SearchReport>(token, 'GET', `/api/searches/${r.scan!.id}`)).json
    expect(one.noAnswerBy.map((g) => [g.why, g.sites.map((s) => s.siteId)])).toEqual([['human_check', ['mylife']], ['wants_first', ['clustal']], ['turned_away', ['usphonebook']], ['unreadable', ['411']]])
    const res = await get(one.file)
    const file = await res.text()
    expect(file).toContain('They want something first: 1')
    expect(file).toContain('It wants an email address first.')
    expect(file).not.toMatch(/turned (our browser|us) away/i)
    // ThatsThem is Spokeo's: the search of Spokeo stands for it, and it is not opened.
    expect(await row('thatsthem')).toMatchObject({ status: 'skipped', note: 'Not scanned. It belongs to Spokeo, so our search of Spokeo stands for it.' })
    // A site that was never searched has no outcome.
    await h.deps.store.addSiteResult(me, 'later', '411', { outcome: NOT_SEARCHABLE, candidates: 0, notes: '', finalUrl: null, screenshot: null })
    expect((await row('411')).outcome).toBeNull()
  })

  it('a human check is asked once: no second try, no other names, no retry the next days, no mark as a failure of ours', async () => {
    await start((req) => ({ outcome: 'captcha_failed', model: 'vision', proof: proof(req, { pageTitle: 'Just a moment...' }) }), { BROWSER_MODEL_STRONG: 'vendor/strong' })
    await h.deps.store.saveSearchHints(me, { otherNames: ['Jordan Quillfeather'] })
    await startScan(h.deps, me, 'manual', [SITE])
    await h.deps.jobs.drain('people-search-scan')
    expect(browser.searches).toHaveLength(1)
    expect(await row()).toMatchObject({ status: 'error', outcome: 'captcha_failed', note: 'A human check stopped the search. Sepia does not get around those.' })
    for (const day of [1, 2, 3]) expect(await scheduleScans(h.deps, Date.now() + day * DAY), `day ${day}`).toBe(0)
    const [stat] = await h.deps.db.$client`select form_failed, captcha_failed, best_model from broker_stats where broker_id = ${`ps:${SITE}`}`
    expect(stat).toEqual({ form_failed: 0, captcha_failed: 1, best_model: null })
  })

  it('a page that could not be read is tried again, in the scan and the next day', async () => {
    await start((req) => ({ outcome: 'failed', model: 'vision', proof: proof(req) }))
    await startScan(h.deps, me, 'manual', [SITE])
    await h.deps.jobs.drain('people-search-scan')
    expect(browser.searches).toHaveLength(2)
    expect((await row()).attempts).toHaveLength(2)
    expect(await scheduleScans(h.deps, Date.now() + DAY)).toBe(1)
  })

  it('a human check on the second name stops the third', async () => {
    await start((req, call) => ({ outcome: call === 1 ? 'none' : 'captcha_failed', proof: proof(req) }))
    await h.deps.store.saveSearchHints(me, { otherNames: ['Jordan Quillfeather', 'Jordan Inkwell'] })
    await scan()
    expect(browser.searches).toHaveLength(2)
    expect((await row()).attempts!.map((a) => a.outcome)).toEqual(['none', 'captcha_failed'])
  })

  it('a site that asked for a human check has had its turn, also when plain code asked; one it could not read has not', async () => {
    let outcome: 'none' | 'captcha_failed' | 'failed' = 'none'
    await start((req) => ({ outcome, proof: proof(req) }))
    // Searched by a model before, so a search by plain code only is an extra look.
    await scan(['spokeo', 'truthfinder'])
    outcome = 'failed'
    const extra = await scan([SITE], true)
    // Kept and shown, and the last real result stands.
    expect(await row()).toMatchObject({ outcome: 'none' })
    expect((await row()).attempts!.map((a) => a.outcome)).toEqual(['none', 'failed'])
    // The row says that its result is not from the latest search, and the counts go by the latest.
    expect((await row()).latest).toMatchObject({ outcome: 'failed', ours: false })
    expect((await report()).totals).toMatchObject({ answered: 1, couldNotRead: 1 })
    expect((await h.deps.store.latestSiteResults(me)).find((r) => r.siteId === SITE)!.scanId).not.toBe(extra)
    outcome = 'captcha_failed'
    await scan([SITE], true)
    expect(await row()).toMatchObject({ outcome: 'captcha_failed', latest: null })
  })

  it('"no results" never proves a removal: only the listing\'s own page does', async () => {
    let page: string | null = null
    const shot = picture()
    await start((req) => (req.readUrls ? { outcome: 'found', pages: page === null ? [] : req.readUrls.map((url) => ({ url, finalUrl: url, text: page!, screenshot: shot })) } : { outcome: 'none', proof: proof(req, { answer: 'No results for Jordan Sample' }) }), { PEOPLE_SEARCH_AI: 'off' })
    const { listing } = await h.deps.store.upsertListing(me, { siteId: SITE, listingUrl: `${START}Jordan-Sample/Ohio/Canton/p1`, verdict: 'match', details: { name: 'Jordan Avery Sample', age: 41, locations: ['Canton, OH'], relatives: [], phones: [], reasons: [] }, screenshot: null, scanId: 's', now: Date.now() })
    await h.deps.store.approveListing(me, listing.id, true)
    await h.deps.store.setListingStatus(me, listing.id, 'submitted', { submittedAt: Date.now() })
    const status = async () => (await h.deps.store.getListing(me, listing.id))!.status
    for (const text of [null, '', 'Verifying you are human. This may take a few seconds.', 'Performing security verification. Page not found.', 'Checking if your site connection is secure', 'No results for Jordan Sample']) {
      page = text
      await scan()
      expect(await status(), String(text)).toBe('submitted')
    }
    expect((await report()).totals).toMatchObject({ removed: 0, checking: 1, answered: 1 })
    const listed = async () => (await row()).listings.find((l) => l.id === listing.id)!
    expect((await listed()).check).toMatchObject({ verdict: 'listed', answer: 'No results for Jordan Sample' })
    page = 'People search\nThis record is no longer available.'
    await scan()
    expect(await status()).toBe('removed')
    // What "gone" rests on is kept: the line, the address, the picture and its hash. Every look before it is in the export.
    const check = (await listed()).check!
    expect(check).toMatchObject({ verdict: 'gone', answer: 'This record is no longer available.', finalUrl: listing.listingUrl, screenshotSha256: sha(shot) })
    expect(Buffer.from(await (await get(check.screenshotUrl!)).arrayBuffer()).toString('base64')).toBe(shot)
    const zip = await unzip(Buffer.from(await (await get('http://localhost/api/account/export')).arrayBuffer()))
    const ps = JSON.parse([...zip].find(([k]) => k.endsWith('people-search.json'))![1].toString()) as { listingChecks: { verdict: string }[]; searches: unknown[] }
    expect(ps.listingChecks.map((c) => c.verdict)).toEqual(['unreadable', 'unreadable', 'unreadable', 'unreadable', 'unreadable', 'listed', 'gone'])
    expect(ps.searches).toHaveLength(7)
    // It is no search, and the picture of a page that shows nobody is not deleted after 30 days.
    expect((await row()).attempts).toHaveLength(1)
    await runRetention(h.deps, Date.now() + 400 * DAY)
    expect((await listed()).check).toMatchObject({ verdict: 'gone', screenshotUrl: expect.any(String) })
  })

  it('a namesake leaves no trace in the record: after 30 days, or at once when the person says "Not me"', async () => {
    const theirs = `${START}Jordan-Sample/Nevada/Reno/p71`
    await start((req) => ({ outcome: 'found', screenshot: picture(), candidates: [{ listingUrl: theirs, name: 'Jordan Sample', age: 71, locations: ['Reno, NV'], relatives: [], phones: [], screenshot: null }], proof: proof(req, { finalUrl: theirs, pageTitle: 'Jordan Sample, Age 71, 12 Quill St, Reno NV', answer: 'Jordan Sample, 71, Reno' }) }), { PEOPLE_SEARCH_AI: 'off' })
    const traces = async () => JSON.stringify([(await h.deps.store.listScanHistory(me)).attempts, (await h.deps.store.listScanHistory(me)).results])
    await scan()
    expect(await traces()).toMatch(/Reno.*71/)
    await runRetention(h.deps, Date.now() + 400 * DAY)
    expect(await traces()).not.toMatch(/Reno|Nevada|Quill|p71/)
    expect((await h.deps.store.listScanHistory(me)).attempts[0]).toMatchObject({ pageTitle: null, answer: null, finalUrl: START, screenshotSha256: expect.any(String) })

    await scan()
    const files = (await keys()).filter((k) => k !== null)
    expect(files.map(onDisk)).toEqual([true, true]) // the whole country, and the page of their city
    expect(await traces()).toContain('Reno')
    const { listing } = await h.deps.store.upsertListing(me, { siteId: SITE, listingUrl: theirs, verdict: 'possible', details: { name: 'Jordan Sample', age: 71, locations: ['Reno, NV'], relatives: [], phones: [], reasons: [] }, screenshot: null, scanId: 's', now: Date.now() })
    expect((await h.call('POST', `/api/people-search/listings/${listing.id}/confirm`, { isMe: false })).status).toBe(200)
    expect(await traces()).not.toMatch(/Reno|Nevada|Quill|p71/)
    expect(files.map(onDisk)).toEqual([false, false])
  })

  it('a newer scan replaces the pictures of the one before; the record and its hash stay', async () => {
    await start((req) => ({ outcome: 'found', screenshot: picture(), proof: proof(req, { answer: '1 result: Jordan Sample, 71, Reno' }) }), { PEOPLE_SEARCH_AI: 'off' })
    const first = await scan()
    // Two searches each time: the whole country, and the page of their city.
    const old = (await keys()) as string[]
    expect(old.map(onDisk)).toEqual([true, true])
    await scan()
    const all = (await h.deps.store.listScanHistory(me)).attempts
    expect(all.map((a) => [a.scanId === first, !!a.screenshotKey, a.answer !== null, !!a.screenshotSha256, a.searchedName])).toEqual([true, true, false, false].map((earlier) => [earlier, !earlier, !earlier, true, 'Jordan Sample']))
    expect(old.map(onDisk)).toEqual([false, false])
    expect(all.slice(2).map((a) => onDisk(a.screenshotKey!))).toEqual([true, true])
    // The report shows the newest scan's searches.
    expect((await row()).attempts!.map((a) => a.id)).toEqual(all.slice(2).map((a) => a.id))
  })

  it('retention: after 30 days the picture and the line about people go; what the page said about nobody stays', async () => {
    await start((req) => ({ outcome: req.domains[0] === 'spokeo.com' ? 'found' : 'none', screenshot: picture(), proof: proof(req, { answer: req.domains[0] === 'spokeo.com' ? 'Jordan Sample, 71, Reno' : 'No results for Jordan Sample' }) }), { PEOPLE_SEARCH_AI: 'off' })
    await scan(['spokeo', 'mylife'], true)
    const files = (await keys()) as string[]
    expect(await runRetention(h.deps, Date.now() + 29 * DAY)).toMatchObject({ resultScreenshots: 0, quotedPeople: 0 })
    // One file each, though the result names it as well.
    expect(await runRetention(h.deps, Date.now() + 31 * DAY)).toMatchObject({ resultScreenshots: 3, quotedPeople: 2, files: 3 })
    expect(files.map(onDisk)).toEqual([false, false, false])
    expect(await runRetention(h.deps, Date.now() + 31 * DAY)).toMatchObject({ resultScreenshots: 0, quotedPeople: 0, files: 0 })
    const [found, none] = [(await row('spokeo')), (await row('mylife'))]
    expect(found).toMatchObject({ resultsScreenshotUrl: null, outcome: 'found' })
    expect(found.attempts![0]).toMatchObject({ answer: null, screenshotUrl: null, screenshotSha256: expect.stringMatching(/^[0-9a-f]{64}$/), finalUrl: expect.any(String) })
    expect(none.attempts![0]).toMatchObject({ answer: 'No results for Jordan Sample', screenshotUrl: null })
  })

  it('the export has every search with its picture, and deleting the account leaves none of it', async () => {
    await start((req, call) => ({ outcome: call === 1 ? 'failed' : 'none', screenshot: picture(), notes: 'what the browser noted', proof: proof(req, { answer: call === 1 ? null : 'No results for Jordan Sample' }) }))
    await scan()
    const res = await get('http://localhost/api/account/export')
    expect(res.status).toBe(200)
    const zip = await unzip(Buffer.from(await res.arrayBuffer()))
    const file = (name: string) => [...zip].find(([k]) => k.endsWith(name))![1]
    const ps = JSON.parse(file('people-search.json').toString()) as { searches: { outcome: string; screenshot: string; screenshotSha256: string }[]; siteResults: { screenshot: string }[] }
    expect(ps.searches.map((s) => s.outcome)).toEqual(['failed', 'none'])
    expect(ps.searches[1]).toMatchObject({ site: 'Spokeo', searchedName: 'Jordan Sample', whatThePageSaid: 'No results for Jordan Sample', startAddress: expect.stringContaining('spokeo.com'), endAddress: expect.stringContaining('spokeo.com'), browser: 'agentcore', notes: 'what the browser noted' })
    for (const s of ps.searches) expect(createHash('sha256').update(file(s.screenshot)).digest('hex')).toBe(s.screenshotSha256)
    expect(ps.siteResults[0]!.screenshot).toBe(ps.searches[1]!.screenshot)
    expect([...zip.keys()].filter((k) => k.includes('people-search/results/'))).toHaveLength(2)

    const files = (await keys()) as string[]
    expect((await h.call('DELETE', '/api/account', { confirm: 'DELETE' })).status).toBe(200)
    expect((await h.deps.db.$client`select count(*)::int as n from people_search_attempts`)[0]!.n).toBe(0)
    expect(files.map(onDisk)).toEqual([false, false])
  })

  it('nothing is stored for a profile that is being deleted, and the sweep finds what was left', async () => {
    await start((req) => ({ outcome: 'none', proof: proof(req) }))
    await scan()
    const a = (await h.deps.store.latestAttempts(me))[0]!
    await h.deps.db.$client`update people_search_attempts set user_id = 'nobody' where id = ${a.id}`
    expect((await h.deps.store.sweepOrphans()).profileIds).toContain('nobody')
    expect((await h.deps.db.$client`select count(*)::int as n from people_search_attempts`)[0]!.n).toBe(0)
    await h.deps.store.updateCustomer(me, { status: 'deleting' })
    await expect(h.deps.store.addSearchAttempt(me, { scanId: 's', siteId: SITE, label: 'x', outcome: 'none', notes: '', screenshot: null, proof: { ...a } })).rejects.toThrow()
  })
})
