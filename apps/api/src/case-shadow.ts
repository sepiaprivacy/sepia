// INVESTIGATOR=shadow: after an ordinary scan the lead works the same case on paper. It chooses step by step as it would
// for real, and gets the answers that scan recorded. No site and no engine is visited, nothing is asked or shown, and
// today's flow stays as it was. What it chose, and whether each choice would have found something, is kept next to what
// the fixed order needed for the same listings (`case_intents.shadow`, the operator's view in `caseHealth`).

import { readConfig, runLead, type LeadAction, type LeadDesk } from '@sepia/agent'
import type { RoundState } from '@sepia/contracts'
import { directionKey, webDirection, type Direction } from '@sepia/core'
import { boardOf, givenFacts, isTheirs, loadCase, queryFacts, shortIds, standings, takesCity, toView, variantsFor, type CaseFile } from './case-file.ts'
import { ANSWERED, scanMayUseAi, scanSites } from './people-search.ts'
import { getSite } from './sites.ts'
import type { Deps } from './wiring.ts'

/** Pages are not opened on paper, so they are not offered. */
const KINDS: ReadonlySet<string> = new Set(['search_site', 'web_search'])
/** Wakings one replay may take. */
const WAKES = 12

export interface ShadowReport {
  /** Listings that are theirs, as the scan found them, and how many the lead's choices would have found. */
  listings: number
  found: number
  /** Searches the lead made, those until its last find, and the same for the fixed order. */
  searches: number
  untilLast: number
  codeUntilLast: number
}

