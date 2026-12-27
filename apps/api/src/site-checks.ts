// The site check (SITE_CHECKS, docs/admin.md): does each people-search site's own public search page still open, and can its search form
// be read? About once a day per site, one visit at a time, by plain code in the browser service.
//
// A visit takes a page address from our own catalog and nothing else: no name is typed, no customer is looked up, and this file
// reads no customer's data. A human check is never tried, it is the answer. Nothing is submitted, so the hold on letters does not
// stop it.
//
// Two failed visits in a row to a site that worked, or a site that works again, is news for the operator: ops.ts puts it in
// the health check's email, all sites together, at most once a day.

import type { VisitSite } from '@sepia/agent'
import { getSite, peopleSearchSites, publicSearchPage, type PeopleSearchSite } from '@sepia/broker-data/people-search'
import type { AdminSiteCheck } from '@sepia/contracts'
import type { SiteCheckRow, SiteCheckStore } from '@sepia/db'
import { withLock } from './runtime.ts'
import type { Deps } from './wiring.ts'

const HOUR = 3_600_000
/** A bit under a day, so that a site's turn does not slide later and later. */
export const CHECK_EVERY_MS = 23 * HOUR
/** A visit that failed on our side is tried again sooner. */
export const RETRY_OURS_MS = 2 * HOUR
const VISIT_SECONDS = 120
/** The browser service says at once when it has no browser to spare. Without that answer by then, the visit is under way. */
const TURNED_AWAY_WITHIN_MS = 3_000
const LOCK = 'sepia-site-check'

export interface SiteChecks {
  /** The latest check of each site that has one, by the panel's key: `ps:<site id>`. */
  latest(): Promise<ReadonlyMap<string, AdminSiteCheck>>
  /**
   * Start a check of one site and do not wait for its result. `busy`: another check is running. `browsers_busy`: the browsers are at
   * work for customers, and the site was not visited. `unknown`: this site is not one that is checked.
   */
  checkNow(key: string): Promise<'started' | 'busy' | 'browsers_busy' | 'unknown'>
  /** The latest check's picture (PNG), or null. */
  screenshot(key: string): Promise<Uint8Array | null>
  /** The page a check of this site opens. null: it is not checked. */
  page(key: string): string | null
  /** The scheduled job: check the one site that has waited longest, if one is due. Returns its id. */
  checkNext(now?: number): Promise<string | null>
  /** Sites that stopped working, or came back, after `since`. */
  news(since: number): Promise<SiteNews[]>
}

export interface SiteNews {
  name: string
  /** false: it came back. */
  stopped: boolean
  result: Exclude<SiteCheckRow['siteResult'], null>
}

/** The site whose turn it is: never checked first, then the one that waited longest. */
export function nextDue(sites: readonly PeopleSearchSite[], rows: readonly SiteCheckRow[], now: number): PeopleSearchSite | null {
  const byId = new Map(rows.map((r) => [r.siteId, r]))
  const waited = (s: PeopleSearchSite) => now - (byId.get(s.id)?.at ?? 0)
  const due = sites.filter((s) => s.active && waited(s) >= (byId.get(s.id)?.result === 'our_error' ? RETRY_OURS_MS : CHECK_EVERY_MS))
  return due.sort((a, b) => waited(b) - waited(a))[0] ?? null
}

export function createSiteChecks(deps: Pick<Deps, 'db' | 'env' | 'log'>, store: SiteCheckStore, visit: VisitSite): SiteChecks {
  const siteOf = (key: string) => {
    const site = key.startsWith('ps:') ? getSite(key.slice(3)) : undefined
    return site?.active ? site : null
  }

  /** False: the browsers were busy, and the site was not visited. */
  async function check(site: PeopleSearchSite): Promise<boolean> {
    const seen = await visit({ url: publicSearchPage(site), domains: [...site.domains], timeoutSeconds: VISIT_SECONDS })
    // Customers' work has the browsers. The site was not visited, so nothing is written and it stays due.
    if (seen === 'busy') {
      deps.log.info('site check put off: the browsers are busy', { site: site.id })
      return false
    }
    await store.save(site.id, { result: seen.result, reason: seen.reason, screenshot: seen.screenshot ? Buffer.from(seen.screenshot, 'base64') : null }, Date.now())
    deps.log.info('site checked', { site: site.id, result: seen.result, reason: seen.reason, status: seen.status, seconds: seen.seconds })
    return true
  }

  return {
    async latest() {
      return new Map((await store.all()).map((r) => [`ps:${r.siteId}`, { at: r.at, result: r.result, reason: r.reason, site: r.siteResult && r.siteAt !== null ? { at: r.siteAt, result: r.siteResult, reason: r.siteReason } : null, failingSince: r.failingSince, lastGoodAt: r.lastGoodAt, lastChangeAt: r.lastChangeAt, failedInARow: r.failedInARow, screenshot: r.screenshotKey !== null }]))
    },

    async checkNow(key) {
      const site = siteOf(key)
      if (!site) return 'unknown'
      return new Promise((answer, fail) => {
        withLock(deps, LOCK, async () => {
          const underWay = setTimeout(() => answer('started'), TURNED_AWAY_WITHIN_MS)
          try {
            answer((await check(site)) ? 'started' : 'browsers_busy')
          } finally {
            clearTimeout(underWay)
          }
        }).then((ran) => ran || answer('busy'), (err: unknown) => {
          deps.log.error('site check failed', { site: site.id, err })
          fail(err) // does nothing once it was answered
        })
      })
    },

    screenshot: async (key) => (siteOf(key) ? store.screenshot(key.slice(3)) : null),

    page(key) {
      const site = siteOf(key)
      return site && publicSearchPage(site)
    },

    async checkNext(now = Date.now()) {
      let checked: string | null = null
      await withLock(deps, LOCK, async () => {
        const site = nextDue(peopleSearchSites, await store.all(), now)
        if (!site) return
        checked = site.id
        await check(site)
      })
      return checked
    },

    async news(since) {
      return (await store.changedSince(since)).flatMap((r) => {
        const site = siteOf(`ps:${r.siteId}`)
        return site && r.siteResult ? [{ name: site.name, stopped: r.stoppedAt !== null, result: r.siteResult }] : []
      })
    },
  }
}
