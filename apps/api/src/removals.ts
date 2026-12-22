import type { RemovalHealth } from '@sepia/db'

// Finished with a removal. "No record found" is the broker's word, not a removal: it is listed apart.
const DONE = ['deleted', 'opted_out']
const sum = (counts: Record<string, number>, keys: readonly string[]) => keys.reduce((n, k) => n + (counts[k] ?? 0), 0)
const list = (counts: Record<string, number>) => Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')

/** The operator's list of what does not work yet, worst first: the companies most customers are stuck on. */
export function removalReport(h: RemovalHealth, names: ReadonlyMap<string, string>, all = false): string {
  const rows = h.brokers.map((b) => {
    const total = sum(b.states, Object.keys(b.states))
    const stuck = sum(b.states, ['form_needed', 'verify_needed', 'bounced', 'complaint_ready', 'no_answer', 'refused'])
    const failures = sum(b.forms, Object.keys(b.forms).filter((k) => k !== 'submitted')) + sum(b.mail, Object.keys(b.mail))
    return { ...b, total, done: sum(b.states, DONE), stuck, failures }
  })
  const total = rows.reduce((n, r) => n + r.total, 0)
  const done = rows.reduce((n, r) => n + r.done, 0)
  const shown = rows.filter((r) => all || r.stuck > 0 || r.failures > 0).sort((a, b) => b.stuck - a.stuck || b.failures - a.failures || (a.brokerId < b.brokerId ? -1 : 1))
  const sites = h.sites.filter((s) => all || s.failed + s.captcha > 0).sort((a, b) => b.failed + b.captcha - (a.failed + a.captcha))
  // Mail that failed the sender check, by sender domain: a broker's helpdesk shows up here before anyone approves it.
  const unverified = (h.unverifiedMail ?? []).slice(0, all ? 200 : 30)
  return [
    `${done} of ${total} requests finished (deleted or opted out); ${rows.reduce((n, r) => n + (r.states.no_record ?? 0), 0)} more closed as no record found. ${shown.length} ${all ? 'brokers' : 'brokers with problems'}:`,
    ...shown.map((r) => `  ${(names.get(r.brokerId) ?? r.brokerId).slice(0, 36).padEnd(37)} stuck ${r.stuck}/${r.total}  ${[`states: ${list(r.states)}`, list(r.forms) && `forms: ${list(r.forms)}`, list(r.mail) && `mail: ${list(r.mail)}`].filter(Boolean).join(' | ')}`),
    `${sites.length} people-search ${all ? 'sites' : 'sites with failures'}:`,
    ...sites.map((s) => `  ${s.siteId.padEnd(37)} opt-outs submitted ${s.submitted}, failed ${s.failed}, human check ${s.captcha}`),
    `${unverified.length} sender domains whose mail failed the sender check${all || unverified.length < 30 ? '' : ' (top 30)'}:`,
    ...unverified.map((u) => `  ${u.domain.padEnd(37)} ${u.reason.replace(/_/g, ' ')} ${u.n}`),
  ].join('\n')
}
