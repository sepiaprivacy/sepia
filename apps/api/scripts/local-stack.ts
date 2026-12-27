// A throwaway API for trying the phone app on a simulator: the real API in dev mode, with its own database on the
// Postgres in DATABASE_URL, the running Mailpit for email, and a stand-in for the browser service that never opens a
// page. Nothing here reaches a broker, a people-search site, a model or a store.
//
//   DATABASE_URL=postgres://… pnpm --filter @sepia/api local-stack [--port 8797] [--plans live|beta] [--fresh] [--set KEY=VALUE]…
//   DATABASE_URL=postgres://… pnpm --filter @sepia/api local-stack --port 8797 --drop     remove its database and files
//   --store   a stand-in for RevenueCat on port+2, to try purchases on a simulator (apps/app/storekit/README.md)
//
// The database is kept between runs, so the API can be restarted under an app that is signed in. With plans live
// (the default, as on the hosted service) it prints an access code. Sign-in links are at http://localhost:8025.

import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { serve } from '@hono/node-server'
import type { FillRequest, FillResult, SearchCandidate, SearchRequest, SearchResult } from '@sepia/contracts'
import { runMigrations } from '@sepia/db'
import { dropDatabase, ensureDatabase } from '@sepia/db/testing'
import { MAX_PEOPLE } from '@sepia/core'
import { randomCode } from '../src/access-codes.ts'
import { createApp } from '../src/app.ts'
import { startRuntime } from '../src/runtime.ts'
import { REVENUECAT_API } from '../src/billing.ts'
import { createDeps } from '../src/wiring.ts'
import { startRevenueCatStandIn } from './revenuecat-stand-in.ts'

const { values } = parseArgs({ options: { port: { type: 'string', default: '8797' }, app: { type: 'string', default: 'http://localhost:8081' }, plans: { type: 'string', default: 'live' }, set: { type: 'string', multiple: true }, store: { type: 'boolean' }, fresh: { type: 'boolean' }, drop: { type: 'boolean' } } })
const port = Number(values.port)
const base = process.env.DATABASE_URL
if (!base || !Number.isInteger(port)) {
  console.error('Set DATABASE_URL to a Postgres on this computer, and --port to a free port.')
  process.exit(2)
}
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname)) {
  console.error('DATABASE_URL must be a Postgres on this computer: this script creates and drops a database.')
  process.exit(2)
}

const name = `sepia_local_${port}`
const files = join(tmpdir(), name)
if (values.fresh || values.drop) {
  await dropDatabase(base, name)
  await rm(files, { recursive: true, force: true })
}
if (values.drop) {
  console.log('Removed.')
  process.exit(0)
}

// ── the stand-in browser service (services/browser: POST /search, POST /fill, GET /health) ──
const picture = readFileSync(resolve(import.meta.dirname, '../../app/assets/mock/form-confirmation.png')).toString('base64')
const later = (ms: number) => new Promise((r) => setTimeout(r, ms))
let searches = 0

/** Every third site lists somebody with the searched name in the searched place; one more lists a possible namesake. */
function search(req: SearchRequest): SearchResult {
  const run = { finalUrl: req.url, screenshot: picture, notes: 'Stand-in for the browser service: no page was opened.', steps: 0, model: '', seconds: 1 }
  if (req.readUrls?.length) return { ...run, outcome: 'found', candidates: [], pages: req.readUrls.map((url) => ({ url, finalUrl: url, text: '', screenshot: picture })) }
  const n = searches++
  const { fullName, city, state } = req.inputs
  const candidate = (slug: string, locations: string[], age: number | null): SearchCandidate => ({ listingUrl: `https://${req.domains[0]}/person/${slug}`, name: fullName, age, locations, relatives: [], phones: [], screenshot: picture })
  const here = [city, state].filter(Boolean).join(', ')
  if (n % 3 === 0) return { ...run, outcome: 'found', candidates: [candidate('example-1', here ? [here] : [], 41)] }
  if (n % 3 === 1) return { ...run, outcome: 'found', candidates: [candidate('example-2', state ? [`Elsewhere, ${state}`] : [], null)] }
  return { ...run, outcome: 'none', candidates: [] }
}
const fill = (_req: FillRequest): FillResult => ({ outcome: 'failed', finalUrl: null, screenshot: picture, notes: 'Stand-in for the browser service: nothing was submitted.', steps: 0, model: '', seconds: 1, costUsd: 0 })

