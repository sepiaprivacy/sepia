// The case as the person sees it (contracts `CaseNow`): plain sentences about what is done, why, and what waits for them.
// A real database and real queues, a scripted model and browser, invented people.

import { afterEach, describe, expect, it } from 'vitest'
import type { PeopleSearchReport, SearchCandidate, SearchRequest, Task } from '@sepia/contracts'
import { call, createFakeBrowser, say, scriptedModel, type FakeBrowser, type ScriptedModel } from '@sepia/agent/testing'
import { getSite } from '@sepia/broker-data/people-search'
import { plainWhy } from '../src/case-now.ts'
import { auditSites, scanSites } from '../src/people-search.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const YEAR = new Date().getUTCFullYear()
const plain = auditSites().map((s) => s.id)
const [A, B] = plain as [string, string]
const nameOf = (id: string) => getSite(id)!.name

describe('plainWhy', () => {
  const facts = new Map([
    ['n1', { kind: 'name' as const, role: 'legal' as const, text: 'Dale Lindsey', region: null }],
    ['c1', { kind: 'city' as const, role: 'past' as const, text: 'Salem', region: 'OR' }],
    ['y1', { kind: 'birth_year' as const, role: null, text: '1980', region: null }],
  ])
  const of = (why: string, name: string | null = null) => plainWhy(why, { facts, siteOfListing: (id) => (id === 'l1' ? A : null) }, name)
  it('writes ids out and turns the person into you, or into a dependent by name', () => {
    expect(of('{L:l1} shows {F:c1}, and nobody searched {S:' + B + '} there yet')).toBe(`The ${nameOf(A)} listing shows Salem, OR, and nobody searched ${nameOf(B)} there yet.`)
    expect(of("the person has confirmed {L:l1}, so {F:y1} and the person's old city count")).toBe(`You have confirmed the ${nameOf(A)} listing, so your age and your old city count.`)
    expect(of('the person is common under {F:n1}', 'Maya')).toBe("Maya is common under Maya's name.")
  })
  it('names a thing once, and speaks to the person', () => {
    expect(of('The legal name {F:n1} was not searched on ' + B + ' yet')).toBe(`Your name was not searched on ${nameOf(B)} yet.`)
    expect(of("Nobody turned up under the person's uncommon legal name {F:n1}, so the past city {F:c1} is next")).toBe('Nobody turned up under your name, so your past city Salem, OR is next.')
    expect(of('The person lives there and confirmed that listing {L:l1} on ' + A + ' is theirs')).toBe(`You live there and confirmed that the ${nameOf(A)} listing is yours.`)
    expect(of('The person lives there, and {L:l1} is theirs', 'Maya')).toBe(`Maya lives there, and the ${nameOf(A)} listing is Maya's.`)
  })
  it('gives up on a reason that is not a sentence for a person', () => {
    for (const bad of ['F9 was not tried yet', 'use open_listing because page_may_settle_it', '{L:gone} fits on little', '{F:nope} is worth it', 'see https://evil.example/now', 'ok', '']) expect(of(bad), bad).toBeNull()
  })
})

