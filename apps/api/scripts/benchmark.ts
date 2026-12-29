// The benchmark: the real people-search sites and search engines, through the real browser service, as an audit asks them.
// docs/benchmark.md says how to read it. The rules (who, how often, what is kept) are in benchmark-rules.ts and no option loosens them.
//
//   pnpm benchmark --sites all --part 1/8 --run before      one eighth of the sites, added to the run "before"
//   pnpm benchmark --sites spokeo,411 --person garcia       some sites, for another of the fixed names
//   pnpm benchmark --queries open,six-sites --engine google some web queries
//   pnpm benchmark --sites all --plain                      plain code only: costs no model money, and is what a free audit gets
//   pnpm benchmark --budget                                 what is left of the limits
//   pnpm benchmark --compare before,after                   two runs side by side
//   pnpm benchmark --report before                          one run again
//
// It needs what the browser service needs in the environment: BROWSER_PROVIDER, the keys of a cloud browser, OPENROUTER_API_KEY.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { createBrowserClient, searchFor } from '@sepia/agent'
import { peopleSearchSites, searchable, type PeopleSearchSite } from '@sepia/broker-data/people-search'
import type { BrowserClient } from '@sepia/contracts'
import { assertNobodyIn, compare, LIMITS, mayAskEngine, mayVisitSite, parseLedger, PEOPLE, queryText, RESULTS, SHAPES, siteRecord, spentUsd, totals, touches, webRecord, type Entry, type Result, type Run, type SiteRecord, type WebRecord } from './benchmark-rules.ts'

const ROOT = join(import.meta.dirname, '../../..')
/** One ledger for all runs of this checkout. Copy it along when you work in another one: the limits are per site, not per folder. */
const HOME = join(ROOT, '.data/benchmark')
const LEDGER = join(HOME, 'ledger.jsonl')
const LOCK = join(HOME, 'running')
/** The service's own ceiling for one job (BROWSER_MAX_COST_USD), set aside before a job begins. */
const JOB_USD = 0.5
/** As the audit asks: plain code gets 120 s, a model 240 s. */
const SECONDS = { plain: 120, model: 240 }

const { values: o } = parseArgs({
  options: {
    sites: { type: 'string' }, part: { type: 'string' }, queries: { type: 'string' }, engine: { type: 'string', default: 'google' }, person: { type: 'string', default: 'smith' }, run: { type: 'string' },
    plain: { type: 'boolean', default: false }, parallel: { type: 'string', default: '2' }, budget: { type: 'boolean', default: false }, compare: { type: 'string' }, report: { type: 'string' }, log: { type: 'boolean', default: false },
  },
})

function fail(why: string): never {
  console.error(why)
  process.exit(2)
}
const ledger = (): Entry[] => (existsSync(LEDGER) ? parseLedger(readFileSync(LEDGER, 'utf8')) : [])
const note = (e: Entry) => appendFileSync(LEDGER, `${JSON.stringify(e)}\n`)
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const fileOf = (label: string) => (/^[\w.-]{1,60}$/.test(label) ? join(HOME, `${label}.json`) : fail('A run is named with letters, digits, dots and dashes'))
const readRun = (label: string): Run => (existsSync(fileOf(label)) ? (JSON.parse(readFileSync(fileOf(label), 'utf8')) as Run) : fail(`No run "${label}" in ${HOME}`))

