// HTTP client for the browser service (services/browser): POST /fill with a FillRequest, get a FillResult back;
// POST /search with a SearchRequest, get a SearchResult back.

import { type CloudCredentials, FillRequest, FillResult, SearchRequest, SearchResult, type BrowserClient } from '@sepia/contracts'
import { createCloudCredentials } from './cloud-browser.ts'
import { readConfig } from './config.ts'

export interface BrowserClientOptions {
  fetch?: typeof fetch
  /** Short-lived AWS credentials per job; defaults to the environment's (see cloud-browser.ts). */
  cloudCredentials?: (() => Promise<CloudCredentials>) | null
}

export function createBrowserClient(env: NodeJS.ProcessEnv, options: BrowserClientOptions = {}): BrowserClient {
  const base = readConfig(env).browserUrl
  const doFetch = options.fetch ?? fetch
  const cloud = options.cloudCredentials === undefined ? createCloudCredentials(env) : options.cloudCredentials
  const body = async (req: object) => JSON.stringify({ ...req, ...(cloud ? { cloudCredentials: await cloud() } : {}) })
  return {
    async search(input) {
      const req = SearchRequest.parse(input)
      const signal = AbortSignal.timeout((req.timeoutSeconds + 120) * 1000)
      const payload = await body(req)
      let res: Response
      try {
        res = await doFetch(`${base}/search`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload, signal })
      } catch (err) {
        const why = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError') ? `timed out after ${req.timeoutSeconds + 120}s` : String(err)
        throw new Error(`Browser service unreachable: ${why}`)
      }
      if (!res.ok) throw new Error(`Browser service answered ${res.status}: ${(await res.text()).slice(0, 300)}`)
      const parsed = SearchResult.safeParse(await res.json())
      if (!parsed.success) throw new Error(`Browser service sent an invalid search result: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
      return parsed.data
    },
    async fill(input) {
      const req = FillRequest.parse(input)
      // The service has its own timeout; give it 30 seconds on top to answer.
      const signal = AbortSignal.timeout((req.timeoutSeconds + 120) * 1000)
      const payload = await body(req)
      let res: Response
      try {
        res = await doFetch(`${base}/fill`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload, signal })
      } catch (err) {
        const why = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError') ? `timed out after ${req.timeoutSeconds + 120}s` : String(err)
        throw new Error(`Browser service unreachable: ${why}`)
      }
      if (!res.ok) throw new Error(`Browser service answered ${res.status}: ${(await res.text()).slice(0, 300)}`)
      const parsed = FillResult.safeParse(await res.json())
      if (!parsed.success) throw new Error(`Browser service sent an invalid result: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
      return parsed.data
    },
  }
}
