import { ADMIN_ACTIONS, ADMIN_LOG_KINDS, type AdminAction, type AdminActionRow, type AdminActivity, type AdminCustomerDetail, type AdminLogKind, type AdminLogRow, type AdminPage, type AdminSite, type AdminSiteDetail } from '@sepia/contracts'
import { CHECK_REASON, count, FAILED, nf, plain, startOfDay } from './words'

// What happened, as lines a person can read: on a site, for a customer, and everywhere.

/** Text with the links in it. */
export type Piece = string | { customer: number; /** Only the number: the word stands before it. */ bare?: true } | { site: string; name: string } | { company: string; name: string }
export interface Line {
  at: number
  say: Piece[]
  /** A quieter word after it. */
  note?: string
}

/** The words of a line, for tests and for a screen reader. */
export const read = (say: readonly Piece[]): string => say.map((p) => (typeof p === 'string' ? p : 'customer' in p ? (p.bare ? String(p.customer) : `customer ${p.customer}`) : p.name)).join('')

/** Lines of the same day, newest first. */
export function byDay(lines: readonly Line[]): { day: number; lines: Line[] }[] {
  const out: { day: number; lines: Line[] }[] = []
  for (const l of [...lines].sort((a, b) => b.at - a.at)) {
    const d = startOfDay(l.at)
    if (out.at(-1)?.day !== d) out.push({ day: d, lines: [] })
    out.at(-1)!.lines.push(l)
  }
  return out
}

/** " for customers 3, 12 and 4 more". */
function forWhom(numbers: readonly (number | null)[]): Piece[] {
  const who = [...new Set(numbers.filter((n): n is number => n !== null))]
  if (!who.length) return []
  const shown = who.length > 4 ? who.slice(0, 3) : who
  const rest = who.length - shown.length
  if (who.length === 1) return [' for ', { customer: who[0]! }]
  return [' for customers ', ...shown.flatMap((n, i): Piece[] => [...(i ? [i === shown.length - 1 && !rest ? ' and ' : ', '] : []), { customer: n, bare: true }]), ...(rest ? [` and ${nf(rest)} more`] : [])]
}

// ───────────── one site ─────────────

const NOUN: Record<AdminPage, [string, string]> = { search: ['search', 'searches'], audit: ['free audit', 'free audits'], opt_out: ['removal', 'removals'], confirm: ['confirmation', 'confirmations'], form: ['form', 'forms'] }
const GOOD = new Set(['found', 'none', 'submitted'])
export const isGood = (outcome: string): boolean => GOOD.has(outcome)

/** What became of some tries that ended the same way. */
export function tried(page: AdminPage, outcome: string, n: number): string {
  const [one, many] = NOUN[page]
  const what = n === 1 ? `A ${one}` : `${nf(n)} ${many}`
  if (page === 'audit') return `${what} could not read the page. Audits read without AI, so this says nothing about the site`
  if (GOOD.has(outcome)) return `${what} ${page === 'search' ? 'worked' : page === 'confirm' ? 'went through' : n === 1 ? 'was sent' : 'were sent'}`
  const how: Record<string, string> = {
    captcha_failed: 'met a human check',
    blocked: n === 1 ? 'was turned away' : 'were turned away',
    needs_id: 'stopped, because the site wants an ID',
    not_found: 'found no form to fill in',
    unconfirmed: n === 1 ? 'was sent, and the site did not confirm it' : 'were sent, and the site did not confirm them',
  }
  return `${what} ${how[outcome] ?? 'failed'}`
}

