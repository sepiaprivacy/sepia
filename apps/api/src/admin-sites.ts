// The admin panel's view of the sites: which people-search sites and broker web forms work, from the tries made for real, and
// from the site checks (docs/admin.md). What we call working is decided here and nowhere else.

import { brokers } from '@sepia/broker-data'
import { peopleSearchSites } from '@sepia/broker-data/people-search'
import { ADMIN_SITE_STATES, type AdminPageHealth, type AdminSite, type AdminSiteCheck, type AdminSiteDetail, type AdminSites, type AdminSiteState } from '@sepia/contracts'
import type { AdminStore, PageTries } from '@sepia/db'
import type { SiteChecks } from './site-checks.ts'

const DAY = 86_400_000

export function groupBy<K, V>(rows: readonly V[], key: (row: V) => K): Map<K, V[]> {
  const out = new Map<K, V[]>()
  for (const r of rows) {
    const k = key(r)
    if (!out.has(k)) out.set(k, [])
    out.get(k)!.push(r)
  }
  return out
}

/** A check or a try older than this says nothing about today. The store looks at tries just as far back (`PageTries.latest`). */
const LATELY_MS = 14 * DAY
/** Tries needed on both sides before a trend is named, and how far the rate must move. */
const TREND = { tries: 3, move: 0.15 } as const

const isGood = (outcome: string) => outcome === 'found' || outcome === 'none' || outcome === 'submitted'
/** What a failed try says about the site. Any outcome not named here means the page was not as expected. */
const FAILURE: Record<string, AdminSiteState> = { captcha_failed: 'human_check', blocked: 'turns_away', needs_id: 'turns_away' }

/** From the newest tries, newest first: works when at least half of them did, else the most common failure (the newest of two equal ones). */
export function stateOf(latest: readonly string[]): AdminSiteState {
  if (!latest.length) return 'not_checked'
  if (latest.filter(isGood).length * 2 >= latest.length) return 'working'
  const n = new Map<AdminSiteState, number>()
  for (const o of latest) if (!isGood(o)) n.set(FAILURE[o] ?? 'changed', (n.get(FAILURE[o] ?? 'changed') ?? 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1])[0]![0]
}

const rate = (t: { tries: number; worked: number }) => (t.tries ? Math.round((t.worked / t.tries) * 1000) / 1000 : null)

export function trendOf(days7: { tries: number; worked: number }, days30: { tries: number; worked: number }): AdminPageHealth['trend'] {
  const before = { tries: days30.tries - days7.tries, worked: days30.worked - days7.worked }
  if (days7.tries < TREND.tries || before.tries < TREND.tries) return null
  const move = days7.worked / days7.tries - before.worked / before.tries
  return move >= TREND.move ? 'better' : move <= -TREND.move ? 'worse' : 'same'
}

/** From the tries alone. `since` is the first failure after the last success here, also for a page that works: `settled` clears it. */
const healthOf = (p: PageTries | undefined): AdminPageHealth => {
  const none = { tries: 0, worked: 0 }
  const [days7, days30] = [p?.days7 ?? none, p?.days30 ?? none]
  return { state: stateOf(p?.latest ?? []), since: p?.failingSince ?? null, lastSuccessAt: p?.lastSuccessAt ?? null, lastFailureAt: p?.lastFailureAt ?? null, days7: { ...days7, rate: rate(days7) }, days30: { ...days30, rate: rate(days30) }, trend: trendOf(days7, days30) }
}

const isBad = (state: AdminSiteState) => state !== 'working' && state !== 'not_checked'
const CHECKED: Record<NonNullable<AdminSiteCheck['site']>['result'], AdminSiteState> = { works: 'working', unreadable: 'changed', human_check: 'human_check', turned_away: 'turns_away' }
/** What is shown: only a page that does not work has a "since". */
const settled = (h: AdminPageHealth): AdminPageHealth => (isBad(h.state) ? h : { ...h, since: null })
const later = (a: number | null, b: number | null) => (a === null || b === null ? (a ?? b) : Math.max(a, b))

/**
 * Real tries say more than a visit to the first page, so a check decides only where there are none lately, or when it found
 * trouble after the last try that worked. That a page opens does not prove that a search works again. The check that counts is
 * the last one that reached the site: a visit that failed on our side takes nothing away from what is known.
 */
export function withCheck(h: AdminPageHealth, check: AdminSiteCheck | null, now: number): AdminPageHealth {
  const seen = check?.site
  if (!check || !seen) return settled(h)
  const said = now - seen.at < LATELY_MS ? CHECKED[seen.result] : null
  const state = said && (h.state === 'not_checked' || (h.state === 'working' && isBad(said) && seen.at > (h.lastSuccessAt ?? 0))) ? said : h.state
  let since = h.since
  if (isBad(state)) {
    // The checks' own row of failures counts from its start, unless a try worked in between: then from the check after that.
    const ok = h.lastSuccessAt ?? 0
    const checks = check.failingSince === null || seen.at <= ok ? null : check.failingSince > ok ? check.failingSince : seen.at
    // Where the checks alone say that it is broken, failed tries from before the last good check are another story.
    const tries = since !== null && (isBad(h.state) || since > (check.lastGoodAt ?? 0)) ? since : null
    since = tries !== null && checks !== null ? Math.min(tries, checks) : (tries ?? checks)
  }
  // A page that opens while the searches on it fail is not the last time it worked.
  const good = isBad(state) && since !== null && check.lastGoodAt !== null && check.lastGoodAt >= since ? null : check.lastGoodAt
  return settled({ ...h, state, since, lastSuccessAt: later(h.lastSuccessAt, good), lastFailureAt: later(h.lastFailureAt, seen.result === 'works' ? null : seen.at) })
}

