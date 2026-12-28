import type { AdminActionRow, AdminCustomer, AdminCustomerDetail, AdminLetters, AdminLogKind, AdminLogRow, AdminPageHealth, AdminPays, AdminPlanKind, AdminSite, AdminSiteCheck, AdminSiteDetail, AdminSiteState, AdminTries, AdminWorkState, SiteCheckReason, SiteCheckResult } from '@sepia/contracts'
import { ApiError } from '../api/types'
import type { AdminApi } from './client'

// Fixtures of the admin panel (EXPO_PUBLIC_API_MOCK=1). Everything is made up: no site, company, customer, price or cost
// here is a real one, and the amounts are round on purpose.

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const START = Date.now()
const ago = (ms: number) => START - ms
const wait = (ms = 250) => new Promise<void>((r) => setTimeout(r, ms))

const tries = (n: number, worked: number): AdminTries => ({ tries: n, worked, rate: n ? worked / n : null })
const health = (state: AdminSiteState, n7: number, w7: number, n30: number, w30: number, okAgo: number | null, badAgo: number | null, trend: AdminPageHealth['trend']): AdminPageHealth => ({
  state,
  since: state === 'working' || state === 'not_checked' ? null : ago(okAgo === null ? 30 * DAY : okAgo - 2 * HOUR),
  lastSuccessAt: okAgo === null ? null : ago(okAgo),
  lastFailureAt: badAgo === null ? null : ago(badAgo),
  days7: tries(n7, w7),
  days30: tries(n30, w30),
  trend,
})
const check = (result: SiteCheckResult, reason: SiteCheckReason | null, at: number, goodAgo: number | null, changeAgo: number, failedInARow: number): AdminSiteCheck => ({ at: ago(at), result, reason, site: result === 'our_error' ? { at: ago(DAY), result: 'works', reason: null } : { at: ago(at), result, reason }, failingSince: failedInARow ? ago(changeAgo) : null, lastGoodAt: goodAgo === null ? null : ago(goodAgo), lastChangeAt: ago(changeAgo), failedInARow, screenshot: true })

const fine = (n: number): AdminPageHealth => health('working', n, n - 1, n * 4, n * 4 - 3, 2 * HOUR, 3 * DAY, 'same')
const idle = health('not_checked', 0, 0, 0, 0, null, null, null)

function person(id: string, name: string, h: AdminPageHealth, optOut: AdminPageHealth, c: AdminSiteCheck | null, note: string | null = null): AdminSite {
  return { key: `ps:${id}`, kind: 'people_search', name, domain: `${id}.example`, ...h, optOut, check: c, note }
}
const broker = (id: string, name: string, h: AdminPageHealth): AdminSite => ({ key: `broker:${id}`, kind: 'broker_form', name, domain: `${id}.example`, ...h, optOut: null, check: null, note: null })
const ok = (at: number) => check('works', null, at, at, 20 * DAY, 0)

const SITES: AdminSite[] = [
  person('findfolk', 'FindFolk', health('turns_away', 20, 0, 80, 50, 6 * DAY, 40 * MIN, 'worse'), health('turns_away', 4, 0, 10, 6, 8 * DAY, 5 * HOUR, 'worse'), check('turned_away', 'refused', 3 * HOUR, 6 * DAY, 5 * DAY, 5)),
  person('lookuplane', 'Lookup Lane', health('human_check', 20, 4, 80, 60, 2 * DAY, 2 * HOUR, 'worse'), fine(4), check('human_check', 'check_page', 5 * HOUR, 3 * DAY, 2 * DAY, 2)),
  person('peopleharbor', 'People Harbor', health('human_check', 10, 0, 40, 0, null, 6 * HOUR, 'same'), idle, check('human_check', 'check_page', 9 * HOUR, null, 30 * DAY, 12)),
  person('whoisnear', 'Who Is Near', health('changed', 10, 2, 40, 35, 3 * DAY, 4 * HOUR, 'worse'), fine(3), check('unreadable', 'no_form', 7 * HOUR, 3 * DAY, 3 * DAY, 3)),
  person('oldneighbor', 'Old Neighbor', fine(12), health('changed', 5, 0, 10, 4, 9 * DAY, 11 * HOUR, 'worse'), ok(4 * HOUR)),
  ...['Anyone Index', 'Name Pages', 'Open Phonebook', 'Street Records', 'Kin Finder', 'Address Attic', 'Plain Directory', 'Round Table Records', 'Town Listing', 'Paper Trail Search', 'Household Lookup', 'Quick Roster'].map((name, i) =>
    person(name.toLowerCase().replace(/ /g, ''), name, i === 3 ? health('working', 10, 9, 40, 20, HOUR, 5 * DAY, 'better') : fine(20 - i), i === 6 ? idle : fine(5), i === 4 ? check('our_error', 'browser_error', 2 * HOUR, DAY, 20 * DAY, 0) : ok((i + 1) * HOUR)),
  ),
  person('quietfiles', 'Quiet Files', idle, idle, null, 'The site has no public search.'),
  person('countyroll', 'County Roll', idle, idle, null),
  broker('mailmerge', 'Mail Merge Partners', health('changed', 5, 1, 20, 14, 4 * DAY, 8 * HOUR, 'worse')),
  broker('audienceworks', 'Audience Works', health('turns_away', 3, 0, 10, 0, null, DAY, 'same')),
  broker('listsupply', 'List Supply Co', fine(8)),
  broker('segmenthouse', 'Segment House', fine(6)),
  broker('datafoundry', 'Data Foundry', idle),
]
const ORDER: AdminSiteState[] = ['turns_away', 'human_check', 'changed', 'working', 'not_checked']
SITES.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.days30.tries - a.days30.tries)
const nameOf = (key: string | null) => SITES.find((s) => s.key === key)?.name ?? null