export function siteLines(s: Pick<AdminSiteDetail, 'check' | 'recent' | 'state'>): Line[] {
  const lines: Line[] = []
  const { check } = s
  if (check) {
    const { site } = check
    if (check.result === 'our_error') lines.push({ at: check.at, say: ['We tried to open the search page, and our own side failed. That says nothing about the site.'] })
    if (site) lines.push(site.result === 'works' ? { at: site.at, say: ['We opened the search page and could read it.'] } : { at: site.at, say: [`We opened the search page. ${site.reason ? CHECK_REASON[site.reason] : 'It did not work.'}`] })
    // The turning points, where they are not the last visit itself.
    if (check.failingSince !== null && check.failingSince !== site?.at) lines.push({ at: check.failingSince, say: ['It stopped working: our visit failed for the first time.'] })
    if (check.lastGoodAt !== null && check.lastGoodAt !== site?.at) lines.push({ at: check.lastGoodAt, say: ['Our visit still worked.'] })
    if (site?.result === 'works' && check.lastChangeAt !== null && check.lastChangeAt !== site.at) lines.push({ at: check.lastChangeAt, say: ['It began to work again.'] })
  }
  // Tries one after the other on the same day that ended the same way are one line.
  let run: AdminSiteDetail['recent'] = []
  const flush = () => {
    const r = run[0]
    if (r) lines.push({ at: r.at, say: r.page === 'audit' ? [`${tried(r.page, r.outcome, run.length)}.`] : [tried(r.page, r.outcome, run.length), ...forWhom(run.map((x) => x.customer)), '.'] })
    run = []
  }
  for (const r of s.recent) {
    const last = run[0]
    if (last && (last.page !== r.page || last.outcome !== r.outcome || startOfDay(last.at) !== startOfDay(r.at))) flush()
    run.push(r)
  }
  flush()
  return lines.sort((a, b) => b.at - a.at)
}

// ───────────── the logs ─────────────

const SEARCH: Record<string, string> = { captcha_failed: 'asked for a human check in a search', blocked: 'turned a search away', needs_id: 'wanted an ID in a search' }
const OPT_OUT: Record<string, string> = { captcha_failed: 'asked for a human check at a removal', blocked: 'turned a removal away', needs_id: 'wanted an ID for a removal', unconfirmed: 'did not confirm a removal', not_found: 'showed no form for a removal' }
const FORM: Record<string, string> = { captcha_failed: 'asked for a human check at its form', blocked: 'turned our form away', needs_id: 'wanted an ID', unconfirmed: 'did not confirm our form', not_found: 'showed no form to fill in' }

/** Each kind as a sentence. With a site: "{Spokeo} turned a search away", or "A search on {Spokeo} failed". */
const KIND: Record<AdminLogKind, { did?: Record<string, string>; else: string; at?: string }> = {
  search_failed: { did: SEARCH, else: 'A search failed', at: 'on' },
  audit_failed: { else: 'A free audit could not read', at: '' },
  opt_out_failed: { did: OPT_OUT, else: 'A removal failed', at: 'on' },
  confirm_failed: { else: 'A confirmation link did not work', at: 'from' },
  form_failed: { did: FORM, else: 'A form failed', at: 'at' },
  agent_error: { else: 'An AI call failed' },
  agent_budget: { else: 'The agent stopped at its cost limit' },
  spend_cap: { else: 'The AI limit was reached' },
  scan_cap: { else: 'The limit for searches was reached' },
  browser_outage: { else: 'Our browser was down' },
  request_stuck: { else: 'A request got stuck', at: 'at' },
  letter_failed: { else: 'A letter was not sent', at: 'to' },
  letter_bounced: { else: 'A letter bounced', at: 'from' },
  reminder_undelivered: { else: 'A reminder did not arrive', at: 'at' },
  reply_address_dead: { else: 'A reply address no longer works', at: 'at' },
  mail_unverified: { else: 'A reply came from somebody we could not verify', at: 'about' },
  mail_set_aside: { else: 'A message was set aside', at: 'about' },
  reply_held: { else: 'A reply is held until you trust the sender', at: 'about' },
  reply_unclear: { else: 'A reply was not clear', at: 'from' },
  reply_dropped: { else: 'A reply was dropped', at: 'from' },
  ps_handoff: { else: 'A removal needs a person' },
  ps_opt_out_failed: { else: 'A removal was given up on' },
  ps_opt_out_unconfirmed: { else: 'A removal was not confirmed' },
  ps_confirmation_missing: { else: 'The email that confirms a removal did not come' },
  ps_id_refused: { else: 'A site wanted an ID for a removal' },
}
/** One that happened, or a few of the same day that are the same (`all`). */
export const troubleLine = (r: AdminLogRow, all: readonly AdminLogRow[] = [r], withCustomer = true): Line => {
  const k = KIND[r.kind] ?? { else: plain(r.kind) }
  const site: Piece | null = r.site ? { site: r.site, name: r.siteName ?? r.site } : null
  const did = site && r.outcome ? k.did?.[r.outcome] : undefined
  const say: Piece[] = did ? [site!, ` ${did}`] : [k.else, ...(site ? [k.at === undefined ? ', about ' : k.at ? ` ${k.at} ` : ' ', site] : r.kind === 'audit_failed' ? [' a site'] : [])]
  const who = withCustomer ? all.map((x) => x.customer) : []
  // Each named customer once needs no number beside it.
  const n = all.length === new Set(who).size && !who.includes(null) ? 1 : all.length
  return { at: r.at, say: [...say, ...forWhom(who), r.reason ? (Object.hasOwn(FAILED, r.reason) ? `: ${FAILED[r.reason]}.` : ` (${plain(r.reason)}).`) : '.'], ...(n > 1 ? { note: `${nf(n)} times` } : {}) }
}

