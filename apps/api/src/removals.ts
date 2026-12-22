import { transition } from '@sepia/core'
import type { AppStore, RemovalHealth, SpendCaps, StuckRequest } from '@sepia/db'

// Finished with a removal. "No record found" is the broker's word, not a removal: it is listed apart.
const DONE = ['deleted', 'opted_out']
// Outages of our own browser are listed apart: they say nothing about the broker.
const OURS = ['unavailable']
const sum = (counts: Record<string, number>, keys: readonly string[]) => keys.reduce((n, k) => n + (counts[k] ?? 0), 0)
const list = (counts: Record<string, number>) => Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')
const usd = (n: number) => `$${n.toFixed(2)}`

/** The operator's list of what does not work yet, worst first: the companies most customers are stuck on. */
export function removalReport(h: RemovalHealth, names: ReadonlyMap<string, string>, all = false, caps?: SpendCaps): string {
  const rows = h.brokers.map((b) => {
    const total = sum(b.states, Object.keys(b.states))
    const stuck = sum(b.states, ['stuck', 'form_needed', 'verify_needed', 'bounced', 'complaint_ready', 'no_answer', 'refused'])
    const failures = sum(b.forms, Object.keys(b.forms).filter((k) => k !== 'submitted' && !OURS.includes(k))) + sum(b.mail, Object.keys(b.mail))
    return { ...b, total, done: sum(b.states, DONE), stuck, failures }
  })
  const total = rows.reduce((n, r) => n + r.total, 0)
  const done = rows.reduce((n, r) => n + r.done, 0)
  const spent = rows.reduce((n, r) => n + (r.formCostUsd ?? 0), 0)
  const outages = rows.reduce((n, r) => n + sum(r.forms, OURS), 0)
  const shown = rows.filter((r) => all || r.stuck > 0 || r.failures > 0).sort((a, b) => b.stuck - a.stuck || b.failures - a.failures || (a.brokerId < b.brokerId ? -1 : 1))
  const sites = h.sites.filter((s) => all || s.failed + s.captcha > 0).sort((a, b) => b.failed + b.captcha - (a.failed + a.captcha))
  // Mail that failed the sender check, by sender domain: a broker's helpdesk shows up here before anyone approves it.
  const unverified = (h.unverifiedMail ?? []).slice(0, all ? 200 : 30)
  // What is wrong on our own side comes first: until it is fixed nothing below it moves.
  const ours = [
    h.outageAlerts ? `OUR SIDE: ${h.outageAlerts} time${h.outageAlerts === 1 ? '' : 's'} in the last 14 days a customer's browser work failed 8 tries in a row because our own browser or model was not available. Check the browser service, BROWSER_MODEL and the provider rules (OPENROUTER_ZDR, OPENROUTER_PROVIDERS). Each is retried once a day until it works.` : '',
    h.overCap && caps ? `SPEND: ${h.overCap} profile${h.overCap === 1 ? ' is' : 's are'} over the spend cap (${usd(caps.monthUsd)} in 30 days, ${usd(caps.yearUsd)} in a year). No browser work runs for them until their spend is back under it.` : '',
  ].filter(Boolean)
  return [
    ...ours,
    `${done} of ${total} requests finished (deleted or opted out); ${rows.reduce((n, r) => n + (r.states.no_record ?? 0), 0)} more closed as no record found. Web form runs cost ${usd(spent)} so far.${outages ? ` ${outages} form runs did not happen because our own browser or model was not available.` : ''} ${shown.length} ${all ? 'brokers' : 'brokers with problems'}:`,
    ...shown.map((r) => `  ${(names.get(r.brokerId) ?? r.brokerId).slice(0, 36).padEnd(37)} stuck ${r.stuck}/${r.total}  ${[`states: ${list(r.states)}`, list(r.stuckWhy ?? {}) && `why: ${list(r.stuckWhy ?? {})}`, list(r.forms) && `forms: ${list(r.forms)}`, r.formCostUsd ? `cost: ${usd(r.formCostUsd)}` : '', list(r.mail) && `mail: ${list(r.mail)}`].filter(Boolean).join(' | ')}`),
    `${sites.length} people-search ${all ? 'sites' : 'sites with failures'}:`,
    ...sites.map((s) => `  ${s.siteId.padEnd(37)} opt-outs submitted ${s.submitted}, failed ${s.failed}, human check ${s.captcha}`),
    `${unverified.length} sender domains whose mail failed the sender check${all || unverified.length < 30 ? '' : ' (top 30)'}:`,
    ...unverified.map((u) => `  ${u.domain.padEnd(37)} ${u.reason.replace(/_/g, ' ')} ${u.n}`),
  ].join('\n')
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/**
 * The stuck list: every request Sepia could not finish by itself, oldest first, with the reason and the last run.
 * One line names a request, never a person. `removals screenshot <ref> <file>` writes that run's screenshot.
 */
export function stuckReport(stuck: readonly StuckRequest[], names: ReadonlyMap<string, string>): string {
  if (!stuck.length) return 'Nothing is stuck.'
  const byReason: Record<string, number> = {}
  for (const s of stuck) byReason[s.reason] = (byReason[s.reason] ?? 0) + 1
  return [
    `${stuck.length} stuck request${stuck.length === 1 ? '' : 's'} (${list(byReason)}). Fix the cause, then: removals retry <broker id | ref>`,
    ...stuck.map((s) => {
      const run = s.lastRun
      const last = run ? `last run ${day(run.at)}: ${run.outcome}${run.reason ? ` (${run.reason})` : ''}, ${run.steps} steps${run.costUsd != null ? `, ${usd(run.costUsd)}` : ''}${run.screenshotKey ? ', screenshot kept' : ''}. ${run.notes}` : 'no run recorded'
      return `  ${s.ref}  ${(names.get(s.brokerId) ?? s.brokerId).slice(0, 30).padEnd(31)} ${s.reason.padEnd(18)} since ${day(s.since)}  ${last}`.trimEnd()
    }),
  ].join('\n')
}

/**
 * Put stuck requests back to work after their cause was fixed: one request by its ref, or every stuck request of one
 * broker (one fix, every affected customer). Earlier tries no longer count; each customer's agent is woken.
 */
export async function requeueStuck(store: Pick<AppStore, 'stuckRequests' | 'getRequest' | 'saveRequest' | 'addEvent'>, wake: (userId: string) => Promise<unknown>, target: string, names: ReadonlyMap<string, string>, now = Date.now()): Promise<number> {
  let n = 0
  for (const s of await store.stuckRequests()) {
    if (s.ref !== target && s.brokerId !== target) continue
    const request = await store.getRequest(s.userId, s.ref)
    if (!request) continue
    const t = transition(request, { type: 'retry', at: now })
    if (t.request.state === 'stuck') continue
    await store.saveRequest(s.userId, t.request)
    const what = t.request.state === 'verify_needed' ? 'confirmation link' : 'web form'
    await store.addEvent(s.userId, { actor: 'system', kind: 'request_requeued', ref: s.ref, summary: `We are trying ${names.get(s.brokerId) ?? 'the broker'}'s ${what} again.` })
    await wake(s.userId)
    n++
  }
  return n
}
