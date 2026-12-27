import type { AdminSite, AdminSiteKind, AdminSiteState } from '@sepia/contracts'

/** Known to be broken. */
const BAD: ReadonlySet<AdminSiteState> = new Set(['turns_away', 'human_check', 'changed'])
/** Something here does not work: the search, the form, or the opt-out page. */
export const inTrouble = (s: Pick<AdminSite, 'state'> & Partial<Pick<AdminSite, 'optOut'>>): boolean => BAD.has(s.state) || (!!s.optOut && BAD.has(s.optOut.state))

/** Since when: of the site, or of its opt-out page when only that is broken. null: nothing is broken. `at` null: it goes on and off. */
export function brokenSince(s: AdminSite): { at: number | null; optOut: boolean } | null {
  if (BAD.has(s.state)) return { at: s.since, optOut: false }
  return s.optOut && BAD.has(s.optOut.state) ? { at: s.optOut.since, optOut: true } : null
}

/** The list as it was asked for. The panel holds every site already, so nothing is asked again while somebody types. */
export function pickSites(sites: readonly AdminSite[], f: { state?: string; kind?: string; q?: string }): AdminSite[] {
  const q = f.q?.trim().toLowerCase()
  return sites.filter((s) => (!f.state || s.state === (f.state as AdminSiteState)) && (!f.kind || s.kind === (f.kind as AdminSiteKind)) && (!q || s.name.toLowerCase().includes(q) || !!s.domain?.toLowerCase().includes(q)))
}
