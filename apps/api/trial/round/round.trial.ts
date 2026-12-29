// One whole round of the lead over every site of the real catalog. The six sites of the other trial are too few to show what a
// lead does with forty: how often it is woken, how much of what it asks for is refused, and whether its money lasts.
//
// Nothing here reaches a site: the browser is a stand-in that answers after a while, by a fixed rule per site, about invented people.
// The lead is a script (ROUND_MODEL=greedy: it asks for every open site at once) or a model of OpenRouter, through the gate.
//
//   DATABASE_URL=... ROUND_MODEL=openai/gpt-6.1-terra OPENROUTER_API_KEY=... TRIAL_USD=1 pnpm trial:round

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { SearchCandidate, SearchRequest } from '@sepia/contracts'
import { getSite } from '@sepia/broker-data/people-search'
import { calls, createFakeBrowser, say, scriptedModel } from '@sepia/agent/testing'
import { workCase } from '../../src/case-work.ts'
import { createLogger } from '../../src/log.ts'
import { scanSites } from '../../src/people-search.ts'
import { setup } from '../../test/helpers.ts'
import type { TrialCase } from '../cases.ts'
import { readCase } from '../model.ts'
import { realHarness, recorded, startGate, type Waking } from '../real.ts'

const model = process.env.ROUND_MODEL ?? 'greedy'
const key = process.env.OPENROUTER_API_KEY ?? ''
delete process.env.OPENROUTER_API_KEY
const out = process.env.TRIAL_OUT ?? join(import.meta.dirname, '../../../../.data/trial/round')
/** One look at a site. A real one takes half a minute and more: it only has to be long beside a waking. */
const SITE_MS = Number(process.env.ROUND_SITE_MS ?? (model === 'greedy' ? 40 : 12_000))
/** Workers side by side, as many as the service has browsers by default. */
const WORKERS = 2
const YEAR = new Date().getUTCFullYear()
const person: TrialCase = { id: 'round', kind: 'round', title: 'the whole catalog', person: { legalName: 'Dale Lindsey', city: 'Reno', region: 'NV', age: 46, pastCities: [['Salem', 'OR']], relatives: ['Orla Tarrow'] }, records: [{ id: 'x', site: 'folkfinder', name: 'Dale Lindsey', city: 'Boise, ID' }] }

// What each site does, by its place in the catalog: every third turns us away, some cannot be read, a few list the person.
const ids = scanSites().map((s) => s.id)
const nth = new Map(ids.map((id, i) => [id, i]))
const away = (i: number) => i % 3 === 1
const broken = (i: number) => i % 14 === 3
const takesCity = (id: string) => getSite(id)!.searchInputs.includes('city')
const calm = ids.filter((id) => !away(nth.get(id)!) && !broken(nth.get(id)!))
const [byName, withCity] = [calm.filter((id) => !takesCity(id)), calm.filter(takesCity)]
/** Lists them where they live. The second one also shows a city nobody gave us; the third shows no age. */
const here = [byName[1]!, withCity[2]!, withCity[5]!, withCity[9]!, withCity[13]!]
/** Two that list them only under another city, among those that code reads: the others get one search a round. */
const [inSalem, inBoise] = withCity.filter((id) => getSite(id)!.plainSearch && !here.includes(id)) as [string, string]