const PLANS: AdminPlanKind[] = ['bought', 'free', 'code', 'bought', 'free', 'given', 'bought', 'covered', 'free', 'code']
const WORKS: AdminWorkState[] = ['working', 'audit_only', 'working', 'ai_waits', 'audit_only', 'working', 'paused', 'working', 'audit_only', 'setting_up']
const monthBack = (n: number) => {
  const d = new Date(START)
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, 1)).toISOString().slice(0, 7)
}
const CUSTOMERS: AdminCustomer[] = Array.from({ length: 64 }, (_, i) => {
  const number = 64 - i
  const plan = PLANS[number % 10]!
  const requests = plan === 'free' ? 0 : 100 + (number % 5) * 10
  return {
    number,
    kind: plan === 'covered' ? 'dependent' : 'login',
    joined: monthBack(Math.floor(i / 12)),
    plan,
    people: plan === 'free' || plan === 'covered' ? 0 : number % 3 === 0 ? 3 : 1,
    payer: plan === 'covered' ? number - 1 : null,
    work: number === 50 ? 'stopped' : number === 41 ? 'leaving' : WORKS[number % 10]!,
    counts: { requests, requestsDone: Math.round(requests * 0.6), requestsStuck: requests && number % 4, listings: 10 + (number % 6), listingsGone: plan === 'free' ? 0 : 5 + (number % 4), openTasks: number % 3 },
    ai: plan === 'free' ? { days30Usd: 0.1, days365Usd: 0.1 } : { days30Usd: number % 10 === 3 ? 5 : 1 + (number % 3), days365Usd: 10 + (number % 5) },
  }
})

const LOG_KINDS: [AdminLogKind, string | null, string | null, string | null][] = [
  ['search_failed', 'ps:findfolk', 'blocked', 'access_denied'],
  ['search_failed', 'ps:lookuplane', 'captcha_failed', null],
  ['agent_error', null, null, null],
  ['opt_out_failed', 'ps:oldneighbor', 'not_found', null],
  ['form_failed', 'broker:mailmerge', 'failed', 'field_missing'],
  ['letter_bounced', null, null, null],
  ['search_failed', 'ps:whoisnear', 'failed', 'no_form'],
  ['reply_unclear', null, null, null],
  ['spend_cap', null, null, null],
  ['form_failed', 'broker:audienceworks', 'needs_id', null],
]
const LOGS: AdminLogRow[] = Array.from({ length: 160 }, (_, i) => {
  const [kind, site, outcome, reason] = LOG_KINDS[(i * 7 + Math.floor(i / 9)) % LOG_KINDS.length]!
  return { at: ago(12 * MIN + i * 47 * MIN), kind, site, siteName: nameOf(site), customer: 1 + ((i * 13) % 64), outcome, reason }
})

