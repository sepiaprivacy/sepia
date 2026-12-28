// HTTP client for the browser service (services/browser): POST /fill with a FillRequest, get a FillResult back;
// POST /search with a SearchRequest, get a SearchResult back.
//
// A form job is never given up on while the service may still be filling it. The wait covers the service's own queue
// wait, the job's time limit and its teardown; and if the connection drops anyway, the result is picked up by the
// job's key (GET /fill/{jobKey}) instead of being thrown away. What the service could not do at all comes back as
// `unavailable` (our outage), never as the broker's failure. A job that ran but whose result is lost or unreadable is
// `unconfirmed`: the form may have been sent, so it is not sent again at once.

import { type CloudCredentials, FillRequest, FillResult, PageRequest, PageResult, SearchRequest, SearchResult, WebSearchRequest, WebSearchResult, type BrowserClient } from '@sepia/contracts'
import type { ZodType } from 'zod/v4'
import { createCloudCredentials } from './cloud-browser.ts'
import { readConfig } from './config.ts'

export interface BrowserClientOptions {
  fetch?: typeof fetch
  /** Short-lived AWS credentials per job; defaults to the environment's (see cloud-browser.ts). */
  cloudCredentials?: (() => Promise<CloudCredentials>) | null
  /** Tests: skip the real pauses between pickup tries. */
  sleep?: (ms: number) => Promise<void>
}

/** On top of the queue wait and the job's time limit: the service's teardown (60 s) and the network. */
const GRACE_S = 90
const PICKUP_EVERY_MS = 5_000
/** A request that failed this fast never reached a browser: nothing ran. */
const NEVER_STARTED_MS = 10_000

/** Turned away because every browser is busy (503): nothing was started, so it is asked again. After this many times it is an error. */
const BUSY_TRIES = 5
const BUSY_WAIT_MS = 30_000

const isTimeout = (err: unknown) => err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')

export function createBrowserClient(env: NodeJS.ProcessEnv, options: BrowserClientOptions = {}): BrowserClient {
  const config = readConfig(env)
  const base = config.browserUrl
  const doFetch = options.fetch ?? fetch
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const cloud = options.cloudCredentials === undefined ? createCloudCredentials(env) : options.cloudCredentials
  const body = async (req: object) => JSON.stringify({ ...req, ...(cloud ? { cloudCredentials: await cloud() } : {}) })
  const waitSeconds = (timeoutSeconds: number) => config.browserQueueWaitSeconds + timeoutSeconds + GRACE_S

  const unavailable = (req: FillRequest, reason: string, notes: string): FillResult => ({ outcome: 'unavailable', finalUrl: null, screenshot: null, notes, steps: 0, model: '', seconds: 0, kind: req.kind ?? 'form', reason, costUsd: null })

  /** The result of a job the service ran (or is still running) under this key. Null: it does not know the key. */
  async function pickUp(jobKey: string, untilMs: number): Promise<FillResult | 'running' | null> {
    let misses = 0
    while (Date.now() < untilMs) {
      try {
        const res = await doFetch(`${base}/fill/${encodeURIComponent(jobKey)}`, { signal: AbortSignal.timeout(10_000) })
        if (res.status === 200) {
          const parsed = FillResult.safeParse(await res.json())
          return parsed.success ? parsed.data : null
        }
        if (res.status !== 202) return null
        misses = 0
      } catch {
        if (++misses >= 3) return null
      }
      await sleep(PICKUP_EVERY_MS)
    }
    return 'running'
  }

  /** A job that only looks: a search, one page, a web search. Throws when the service could not do it. */
  async function looking<T>(path: string, req: object, timeoutSeconds: number, schema: ZodType<T>): Promise<T> {
    let res: Response
    for (let n = 1; ; n++) {
      const payload = await body(req)
      try {
        res = await doFetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload, signal: AbortSignal.timeout(waitSeconds(timeoutSeconds) * 1000) })
      } catch (err) {
        const why = isTimeout(err) ? `timed out after ${waitSeconds(timeoutSeconds)}s` : String(err)
        throw new Error(`Browser service unreachable: ${why}`)
      }
      if (res.status !== 503 || n >= BUSY_TRIES) break
      await res.body?.cancel().catch(() => {})
      await sleep(BUSY_WAIT_MS)
    }
    if (!res.ok) throw new Error(`Browser service answered ${res.status}: ${(await res.text()).slice(0, 300)}`)
    const parsed = schema.safeParse(await res.json())
    if (!parsed.success) throw new Error(`Browser service sent an invalid result: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
    return parsed.data
  }

  return {
    async search(input) {
      const req = SearchRequest.parse(input)
      return looking('/search', req, req.timeoutSeconds, SearchResult)
    },
    async page(input) {
      const req = PageRequest.parse(input)
      return looking('/page', req, req.timeoutSeconds, PageResult)
    },
    async webSearch(input) {
      const req = WebSearchRequest.parse(input)
      return looking('/web-search', req, req.timeoutSeconds, WebSearchResult)
    },
    async fill(input) {
      const req = FillRequest.parse(input)
      const started = Date.now()
      const payload = await body(req)
      let res: Response
      try {
        res = await doFetch(`${base}/fill`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload, signal: AbortSignal.timeout(waitSeconds(req.timeoutSeconds) * 1000) })
      } catch (err) {
        const why = isTimeout(err) ? 'it did not answer in time' : 'it could not be reached'
        // Refused or failed at once: no browser was started, so nothing was sent anywhere.
        if (!isTimeout(err) && Date.now() - started < NEVER_STARTED_MS) return unavailable(req, 'unreachable', `The browser service could not be reached. Nothing was submitted.`)
        // The job may be running, or finished, without us: ask for it by its key rather than send the form again.
        const found = req.jobKey ? await pickUp(req.jobKey, Date.now() + (req.timeoutSeconds + GRACE_S) * 1000) : null
        if (found && found !== 'running') return found
        // We cannot know whether the form was sent. Never "failed": that would send it again at once.
        return { ...unavailable(req, 'lost', `The browser service was working on this and ${why}; its result is lost. The form may have been sent.`), outcome: 'unconfirmed', submitPressed: true }
      }
      // Turned away before it started (queue full, or no browser came free in time): safe to try again later.
      if (res.status === 503) return unavailable(req, 'queue_full', 'The browser service was busy and did not start this job. Nothing was submitted.')
      if (!res.ok) return unavailable(req, 'service_error', `The browser service answered ${res.status}. Nothing was submitted.`)
      const parsed = FillResult.safeParse(await res.json().catch(() => null))
      // The job ran and we cannot read what it did. Not an outage (that would send the form again within the hour) and
      // not a failure: the form may have been sent.
      if (!parsed.success) return { ...unavailable(req, 'invalid_result', 'The browser service ran this job and its answer could not be read. The form may have been sent.'), outcome: 'unconfirmed', submitPressed: true }
      return parsed.data
    },
  }
}
