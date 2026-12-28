// The operator's view of people-search across all customers: per site, how searches went (the free audit's too), how
// opt-outs went and why they failed, and where listings are stuck. Counts only; it names no customer.
// Printed by `pnpm --filter @sepia/api removals`, after the brokers.

import type { PeopleSearchHealth } from '@sepia/db'

const DAY = 86_400_000
/** An opt-out sent this long ago and still not proven gone is worth a look. */
const STUCK_AFTER_MS = 14 * DAY

const SEARCH_WORDS: Record<string, string> = { found: 'found people', none: 'found nobody', blocked: 'blocked', captcha_failed: 'human check', failed: 'failed' }
const OPT_OUT_WORDS: Record<string, string> = {
  submitted: 'sent',
  captcha_failed: 'human check',
  blocked: 'blocked',
  needs_id: 'wanted ID',
  not_found: 'no form found',
  failed: 'failed',
  'link submitted': 'link confirmed',
  'link captcha_failed': 'link: human check',
  'link blocked': 'link: blocked',
  'link needs_id': 'link: wanted ID',
  'link not_found': 'link: nothing to confirm',
  'link failed': 'link: failed',
}
const LISTING_WORDS: Record<string, string> = {
  found: 'waiting for the customer\'s answer',
  confirmed: 'opt-out due',
  reappeared: 'came back, opt-out due',
  submitted: 'sent, checking',
  awaiting_email: 'waiting for the confirmation email',
  opted_out: 'confirmed by the site, checking',
  removed: 'proven gone',
  rejected: 'not the customer',
  failed: 'gave up',
  id_refused: 'ID demanded, refused',
  manual: 'handed to the customer',
  'manual:pick': 'could not tell which record',
  'manual:phone': 'needs a phone call',
  'manual:account': 'needs an account',
  'manual:site': 'waits for their own browser',
  'manual:birthYear': 'needs a birth year',
  'manual:birthDate': 'needs a date of birth',
}

const sum = (counts: Record<string, number>, keep: (key: string) => boolean = () => true) => Object.entries(counts).reduce((n, [k, v]) => (keep(k) ? n + v : n), 0)
const list = (counts: Record<string, number>, words: Record<string, string>) =>
  Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${words[k] ?? k} ${n}`)
    .join(', ')

/** What is going wrong on one site: searches that got no answer, opt-outs that were not sent, listings that are stuck. */
export function siteProblems(s: PeopleSearchHealth['sites'][number], now: number): number {
  const stuck = s.oldestWaitingAt !== null && now - s.oldestWaitingAt > STUCK_AFTER_MS ? 1 : 0
  return sum(s.searches, (k) => k !== 'found' && k !== 'none') + sum(s.optOuts, (k) => k !== 'submitted' && k !== 'link submitted') + sum(s.listings, (k) => k === 'failed' || k === 'id_refused' || k.startsWith('manual')) + stuck
}

export function peopleSearchHealthReport(h: PeopleSearchHealth, names: ReadonlyMap<string, string>, opts: { all?: boolean; now?: number; days?: number } = {}): string {
  const now = opts.now ?? Date.now()
  const rows = h.sites.map((s) => ({ ...s, problems: siteProblems(s, now) })).filter((s) => opts.all || s.problems > 0)
  rows.sort((a, b) => b.problems - a.problems || (a.siteId < b.siteId ? -1 : 1))
  const head = `People-search, last ${opts.days ?? 30} days: ${rows.length} ${opts.all ? 'sites' : 'sites with problems'}.`
  return [
    head,
    ...rows.flatMap((s) => {
      const waiting = s.oldestWaitingAt !== null ? `; oldest opt-out not yet proven gone: ${Math.floor((now - s.oldestWaitingAt) / DAY)} days` : ''
      return [
        `  ${names.get(s.siteId) ?? s.siteId}`,
        `    searches ${sum(s.searches)}: ${list(s.searches, SEARCH_WORDS) || 'none'}`,
        `    opt-outs ${sum(s.optOuts)}: ${list(s.optOuts, OPT_OUT_WORDS) || 'none'}`,
        `    listings ${sum(s.listings)}: ${list(s.listings, LISTING_WORDS) || 'none'}${waiting}`,
      ]
    }),
  ].join('\n')
}
