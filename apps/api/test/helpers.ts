import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserClient, MailDriver, Mode } from '@sepia/contracts'
import type { VisitSite } from '@sepia/agent'
import type { MailProblem, MarketingSender } from '@sepia/mail'
import { createTestDatabase } from '@sepia/db/testing'
import { createApp } from '../src/app.ts'
import { createLogger } from '../src/log.ts'
import { startRuntime } from '../src/runtime.ts'
import { StubAgentRunner, StubMailDriver } from '../src/stubs.ts'
import { localTime } from '../src/time-zone.ts'
import { createDeps } from '../src/wiring.ts'

export const DATABASE_URL = process.env.DATABASE_URL
// Without a database every suite here is skipped and the run still says green. Fine on a laptop, never in CI.
if (process.env.CI && !DATABASE_URL) throw new Error('DATABASE_URL is not set in CI: the API tests would all be skipped')
/** self mode: the secret every request carries (local-guard.ts). `call` sends it; pass your own headers to test without. */
export const SELF_TOKEN = 'test-local-token-0123456789abcdef'

export async function setup(mode: Mode, opts: { env?: Record<string, string>; fetch?: typeof fetch; browser?: BrowserClient; marketingMail?: MarketingSender | null; realMail?: MailDriver; mailCheck?: () => Promise<MailProblem[]>; visitSite?: VisitSite } = {}) {
  const db = await createTestDatabase(DATABASE_URL!)
  const filesDir = await mkdtemp(join(tmpdir(), 'bh-api-'))
  const selfMailbox = 'me@example.com'
  const mail = new StubMailDriver({ domain: 'mail.localhost', selfMailbox: mode === 'self' ? selfMailbox : null })
  let agent!: StubAgentRunner
  /** What wiring hands the agent runner (the billing checks among it), for tests of that hand-over. */
  let agentDeps!: Parameters<NonNullable<Parameters<typeof createDeps>[1]>['agent'] & {}>[0]
  const deps = createDeps(
    // BROWSER_URL points at nothing: approving the first letters starts a people-search scan, and a test must never
    // reach a browser service that happens to run on this computer (it would search real sites). Tests that need a
    // browser pass a fake one.
    // PEOPLE_SEARCH_AI=on needs a model on the browser service, so it comes with a key. No test reaches a model: the
    // browser is a fake one, and the model loop (`harness`) is off unless a test puts a scripted one in.
    // BROWSER_STEP_COST_USD=0: the fake browser's steps are not model steps, so they cost nothing unless a test says so.
    { MODE: mode, BROWSER_URL: 'http://127.0.0.1:9', DATABASE_URL: db.url, FILES_DIR: filesDir, APP_URL: 'http://localhost:8081', PUBLIC_URL: 'http://localhost:8787', SELF_MAILBOX: selfMailbox, SELF_API_TOKEN: SELF_TOKEN, BROWSER_STEP_COST_USD: '0', ...(opts.env?.PEOPLE_SEARCH_AI === 'on' ? { OPENROUTER_API_KEY: 'x' } : {}), ...opts.env },
    { harness: null, mail: opts.realMail ?? mail, agent: (d) => ((agentDeps = d), (agent = new StubAgentRunner({ store: d.store }))), log: createLogger({}, 'error'), ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.browser ? { browser: opts.browser } : {}), ...(opts.marketingMail !== undefined ? { marketingMail: opts.marketingMail } : {}), ...(opts.mailCheck ? { mailCheck: opts.mailCheck } : {}), ...(opts.visitSite ? { visitSite: opts.visitSite } : {}) },
  )
  await startRuntime(deps, { schedules: false })
  const app = createApp(deps)

  let token: string | null = mode === 'self' ? SELF_TOKEN : null
  async function call<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: T; res: Response }> {
    return callAs<T>(token, method, path, body, headers)
  }
  /** Like `call`, with an explicit bearer token (null: no session). */
  async function callAs<T = any>(as: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: T; res: Response }> {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', origin: 'http://localhost:8081', ...(as ? { authorization: `Bearer ${as}` } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const text = await res.text()
    let json: any = text
    try {
      json = JSON.parse(text)
    } catch {
      // not JSON
    }
    return { status: res.status, json, res }
  }

  /** dev/cloud: sign in through the magic link the stub mail driver captured; returns the bearer token. */
  async function signIn(email: string) {
    const sent = await call('POST', '/api/auth/sign-in/magic-link', { email, callbackURL: 'http://localhost:8081/' })
    if (sent.status !== 200) throw new Error(`magic link request failed: ${sent.status} ${JSON.stringify(sent.json)}`)
    const link = mail.lastTo(email)?.text.match(/https?:\/\/\S+/)?.[0]
    if (!link) throw new Error('no magic link captured')
    const res = await app.request(link, { headers: { origin: 'http://localhost:8081' } })
    const t = res.headers.get('set-auth-token')
    if (!t) throw new Error(`no session token: ${res.status}`)
    token = t
    return t
  }

  /** Sign the authorization the way the app does: read the text, then send back the hash of what was shown. */
  async function authorize<T = any>(signedName: string, as: string | null = token, headers: Record<string, string> = {}) {
    const view = await callAs<{ textHash: string }>(as, 'GET', '/api/authorization', undefined, headers)
    return callAs<T>(as, 'POST', '/api/onboarding/authorize', { signedName, agree: true, textHash: view.json.textHash }, headers)
  }

  /** Make the turn queue run now and wait until the stub agent has seen a matching turn. */
  async function waitForTurn(match: (t: StubAgentRunner['calls'][number]) => boolean, timeoutMs = 10_000) {
    const until = Date.now() + timeoutMs
    while (Date.now() < until) {
      await deps.jobs.drain('agent-turn')
      const found = agent.calls.find(match)
      if (found) return found
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('agent turn not seen: ' + JSON.stringify(agent.calls))
  }

  return {
    deps,
    app,
    mail,
    get agent() {
      return agent
    },
    get agentDeps() {
      return agentDeps
    },
    call,
    callAs,
    signIn,
    authorize,
    setToken: (t: string | null) => (token = t),
    waitForTurn,
    async close() {
      await deps.close()
      await db.drop()
      await rm(filesDir, { recursive: true, force: true })
    },
  }
}

