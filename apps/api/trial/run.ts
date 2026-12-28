// One case from sign-up to the end, through the real API, database, queues, agent package and browser service, on invented
// sites. Three things stand in for the world outside: the sites (world.ts), the model (model.ts) and the person, who is
// played here: they sign up, answer every card truthfully, do what a card asks of them, and let the days go by.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HANDOVER_ANSWERS, LISTING_ANSWERS, LOOK_ANSWERS, type InboundMail, type PeopleSearchReport, type Task } from '@sepia/contracts'
import { createPiHarness } from '@sepia/agent'
import { createTestDatabase } from '@sepia/db/testing'
import { createApp } from '../src/app.ts'
import { plainWhy } from '../src/case-now.ts'
import { caseTick } from '../src/case-work.ts'
import { handleInbound } from '../src/inbound.ts'
import { WEB_ANSWERS } from '../src/investigator.ts'
import { createLogger, type Logger } from '../src/log.ts'
import { scheduleScans } from '../src/people-search.ts'
import { startRuntime } from '../src/runtime.ts'
import { StubMailDriver } from '../src/stubs.ts'
import { createDeps, type Deps } from '../src/wiring.ts'
import type { TrialCase } from './cases.ts'
import type { Mode, TrialModel } from './model.ts'
import { realHarness, recorded, type Bill, type Gate, type Waking } from './real.ts'
import { score, type Seen, type Score } from './score.ts'
import type { World } from './world.ts'

const DAY = 86_400_000
/** The days the person lets go by, one after the other, until nothing is left to happen. */
const WAITS = [1.1, 2.5, 4, 5, 9, 12, 14, 14]
/** Longer than anything one step may take here. A case that does not come to rest is an error, not a slow case. */
const REST_MS = 150_000
/** A real model thinks for some seconds at every waking. */
const REAL_REST_MS = 600_000

export interface Outcome extends Score {
  case: string
  kind: string
  title: string
  mode: Mode
  seconds: number
  /** What the API warned of on the way. */
  warnings: string[]
  /** What the lead and the checker were shown and did. Empty in the default order. */
  wakings: Waking[]
  /** What OpenRouter charged for, one line per answer. Only for a real model. */
  bills?: Bill[]
  /** The lead's reasons as the person reads them in the app. Null: not a sentence for a person, so a standing one is shown instead. */
  reasons: { step: string; result: string | null; why: string | null }[]
  error?: string
}

/** Keeps what the API warned of, for the record of the case. */
function listen(log: Logger, to: string[]): Logger {
  const keep = (level: 'warn' | 'error') => (msg: string, fields?: Record<string, unknown>) => {
    const { err, ...rest } = fields ?? {}
    to.push(`${level}: ${msg} ${JSON.stringify(rest)}${err ? ` ${String(err)}` : ''}`)
    log[level](msg, fields)
  }
  return { debug: log.debug, info: log.info, warn: keep('warn'), error: keep('error'), child: (b) => listen(log.child(b), to) }
}