function answer(id: string, req: SearchRequest): { outcome: string; candidates?: SearchCandidate[] } {
  const i = nth.get(id)!
  if (away(i)) return { outcome: i % 2 ? 'captcha_failed' : 'blocked' }
  if (broken(i)) return { outcome: 'failed' }
  // The page for the whole country names everybody of the name, whatever city goes with the search: it does not depend on `inputs.city`.
  const site = getSite(id)!
  const wide = !!site.placeUrl && !!site.searchUrl && site.searchUrl.includes('{') && !/\{(?:city|state)/.test(site.searchUrl) && !/salem|reno|boise/i.test(req.url)
  const city = wide ? (id === inSalem ? 'Salem' : id === inBoise ? 'Boise' : 'Reno') : (req.inputs.city ?? null)
  const k = here.indexOf(id)
  const shown = (locations: string[], age: number | null = 46): SearchCandidate => ({ listingUrl: `https://www.${getSite(id)!.domains[0]}/p/dale-lindsey-${i}`, name: 'Dale Lindsey', age, locations, relatives: [], phones: [], screenshot: null })
  if (k >= 0 && (!city || city === 'Reno')) return { outcome: 'found', candidates: [shown(k === 1 ? ['Reno, NV', 'Boise, ID'] : ['Reno, NV'], k === 2 ? null : 46)] }
  if (id === inSalem && city === 'Salem') return { outcome: 'found', candidates: [shown(['Salem, OR'])] }
  if (id === inBoise && city === 'Boise') return { outcome: 'found', candidates: [shown(['Boise, ID'])] }
  return { outcome: 'none' }
}

it('one round over the whole catalog', { timeout: 1_800_000 }, async () => {
  mkdirSync(out, { recursive: true })
  const wait = () => new Promise((r) => setTimeout(r, SITE_MS * (0.7 + Math.random() * 0.6)))
  const fake = createFakeBrowser(undefined, (req) => ({ steps: 0, ...answer(scanSites().find((s) => s.domains.join() === req.domains.join())!.id, req) }) as never)
  const [search, page, web] = [fake.search.bind(fake), fake.page!.bind(fake), fake.webSearch!.bind(fake)]
  fake.search = async (r) => (await wait(), search(r))
  fake.page = async (r) => (await wait(), page(r))
  fake.webSearch = async (r) => (await wait(), web(r))
  fake.pageScript = () => ['Dale Lindsey', 'Age 46', 'Lives in Reno, NV']

  const gate = model === 'greedy' ? null : await startGate({ key, models: [model], ledger: process.env.TRIAL_LEDGER ?? join(out, 'spent.jsonl'), limitUsd: Number(process.env.TRIAL_USD) || 0 })
  const h = await setup('self', { browser: fake, env: { INVESTIGATOR: 'on', PEOPLE_SEARCH_AI: 'on', PEOPLE_SEARCH_RETRY_DELAY_MS: '0', WEB_SEARCH: 'on', WEB_SEARCH_GAP_SECONDS: '0', AGENT_MODEL: model } })
  const script = scriptedModel()
  // It wants every site that is ready, all in one answer, whatever it is told.
  script.always((v) => {
    if (!v.tools.includes('search_site') || v.lastResults.length) return { ...say('Waiting.'), costUsd: 0.003 }
    const c = readCase(v.prompt)
    const ready = [...c.sites].filter(([, s]) => s.state === 'ready').map(([id]) => id)
    return { ...calls(...ready.map((site): [string, Record<string, unknown>] => ['search_site', { site, name: 'F1', city: 'F2', why: 'This site was not asked yet.' }])), costUsd: 0.006 }
  })
  const wakings: (Waking & { at: number })[] = []
  const at = Date.now()
  h.deps.log = createLogger({}, process.env.TRIAL_LOG === '1' ? 'info' : 'error')
  const keep = { push: (w: Waking) => wakings.push({ ...w, at: Math.round((Date.now() - at) / 1000) }) } as unknown as Waking[]
  h.deps.harness = recorded(gate ? realHarness(gate) : script.harness, person, keep)
  let on = true
  try {
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Dale Lindsey', jurisdiction: 'us-other', city: 'Reno', region: 'NV', country: 'US' })
    await h.deps.store.saveSearchHints('local', { birthYear: YEAR - 46, relatives: ['Orla Tarrow'], pastCities: [{ city: 'Salem', region: 'OR' }], webSearch: true })
    // What other people's scans met there lately, on two sites in three: the rest nobody has measured.
    for (let n = 0; n < 4; n++) {
      const scanId = await h.deps.store.createScan('local', { trigger: 'scheduled', mode: 'approve', sitesTotal: 1 })
      await h.deps.store.updateScan('local', scanId, { status: 'done', finishedAt: Date.now() })
      for (const [i, id] of ids.entries()) if (i % 5 < 3) await h.deps.store.addSiteResult('local', scanId, id, { outcome: (away(i) ? n === 0 : n !== 0 || i % 2 === 0) ? 'none' : 'captcha_failed', candidates: 0, notes: '', finalUrl: null, screenshot: null } as never)
    }
    await h.deps.db.$client`update people_search_results set user_id = 'somebody-else', at = at - 86400000`
    await h.deps.db.$client`delete from people_search_scans`

    expect((await h.call('POST', '/api/people-search/scan')).status).toBe(200)
    await h.deps.jobs.drain('people-search-scan')
    const beside = async (f: () => Promise<unknown>) => {
      while (on) {
        await f()
        await new Promise((r) => setTimeout(r, 25))
      }
    }
    const loops = [beside(() => h.deps.jobs.drain('case-lead')), ...Array.from({ length: WORKERS }, () => beside(() => workCase(h.deps)))]
    const started = Date.now()
    let scan = await h.deps.store.latestScan('local')
    while (scan!.status === 'running' && Date.now() < started + 1_700_000) {
      await new Promise((r) => setTimeout(r, 200))
      scan = await h.deps.store.latestScan('local')
    }
    const seconds = Math.round((Date.now() - started) / 1000)
    const inRound = wakings.filter((w) => w.at <= seconds + 2)
    on = false
    await Promise.all(loops)

    const jobs = (await h.deps.store.listIntents('local')).filter((j) => !j.goal)
    const made = jobs.filter((j) => j.status !== 'refused')
    const searches = made.filter((j) => j.kind === 'search_site').sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0))
    const lead = inRound.filter((w) => w.part === 'lead')
    const spent = await h.deps.store.spentFor('local', scan!.id)
    const result = {
      model, sites: ids.length, seconds, ended: scan!.round!.ended, leadOff: scan!.round!.leadOff ?? null,
      wakings: scan!.round!.wakes, requestsRefused: lead.reduce((n, w) => n + w.steps.filter((s) => !s.ok).length, 0), callsAsked: lead.reduce((n, w) => n + w.steps.length, 0),
      byLead: scan!.round!.byLead, byCode: scan!.round!.byCode, leadUsd: spent.lead ?? 0, allUsd: Object.values(spent).reduce((a, b) => a! + (b ?? 0), 0),
      sitesAsked: new Set(searches.filter((j) => j.status === 'done' || j.status === 'failed').map((j) => j.siteId)).size, followUps: searches.filter((j) => j.status === 'done' && (j.reason === 'found_fact' || j.reason === 'past_city')).length,
      firstTenThatAnswered: searches.slice(0, 10).filter((j) => j.status === 'done').length,
      listings: (await h.deps.store.listListings('local')).map((l) => l.siteId).sort(), listed: [...here, inSalem, inBoise].sort(),
      jobs: made.reduce<Record<string, number>>((n, { chosenBy, kind, reason }) => ({ ...n, [`${chosenBy} ${kind} ${reason}`]: (n[`${chosenBy} ${kind} ${reason}`] ?? 0) + 1 }), {}),
      stops: lead.map((w) => `${w.at}s ${w.steps.filter((s) => s.ok).length} ok, ${w.steps.filter((s) => !s.ok).length} refused, ${w.stop}, $${w.usd.toFixed(4)}`),
      bills: gate?.bills.length ?? 0, billed: gate?.bills.reduce((n, b) => n + b.usd, 0) ?? 0, tokensIn: gate?.bills.map((b) => b.tokensIn) ?? [], tokensOut: gate?.bills.map((b) => b.tokensOut) ?? [],
    }
    const name = `${model.replace(/[^\w.-]+/g, '_')}.${process.env.TRIAL_RUN ?? '1'}`
    writeFileSync(join(out, `${name}.json`), JSON.stringify({ ...result, wakings_: wakings }, null, 2))
    appendFileSync(join(out, 'rounds.txt'), `${name} ${JSON.stringify(result, null, 1)}\n`)
    console.log(JSON.stringify(result, null, 1))
    expect(scan!.status).toBe('done')
    expect(result.sitesAsked).toBe(ids.length)
  } finally {
    on = false
    gate?.stop()
    await h.close()
  }
})
