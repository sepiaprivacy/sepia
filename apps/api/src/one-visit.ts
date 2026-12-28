// One visit at a time per site, over everything that runs: jobs of the investigator, today's scans, opt-outs, confirmation
// links and site checks. The case's own queue sees only its own jobs, so the rule is held where every visit passes: at the
// browser client. Used only while the investigator can be on for somebody.

import { siteForHost } from '@sepia/broker-data/people-search'
import type { VisitSite } from '@sepia/agent'
import { NOT_READY, NotReadyError, type BrowserClient, type FillResult, type VisitOptions } from '@sepia/contracts'
import { withLock } from './runtime.ts'
import type { Deps } from './wiring.ts'

const POLL_MS = 1_000
/** Longer than any one visit with its wait for a browser. */
const PATIENCE_MS = 30 * 60_000

type LockDeps = Pick<Deps, 'db' | 'env' | 'log'>

const lockOf = (address: string): string => {
  let host = address
  try {
    host = new URL(address).hostname
  } catch {
    // a bare domain
  }
  host = host.toLowerCase().replace(/^www\./, '')
  return `sepia-site:${siteForHost(host)?.id ?? host}`
}

/** Runs a visit once nobody else is on that site. `busy` when that took too long. */
export async function onSite<T>(deps: LockDeps, address: string, visit: () => Promise<T>, patienceMs = PATIENCE_MS): Promise<{ done: true; value: T } | { done: false }> {
  const until = Date.now() + patienceMs
  for (;;) {
    let out: { value: T } | undefined
    const ran = await withLock(deps, lockOf(address), async () => {
      out = { value: await visit() }
    })
    if (ran) return { done: true, value: out!.value }
    if (Date.now() >= until) return { done: false }
    await new Promise((r) => setTimeout(r, POLL_MS))
  }
}

const notStarted = (reason: string, notes: string): FillResult => ({ outcome: 'unavailable', finalUrl: null, screenshot: null, notes, steps: 0, model: '', seconds: 0, reason, submitPressed: false, costUsd: null })

/** Asks `VisitOptions.ready` right before a visit begins: whoever waited for a site or an engine may not want it any more. */
export function readyFirst(browser: BrowserClient): BrowserClient {
  const look = async <T>(o: VisitOptions | undefined, visit: () => Promise<T>): Promise<T> => {
    if (o?.ready && !(await o.ready())) throw new NotReadyError()
    return visit()
  }
  return {
    fill: async (req, o) => (o?.ready && !(await o.ready()) ? notStarted(NOT_READY, 'It was called off while it waited. Nothing was submitted.') : browser.fill(req)),
    ...(browser.search ? { search: (req, o) => look(o, () => browser.search!(req)) } : {}),
    ...(browser.page ? { page: (req, o) => look(o, () => browser.page!(req)) } : {}),
    ...(browser.webSearch ? { webSearch: (req, o) => look(o, () => browser.webSearch!(req)) } : {}),
  }
}

export function oneVisitPerSite(browser: BrowserClient, deps: () => LockDeps): BrowserClient {
  // Inside the lock: the wait for a site can be long.
  const inner = readyFirst(browser)
  const look = async <T>(address: string, visit: () => Promise<T>): Promise<T> => {
    const r = await onSite(deps(), address, visit)
    if (!r.done) throw new Error('another visit to this site did not end in time')
    return r.value
  }
  return {
    async fill(req, o) {
      const r = await onSite(deps(), req.url, () => inner.fill(req, o))
      // Nothing was started, so it is tried again later like any job the browser service turned away.
      return r.done ? r.value : notStarted('queue_full', 'Another visit to this site was still going on. Nothing was submitted.')
    },
    ...(inner.search ? { search: (req, o) => look(req.domains[0]!, () => inner.search!(req, o)) } : {}),
    ...(inner.page ? { page: (req, o) => look(req.domains[0]!, () => inner.page!(req, o)) } : {}),
    ...(inner.webSearch ? { webSearch: (req, o) => look(`engine-${req.engine}`, () => inner.webSearch!(req, o)) } : {}),
  }
}

/** A site check never waits: a site somebody is on is looked at another time. */
export function checkWhenFree(visit: VisitSite, deps: () => LockDeps): VisitSite {
  return async (req) => {
    const r = await onSite(deps(), req.domains[0]!, () => visit(req), 0)
    return r.done ? r.value : 'busy'
  }
}
