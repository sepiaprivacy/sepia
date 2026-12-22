import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserClient, Mode } from '@sepia/contracts'
import type { MarketingSender } from '@sepia/mail'
import { createTestDatabase } from '@sepia/db/testing'
import { createApp } from '../src/app.ts'
import { createLogger } from '../src/log.ts'
import { startRuntime } from '../src/runtime.ts'
import { StubAgentRunner, StubMailDriver } from '../src/stubs.ts'
import { createDeps } from '../src/wiring.ts'

export const DATABASE_URL = process.env.DATABASE_URL

export async function setup(mode: Mode, opts: { env?: Record<string, string>; fetch?: typeof fetch; browser?: BrowserClient; marketingMail?: MarketingSender | null } = {}) {
  const db = await createTestDatabase(DATABASE_URL!)
  const filesDir = await mkdtemp(join(tmpdir(), 'bh-api-'))
  const selfMailbox = 'me@example.com'
  const mail = new StubMailDriver({ domain: 'mail.localhost', selfMailbox: mode === 'self' ? selfMailbox : null })
  let agent!: StubAgentRunner
  const deps = createDeps(
    { MODE: mode, DATABASE_URL: db.url, FILES_DIR: filesDir, APP_URL: 'http://localhost:8081', PUBLIC_URL: 'http://localhost:8787', SELF_MAILBOX: selfMailbox, ...opts.env },
    { mail, agent: ({ store }) => (agent = new StubAgentRunner({ store })), log: createLogger({}, 'error'), ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.browser ? { browser: opts.browser } : {}), ...(opts.marketingMail !== undefined ? { marketingMail: opts.marketingMail } : {}) },
  )
  await startRuntime(deps, { schedules: false })
  const app = createApp(deps)

  let token: string | null = null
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