export async function runCase(c: TrialCase, mode: Mode, o: { world: World; model: TrialModel; gate?: Gate | null; databaseUrl: string; say?: (line: string) => void }): Promise<Outcome> {
  const { world, model } = o
  const say = o.say ?? (() => {})
  const started = Date.now()
  await world.load(c)
  model.begin(c, mode)
  const db = await createTestDatabase(o.databaseUrl)
  const files = await mkdtemp(join(tmpdir(), 'sepia-trial-files-'))
  const mail = new StubMailDriver({ domain: 'mail.localhost' })
  const warnings: string[] = []
  const real = mode.startsWith('real:') ? mode.slice(5) : null
  if (real && !o.gate) throw new Error('a real model needs the gate (OPENROUTER_API_KEY)')
  const restMs = o.gate ? REAL_REST_MS : REST_MS
  const wakings: Waking[] = []
  if (o.gate) Object.assign(o.gate, { bills: [], broke: 0 })
  const harness = mode === 'code' ? null : real ? recorded(realHarness(o.gate!), c, wakings, model.stats) : recorded(createPiHarness({ baseUrl: model.url }), c, wakings)
  const deps: Deps = createDeps(
    {
      MODE: 'dev', DATABASE_URL: db.url, FILES_DIR: files, APP_URL: 'http://localhost:8081', PUBLIC_URL: 'http://localhost:8787',
      BROWSER_URL: world.url, BROWSER_MODEL: 'trial-browser', MODEL_BASE_URL: model.url, AGENT_MODEL: real ?? 'trial-model',
      INVESTIGATOR: 'on', INVESTIGATOR_WORKERS: '3', PEOPLE_SEARCH_MODE: 'approve', PEOPLE_SEARCH_AI: 'on', PEOPLE_SEARCH_RETRY_DELAY_MS: '0',
      WEB_SEARCH: 'on', WEB_SEARCH_GAP_SECONDS: '0',
    },
    { mail, log: listen(createLogger({}, process.env.TRIAL_LOG === '1' ? 'info' : 'error'), warnings), harness },
  )
  const seen: Seen = { matches: new Set(), yes: new Map(), withdrawnAt: null, reports: [], days: 0, asked: 0, handed: 0, letters: 0 }
  try {
    await startRuntime(deps, { schedules: false })
    const app = createApp(deps)
    let token: string | null = null
    const call = async <T = any>(method: string, path: string, body?: unknown): Promise<T> => {
      const res = await app.request(path, { method, headers: { 'content-type': 'application/json', origin: 'http://localhost:8081', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      const text = await res.text()
      if (res.status >= 400) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`)
      return JSON.parse(text) as T
    }

    // ── sign-up, as the app does it
    await call('POST', '/api/auth/sign-in/magic-link', { email: 'person@example.com', callbackURL: 'http://localhost:8081/' })
    const link = /https?:\/\/\S+/.exec(mail.lastTo('person@example.com')!.text)![0]
    token = (await app.request(link, { headers: { origin: 'http://localhost:8081' } })).headers.get('set-auth-token')
    const me = (await call('GET', '/api/me')).user.id as string
    const p = c.person
    const year = new Date().getUTCFullYear()
    await call('POST', '/api/onboarding/profile', { legalName: p.legalName, jurisdiction: 'us-ca', city: p.city, region: p.region, country: 'US' })
    await call('POST', '/api/people-search/hints', {
      birthYear: year - p.age, otherNames: p.otherNames ?? [], pastCities: (p.pastCities ?? []).map(([city, region]) => ({ city, region })), relatives: p.relatives ?? [], phones: p.phones ?? [],
      ...(p.sameNameRelative ? { sameNameRelative: { has: p.sameNameRelative.has, birthYear: p.sameNameRelative.age ? year - p.sameNameRelative.age : null } } : {}),
    })
    const { textHash } = await call('GET', '/api/authorization')
    await call('POST', '/api/onboarding/authorize', { signedName: p.legalName, agree: true, textHash })
    await call('POST', '/api/onboarding/approve')

    // ── the machine runs until nothing moves
    const sql = deps.db.$client
    const idle = async (): Promise<boolean> => {
      const now = Date.now()
      const [r] = await sql<{ n: number }[]>`
        select (select count(*) from case_intents where user_id = ${me} and (status = 'running' or (status = 'queued' and run_after <= ${now})))::int
             + (select count(*) from people_search_scans where user_id = ${me} and status in ('queued', 'running'))::int
             + (select count(*) from pgboss.job where name in ('people-search-scan', 'case-lead', 'case-work', 'agent-turn') and state in ('created', 'active', 'retry') and start_after <= now())::int as n`
      return r!.n === 0
    }
    const rest = async () => {
      const until = Date.now() + restMs
      for (let still = 0; still < 3; ) {
        // Our own browser was down for a moment and the job waits some minutes: those need not be lived through.
        const early = await sql`update case_intents set run_after = ${Date.now()} where user_id = ${me} and status = 'queued' and run_after > ${Date.now()} and run_after < ${Date.now() + 15 * 60_000} returning id`
        // The tick nudges a worker every minute.
        if (early.length) await deps.jobs.nudgeCaseWork()
        if (Date.now() > until) throw new Error(`it did not come to rest: ${JSON.stringify(await sql`select kind, site_id, status, outcome, attempts from case_intents where status in ('queued', 'running')`)}`)
        for (const q of ['people-search-scan', 'case-lead', 'case-work', 'agent-turn']) await deps.jobs.drain(q)
        await post()
        still = (await idle()) ? still + 1 : 0
        await new Promise((r) => setTimeout(r, 60))
      }
    }
    /** Mail the sites sent arrives, and letters to a company are read there. */
    let read = 0
    const post = async () => {
      for (const m of await world.mail()) {
        const mailed: InboundMail = { ...m, messageId: `<${Math.random().toString(36).slice(2)}@${m.from.split('@')[1]}>`, references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: '' }
        await handleInbound(deps, mailed)
      }
      for (const l of mail.outbox.slice(read)) {
        const site = /@([a-z]+)\.example/.exec(l.to)?.[1]
        if (site && site !== 'person') {
          seen.letters++
          await world.companyRemoves(site)
        }
      }
      read = mail.outbox.length
    }
    const look = async (): Promise<PeopleSearchReport> => {
      const r = await call<PeopleSearchReport>('GET', '/api/people-search')
      for (const l of r.sites.flatMap((s) => s.listings)) if (l.verdict === 'match' && l.status === 'found') seen.matches.add(l.listingUrl)
      seen.reports.push({ report: r, state: await world.state() })
      return r
    }

    // ── the person
    const isMine = async (url: string) => {
      const r = (await world.state()).records.find((x) => x.url === url)
      // An address that shows somebody else by now is not theirs any more.
      return !!r?.mine && r.up
    }
    const answered = new Set<string>()
    const answer = async (): Promise<boolean> => {
      const r = await look()
      let any = false
      for (const { id } of await deps.store.listTasks(me, 'open')) {
        if (answered.has(id)) continue
        answered.add(id)
        const t = await call<Task>('GET', `/api/tasks/${id}`)
        const say_ = (a: string) => call('POST', `/api/tasks/${id}/resolve`, { answer: a })
        const listing = (await deps.store.listListings(me)).find((l) => l.taskId === id)
        if (t.options.includes(WEB_ANSWERS.yes)) await say_(WEB_ANSWERS.yes)
        else if (t.kind === 'confirm_listing' && listing) {
          seen.asked++
          const mine = await isMine(listing.listingUrl)
          say(`  asked: ${listing.siteId} ${listing.name} ${listing.age ?? '?'} ${listing.verdict} -> ${mine ? 'yes' : 'no'}`)
          await say_(mine ? LISTING_ANSWERS.yes : LISTING_ANSWERS.no)
          if (mine) seen.yes.set(listing.listingUrl, (await world.state()).now)
          if (mine && c.withdraws && !seen.withdrawnAt) {
            await call('POST', '/api/authorization/revoke', {})
            seen.withdrawnAt = (await world.state()).now
          }
        } else if (t.handover?.paste) {
          seen.handed++
          const mine = (await world.state()).records.find((x) => x.mine && x.up && `${x.site}.example` === t.handover!.paste!.domain)
          say(`  handed a search: ${t.handover.paste.site} -> ${mine ? 'pasted' : 'nothing'}`)
          if (mine) await call('POST', `/api/tasks/${id}/listing`, { url: mine.url })
          else await say_(HANDOVER_ANSWERS.nothing)
        } else if (listing && t.options.includes(LOOK_ANSWERS.up)) {
          seen.handed++
          const up = (await world.state()).records.some((x) => x.url === listing.listingUrl && x.up)
          say(`  asked to look: ${listing.siteId} -> ${up ? 'still there' : 'gone'}`)
          await say_(up ? LOOK_ANSWERS.up : LOOK_ANSWERS.gone)
        } else if (listing && t.options.includes(LISTING_ANSWERS.done)) {
          seen.handed++
          const ok = await world.personSends(listing.siteId, listing.listingUrl)
          say(`  handed a removal: ${listing.siteId} -> ${ok}`)
          await say_(ok || !t.options.includes(HANDOVER_ANSWERS.couldNot) ? LISTING_ANSWERS.done : HANDOVER_ANSWERS.couldNot)
        } else {
          say(`  a card nobody planned for: ${t.kind} ${t.title}`)
          continue
        }
        any = true
      }
      void r
      return any
    }
    const settle = async () => {
      for (let i = 0; i < 12; i++) {
        await rest()
        if (!(await answer())) break
      }
      await rest()
    }

    // ── days go by: for the sites, and for everything Sepia remembers
    const columns = await sql<{ table_name: string; column_name: string }[]>`select table_name, column_name from information_schema.columns where table_schema = 'public' and data_type = 'bigint'`
    const pass = async (days: number) => {
      const ms = Math.round(days * DAY)
      const byTable = new Map<string, string[]>()
      for (const x of columns) byTable.set(x.table_name, [...(byTable.get(x.table_name) ?? []), x.column_name])
      // A number of this size is a time in milliseconds.
      for (const [t, cols] of byTable) await sql.unsafe(`update "${t}" set ${cols.map((k) => `"${k}" = case when "${k}" between 1500000000000 and 4000000000000 then "${k}" - ${ms} else "${k}" end`).join(', ')}`)
      await sql`update people_search_scans set round = round || jsonb_build_object('since', (round->>'since')::bigint - ${ms}::bigint, 'lastWakeAt', (round->>'lastWakeAt')::bigint - ${ms}::bigint) where round is not null`
      await sql`update pgboss.job set start_after = start_after - make_interval(secs => ${ms / 1000}) where state in ('created', 'retry')`
      await world.pass(days)
      seen.days += days
      await scheduleScans(deps)
      await caseTick(deps, Date.now() + 1)
      await deps.jobs.enqueueLead(me)
    }

    await settle()
    for (const days of WAITS) {
      const s = await world.state()
      const waits = s.records.some((r) => r.after && !r.up)
      const mineUp = s.records.some((r) => r.mine && r.up && r.site !== 'streetpeople')
      const pending = (await deps.store.listListings(me)).some((l) => l.approved && l.status !== 'removed' && l.status !== 'rejected')
      if (c.withdraws ? seen.days > 5 : !waits && !pending && (!mineUp || seen.days > 25)) break
      await pass(days)
      say(`  day ${Math.round(seen.days)}`)
      await settle()
    }
    const report = await look()
    const jobs = await deps.store.listIntents(me)
    const state = await world.state()
    if (o.gate?.broke) throw new Error('the money of the trial ran out during this case')
    const facts = new Map((await deps.store.listFacts(me)).map((f) => [f.id, f]))
    const siteOf = new Map((await deps.store.listListings(me)).map((l) => [l.id, l.siteId]))
    const reasons = jobs.filter((j) => j.chosenBy === 'lead' && !j.goal && j.why && j.status !== 'refused').map((j) => ({ step: `${j.kind} ${j.siteId ?? ''}`.trim(), result: j.outcome, why: plainWhy(j.why, { facts, siteOfListing: (id) => siteOf.get(id) ?? null }, null) }))
    return { case: c.id, kind: c.kind, title: c.title, mode, seconds: Math.round((Date.now() - started) / 100) / 10, ...score(c, { seen, report, state, jobs, listings: await deps.store.listListings(me), unknown: (await deps.store.unknownSites()).map((x) => x.domain), model: structuredClone(model.stats) }), warnings, wakings, reasons, ...(o.gate ? { bills: o.gate.bills } : {}) }
  } finally {
    await deps.close()
    await db.drop()
    await rm(files, { recursive: true, force: true })
  }
}