/** The newest line of each kind of trouble on a day, with all of them. */
function sameTrouble(rows: readonly AdminLogRow[]): Map<AdminLogRow, AdminLogRow[]> {
  const first = new Map<string, AdminLogRow>()
  const out = new Map<AdminLogRow, AdminLogRow[]>()
  for (const r of rows) {
    const key = [startOfDay(r.at), r.kind, r.site, r.outcome, r.reason].join()
    if (!first.has(key)) first.set(key, r)
    const head = first.get(key)!
    out.set(head, [...(out.get(head) ?? []), r])
  }
  return out
}

/** What was pressed: done, not done, and why it was refused. */
const ACTION: Record<AdminAction, [string, string, string]> = {
  customer_opened: ['opened', 'tried to open', ''],
  email_revealed: ['saw the email address of', 'asked for the email address of', ' without a good reason, and did not get it'],
  letters_held: ['put all letters on hold', 'tried to put all letters on hold', ', which was refused'],
  letters_resumed: ['let the letters go again', 'tried to let the letters go again', ', which was refused'],
  site_check: ['checked', 'asked for a check of', ', which could not run then'],
  playbook_told: ['wrote something down about', 'tried to write something down about', ', which was not taken'],
  playbook_approved: ['approved something about', 'tried to approve something about', ', which was not possible'],
  playbook_declined: ['said no to something about', 'tried to say no to something about', ', which was not possible'],
}
const END: Record<Exclude<AdminActionRow['outcome'], 'done' | 'refused'>, string> = { asked: ', and how it ended is not on record', not_found: ', which was not found', failed: ', and it went wrong' }

/** `me`: the address of whoever looks at it. */
export function actionLine(r: AdminActionRow, siteName: (key: string) => string, me?: string | null): Line {
  const [done, not, refused] = ACTION[r.action]
  const about: Piece[] = r.customer !== null ? [' ', { customer: r.customer }] : r.site ? [' ', r.action.startsWith('playbook_') ? { company: r.site, name: r.siteName ?? siteName(r.site) } : { site: r.site, name: siteName(r.site) }] : r.action.startsWith('letters') ? [] : [' nobody we know']
  return { at: r.at, say: [`${r.who.toLowerCase() === me?.toLowerCase() ? 'You' : r.who} ${r.outcome === 'done' ? done : not}`, ...about, ...(r.outcome === 'done' ? [] : [r.outcome === 'refused' ? refused : END[r.outcome]]), '.'], ...(r.reason ? { note: `“${r.reason}”` } : {}) }
}

/**
 * The lines of the activity. The same trouble on one day is one line. A press that changes something is written down twice, before and after; here the first line is
 * left out once the second is there.
 */
export function activityLines(rows: AdminActivity['rows'], siteName: (key: string) => string, me?: string | null): Line[] {
  const same = sameTrouble(rows.filter((r) => r.log === 'trouble'))
  const ended: AdminActionRow[] = []
  return rows.flatMap((r) => {
    if (r.log === 'trouble') return same.has(r) ? [troubleLine(r, same.get(r))] : []
    if (r.outcome !== 'asked') ended.push(r)
    else {
      const i = ended.findIndex((e) => e.action === r.action && e.who === r.who && e.site === r.site && e.customer === r.customer && e.reason === r.reason)
      if (i >= 0) {
        ended.splice(i, 1)
        return []
      }
    }
    return [actionLine(r, siteName, me)]
  })
}

// ───────────── looking something up ─────────────