const brokerById = new Map(brokers.map((b) => [b.id, b]))
const psById = new Map(peopleSearchSites.map((s) => [s.id, s]))
/** Brokers that can only be reached by a form. One that insists on its form instead of the letter shows up with the first try. */
const formOnly = brokers.filter((b) => !b.excluded && !b.email && (b.deleteUrl ?? b.privacyUrl ?? b.website)).map((b) => b.id)

export const siteName = (key: string): string | null => (key.startsWith('ps:') ? psById.get(key.slice(3))?.name : brokerById.get(key.slice(7))?.name) ?? null
/** Is this the key of a site or broker in the catalogs? */
export const isSiteKey = (key: string): boolean => (key.startsWith('ps:') && psById.has(key.slice(3))) || (key.startsWith('broker:') && brokerById.has(key.slice(7)))

type Checks = SiteChecks | null | undefined

function toSite(key: string, tries: readonly PageTries[], check: AdminSiteCheck | null, now: number): AdminSite {
  const page = (p: PageTries['page']) => tries.find((t) => t.site === key && t.page === p)
  if (key.startsWith('ps:')) {
    const s = psById.get(key.slice(3))!
    const search = healthOf(page('search'))
    return { key, kind: 'people_search', name: s.name, domain: s.domains[0] ?? null, ...withCheck(search, check, now), optOut: settled(healthOf(page('opt_out'))), check, note: s.active ? (s.noSearch ?? null) : 'This site no longer runs a people search.' }
  }
  const b = brokerById.get(key.slice(7))!
  return { key, kind: 'broker_form', name: b.name, domain: b.domains[0] ?? null, ...settled(healthOf(page('form'))), optOut: null, check, note: null }
}

export async function adminSites(admin: AdminStore, checks: Checks, filter: { state?: AdminSiteState | undefined; kind?: AdminSite['kind'] | undefined; q?: string | undefined }, now: number, unknown: AdminSites['unknown'] = []): Promise<AdminSites> {
  const [tries, seen] = await Promise.all([admin.pageTries(now), checks?.latest()])
  const bySite = groupBy(tries, (t) => t.site)
  const keys = new Set([
    ...peopleSearchSites.filter((s) => s.active).map((s) => `ps:${s.id}`),
    ...formOnly.map((id) => `broker:${id}`),
    ...tries.filter((t) => t.page === 'form' && isSiteKey(t.site)).map((t) => t.site),
  ])
  const all = [...keys].map((key) => toSite(key, bySite.get(key) ?? [], seen?.get(key) ?? null, now))
  const counts = Object.fromEntries(ADMIN_SITE_STATES.map((s) => [s, all.filter((x) => x.state === s).length])) as AdminSites['counts']
  const q = filter.q?.trim().toLowerCase()
  const order = (s: AdminSite) => ['turns_away', 'human_check', 'changed', 'working', 'not_checked'].indexOf(s.state)
  const sites = all
    .filter((s) => (!filter.state || s.state === filter.state) && (!filter.kind || s.kind === filter.kind) && (!q || s.name.toLowerCase().includes(q) || !!s.domain?.includes(q) || s.key.includes(q)))
    // What does not work first, and there the busiest first.
    .sort((a, b) => order(a) - order(b) || b.days30.tries - a.days30.tries || a.name.localeCompare(b.name))
  return { counts, checksOn: !!checks, sites, unknown }
}

const known = <T>(v: T | 'unknown'): T | null => (v === 'unknown' ? null : (v as T))

export async function adminSite(admin: AdminStore, checks: Checks, key: string, now: number): Promise<AdminSiteDetail | null> {
  if (!isSiteKey(key)) return null
  const [tries, seen, outcomes, recent] = await Promise.all([admin.pageTries(now, key), checks?.latest(), admin.siteOutcomes(now, key), admin.recentTries(key, 25)])
  const ps = key.startsWith('ps:') ? psById.get(key.slice(3))! : null
  const b = ps ? null : brokerById.get(key.slice(7))!
  return {
    ...toSite(key, tries, seen?.get(key) ?? null, now),
    outcomes,
    recent,
    checkPage: checks?.page(key) ?? null,
    optOutRoute: ps
      ? { url: known(ps.optOutUrl), needsListingUrl: known(ps.needsListingUrl), needsAccount: known(ps.needsAccount), confirmation: known(ps.confirmation), requires: [...(ps.formRequires ?? [])], readAt: ps.checkedAt }
      : { url: b!.deleteUrl ?? b!.privacyUrl ?? b!.website ?? null, needsListingUrl: null, needsAccount: null, confirmation: null, requires: [], readAt: null },
    // PROOF PLUGS IN HERE (contracts `AdminSiteDetail.proof`).
    proof: null,
  }
}