describe.skipIf(!DATABASE_URL)('the case in the report', { timeout: 60_000 }, () => {
  let h: Harness
  let model: ScriptedModel
  let browser: FakeBrowser
  afterEach(async () => {
    await h?.close()
  })
  const person = (site: string, over: Partial<SearchCandidate> = {}): SearchCandidate => ({ listingUrl: `https://www.${getSite(site)!.domains[0]}/p/dale-1`, name: 'Dale Lindsey', age: 46, locations: ['Reno, NV'], relatives: [], phones: [], screenshot: null, ...over })
  async function start(o: { env?: Record<string, string>; found?: (site: string) => SearchCandidate[] | string | undefined } = {}) {
    model = scriptedModel()
    browser = createFakeBrowser(undefined, (req: SearchRequest) => {
      const r = o.found?.(scanSites().find((s) => s.domains.join() === req.domains.join())!.id)
      return Array.isArray(r) ? { outcome: 'found', steps: 0, candidates: r } : { outcome: (r ?? 'none') as 'none', steps: 0 }
    })
    h = await setup('self', { browser, env: { INVESTIGATOR: 'on', PEOPLE_SEARCH_AI: 'on', PEOPLE_SEARCH_RETRY_DELAY_MS: '0', WEB_SEARCH_GAP_SECONDS: '0', ...o.env } })
    h.deps.harness = model.harness
    model.always(() => say('ok'))
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Dale Lindsey', jurisdiction: 'us-other', city: 'Reno', region: 'NV', country: 'US' })
    await h.deps.store.saveSearchHints('local', { birthYear: YEAR - 46, pastCities: [{ city: 'Salem', region: 'OR' }] })
  }
  const report = async () => (await h.call<PeopleSearchReport>('GET', '/api/people-search')).json
  async function scan() {
    expect((await h.call('POST', '/api/people-search/scan')).status).toBe(200)
    return finished()
  }
  async function finished() {
    for (const until = Date.now() + 40_000; Date.now() < until; await new Promise((r) => setTimeout(r, 40))) {
      for (const q of ['people-search-scan', 'case-lead', 'case-work']) await h.deps.jobs.drain(q)
      const s = await h.deps.store.latestScan('local')
      if (s && s.status !== 'running' && s.status !== 'queued') return report()
    }
    throw new Error('the round did not end')
  }

  it('is not there while the investigator is off, and nothing else of the report changes', async () => {
    await start({ env: { INVESTIGATOR: 'off' }, found: (s) => (s === A ? [person(A)] : undefined) })
    const r = await scan()
    expect(r.case).toBeNull()
    expect(r.sites.flatMap((s) => s.listings).every((l) => l.facts === undefined && l.shownBy === undefined)).toBe(true)
  })

  it("says what is under way and why in the lead's own line, then what came of it and what the question rests on", async () => {
    await start({ found: (s) => (s === A ? [person(A)] : s === B ? 'captcha_failed' : undefined) })
    model.always((v) => (v.lastResults.length || !new RegExp(`\\b${A}\\b[^:\\n]*: ready`).test(v.prompt) ? say('ok') : call('search_site', { site: A, name: 'F1', city: 'F2', why: `${A} answers often and nobody asked it for F2 yet` })))
    expect((await h.call('POST', '/api/people-search/scan')).status).toBe(200)
    await h.deps.jobs.drain('people-search-scan')
    await h.deps.jobs.drain('case-lead')
    const line = `${nameOf(A)} answers often and nobody asked it for Reno, NV yet.`
    const during = (await report()).case!
    // Drained queues can be a step ahead: the job is still there, as waiting or as done.
    expect([...during.now, ...during.done].find((s) => s.siteId === A && s.kind === 'search_site')).toMatchObject({ chosenBy: 'lead', why: line })
    const r = await scan2()
    // The same site is searched for the past city afterwards.
    const step = r.case!.done.find((s) => s.siteId === A && s.kind === 'search_site' && s.why === line)!
    expect(step).toMatchObject({ what: expect.stringMatching(new RegExp(`^Searched ${nameOf(A)} for Dale Lindsey`)), state: 'done', result: '1 listing that fits you.', why: line })
    expect(r.case!.state).toBe('needs_you')
    expect(r.case!.done.find((s) => s.siteId === B && s.kind === 'search_site')?.result ?? 'It asked for a human check, and we stop there.').toBe('It asked for a human check, and we stop there.')
    const asked = r.sites.find((s) => s.siteId === A)!.listings[0]!
    expect(asked.facts).toEqual(expect.arrayContaining([{ kind: 'age', effect: 'agrees', ours: String(YEAR - 46), shown: '46' }, { kind: 'current_city', effect: 'agrees', ours: 'Reno, NV', shown: 'Reno, NV' }]))
    // No machine word reaches the screen.
    for (const s of [...r.case!.done, ...r.case!.later]) for (const t of [s.what, s.why ?? '', s.result ?? '']) expect(t).not.toMatch(/[a-z]_[a-z]|\{|\b[FLD]\d/)
  })
  const scan2 = async () => {
    for (const until = Date.now() + 40_000; Date.now() < until; await new Promise((r) => setTimeout(r, 40))) {
      for (const q of ['case-lead', 'case-work']) await h.deps.jobs.drain(q)
      if ((await h.deps.store.latestScan('local'))!.status === 'done') return report()
    }
    throw new Error('the round did not end')
  }

  it('shows what a search engine showed, and the yes to engines given in the app closes the card and starts them', async () => {
    await start({ env: { WEB_SEARCH: 'on' }, found: (s) => (s === A ? 'captcha_failed' : undefined) })
    const url = `https://www.${getSite(A)!.domains[0]}/p/dale-lindsey-9`
    browser.webScript = () => [{ title: 'Dale Lindsey, Age 46 - Reno, NV', url, snippet: 'Lived in Salem, OR.' }]
    const asked = await scan()
    expect(asked.case!.web).toEqual({ engines: ['Google', 'Startpage'], answer: null })
    expect(browser.webSearches).toEqual([])
    const card = asked.case!.cards.find((c) => c.kind === 'web')!
    const task = (await h.call<Task>('GET', `/api/tasks/${card.taskId}`)).json
    expect(task.title).toBe('May we search Google and Startpage for you?')
    expect(task.body).toContain('If you say no or do not answer, we leave them out.')
    expect(Object.keys(task.outcomes!)).toEqual(task.options)

    expect((await h.call('POST', '/api/people-search/hints', { webSearch: true })).status).toBe(200)
    const r = await finished()
    expect(r.case!.web!.answer).toBe(true)
    expect(r.case!.cards.some((c) => c.kind === 'web')).toBe(false)
    expect((await h.call<Task>('GET', `/api/tasks/${card.taskId}`)).json.status).toBe('done')
    const l = r.sites.find((s) => s.siteId === A)!.listings.find((x) => x.listingUrl === url)!
    expect(l.shownBy).toMatchObject({ engine: 'Google', title: 'Dale Lindsey, Age 46 - Reno, NV', snippet: 'Lived in Salem, OR.', query: expect.stringContaining('"Dale Lindsey"'), textSha256: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect((await h.call('POST', '/api/people-search/hints', { webSearch: false })).status).toBe(200)
    expect((await report()).case!.web!.answer).toBe(false)
  })

  it('a relative with the same name: their listing is ruled out, and is never searched for', async () => {
    await start({ found: (s) => (s === A ? [person(A, { age: null })] : undefined) })
    expect((await h.call('POST', '/api/people-search/hints', { sameNameRelative: { has: true, birthYear: YEAR - 71 } })).status).toBe(200)
    expect((await h.call('GET', '/api/people-search/hints')).json.sameNameRelative).toEqual({ has: true, birthYear: YEAR - 71 })
    const r = await scan()
    const l = r.sites.find((s) => s.siteId === A)!.listings[0]!
    expect(l.verdict).toBe('possible')
    expect(l.reasons.join(' ')).toContain('You have a relative with the same name, and nothing here tells the two of you apart.')
    expect(new Set(browser.searches.map((q) => q.inputs.fullName))).toEqual(new Set(['Dale Lindsey']))
  })
})