const RE = (kinds: readonly string[], re: RegExp) => kinds.filter((k) => re.test(k))
const EVERY = [...ADMIN_LOG_KINDS, ...ADMIN_ACTIONS]
/** Words somebody may type, and what they mean. The first that fits the start of what was typed counts. */
export const TOPICS: { word: string; also?: string[]; kinds: string[] }[] = [
  { word: 'letters', kinds: RE(EVERY, /letter|reminder/) },
  { word: 'replies', also: ['reply'], kinds: RE(EVERY, /^reply|^mail/) },
  { word: 'searches', kinds: ['search_failed', 'scan_cap', 'browser_outage'] },
  { word: 'removals', also: ['opt-out', 'opt out'], kinds: RE(EVERY, /^ps_|opt_out|confirm|form_failed|stuck/) },
  { word: 'free audits', also: ['audits'], kinds: ['audit_failed'] },
  { word: 'forms', kinds: ['form_failed'] },
  { word: 'ai', also: ['agent', 'limits'], kinds: ['agent_error', 'agent_budget', 'spend_cap', 'scan_cap'] },
  { word: 'browser', kinds: ['browser_outage'] },
  { word: 'stuck', kinds: ['request_stuck'] },
  { word: 'checks', kinds: ['site_check'] },
  { word: 'addresses', kinds: ['email_revealed', 'reply_address_dead'] },
  { word: 'playbook', kinds: RE(ADMIN_ACTIONS, /^playbook/) },
  { word: 'done here', also: ['admin', 'opened', 'what we did'], kinds: [...ADMIN_ACTIONS] },
]
/** Those worth a link under the search field. */
export const SUGGESTED = ['letters', 'removals', 'done here']

/** What was typed, as the server can be asked for it. null: it means nothing here. */
export function lookUp(q: string, sites: readonly Pick<AdminSite, 'key' | 'name' | 'domain'>[]): { customer?: string; site?: string; kind?: string } | null {
  const text = q.trim().toLowerCase()
  const exact = sites.filter((s) => s.name.toLowerCase() === text || s.domain?.toLowerCase() === text)
  if (exact.length) return { site: exact.map((s) => s.key).join(',') }
  const number = /(?:^|\s)(?:customer\s+|#)?(\d{1,9})(?=\s|$)/i.exec(q)
  const rest = (number ? q.replace(number[0], ' ') : q).trim().toLowerCase().replace(/\s+/g, ' ')
  const out: { customer?: string; site?: string; kind?: string } = number ? { customer: String(Number(number[1])) } : {}
  if (!rest) return out
  const same = (w: string) => w === rest || w.replace(/s$/, '') === rest
  const topic = TOPICS.find((t) => [t.word, ...(t.also ?? [])].some(same)) ?? (rest.length >= 3 ? TOPICS.find((t) => [t.word, ...(t.also ?? [])].some((w) => w.startsWith(rest))) : undefined)
  const named = sites.filter((s) => s.name.toLowerCase() === rest)
  const found = named.length ? named : sites.filter((s) => s.name.toLowerCase().includes(rest) || !!s.domain?.includes(rest))
  if (named.length || (found.length && !topic)) return { ...out, site: found.slice(0, 20).map((s) => s.key).join(',') }
  return topic ? { ...out, kind: topic.kinds.join(',') } : null
}

// ───────────── one customer ─────────────

const DONE: Record<AdminCustomerDetail['done'][number]['kind'], (n: number) => string> = {
  letter: (n) => (n === 1 ? 'A letter went out' : `${nf(n)} letters went out`),
  request_done: (n) => `${count(n, 'broker')} finished ${n === 1 ? 'a removal' : 'their removals'}`,
  listing_gone: (n) => (n === 1 ? 'A listing is gone' : `${nf(n)} listings are gone`),
  search: (n) => `${count(n, 'site')} searched`,
}
/** What was done for them, a line for each kind and day, and what went wrong. */
export function customerLines(c: Pick<AdminCustomerDetail, 'done' | 'failures'>): Line[] {
  const days = new Map<string, { at: number; n: number; kind: keyof typeof DONE }>()
  for (const d of c.done) {
    const key = `${startOfDay(d.at)}:${d.kind}`
    const was = days.get(key)
    days.set(key, { kind: d.kind, n: (was?.n ?? 0) + d.n, at: Math.max(was?.at ?? 0, d.at) })
  }
  const lines: Line[] = [
    ...[...days.values()].map((d) => ({ at: d.at, say: [`${DONE[d.kind](d.n)}.`] })),
    ...[...sameTrouble(c.failures)].map(([r, all]) => troubleLine(r, all, false)),
  ]
  return lines.sort((a, b) => b.at - a.at)
}