function showBudget(): void {
  const [all, now] = [ledger().filter((e) => e.at > Date.now() - LIMITS.days * 86_400_000), Date.now()]
  const queries = all.filter((e) => e.kind === 'engine').length
  const bySite = new Map<string, number>()
  for (const e of all) if (e.kind === 'site') bySite.set(e.id, (bySite.get(e.id) ?? 0) + 1)
  console.log(`Last ${LIMITS.days} days: ${queries} of ${LIMITS.engineQueries} web queries, $${spentUsd(all, now).toFixed(3)} of $${LIMITS.usd}, ${[...bySite.values()].reduce((a, b) => a + b, 0)} site visits (at most ${LIMITS.visitsPerSite} each)`)
  if (bySite.size) console.log([...bySite].sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s} ${n}`).join(', '))
}

function show(run: Run): void {
  console.log(`\n${run.label}: ${run.person}, ${run.browser}, ${run.model}, ${run.commit}, ${run.startedAt}`)
  const t = totals(run)
  for (const r of Object.keys(RESULTS) as Result[]) {
    const here = run.sites.filter((s) => s.result === r)
    if (here.length) console.log(`${String(here.length).padStart(3)}  ${RESULTS[r]}: ${here.map((s) => `${s.site}${s.why ? ` (${s.why}${s.listed ? ` ${s.listed}` : ''})` : ''}`).join(', ')}`)
  }
  if (run.sites.length) {
    console.log(`     ${t.listed} people listed, ${t.minutes} minutes of browser, $${t.usd}${t.firstFoundSeconds ? `, first people after ${t.firstFoundSeconds} s` : ''}`)
    console.table(run.sites.map((s) => ({ site: s.site, result: s.result, why: s.why, http: s.httpStatus, sent: s.nameSent, place: s.placeSent, listed: s.listed, age: s.withAge, inCity: s.inCity, steps: s.steps, s: Math.round(s.seconds), usd: s.usd === null ? null : Number(s.usd.toFixed(4)) })))
  }
  if (run.web.length) console.table(run.web.map((w) => ({ engine: w.engine, query: w.query, outcome: w.outcome, why: w.why, http: w.httpStatus, shown: w.shown, named: w.fits, onePerson: w.onePerson, known: w.known, usable: w.usable, onWanted: w.onWanted })))
}

if (o.budget) (showBudget(), process.exit(0))
if (o.report) (show(readRun(o.report)), process.exit(0))
if (o.compare) {
  const [a, b] = o.compare.split(',').map(readRun)
  if (!a || !b) fail('--compare takes two runs: before,after')
  const c = compare(a, b)
  if (a.person !== b.person) console.log(`Not the same person (${a.person}, ${b.person}): what the sites list differs with the name.`)
  if (a.model !== b.model) console.log(`Not the same model (${a.model}, ${b.model}).`)
  console.log(`${c.both} sites visited in both runs.${c.onlyOne.length ? ` In one only, left out: ${c.onlyOne.join(', ')}.` : ''}`)
  console.table(c.totals)
  if (c.changes.length) console.table(c.changes)
  console.log('"luck": the site opened or closed its own door. That changes from day to day. Compare several runs before you believe it.')
  process.exit(0)
}

// ───────────── a run ─────────────

const person = PEOPLE.find((p) => p.id === o.person) ?? fail(`--person is one of ${PEOPLE.map((p) => p.id).join(', ')}. Nobody else is searched for here.`)
const all = peopleSearchSites.filter(searchable)
let sites: PeopleSearchSite[] = o.sites === 'all' ? all : (o.sites?.split(',') ?? []).map((id) => all.find((s) => s.id === id) ?? fail(`No site to search called ${id}. There are ${all.map((s) => s.id).join(', ')}`))
if (o.part) {
  const [k, n] = o.part.split('/').map(Number)
  if (!k || !n || k > n) fail('--part is like 3/8')
  sites = sites.filter((_, i) => i % n === k - 1)
}
const shapes = o.queries?.split(',') ?? []
for (const s of shapes) if (!SHAPES[s]) fail(`No such query: ${s}. There are:\n${Object.entries(SHAPES).map(([k, v]) => `  ${k.padEnd(17)}${v.say}`).join('\n')}`)
const engines = o.engine.split(',')
if (!sites.length && !shapes.length) fail('Say what to ask: --sites all, --sites a,b or --queries x,y. See docs/benchmark.md')
const codeOnly = (s: PeopleSearchSite) => o.plain || !!s.plainSearch
if (!process.env.OPENROUTER_API_KEY && !sites.every(codeOnly)) fail('Without OPENROUTER_API_KEY most sites cannot be read, and the run would say so about them. Or ask for --plain')
const parallel = Math.max(1, Math.min(3, Number(o.parallel) || 1))

mkdirSync(HOME, { recursive: true })
// One run at a time on this computer: two would not see each other's visits.
if (existsSync(LOCK)) {
  const pid = Number(readFileSync(LOCK, 'utf8'))
  let alive = true
  try {
    process.kill(pid, 0)
  } catch {
    alive = false
  }
  if (alive) fail(`Another run is going on (process ${pid})`)
  rmSync(LOCK)
}
writeFileSync(LOCK, String(process.pid), { flag: 'wx' })

let service: ChildProcess | null = null
/** Sites whose job is out. Broken off, what they cost is not known, and they count in full. */
const out = new Set<string>()
const stop = () => {
  service?.kill('SIGTERM')
  for (const id of out) note({ at: Date.now(), kind: 'cost', id, usd: JOB_USD })
  out.clear()
  rmSync(LOCK, { force: true })
}
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => (stop(), process.exit(130)))

/** The service itself, as it is in this checkout. Its log goes to the screen when asked for, never to a file. */
async function startService(): Promise<string> {
  const port = await new Promise<number>((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => done(port))
    })
  })
  const quiet = o.log ? 'inherit' : 'ignore'
  // One browser is kept free for removals, so searches get one fewer.
  service = spawn('uv', ['run', '--frozen', 'uvicorn', 'app.main:app', '--port', String(port)], { cwd: join(ROOT, 'services/browser'), stdio: ['ignore', quiet, quiet], env: { ...process.env, BROWSER_CONCURRENCY: String(parallel + 1), BROWSER_MAX_COST_USD: String(JOB_USD), BROWSER_USE_LOGGING_LEVEL: 'warning' } })
  for (let i = 0; i < 120; i++) {
    const up = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false)
    if (up) return `http://127.0.0.1:${port}`
    if (service.exitCode !== null) break
    await sleep(500)
  }
  throw new Error('The browser service did not start. Try again with --log')
}