export type Harness = Awaited<ReturnType<typeof setup>>

/** The first moment at least `days` days from now when it is `hour`:10 in that time zone: when the updates job would run. */
export function whenIts(hour: number, days = 0, tz = 'America/Los_Angeles', from = Date.now()): number {
  const start = Math.ceil((from + days * 86_400_000) / 600_000) * 600_000
  for (let at = start; at < start + 26 * 3_600_000; at += 600_000) {
    if (new Date(at).getUTCMinutes() === 10 && localTime(at, tz).hour === hour) return at
  }
  throw new Error('no such hour')
}

/**
 * A profile's events of one kind, oldest first, as the app reads them. An event's summary and data are encrypted at
 * rest, so a test that reads the table sees ciphertext, and "it does not contain the name" on ciphertext proves nothing.
 */
export async function eventsOf(h: Harness, userId: string, kind: string): Promise<{ id: string; summary: string; data: Record<string, unknown> | null }[]> {
  const rows = await h.deps.db.$client<{ id: string }[]>`select id from events where user_id = ${userId} and kind = ${kind} order by at, id`
  const summaries = new Map((await h.deps.store.listEvents(userId, { limit: 100_000 })).map((e) => [e.id, e.summary]))
  return Promise.all(rows.map(async (r) => ({ id: r.id, summary: summaries.get(r.id) ?? '', data: (await h.deps.store.eventData(userId, r.id)) as Record<string, unknown> | null })))
}

/**
 * An authorization in force, for tests that are not about signing and set a profile up straight in the store. Without
 * one no agent turn runs for a hosted profile (runtime.ts).
 */
export const signed = (signedName: string) => ({ authorization: { signedName, signedAt: Date.now(), ip: null, userAgent: null, version: 'test' } })

export function confirmLink(mail: StubMailDriver, address: string): string {
  const link = mail.lastTo(address)?.text.match(/https?:\/\/\S+/)?.[0]
  if (!link) throw new Error('no confirmation link for ' + address)
  return link
}
