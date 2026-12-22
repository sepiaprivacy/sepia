// The operator's reports (removals-cli.ts): what removal costs, what failed and why, and what is stuck. Text only.
// Brokers and sites are named; customers never are: a profile appears as its id, and only in the money section.

import { AGE_BUCKETS, DELETED_PROFILE, type RemovalHealth, type SpendKind, type SpendReport, type WeeklyHealth } from '@sepia/db'

const DONE = ['deleted', 'no_record', 'opted_out']
const sum = (counts: Record<string, number>, keys: readonly string[]) => keys.reduce((n, k) => n + (counts[k] ?? 0), 0)
const list = (counts: Record<string, number>) => Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')

/** The operator's list of what does not work yet, worst first: the companies most customers are stuck on. All time. */
export function removalReport(h: RemovalHealth, names: ReadonlyMap<string, string>, all = false): string {
  const rows = h.brokers.map((b) => {
    const total = sum(b.states, Object.keys(b.states))
    const stuck = sum(b.states, ['form_needed', 'verify_needed', 'bounced', 'complaint_ready'])
    const failures = sum(b.forms, Object.keys(b.forms).filter((k) => k !== 'submitted')) + sum(b.mail, Object.keys(b.mail))
    return { ...b, total, done: sum(b.states, DONE), stuck, failures }
  })
  const total = rows.reduce((n, r) => n + r.total, 0)
  const done = rows.reduce((n, r) => n + r.done, 0)
  const shown = rows.filter((r) => all || r.stuck > 0 || r.failures > 0).sort((a, b) => b.stuck - a.stuck || b.failures - a.failures || (a.brokerId < b.brokerId ? -1 : 1))
  const sites = h.sites.filter((s) => all || s.failed + s.captcha > 0).sort((a, b) => b.failed + b.captcha - (a.failed + a.captcha))
  return [
    `${done} of ${total} requests finished (deleted, no record or opted out). ${shown.length} ${all ? 'brokers' : 'brokers with problems'}:`,
    ...shown.map((r) => `  ${(names.get(r.brokerId) ?? r.brokerId).slice(0, 36).padEnd(37)} stuck ${r.stuck}/${r.total}  ${[`states: ${list(r.states)}`, list(r.forms) && `forms: ${list(r.forms)}`, list(r.mail) && `mail: ${list(r.mail)}`].filter(Boolean).join(' | ')}`),
    `${sites.length} people-search ${all ? 'sites' : 'sites with failures'}:`,
    ...sites.map((s) => `  ${s.siteId.padEnd(37)} opt-outs submitted ${s.submitted}, failed ${s.failed}, human check ${s.captcha}`),
  ].join('\n')
}

// ───────────── the weekly report ─────────────

export interface WeeklyInput {
  now: number
  days: number
  caps: { monthUsd: number; yearUsd: number; globalDayUsd: number }
  /** The ledger over the window. */
  spend: SpendReport
  /** Dollars per profile over the last 30 and 365 days: what the caps are counted over. */
  month: { userId: string; usd: number }[]
  year: { userId: string; usd: number }[]
  /** Every profile together, since the start of the UTC day. */
  todayUsd: number
  health: WeeklyHealth
  /** Broker and site names by id (a people-search site's key is `ps:<id>`). */
  names: ReadonlyMap<string, string>
}

const usd = (n: number) => (n > 0 && n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`)
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const KINDS: readonly SpendKind[] = ['turn', 'form', 'scan', 'research', 'opt_out']
const KIND_LABEL: Record<SpendKind, string> = { turn: 'agent turns (model)', form: 'broker web forms', scan: 'people-search searches', research: 'listing research', opt_out: 'people-search opt-outs' }
const GOOD = new Set(['submitted', 'found', 'none', 'done'])
const EVENT_LABEL: Record<string, string> = {
  agent_error: 'turns stopped by a model error',
  agent_budget: 'turns stopped at the step or cost limit',
  spend_cap: 'profiles told their AI work is waiting (spend cap)',
  scan_cap: 'scans cut short: scanning used its share of a spend cap',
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
