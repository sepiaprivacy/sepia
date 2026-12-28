// The operator's reports (removals-cli.ts): what removal costs, what failed and why, and what is stuck. Text only.
// Brokers and sites are named; customers never are: a profile appears as its id, and only in the money section.

import { CAP_MONTH_MS, CAP_YEAR_MS } from '@sepia/agent'
import { limitAfterChange, sharedLimitUsd, transition } from '@sepia/core'
import { AGE_BUCKETS, DELETED_PROFILE, type AppStore, type RemovalHealth, type SharedPayer, type SpendCaps, type SpendKind, type SpendReport, type StuckRequest, type WeeklyHealth } from '@sepia/db'

// Finished with a removal. "No record found" is the broker's word, not a removal: it is listed apart.
const DONE = ['deleted', 'opted_out']
// Outages of our own browser are listed apart: they say nothing about the broker.
const OURS = ['unavailable']
const sum = (counts: Record<string, number>, keys: readonly string[]) => keys.reduce((n, k) => n + (counts[k] ?? 0), 0)
const list = (counts: Record<string, number>) => Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')
const usd = (n: number) => (n > 0 && n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`)
/** The limits people on one plan share, by its size: "$4.80 in 30 days and $40.00 in a year for two people, ..." */
const sharedCaps = (c: SpendCaps) => `${usd(sharedLimitUsd(c.monthUsd, c.addedMonthUsd, 2))} in 30 days and ${usd(sharedLimitUsd(c.yearUsd, c.addedYearUsd, 2))} in a year for two people, ${usd(c.addedMonthUsd)} and ${usd(c.addedYearUsd)} more for each one after that`

/** The operator's list of what does not work yet, worst first: the companies most customers are stuck on. All time. */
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
    h.overCap && caps ? `SPEND: ${h.overCap} profile${h.overCap === 1 ? ' is' : 's are'} over the spend cap (${usd(caps.monthUsd)} in 30 days, ${usd(caps.yearUsd)} in a year). Their AI work (replies, forms, scans) waits until their spend is back under it; letters and deadlines go on.` : '',
    h.householdsOverCap && caps ? `SPEND: ${h.householdsOverCap} plan${h.householdsOverCap === 1 ? '' : 's'} for several people ${h.householdsOverCap === 1 ? 'is' : 'are'} at the limit ${h.householdsOverCap === 1 ? 'its' : 'their'} people share (${sharedCaps(caps)}). The AI work of everyone on ${h.householdsOverCap === 1 ? 'it' : 'them'} waits; letters and deadlines go on.` : '',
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

// ───────────── the weekly report ─────────────

export interface WeeklyInput {
  now: number
  days: number
  caps: SpendCaps & { globalDayUsd: number }
  /** The ledger over the window. */
  spend: SpendReport
  /** Dollars per profile over the last 30 and 365 days: what the caps are counted over. */
  month: { userId: string; usd: number }[]
  year: { userId: string; usd: number }[]
  /** Plans for several people by payer: the size, and what each paid for everyone it covers, over the same two windows. */
  /** `…Before`: the part spent before the plan was made smaller, if it was. */
  households: (SharedPayer & { month: number; year: number; monthBefore?: number; yearBefore?: number })[]
  /** Every profile together, since the start of the UTC day. */
  todayUsd: number
  health: WeeklyHealth
  /** Broker and site names by id (a people-search site's key is `ps:<id>`). */
  names: ReadonlyMap<string, string>
}

const KINDS: readonly SpendKind[] = ['turn', 'form', 'scan', 'research', 'opt_out', 'lead', 'strategy']
const KIND_LABEL: Record<SpendKind, string> = { turn: 'agent turns (model)', form: 'broker web forms', scan: 'people-search searches', research: 'listing research', opt_out: 'people-search opt-outs', lead: 'choosing and checking case work', strategy: 'the strategist' }
const GOOD = new Set(['submitted', 'found', 'none', 'done'])
const EVENT_LABEL: Record<string, string> = {
  agent_error: 'turns stopped by a model error',
  agent_budget: 'turns stopped at the step or cost limit',
  spend_cap: 'profiles told their AI work is waiting (spend cap)',
  scan_cap: 'profiles told that searching waits: removal comes first, or scans used their share',
  mail_unverified: 'mail that failed the sender check',
  mail_set_aside: 'unverified mail handed to the customer',
  reply_unclear: 'replies nobody could classify, handed to the customer',
  reply_dropped: 'filed replies whose request was gone',
  ps_handoff: 'people-search opt-outs handed to the customer',
  letter_failed: 'letters that could not be sent',
  letter_bounced: 'letters that bounced',
}

/** Nearest-rank percentile of a sorted list. */
export function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!
}

function perCustomer(label: string, rows: readonly { userId: string; usd: number }[]): string {
  const xs = rows.filter((r) => r.userId !== DELETED_PROFILE).map((r) => r.usd).sort((a, b) => a - b)
  if (!xs.length) return `    ${label.padEnd(10)} nobody has cost anything`
  return `    ${label.padEnd(10)} ${String(xs.length).padStart(5)} profiles   median ${usd(percentile(xs, 50))}   p90 ${usd(percentile(xs, 90))}   p99 ${usd(percentile(xs, 99))}   most ${usd(xs.at(-1)!)}`
}

/** Rows of `key -> outcome -> count`, worst (most failures) first, as "name   failed 3, blocked 1 | found 2". */
function byReason(rows: readonly { key: string; outcome: string; n: number }[], name: (key: string) => string, max = 25): string[] {
  const by = new Map<string, Record<string, number>>()
  for (const r of rows) by.set(r.key, { ...by.get(r.key), [r.outcome]: (by.get(r.key)?.[r.outcome] ?? 0) + r.n })
  const table = [...by].map(([key, counts]) => {
    const bad = Object.fromEntries(Object.entries(counts).filter(([k]) => !GOOD.has(k)))
    const good = Object.fromEntries(Object.entries(counts).filter(([k]) => GOOD.has(k)))
    return { key, bad, good, failures: sum(bad, Object.keys(bad)) }
  })
  const failing = table.filter((r) => r.failures > 0).sort((a, b) => b.failures - a.failures || (a.key < b.key ? -1 : 1))
  if (!failing.length) return ['    nothing failed']
  return [
    ...failing.slice(0, max).map((r) => `    ${name(r.key).slice(0, 34).padEnd(35)} ${list(r.bad)}${Object.keys(r.good).length ? ` | worked: ${list(r.good)}` : ''}`),
    ...(failing.length > max ? [`    and ${failing.length - max} more`] : []),
  ]
}

function ageTable(rows: readonly { key: string; age: string; n: number }[]): string[] {
  const keys = [...new Set(rows.map((r) => r.key))].sort()
  if (!keys.length) return ['    none']
  const cell = (key: string, age: string) => String(rows.find((r) => r.key === key && r.age === age)?.n ?? 0).padStart(14)
  return [`    ${''.padEnd(18)}${AGE_BUCKETS.map((a) => a.padStart(14)).join('')}`, ...keys.map((k) => `    ${k.padEnd(18)}${AGE_BUCKETS.map((a) => cell(k, a)).join('')}`)]
}

/**
 * The weekly report: what the work cost (per customer, per kind, the dearest profiles, who a cap stopped), what
 * failed in the window and why (by broker and by site), and what is stuck, by state and by how long.
 */
export function weeklyReport(i: WeeklyInput): string {
  const name = (key: string) => i.names.get(key) ?? key
  const total = i.spend.outcomes.reduce((n, o) => n + o.usd, 0)
  const estimated = i.spend.outcomes.reduce((n, o) => n + o.estimatedUsd, 0)
  const gone = i.spend.profiles.find((p) => p.userId === DELETED_PROFILE)?.usd ?? 0
  const yearOf = new Map(i.year.map((p) => [p.userId, p.usd]))
  const monthOf = new Map(i.month.map((p) => [p.userId, p.usd]))
  const stopped = [...new Set([...i.month, ...i.year].map((p) => p.userId))]
    .filter((id) => id !== DELETED_PROFILE)
    .map((id) => ({ id, month: monthOf.get(id) ?? 0, year: yearOf.get(id) ?? 0 }))
    .filter((p) => (i.caps.monthUsd > 0 && p.month >= i.caps.monthUsd) || (i.caps.yearUsd > 0 && p.year >= i.caps.yearUsd))
    .sort((a, b) => b.year - a.year)

  const lines: string[] = [`Sepia report: ${day(i.now - i.days * 86_400_000)} to ${day(i.now)} (${i.days} days)`, '', 'MONEY (model spend from the ledger; mail, servers and fees are not in it)']
  lines.push(`  Spent in the window: ${usd(total)}${estimated > 0 ? `, of which ${usd(estimated)} is estimated from steps because the browser run reported no cost` : ''}${gone > 0 ? `, ${usd(gone)} for accounts since deleted` : ''}`)
  lines.push(`  Today so far: ${usd(i.todayUsd)}${i.caps.globalDayUsd > 0 ? ` of the ${usd(i.caps.globalDayUsd)} daily stop${i.todayUsd >= i.caps.globalDayUsd ? '  << REACHED: all AI work waits for tomorrow' : ''}` : ' (no daily stop set)'}`)
  lines.push('  Cost per customer, profiles with any spend:')
  lines.push(perCustomer(`${i.days} days`, i.spend.profiles), perCustomer('30 days', i.month), perCustomer('365 days', i.year))

  lines.push('  Cost by kind in the window:')
  for (const kind of KINDS) {
    const rows = i.spend.outcomes.filter((o) => o.kind === kind)
    if (!rows.length) continue
    const runs = rows.reduce((n, o) => n + o.runs, 0)
    const cost = rows.reduce((n, o) => n + o.usd, 0)
    lines.push(`    ${KIND_LABEL[kind].padEnd(24)} ${String(runs).padStart(6)} runs   ${usd(cost).padStart(8)}   ${usd(cost / runs)} each`)
    for (const o of rows.sort((a, b) => b.usd - a.usd)) lines.push(`      ${(o.outcome || 'unknown').padEnd(22)} ${String(o.runs).padStart(6)} runs   ${usd(o.usd).padStart(8)}   ${usd(o.usd / o.runs)} each`)
  }
  if (!i.spend.outcomes.length) lines.push('    nothing was spent')

  lines.push(`  Most expensive profiles, last 30 days${i.caps.monthUsd > 0 ? ` (cap ${usd(i.caps.monthUsd)})` : ''}:`)
  const top = i.month.filter((p) => p.userId !== DELETED_PROFILE).slice(0, 10)
  for (const p of top) lines.push(`    ${p.userId.padEnd(36)} ${usd(p.usd).padStart(8)}   365 days ${usd(yearOf.get(p.userId) ?? p.usd)}`)
  if (!top.length) lines.push('    none')

  lines.push(`  Stopped by a spend cap now: ${stopped.length} profile${stopped.length === 1 ? '' : 's'}. Their letters and deadlines continue; replies, forms and scans wait.`)
  for (const p of stopped.slice(0, 50)) lines.push(`    ${p.id.padEnd(36)} 30 days ${usd(p.month)}   365 days ${usd(p.year)}`)

  type Payer = (typeof i.households)[number]
  const monthLimit = (h: Payer) => limitAfterChange((n) => sharedLimitUsd(i.caps.monthUsd, i.caps.addedMonthUsd, n), h, CAP_MONTH_MS, i.now, h.monthBefore ?? 0)
  const yearLimit = (h: Payer) => limitAfterChange((n) => sharedLimitUsd(i.caps.yearUsd, i.caps.addedYearUsd, n), h, CAP_YEAR_MS, i.now, h.yearBefore ?? 0)
  const full = i.households.filter((h) => (monthLimit(h) > 0 && h.month >= monthLimit(h)) || (yearLimit(h) > 0 && h.year >= yearLimit(h))).sort((a, b) => b.year - a.year)
  lines.push(`  Plans for several people at the limit those people share now: ${full.length} of ${i.households.length} (${sharedCaps(i.caps)}), by payer:`)
  for (const h of full.slice(0, 50)) lines.push(`    ${h.payerId.padEnd(36)} ${h.people} people   30 days ${usd(h.month)}   365 days ${usd(h.year)}`)
  if (!full.length) lines.push('    none')

  lines.push('  Most expensive brokers and sites in the window:')
  for (const t of i.spend.targets.slice(0, 10)) lines.push(`    ${name(t.target).slice(0, 34).padEnd(35)} ${String(t.runs).padStart(5)} runs   ${usd(t.usd).padStart(8)}`)
  if (!i.spend.targets.length) lines.push('    none')

  const h = i.health
  lines.push('', 'WHAT FAILED IN THE WINDOW, BY REASON')
  lines.push('  Broker web forms:', ...byReason(h.forms.map((r) => ({ key: r.brokerId, outcome: r.outcome, n: r.n })), name))
  lines.push('  Letters to brokers:', ...byReason(h.mail.map((r) => ({ key: r.brokerId, outcome: r.kind, n: r.n })), name))
  lines.push('  People-search searches, paid scans:', ...byReason(h.searches.filter((r) => !r.audit).map((r) => ({ key: `ps:${r.siteId}`, outcome: r.outcome, n: r.n })), name))
  lines.push('  People-search searches, free audits (plain code, no model):', ...byReason(h.searches.filter((r) => r.audit).map((r) => ({ key: `ps:${r.siteId}`, outcome: r.outcome, n: r.n })), name))
  // A confirmation link that did not go through reads "link failed"; one that did counts with the submitted opt-outs.
  lines.push('  People-search opt-outs and confirmation links:', ...byReason(h.optOuts.map((r) => ({ key: `ps:${r.siteId}`, outcome: r.kind === 'verify' && r.outcome !== 'submitted' ? `link ${r.outcome}` : r.outcome, n: r.n })), name))
  lines.push('  Other trouble:')
  const events = [...h.events].sort((a, b) => b.n - a.n)
  for (const e of events) lines.push(`    ${String(e.n).padStart(5)}  ${EVENT_LABEL[e.kind] ?? e.kind} (${e.profiles} profile${e.profiles === 1 ? '' : 's'})`)
  if (!events.length) lines.push('    none')

  lines.push('', 'STUCK')
  lines.push('  Requests not finished, by state and time since anything changed:', ...ageTable(h.stuckRequests.map((r) => ({ key: r.state, age: r.age, n: r.n }))))
  lines.push('  People-search listings not finished:', ...ageTable(h.stuckListings.map((r) => ({ key: r.status, age: r.age, n: r.n }))))
  lines.push(`  Verified replies waiting three days or more: ${h.repliesWaiting.unread} unread, ${h.repliesWaiting.filed} filed while on hold`)
  lines.push(`  Tasks waiting for customers: ${h.openTasks.length ? [...h.openTasks].sort((a, b) => b.n - a.n).map((t) => `${t.kind} ${t.n}`).join(', ') : 'none'}`)
  return lines.join('\n')
}
