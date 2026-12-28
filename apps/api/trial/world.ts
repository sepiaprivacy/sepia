// The invented sites and the real browser service in front of them, in one process of their own
// (services/browser/tests/trial_service.py), and the handles the trial has on them.

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { TrialCase, TrialRecord } from './cases.ts'

const SERVICE = join(import.meta.dirname, '../../../services/browser')

export interface WorldEvent {
  at: number
  what: 'visit' | 'search' | 'web' | 'asked' | 'submitted' | 'confirmed' | 'touched' | 'escape' | 'overlap'
  site?: string
  kind?: 'front' | 'search' | 'listing' | 'optout' | 'confirm'
  path?: string
  wall?: string
  name?: string
  place?: string
  shown?: string[]
  engine?: string
  query?: string
  mode?: string
  id?: string
  by?: 'sepia' | 'person'
  url?: string
  host?: string
}
export interface WorldState {
  now: number
  events: WorldEvent[]
  records: (TrialRecord & { up: boolean; url: string; asked?: number; gone_at?: number })[]
}

export interface World {
  url: string
  load(c: TrialCase): Promise<void>
  pass(days: number): Promise<void>
  /** The person sends the site's form in their own browser. False: the site has no such listing. */
  personSends(site: string, url: string): Promise<boolean>
  /** The company of a site read its letter and takes the person's listings down. */
  companyRemoves(site: string): Promise<void>
  mail(): Promise<{ to: string; from: string; subject: string; text: string }[]>
  state(): Promise<WorldState>
  stop(): void
}

/** `real`: a model of OpenRouter reads the sites and fills the forms, through the gate. Without it the script does. */
export async function startWorld(modelUrl: string, log: (line: string) => void, real?: { gate: string; model: string } | null): Promise<World> {
  const python = join(SERVICE, '.venv/bin/python')
  if (!existsSync(python)) throw new Error('The browser service is not set up: run `uv sync` and `uv run playwright install chromium` in services/browser')
  // Only what it needs: no key or address of this computer's own settings gets in.
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, MODE: 'dev', BROWSER_CONCURRENCY: '3', BROWSER_MAX_STEPS: '10', ...(real ? { OPENROUTER_API_KEY: 'held-by-the-gate', BROWSER_MODEL: real.model, TRIAL_GATE: real.gate } : { MODEL_BASE_URL: modelUrl, BROWSER_MODEL: 'trial-browser' }), BROWSER_USE_LOGGING_LEVEL: 'result' }
  const child = spawn(python, ['-m', 'tests.trial_service'], { cwd: SERVICE, env, stdio: ['pipe', 'pipe', 'pipe'] })
  createInterface({ input: child.stderr }).on('line', log)
  const first = await new Promise<string>((ok, no) => {
    createInterface({ input: child.stdout }).once('line', ok)
    child.once('exit', (code) => no(new Error(`the browser service ended (${code})`)))
  })
  const url = `http://127.0.0.1:${(JSON.parse(first) as { port: number }).port}`
  const post = async (path: string, body: object = {}) => {
    const res = await fetch(`${url}/trial/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (!res.ok) throw new Error(`trial/${path}: ${res.status} ${await res.text()}`)
    return res.json() as Promise<any>
  }
  return {
    url,
    load: async (c) => void (await post('load', { records: c.records, sites: c.sites ?? {}, engines: c.engines ?? {} })),
    pass: async (days) => void (await post('pass', { days })),
    personSends: async (site, address) => (await post('person', { site, url: address })).ok,
    companyRemoves: async (site) => void (await post('person', { site })),
    mail: () => post('mail'),
    state: async () => (await fetch(`${url}/trial/state`)).json() as Promise<WorldState>,
    // Its input closes, and it ends with its browsers.
    stop: () => child.stdin.end(),
  }
}
