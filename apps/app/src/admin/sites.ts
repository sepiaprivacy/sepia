import type { AdminPageHealth, AdminSite, AdminSites, AdminSiteState } from '@sepia/contracts'
import { ago, CHECK_REASON, isLong, SITE_STATE, span, startOfDay } from './words'

// What the panel makes of a site: the two answers, search and remove, and why one of them is no.

const BAD: ReadonlySet<AdminSiteState> = new Set(['turns_away', 'human_check', 'changed'])
export const isBad = (h: Pick<AdminPageHealth, 'state'> | null): boolean => !!h && BAD.has(h.state)
/** Something here does not work: the search, the form, or the opt-out page. */
export const inTrouble = (s: Pick<AdminSite, 'state' | 'optOut'>): boolean => isBad(s) || isBad(s.optOut)
/** It was tried lately, by a customer's work or by a check. */
export const isKnown = (h: Pick<AdminPageHealth, 'state'> | null): boolean => !!h && h.state !== 'not_checked'
export const neverTried = (h: Pick<AdminPageHealth, 'state' | 'lastSuccessAt' | 'lastFailureAt'>): boolean => h.state === 'not_checked' && h.lastSuccessAt === null && h.lastFailureAt === null

/**
 * A search, a removal or a form went through for a customer. Without that we only know from a check that the page opens, which does not prove
 * that a search works.
 */
export const isProven = (h: Pick<AdminPageHealth, 'state' | 'days30'> | null): boolean => h?.state === 'working' && h.days30.worked > 0

/** Since when something is wrong here. null: nothing is, or something goes on and off. */
export const brokenSince = (s: AdminSite): number | null => {
  const all = [s, s.optOut].filter((h): h is AdminPageHealth => isBad(h)).map((h) => h.since)
  return all.length && all.every((x) => x !== null) ? Math.min(...all) : null
}
/** It broke yesterday or today, and nothing was wrong before. */
export const brokeLately = (s: AdminSite, now: number): boolean => (brokenSince(s) ?? 0) >= startOfDay(startOfDay(now) - 1)

export interface Answer {
  word: string
  bad: boolean
  /** How long it has been so. Empty: nothing to say. */
  time: string
}
/** One page of a site in a few words. */
export function answer(h: AdminPageHealth, now = Date.now()): Answer {
  if (isBad(h)) return { word: SITE_STATE[h.state], bad: true, time: h.since === null ? 'on and off' : span(h.since, now) }
  if (h.state === 'working') return { word: isProven(h) ? SITE_STATE.working : 'Opens', bad: false, time: isLong(h.workingSince, now) ? span(h.workingSince, now) : '' }
  if (neverTried(h)) return { word: SITE_STATE.not_checked, bad: false, time: '' }
  const last = Math.max(h.lastSuccessAt ?? 0, h.lastFailureAt ?? 0)
  return { word: 'Not tried lately', bad: false, time: `${last === h.lastSuccessAt ? 'worked' : 'failed'} ${ago(last, now)}` }
}

/** A site without trouble in one line, under a heading that says how it does already. `removals`: other sites were asked for one. */
export function fineLine(s: AdminSite, removals: boolean, now = Date.now()): string {
  const known = [s, s.optOut].filter((h): h is AdminPageHealth => isKnown(h))
  const from = known.map((h) => h.workingSince)
  const last = Math.max(...known.map((h) => h.lastSuccessAt ?? 0))
  const time = from.every((x) => isLong(x, now)) ? span(Math.max(...(from as number[])), now) : last ? `${known.some(isProven) ? 'worked' : 'opened'} ${ago(last, now)}` : ''
  const only = !isKnown(s) ? `only the removal, ${s.note ? 'it has no search' : 'no search yet'}` : removals && s.optOut && !isKnown(s.optOut) ? 'removal not tried' : ''
  return [time, only].filter(Boolean).join(', ')
}

/** What the last visit met, for a page we can no longer read. Every other state says it all. */
export function why(s: AdminSite): string {
  const seen = s.state === 'changed' ? s.check?.site : null
  return seen?.result === 'unreadable' && seen.reason ? CHECK_REASON[seen.reason] : ''
}

export interface SiteGroups {
  bad: AdminSite[]
  good: AdminSite[]
  /** The page opens, and nobody was searched there yet. */
  opens: AdminSite[]
  untried: AdminSite[]
}
/** Trouble first and there the newest first, then what works, then what nobody tried. */
export function groupSites(sites: readonly AdminSite[], q = ''): SiteGroups {
  const text = q.trim().toLowerCase()
  const some = sites.filter((s) => !text || s.name.toLowerCase().includes(text) || !!s.domain?.toLowerCase().includes(text)).sort((a, b) => a.name.localeCompare(b.name))
  const fine = some.filter((s) => !inTrouble(s))
  const opens = (s: AdminSite) => isKnown(s) && !isProven(s) && !isKnown(s.optOut)
  return {
    bad: some.filter(inTrouble).sort((a, b) => (brokenSince(b) ?? 0) - (brokenSince(a) ?? 0)),
    good: fine.filter((s) => (isKnown(s) || isKnown(s.optOut)) && !opens(s)),
    opens: fine.filter(opens),
    untried: fine.filter((s) => !isKnown(s) && !isKnown(s.optOut)),
  }
}

/** Sites a web search showed that are not in the catalog. */
export const findUnknown = (unknown: AdminSites['unknown'], q = ''): AdminSites['unknown'] => unknown.filter((u) => u.domain.includes(q.trim().toLowerCase()))