let letters: AdminLetters = { state: 'going', hold: null }
let line = 40
const ADMIN_LOG: AdminActionRow[] = []
const WHO = 'staff@example.com'
const note = (action: AdminActionRow['action'], outcome: AdminActionRow['outcome'], about: Partial<AdminActionRow> = {}, at = Date.now()) => ADMIN_LOG.unshift({ id: ++line, at, who: WHO, action, outcome, customer: null, site: null, reason: null, ...about })
note('letters_held', 'asked', { reason: 'Ticket 101, letters with an old date' }, ago(9 * DAY))
note('letters_held', 'done', { reason: 'Ticket 101, letters with an old date' }, ago(9 * DAY))
note('letters_resumed', 'asked', { reason: 'Ticket 101 is fixed' }, ago(9 * DAY - 2 * HOUR))
note('letters_resumed', 'done', { reason: 'Ticket 101 is fixed' }, ago(9 * DAY - 2 * HOUR))
note('email_revealed', 'refused', { customer: 12 }, ago(3 * DAY))
note('customer_opened', 'done', { customer: 12 }, ago(3 * DAY))
note('site_check', 'asked', { site: 'ps:findfolk' }, ago(5 * HOUR))
note('site_check', 'done', { site: 'ps:findfolk' }, ago(5 * HOUR))

const gone = () => new ApiError(404, '', 'not_found')
const ai = [
  { kind: 'turn' as const, days30Usd: 60, days365Usd: 300 },
  { kind: 'scan' as const, days30Usd: 30, days365Usd: 150 },
  { kind: 'form' as const, days30Usd: 8, days365Usd: 40 },
  { kind: 'opt_out' as const, days30Usd: 2, days365Usd: 10 },
]