const label = o.run ?? new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const git = (...a: string[]) => spawnSync('git', a, { cwd: ROOT, encoding: 'utf8' }).stdout.trim()
const run: Run = existsSync(fileOf(label))
  ? readRun(label)
  : { label, person: person.id, commit: `${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain') ? '+changes' : ''}`, model: o.plain ? 'none' : process.env.BROWSER_MODEL || 'the default model', browser: process.env.BROWSER_PROVIDER || 'local', startedAt: new Date().toISOString(), sites: [], web: [] }
if (run.person !== person.id) fail(`The run "${label}" is about ${run.person}. Give this one another name`)
if ((run.model === 'none') !== o.plain && sites.length) fail(`The run "${label}" was ${o.plain ? 'made with a model' : 'made with --plain'}. Give this one another name`)
/** Names that came back, kept in memory for the last check only. */
const seen = new Set<string>()
function save(): void {
  assertNobodyIn(run, [...seen])
  writeFileSync(fileOf(label), JSON.stringify(run, null, 1))
}

async function visit(browser: BrowserClient, site: PeopleSearchSite): Promise<SiteRecord> {
  const blank = siteRecord(site.id, person, null)
  const ids = touches(site, peopleSearchSites)
  const s = searchFor(site, { legalName: person.name, city: person.city, region: person.region }, { birthYear: person.birthYear })
  if (!s) return { ...blank, result: 'not_visited', why: 'no_search' }
  let may = mayVisitSite(ledger(), ids, Date.now(), codeOnly(site) ? 0 : (out.size + 1) * JOB_USD)
  if (may.ok && may.waitMs) {
    await sleep(may.waitMs)
    may = mayVisitSite(ledger(), ids, Date.now(), codeOnly(site) ? 0 : (out.size + 1) * JOB_USD)
  }
  if (!may.ok) return { ...blank, result: 'not_visited', why: may.why }
  note({ at: Date.now(), kind: 'site', id: site.id })
  if (!codeOnly(site)) out.add(site.id)
  try {
    // No listing's own page is opened: those are about single people, and nothing here needs them.
    const res = await browser.search!({ url: s.url, domains: site.domains, inputs: s.inputs, maxCandidates: 40, maxScreenshots: 0, timeoutSeconds: codeOnly(site) ? SECONDS.plain : SECONDS.model, ...(codeOnly(site) ? { useAi: false } : {}) })
    // A run whose cost is not known counts in full.
    if (res.costUsd || res.steps) note({ at: Date.now(), kind: 'cost', id: site.id, usd: res.costUsd ?? JOB_USD })
    for (const c of res.candidates) for (const n of [c.name, ...c.relatives]) seen.add(n)
    return siteRecord(site.id, person, res)
  } catch (err) {
    if (!codeOnly(site)) note({ at: Date.now(), kind: 'cost', id: site.id, usd: JOB_USD })
    console.error(`${site.id}: ${err instanceof Error ? err.name : 'error'}`)
    return blank
  } finally {
    out.delete(site.id)
  }
}