export async function runShadow(deps: Deps, userId: string, scanId: string): Promise<ShadowReport | null> {
  const { store, log } = deps
  const scan = await store.getScan(userId, scanId)
  const customer = await store.getCustomer(userId)
  if (scan?.status !== 'done' || !customer?.legalName || !deps.harness || !(await scanMayUseAi(deps, userId, { quiet: true, again: true }))) return null
  await store.syncGivenFacts(userId, givenFacts({ legalName: customer.legalName, city: customer.city, region: customer.region, emails: customer.knownEmails.filter((e) => e.verifiedAt != null).map((e) => e.address) }, await store.getSearchHints(userId)))
  for (const f of standings(await store.listFacts(userId), await store.listListings(userId))) await store.setFactStanding(userId, f.id, f.standing)

  const attempts = (await store.latestAttempts(userId)).filter((a) => a.scanId === scanId && !a.siteId.startsWith('web-'))
  const tried = [...new Set(attempts.map((a) => a.siteId))]
  const round: RoundState = { siteIds: scanSites().filter((s) => tried.includes(s.id)).map((s) => s.id), since: Date.now(), plain: false, codeOnly: [], again: [], wakes: 0, byLead: 0, byCode: 0, lastWakeAt: 0, errors: 0 }
  const real = await loadCase(deps, userId, scanId, round)
  if (!real || !round.siteIds.length) return null
  const mine = real.listings.filter((l) => l.lastScanId === scanId && isTheirs(l))

  // The case as it was before the scan: the facts, and nothing found. Results are uncovered one by one.
  const c: CaseFile = { ...real, listings: [], jobs: [], taken: [], pageLooks: [], openTasks: new Set(), web: { ...real.web, standing: 'off' } }
  const found = new Set<string>()
  let searches = 0
  let untilLast = 0
  let clock = Date.now()

  /** What the scan recorded for this search. Null: it never made it, so nobody knows. */
  const recorded = (siteId: string, nameId: string, cityId: string | null) => {
    const site = getSite(siteId)
    const labels = new Set(site ? variantsFor(c, site, nameId, cityId, c.now).map((v) => v.label) : [])
    return attempts.filter((a) => a.siteId === siteId && labels.has(a.label)).at(-1) ?? null
  }
  const uncover = (d: Direction): { good: boolean; outcome: string; said: string } => {
    searches++
    const a = recorded(d.siteId, d.nameId!, d.cityId)
    const outcome = !a ? 'not_recorded' : a.outcome === 'captcha_failed' ? 'human_check' : a.outcome === 'blocked' ? 'refused' : a.outcome
    c.jobs = [{ id: `s${searches}`, shadow: true, parentId: null, kind: 'search_site', goal: false, siteId: d.siteId, listingId: null, nameId: d.nameId, cityId: d.cityId, key: d.key, query: null, repeats: 0, chosenBy: 'lead', reason: d.reason, status: a && ANSWERED.has(a.outcome) ? 'done' : 'failed', rank: 0, limits: { attempts: 1, usd: null, seconds: 0, deadlineAt: null }, attempts: 1, runAfter: clock, outcome, evidence: null, costUsd: 0, createdAt: clock, updatedAt: clock, finishedAt: ++clock, why: null, detail: null }, ...c.jobs]
    if (a?.outcome !== 'found') return { good: false, outcome: a ? 'would_find_nothing' : 'not_recorded', said: outcome === 'none' ? 'The site has nobody of that name there.' : outcome === 'not_recorded' ? 'That search was never made, so its answer is not known.' : 'The site did not answer.' }
    // Whatever that site showed the scan. Which of its searches showed a listing is not recorded, so the first gets it.
    const fresh = real.listings.filter((l) => l.siteId === d.siteId && l.lastScanId === scanId && !c.listings.some((x) => x.id === l.id))
    c.listings = [...c.listings, ...fresh]
    const theirs = fresh.filter((l) => mine.some((m) => m.id === l.id))
    for (const l of theirs) found.add(l.id)
    if (theirs.length) untilLast = searches
    return { good: theirs.length > 0, outcome: theirs.length ? 'would_find' : 'would_find_nothing', said: `${fresh.length} listing${fresh.length === 1 ? '' : 's'} shown, ${theirs.length} of them theirs.` }
  }

  const cfg = deps.env.investigator
  const model = readConfig(deps.env.raw).investigatorModel
  const spent = async () => (await store.spentFor(userId, scanId)).lead ?? 0
  let stop = false
  for (let wake = 0; wake < WAKES && !stop && found.size < mine.length; wake++) {
    const board = boardOf(deps, c, KINDS, { allowModel: true })
    let ids = shortIds(c, board)
    const left = cfg.leadUsd - (await spent())
    if (left <= 0) break
    const desk: LeadDesk = {
      async view() {
        ids = shortIds(c, boardOf(deps, c, KINDS, { allowModel: true }))
        return toView(deps, c, boardOf(deps, c, KINDS, { allowModel: true }), ids, { jobs: Math.max(0, cfg.maxJobs - searches) })
      },
      async act(action: LeadAction) {
        const keep = async (d: Direction, r: { good: boolean; outcome: string }) => {
          const [a] = await store.addIntents(userId, [{ direction: d, chosenBy: 'lead', why: action.why }], { shadow: true })
          if (a?.id && a.result === 'added') await store.settleShadow(userId, a.id, r)
        }
        if (action.do === 'finish') return { ok: true, said: 'Noted.' }
        if (action.do === 'search_site') {
          const site = getSite(action.site)
          const nameId = ids.factId(action.name)
          const cityId = action.city && site && takesCity(site) ? ids.factId(action.city) : null
          const name = queryFacts(c).find((f) => f.id === nameId && f.kind === 'name')
          if (!site || !round.siteIds.includes(site.id) || !name || (action.city && site && takesCity(site) && !cityId)) return { ok: false, said: 'Use a site and fact ids from the case.' }
          const key = directionKey.search(site.id, name.id, cityId)
          if (c.jobs.some((j) => j.key === key)) return { ok: false, said: 'That was done and gave its answer.' }
          const d: Direction = { key, kind: 'search_site', reason: 'never_searched', siteId: site.id, nameId: name.id, cityId, listingId: null, visitsSite: true, needsModel: !site.plainSearch, rank: 4000 }
          const r = uncover(d)
          await keep(d, r)
          return { ok: true, said: r.said }
        }
        if (action.do === 'web_search') {
          const full = (xs: readonly string[]) => xs.map((x) => ids.factId(x) ?? x)
          const q = { ...action.query, name: ids.factId(action.query.name) ?? '', all: full(action.query.all), any: full(action.query.any) }
          const [a] = await store.addIntents(userId, [{ direction: webDirection(q), query: q, chosenBy: 'lead', why: action.why }], { shadow: true })
          if (a?.id && a.result === 'added') await store.settleShadow(userId, a.id, { good: false, outcome: 'not_recorded' })
          return { ok: false, said: 'Web search is not available for this person.' }
        }
        return { ok: false, said: 'Only searches can be tried now.' }
      },
    }
    const run = await runLead({ harness: deps.harness, model, desk, maxCostUsd: left })
    await store.addSpend(userId, { kind: 'lead', model, usd: run.costUsd, ref: scanId, outcome: `shadow_${run.stop}`, steps: run.sent }).catch((err) => log.error('spend not recorded', { err }))
    stop = run.finished || !run.sent
  }

  // The fixed order on the same record: how many searches it needed for its last find.
  const seen = new Set<string>()
  let codeUntilLast = 0
  attempts.forEach((a, i) => {
    if (a.outcome !== 'found' || seen.has(a.siteId)) return
    seen.add(a.siteId)
    if (mine.some((l) => l.siteId === a.siteId)) codeUntilLast = i + 1
  })
  const report = { listings: mine.length, found: found.size, searches, untilLast, codeUntilLast }
  log.info('shadow round done', { userId, scanId, ...report })
  return report
}