export const mockAdmin: AdminApi = {
  async overview() {
    await wait()
    const bad = SITES.filter((s) => s.check && s.check.failedInARow > 1 && s.check.failedInARow < 10).map((s) => s.name)
    return {
      now: Date.now(),
      letters: { ...letters, today: 40, lastSentAt: ago(9 * MIN), failedToday: 1 },
      email: { month: 6_000, plan: 10_000 },
      alerts: {
        checkedAt: ago(MIN),
        list: [
          { id: 'sites_changed', title: 'People-search sites changed', detail: `Stopped working: ${bad.join(', ')}.` },
          { id: 'letters_failing', title: 'Letters failed to send', detail: '1 letter could not be sent in the last 24 hours (1 profile).' },
        ],
      },
      backup: { lastGoodAt: ago(11 * HOUR), failed: false },
      today: { signUps: 5, audits: 4, requestsDone: 12, listingsGone: 7 },
      ai: { todayUsd: 4, stopUsd: 20 },
    }
  },
  async sites() {
    await wait()
    const counts = Object.fromEntries(ORDER.map((s) => [s, SITES.filter((x) => x.state === s).length])) as Record<AdminSiteState, number>
    return { counts, checksOn: true, sites: SITES.map((s) => ({ ...s })), unknown: [{ domain: 'find-folks.example', seen: 3, firstSeenAt: Date.now() - 6 * 86_400_000, lastSeenAt: Date.now() - 3_600_000 }] }
  },
  async cases() {
    await wait()
    return {
      mode: 'on', allowed: 0, webSearch: true, days: 30,
      jobs: [
        { kind: 'search_site', n: 400, worked: 300, waiting: 6, usd: 10, outcomes: [{ outcome: 'none', worked: true, n: 200 }, { outcome: 'found', worked: true, n: 100 }, { outcome: 'human_check', worked: false, n: 60 }, { outcome: 'refused', worked: false, n: 34 }] },
        { kind: 'opt_out', n: 40, worked: 30, waiting: 2, usd: 2, outcomes: [{ outcome: 'sent', worked: true, n: 26 }, { outcome: 'covered', worked: true, n: 4 }, { outcome: 'human_check', worked: false, n: 6 }, { outcome: 'unconfirmed', worked: false, n: 2 }] },
        { kind: 'recheck', n: 30, worked: 24, waiting: 4, usd: 0, outcomes: [{ outcome: 'not_found_again', worked: true, n: 14 }, { outcome: 'still_there', worked: true, n: 10 }, { outcome: 'unreadable', worked: false, n: 2 }] },
      ],
      refused: [{ why: 'already_done', n: 12 }, { why: 'too_wide', n: 5 }, { why: 'look_first', n: 3 }],
      handOvers: [{ kind: 'removal', waiting: 4, oldestAt: ago(3 * DAY) }, { kind: 'search', waiting: 2, oldestAt: ago(DAY) }],
      unsettled: { n: 2, oldestAt: ago(20 * HOUR) },
      cost: { cases: 20, usd: 12, leadUsd: 3, perCaseUsd: 0.6 },
    }
  },
  async site(key) {
    await wait()
    const s = SITES.find((x) => x.key === key)
    if (!s) throw gone()
    const people = s.kind === 'people_search'
    const page = people ? 'search' : 'form'
    const bad = { turns_away: 'blocked', human_check: 'captcha_failed', changed: 'failed' }[s.state as 'changed'] ?? 'failed'
    const good = people ? 'found' : 'submitted'
    const missed = (t: AdminTries) => t.tries - t.worked
    const outcomes: AdminSiteDetail['outcomes'] = [
      { page: page as 'search', outcome: good, days7: s.days7.worked, days30: s.days30.worked, lastAt: s.lastSuccessAt ?? 0 },
      { page: page as 'search', outcome: bad, days7: missed(s.days7), days30: missed(s.days30), lastAt: s.lastFailureAt ?? 0 },
      ...(s.optOut ? [{ page: 'opt_out' as const, outcome: 'submitted', days7: s.optOut.days7.worked, days30: s.optOut.days30.worked, lastAt: s.optOut.lastSuccessAt ?? 0 }, { page: 'opt_out' as const, outcome: 'not_found', days7: missed(s.optOut.days7), days30: missed(s.optOut.days30), lastAt: s.optOut.lastFailureAt ?? 0 }] : []),
    ].filter((o) => o.days30 > 0)
    const recent: AdminSiteDetail['recent'] = !s.days30.tries
      ? []
      : Array.from({ length: 12 }, (_, i) => {
          const works = s.state === 'working' ? i !== 5 : i > 8
          return { at: ago(40 * MIN + i * 5 * HOUR), page: page as 'search', outcome: works ? (people && i % 2 ? 'none' : good) : bad, reason: works ? null : bad === 'blocked' ? 'access_denied' : bad === 'failed' ? 'no_form' : null, customer: 1 + ((i * 11) % 64) }
        })
    return {
      ...s,
      outcomes,
      recent,
      checkPage: people && !s.note ? `https://${s.domain}/` : null,
      optOutRoute: people
        ? { url: `https://${s.domain}/opt-out`, needsListingUrl: true, needsAccount: false, confirmation: 'email_link', requires: s.key === 'ps:lookuplane' ? ['birthYear'] : [], readAt: '2026-12-01' }
        : { url: `https://${s.domain}/privacy`, needsListingUrl: null, needsAccount: null, confirmation: null, requires: [], readAt: null },
      proof: null,
    }
  },
  async checkSite(key) {
    await wait()
    const s = SITES.find((x) => x.key === key)
    if (!s || s.kind !== 'people_search') throw gone()
    note('site_check', 'asked', { site: key })
    note('site_check', 'done', { site: key })
    setTimeout(() => {
      const at = Date.now()
      s.check = s.check ? { ...s.check, at, site: s.check.site && { ...s.check.site, at: s.check.result === 'our_error' ? s.check.site.at : at }, failedInARow: s.check.failedInARow + (s.check.result === 'works' || s.check.result === 'our_error' ? 0 : 1) } : { ...ok(0), at, site: { at, result: 'works', reason: null }, lastGoodAt: at }
    }, 4_000)
    return { started: true }
  },
  async customers(q) {
    await wait()
    const all = CUSTOMERS.filter((c) => (!q.plan || c.plan === q.plan) && (!q.work || c.work === q.work) && (!q.number || String(c.number) === q.number))
    if (q.sort === 'oldest') all.reverse()
    if (q.sort === 'ai') all.sort((a, b) => b.ai.days365Usd - a.ai.days365Usd)
    if (q.sort === 'stuck') all.sort((a, b) => b.counts.requestsStuck - a.counts.requestsStuck)
    const page = Number(q.page ?? 1)
    return { total: all.length, page, pages: Math.max(1, Math.ceil(all.length / 50)), customers: all.slice((page - 1) * 50, page * 50) }
  },
  async customer(number) {
    await wait()
    const c = CUSTOMERS.find((x) => String(x.number) === number)
    note('customer_opened', c ? 'done' : 'not_found', { customer: Number(number) })
    if (!c) throw gone()
    const { requests, requestsDone, requestsStuck, listings, listingsGone, openTasks } = c.counts
    const paid = c.plan === 'bought'
    const yearUsd = paid ? c.people * 100 : 0
    const pays: AdminPays = paid ? { people: c.people, yearUsd, store: c.number % 2 ? 'web' : 'app_store', endsAt: ago(-200 * DAY), renews: true } : { people: 0, yearUsd: 0, store: null, endsAt: null, renews: false }
    const kinds = ai.map((k) => ({ kind: k.kind, days30Usd: (c.ai.days30Usd * k.days30Usd) / 100, days365Usd: (c.ai.days365Usd * k.days365Usd) / 500, runs365: Math.round(k.days365Usd / 5) }))
    const shared = c.people > 1 ? { people: c.people, days30Usd: 6, days30LimitUsd: 10, days365Usd: 30, days365LimitUsd: 60 } : null
    return {
      ...c,
      progress: {
        requests: requests ? { deleted: requestsDone - 10, opted_out: 10, sent: requests - requestsDone - requestsStuck - 5, no_record: 5, ...(requestsStuck ? { stuck: requestsStuck } : {}) } : {},
        listings: { removed: listingsGone, submitted: 2, found: listings - listingsGone - 2 },
        lastRunAt: requests ? ago(5 * HOUR) : null,
        nextRunAt: requests ? ago(-19 * HOUR) : null,
        lastScan: { at: ago(2 * DAY), status: 'done', sitesSearched: 16, sitesTotal: 19 },
      },
      openTasks: openTasks ? [{ kind: 'question', n: openTasks, oldestAt: ago(2 * DAY) }] : [],
      failures: LOGS.filter((l) => l.customer === c.number),
      limits: { days30Usd: 5, days365Usd: 30, shared, stop: c.work === 'ai_waits' ? 'month' : null },
      aiByKind: kinds,
      pays,
      result: c.payer !== null ? null : { incomeUsd: yearUsd, saleCostsUsd: paid ? null : 0, aiUsd: c.ai.days365Usd, leftUsd: yearUsd - c.ai.days365Usd },
    } satisfies AdminCustomerDetail
  },
  async email(number, reason) {
    await wait()
    const c = CUSTOMERS.find((x) => String(x.number) === number)
    const email = c?.kind === 'login'
    note('email_revealed', email ? 'done' : 'not_found', { customer: Number(number), reason })
    if (!email) throw gone()
    return { number: Number(number), email: `customer-${number}@example.com` }
  },
  async money() {
    await wait()
    const income = 2_000 / 12
    return {
      estimate: true,
      paying: { customers: 14, yearUsd: 2_000, monthUsd: Math.round(income * 100) / 100, byPlan: [{ people: 1, store: 'app_store', customers: 4, yearUsd: 400 }, { people: 1, store: 'web', customers: 4, yearUsd: 400 }, { people: 2, store: 'web', customers: 5, yearUsd: 1_000 }, { people: 2, store: 'play_store', customers: 1, yearUsd: 200 }], priceUnknown: 0 },
      unpaid: { code: 13, given: 6, test: 0, covered: 6, open: 0 },
      free: 19,
      ai: { todayUsd: 4, days30Usd: 100, days365Usd: 500, byKind: ai },
      costs: { fixedMonthUsd: 50, perSaleUsd: null, perSalePercent: null },
      result: { incomeUsd: Math.round(income * 100) / 100, saleCostsUsd: null, fixedUsd: 50, aiUsd: 100, leftUsd: Math.round((income - 150) * 100) / 100 },
    }
  },
  async logs(q) {
    await wait()
    const all = LOGS.filter((l) => (!q.kind || l.kind === q.kind) && (!q.site || l.site === q.site) && (!q.customer || String(l.customer) === q.customer) && (!q.day || new Date(l.at).toISOString().startsWith(q.day)))
    const from = q.cursor ? Number(q.cursor.split('.')[1]) : 0
    return { rows: all.slice(from, from + 100), next: all.length > from + 100 ? `0.${from + 100}` : null, errors: [{ message: 'agent turn failed', n: 3 }, { message: 'mail webhook refused', n: 1 }] }
  },
  async adminLog() {
    await wait()
    return { rows: [...ADMIN_LOG], next: null }
  },
  async letters({ hold, reason }) {
    await wait()
    const action = hold ? 'letters_held' : 'letters_resumed'
    note(action, 'asked', { reason })
    note(action, 'done', { reason })
    letters = hold ? { state: 'held', hold: { since: Date.now(), reason, environment: false } } : { state: 'going', hold: null }
    return letters
  },
}

/** What a check's picture looks like: the site's own page, drawn. */
export const mockPicture = (name: string): string =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 900"><rect width="1280" height="900" fill="#fff"/><rect width="1280" height="90" fill="#d8d8d8"/><g font-family="sans-serif" fill="#444"><text x="60" y="58" font-size="34">${name}</text><text x="640" y="380" font-size="44" text-anchor="middle">A made-up page</text></g><g fill="none" stroke="#999" stroke-width="3"><rect x="300" y="430" width="260" height="64"/><rect x="580" y="430" width="260" height="64"/></g><rect x="860" y="430" width="120" height="64" fill="#888"/></svg>`)}`