const browser = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (c: Buffer) => chunks.push(c))
  req.on('end', async () => {
    const answer = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (req.method !== 'POST') return answer(req.url === '/health' ? 200 : 404, { ok: req.url === '/health' })
    await later(400)
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (req.url === '/search') return answer(200, search(body as SearchRequest))
    if (req.url === '/fill') return answer(200, fill(body as FillRequest))
    return answer(404, { error: 'not_found' })
  })
})
await new Promise<void>((r) => browser.listen(port + 1, '127.0.0.1', r))

// ── the API ──
// Only what it needs is passed on: no key, token or cloud account this shell happens to hold.
const keep = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])))
const env: Record<string, string> = {
  ...keep,
  MODE: 'dev',
  HOST: '127.0.0.1',
  PORT: String(port),
  PUBLIC_URL: `http://localhost:${port}`,
  APP_URL: values.app,
  DATABASE_URL: await ensureDatabase(base, name),
  FILES_DIR: files,
  BROWSER_URL: `http://127.0.0.1:${port + 1}`,
  BROWSER_BLOCK_PRIVATE: 'false',
  PEOPLE_SEARCH_MODE: 'approve',
  BILLING_MODE: values.plans,
  MAIL_DOMAIN: `mail${port}.localhost`,
  ...(values.store ? { REVENUECAT_SECRET_KEY: 'stand-in', REVENUECAT_WEBHOOK_AUTH: 'Bearer stand-in' } : {}),
  // One more setting to try, such as APP_MIN_VERSION_IOS=9.0.0. Last, so it wins.
  ...Object.fromEntries((values.set ?? []).map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)])),
}
for (const k of Object.keys(process.env)) delete process.env[k]
Object.assign(process.env, env)

// The parts of src/main.ts, without its `.env`: this must not pick up the settings of a real install.
await runMigrations(env.DATABASE_URL!)
const storePort = port + 2
const store = values.store ? await startRevenueCatStandIn({ port: storePort, webhook: `http://127.0.0.1:${port}/api/billing/revenuecat`, auth: 'Bearer stand-in' }) : null
/** What the API would ask RevenueCat goes to the stand-in. */
const toStandIn: typeof fetch = (input, init) => fetch(typeof input === 'string' ? input.replace(new URL(REVENUECAT_API).origin, `http://127.0.0.1:${storePort}`) : input, init)
const deps = createDeps(process.env, store ? { fetch: toStandIn } : {})
await startRuntime(deps)
const server = serve({ fetch: createApp(deps).fetch, port, hostname: '127.0.0.1' })
let stopping = false
const stop = async () => {
  if (stopping) return
  stopping = true
  setTimeout(() => process.exit(1), 25_000).unref()
  server.close()
  browser.close()
  store?.close()
  await deps.close()
  process.exit(0)
}
process.on('SIGINT', () => void stop())
process.on('SIGTERM', () => void stop())

if (values.plans === 'live') {
  const code = randomCode()
  await deps.store.createAccessCode({ code, label: 'local', plan: 'sepia', people: MAX_PEOPLE, days: 90, maxUses: 50, redeemUntil: Date.now() + 90 * 86_400_000 })
  console.log(`Access code (${MAX_PEOPLE} people, 90 days): ${code}`)
}
console.log(`API http://localhost:${port}   email http://localhost:8025`)
if (store) console.log(`Stand-in for RevenueCat http://localhost:${storePort}   what it was asked: /log`)
