// POST /check on the browser service: one look at a site's own public search page. Apart from the client for searches and
// forms (browser.ts) on purpose: a request here has no field a customer's detail could go in.

import { SiteVisit, SiteVisitRequest, type CloudCredentials } from '@sepia/contracts'
import { createCloudCredentials } from './cloud-browser.ts'
import { readConfig } from './config.ts'

/** Look at one page. `busy`: a browser is at work for a customer, and the page was not opened. Throws only on a bad request. */
export type VisitSite = (req: SiteVisitRequest) => Promise<SiteVisit | 'busy'>

/** On top of the time limit (a check does not wait in the queue): the service's teardown and the network. */
const GRACE_S = 90

export function createSiteVisitor(env: NodeJS.ProcessEnv, options: { fetch?: typeof fetch; cloudCredentials?: (() => Promise<CloudCredentials>) | null } = {}): VisitSite {
  const { browserUrl } = readConfig(env)
  const cloud = options.cloudCredentials === undefined ? createCloudCredentials(env) : options.cloudCredentials
  const down: SiteVisit = { result: 'our_error', reason: 'service_down', status: null, screenshot: null, seconds: 0 }
  return async (input) => {
    const req = SiteVisitRequest.parse(input)
    try {
      const res = await (options.fetch ?? fetch)(`${browserUrl}/check`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...req, ...(cloud ? { cloudCredentials: await cloud() } : {}) }),
        signal: AbortSignal.timeout((req.timeoutSeconds + GRACE_S) * 1000),
      })
      if (res.status === 503) return 'busy'
      const parsed = res.ok ? SiteVisit.safeParse(await res.json()) : null
      return parsed?.success ? parsed.data : down
    } catch {
      return down
    }
  }
}