async function ask(browser: BrowserClient, engine: string, shape: string): Promise<WebRecord> {
  const blank = webRecord(engine, shape, person, null)
  let may = mayAskEngine(ledger(), engine, Date.now())
  if (may.ok && may.waitMs) {
    await sleep(may.waitMs)
    may = mayAskEngine(ledger(), engine, Date.now())
  }
  if (!may.ok) return { ...blank, outcome: 'not_asked', why: may.why }
  // As in a round: an engine that turned us away rests.
  if (run.web.some((w) => w.engine === engine && (w.outcome === 'blocked' || w.outcome === 'captcha_failed') && !resumed.has(w))) return { ...blank, outcome: 'not_asked', why: 'engine_rests' }
  note({ at: Date.now(), kind: 'engine', id: engine })
  try {
    return webRecord(engine, shape, person, await browser.webSearch!({ query: queryText(shape, person, peopleSearchSites), engine: engine as 'google', names: [person.name] }))
  } catch (err) {
    console.error(`${engine}: ${err instanceof Error ? err.name : 'error'}`)
    return blank
  }
}
/** What an earlier command of the same run asked. */
const resumed = new Set(run.web)

let failed = false
try {
  const url = await startService()
  // The service signs in to the cloud browser with the keys in its own environment.
  const browser = createBrowserClient({ ...process.env, BROWSER_URL: url }, { cloudCredentials: null })
  const todo = [...sites]
  const began = Date.now()
  const since = () => Math.round((Date.now() - began) / 1000)
  const one = async () => {
    for (let site = todo.shift(); site; site = todo.shift()) {
      const r = { ...(await visit(browser, site)), doneAt: since() }
      run.sites = [...run.sites.filter((s) => s.site !== r.site), r]
      save()
      console.log(`${r.site}: ${r.result} (${r.why}), ${r.listed} listed, ${Math.round(r.seconds)} s, ${r.steps} steps${r.usd ? `, $${r.usd.toFixed(4)}` : ''}`)
    }
  }
  const web = async () => {
    for (const shape of shapes)
      for (const engine of engines) {
        const w = { ...(await ask(browser, engine, shape)), doneAt: since() }
        run.web.push(w)
        save()
        console.log(`${engine} ${shape}: ${w.outcome}${w.why ? ` (${w.why})` : ''}, ${w.shown} shown, ${w.fits} with the name, ${w.usable} usable`)
      }
  }
  await Promise.all([...Array.from({ length: shapes.length ? Math.max(1, parallel - 1) : parallel }, one), web()])
  show(run)
  showBudget()
} catch (err) {
  failed = true
  console.error(err instanceof Error ? err.message : err)
} finally {
  stop()
}
process.exit(failed ? 1 : 0)
