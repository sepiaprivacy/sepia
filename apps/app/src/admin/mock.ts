import { ADMIN_ACTIONS, type AdminActionRow, type AdminActivity, type AdminAgent, type AdminAlert, type AdminCustomer, type AdminCustomerDetail, type AdminLetters, type AdminLogKind, type AdminLogRow, type AdminMoney, type AdminPageHealth, type AdminPlanKind, type AdminSite, type AdminSiteCheck, type AdminSiteDetail, type AdminSiteState, type AdminSpendKind, type AdminWorkState, type SiteCheckReason, type SiteCheckResult } from '@sepia/contracts'
import { ApiError } from '../api/types'
import type { AdminApi, Scene } from './client'
import { mockPlaybook } from './mock-playbook'

// Fixtures of the admin panel (EXPO_PUBLIC_API_MOCK=1), in three states (client.ts `SCENES`). Everything is made up: no site,
// company, customer, price or cost here is a real one, and the amounts are round on purpose.

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const START = Date.now()
const ago = (ms: number) => START - ms
const wait = (ms = 150) => new Promise<void>((r) => setTimeout(r, ms))
const gone = () => new ApiError(404, '', 'not_found')
const slug = (name: string) => name.toLowerCase().replace(/ /g, '')
const cents = (n: number) => Math.round(n * 100) / 100

// ───────────── sites ─────────────

const IDLE: AdminPageHealth = { state: 'not_checked', since: null, workingSince: null, lastSuccessAt: null, lastFailureAt: null, days30: { tries: 0, worked: 0 } }
const works = (forMs: number | null, lastMs: number, tries = 0, worked = tries): AdminPageHealth => ({ state: 'working', since: null, workingSince: forMs === null ? null : ago(forMs), lastSuccessAt: ago(lastMs), lastFailureAt: worked < tries && forMs !== null ? ago(forMs + HOUR) : null, days30: { tries, worked } })
const broken = (state: AdminSiteState, forMs: number | null, lastMs: number, tries: number, worked: number): AdminPageHealth => ({ state, since: forMs === null ? null : ago(forMs), workingSince: null, lastSuccessAt: worked && forMs !== null ? ago(forMs + 5 * HOUR) : null, lastFailureAt: ago(lastMs), days30: { tries, worked } })

function check(result: SiteCheckResult, at: number, more: { reason?: SiteCheckReason; failingMs?: number; goodMs?: number; changeMs?: number } = {}): AdminSiteCheck {
  const reason = more.reason ?? null
  const good = result === 'works'
  return { at: ago(at), result, reason, site: result === 'our_error' ? { at: ago(DAY), result: 'works', reason: null } : { at: ago(at), result, reason }, failingSince: more.failingMs === undefined ? null : ago(more.failingMs), lastGoodAt: good ? ago(at) : more.goodMs === undefined ? null : ago(more.goodMs), lastChangeAt: more.changeMs === undefined ? null : ago(more.changeMs), failedInARow: more.failingMs === undefined ? 0 : Math.max(1, Math.round((more.failingMs - at) / DAY) + 1), screenshot: true }
}
const person = (name: string, h: AdminPageHealth = IDLE, optOut: AdminPageHealth = IDLE, c: AdminSiteCheck | null = null, note: string | null = null): AdminSite => ({ key: `ps:${slug(name)}`, kind: 'people_search', name, domain: `${slug(name)}.example`, ...h, optOut, check: c, note })
const broker = (name: string, h: AdminPageHealth = IDLE): AdminSite => ({ key: `broker:${slug(name)}`, kind: 'broker_form', name, domain: `${slug(name)}.example`, ...h, optOut: null, check: null, note: null })

const NAMES = ['Anyone Index', 'Name Pages', 'Open Phonebook', 'Street Records', 'Kin Finder', 'Address Attic', 'Plain Directory', 'Round Table Records', 'Town Listing', 'Paper Trail Search', 'Household Lookup', 'Quick Roster']
const MORE = ['County Roll', 'Neighbor Notes', 'Lane Finder', 'Mail Route', 'Porch Light Pages', 'Ring Book', 'Old Town Names', 'Corner Store Records', 'Riverbank Lookup', 'Hill Street Index', 'Who Lives Where', 'Letterbox Search', 'North Side Names', 'Family Branches', 'Garden Gate People']
const FORMS = ['Data Foundry', 'Audience Mill', 'Contact Quarry', 'Lead Orchard', 'Persona Works', 'Shopper Ledger', 'Signal Barn', 'Market Attic', 'Prospect Bay', 'Reach Harbor']

function sitesOf(scene: Scene): AdminSite[] {
  if (scene === 'today') {
    return [
      person('FindFolk', works(HOUR, HOUR, 1), IDLE, check('works', 20 * MIN)),
      person('Lookup Lane', works(null, 2 * HOUR), IDLE, check('works', 2 * HOUR)),
      person('People Harbor', works(null, 3 * HOUR), IDLE, check('works', 3 * HOUR)),
      person('Who Is Near', works(null, 4 * HOUR), IDLE, check('works', 4 * HOUR)),
      person('Quiet Files', IDLE, IDLE, null, 'The site has no public search.'),
      ...[...NAMES, ...MORE].map((n) => person(n)),
      ...FORMS.map((n) => broker(n)),
    ]
  }
  const many = scene === 'busy' ? 40 : 3
  const down = scene === 'trouble'
  return [
    person('FindFolk', broken('turns_away', 20 * HOUR, 40 * MIN, 20 * many, 12 * many), broken('turns_away', 21 * HOUR, 5 * HOUR, 4 * many, 3 * many), check('turned_away', 3 * HOUR, { reason: 'refused', failingMs: 20 * HOUR, goodMs: 44 * HOUR, changeMs: 20 * HOUR })),
    person('Lookup Lane', broken('human_check', 16 * HOUR, 2 * HOUR, 20 * many, 15 * many), works(40 * DAY, 3 * HOUR, 4 * many), check('human_check', 5 * HOUR, { reason: 'check_page', failingMs: 16 * HOUR, goodMs: 40 * HOUR, changeMs: 16 * HOUR })),
    ...(down
      ? [
          person('People Harbor', broken('human_check', 30 * DAY, 6 * HOUR, 30, 0), IDLE, check('human_check', 9 * HOUR, { reason: 'check_page', failingMs: 30 * DAY })),
          person('Who Is Near', broken('changed', 6 * DAY, 4 * HOUR, 30, 20), works(25 * DAY, DAY, 9, 8), check('unreadable', 7 * HOUR, { reason: 'no_form', failingMs: 6 * DAY, goodMs: 7 * DAY, changeMs: 6 * DAY })),
        ]
      : [person('People Harbor', works(12 * DAY, HOUR, 800, 790), works(30 * DAY, 2 * HOUR, 90, 88), check('works', 9 * HOUR, { changeMs: 12 * DAY })), person('Who Is Near', works(90 * DAY, HOUR, 760, 760), works(null, 5 * HOUR, 70, 52), check('works', 7 * HOUR, { changeMs: 90 * DAY }))]),
    person('Old Neighbor', works(50 * DAY, HOUR, 20 * many, 20 * many - 1), broken('changed', 9 * DAY, 11 * HOUR, 3 * many, many), check('works', 4 * HOUR, { changeMs: 50 * DAY })),
    ...NAMES.map((n, i) => person(n, works((i + 2) * 3 * DAY, (i + 1) * 20 * MIN, 18 * many - i, 18 * many - i - (i % 3)), i === 6 ? IDLE : works((i + 5) * 2 * DAY, (i + 1) * HOUR, 5 * many, 5 * many - (i % 2)), i === 4 ? check('our_error', 2 * HOUR, { reason: 'browser_error', goodMs: DAY }) : check('works', (i + 1) * HOUR, { changeMs: (i + 2) * 3 * DAY }))),
    person('Quiet Files', IDLE, IDLE, null, 'The site has no public search.'),
    ...MORE.slice(0, 6).map((n) => person(n)),
    broker('Mail Merge Partners', broken('changed', 4 * DAY, 8 * HOUR, 5 * many, 3 * many)),
    broker('Audience Works', broken('turns_away', 26 * DAY, DAY, 3 * many, 0)),
    broker('List Supply Co', works(33 * DAY, 3 * HOUR, 8 * many)),
    broker('Segment House', works(12 * DAY, 9 * HOUR, 6 * many, 6 * many - 1)),
    ...FORMS.slice(0, 6).map((n) => broker(n)),
  ]
}

// ───────────── customers ─────────────

const PLANS: AdminPlanKind[] = ['bought', 'free', 'code', 'bought', 'bought', 'given', 'bought', 'covered', 'free', 'bought']
const WORKS: Partial<Record<number, AdminWorkState>> = { 0: 'working', 13: 'paused', 27: 'stopped', 41: 'leaving', 53: 'setting_up' }
const monthBack = (n: number) => {
  const d = new Date(START)
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, 1)).toISOString().slice(0, 7)
}
/** Made-up list price, a year. */
const price = (people: number) => 100 + (people - 1) * 50
const FIXED = 100

function customersOf(scene: Scene): AdminCustomer[] {
  if (scene === 'today') {
    return [{ number: 1, kind: 'login', joined: monthBack(0), plan: 'code', people: 1, payer: null, work: 'working', counts: { requests: 36, requestsDone: 11, requestsStuck: 0, listings: 4, listingsGone: 1, listingsFailed: 0, openTasks: 1 }, ai: { days30Usd: 2.4, days365Usd: 2.4 }, money: { paysUsd: 0, costUsd: 2.4, leftUsd: -2.4 }, trouble: [] }]
  }
  const total = scene === 'busy' ? 2_000 : 40
  return Array.from({ length: total }, (_, i): AdminCustomer => {
    const number = total - i
    const plan = PLANS[number % 10]!
    const people = plan === 'free' || plan === 'covered' ? 0 : number % 6 === 0 ? 3 : 1
    const requests = plan === 'free' ? 0 : 100 + (number % 7) * 10
    const stuck = requests && number % (scene === 'busy' ? 97 : 9) === 0 ? 1 + (number % 3) : 0
    const gaveUp = requests && number % (scene === 'busy' ? 211 : 23) === 0 ? 2 : 0
    const stopped = plan === 'free' ? 'audit_only' : (WORKS[number % 100] ?? 'working')
    const work: AdminWorkState = stopped === 'working' && number % (scene === 'busy' ? 151 : 17) === 0 ? 'ai_waits' : stopped
    const aiYear = plan === 'free' ? 0.1 : number % (scene === 'busy' ? 250 : 20) === 4 ? 120 : 10 + (number % 5)
    const pays = plan === 'bought' ? price(people) : 0
    const money = plan === 'covered' ? null : { paysUsd: pays, costUsd: aiYear, leftUsd: cents(pays - aiYear) }
    return {
      number,
      kind: plan === 'covered' ? 'dependent' : 'login',
      joined: monthBack(Math.floor((i * 12) / total)),
      plan,
      people,
      payer: plan === 'covered' ? number - 1 : null,
      work,
      counts: { requests, requestsDone: Math.round(requests * (0.3 + (number % 6) / 10)), requestsStuck: stuck, listings: 6 + (number % 8), listingsGone: plan === 'free' ? 0 : 3 + (number % 4), listingsFailed: gaveUp, openTasks: requests ? Number(number % 4 === 0) : 0 },
      ai: { days30Usd: plan === 'free' ? 0.1 : work === 'ai_waits' ? 5 : 1 + (number % 3) / 2, days365Usd: aiYear },
      money,
      trouble: [...(stuck ? ['stuck' as const] : []), ...(gaveUp ? ['gave_up' as const] : []), ...(work === 'ai_waits' ? ['ai_waits' as const] : []), ...(pays && aiYear > pays ? ['loss' as const] : [])],
    }
  })
}

const SHARES: [AdminSpendKind, number][] = [['turn', 0.5], ['scan', 0.3], ['lead', 0.1], ['form', 0.08], ['opt_out', 0.02]]
const ending = (state: AdminSiteState) => ({ turns_away: 'blocked', human_check: 'captcha_failed', changed: 'failed' })[state as 'changed'] ?? 'failed'

// ───────────── one state ─────────────

function make(scene: Scene): AdminApi {
  const sites = sitesOf(scene)
  const customers = customersOf(scene)
  const nameOf = (key: string | null) => sites.find((s) => s.key === key)?.name ?? null
  const kinds: [AdminLogKind, string | null, string | null, string | null][] = [
    ['search_failed', 'ps:findfolk', 'blocked', null],
    ['search_failed', 'ps:lookuplane', 'captcha_failed', null],
    ['agent_error', null, null, null],
    ['opt_out_failed', 'ps:oldneighbor', 'not_found', null],
    ['form_failed', 'broker:mailmergepartners', 'failed', 'field_missing'],
    ['letter_failed', 'broker:listsupplyco', null, null],
    ['letter_bounced', 'broker:segmenthouse', null, null],
    ['search_failed', 'ps:findfolk', 'failed', 'no_form'],
    ['reply_unclear', 'broker:listsupplyco', null, null],
    ['spend_cap', null, null, null],
    ['form_failed', 'broker:audienceworks', 'needs_id', null],
  ]
  const quiet = scene === 'today'
  const logs: AdminLogRow[] = Array.from({ length: quiet ? 1 : 260 }, (_, i) => {
    const [kind, site, outcome, reason] = quiet ? (['reply_unclear', null, null, null] as const) : kinds[(i * 7 + Math.floor(i / 9)) % kinds.length]!
    return { at: ago((quiet ? 26 * HOUR : 12 * MIN) + i * (scene === 'busy' ? 9 : 47) * MIN), kind, site, siteName: nameOf(site), customer: customers[(i * 13) % customers.length]!.number, outcome, reason }
  })

  let letters: AdminLetters = { state: scene === 'trouble' ? 'waiting' : 'going', hold: null }
  let line = 40
  const own: AdminActionRow[] = []
  const note = (action: AdminActionRow['action'], outcome: AdminActionRow['outcome'], about: Partial<AdminActionRow> = {}, at = Date.now()) => own.unshift({ id: ++line, at, who: 'staff@example.com', action, outcome, customer: null, site: null, reason: null, ...about })
  if (!quiet) {
    for (const [action, at, reason] of [['letters_held', 9 * DAY, 'Ticket 101, letters with an old date'], ['letters_resumed', 9 * DAY - 2 * HOUR, 'Ticket 101 is fixed']] as const) for (const outcome of ['asked', 'done'] as const) note(action, outcome, { reason }, ago(at))
    note('email_revealed', 'refused', { customer: 12 }, ago(3 * DAY))
  }
  note('customer_opened', 'done', { customer: quiet ? 1 : 12 }, ago(quiet ? 5 * HOUR : 3 * DAY))
  for (const outcome of ['asked', 'done'] as const) note('site_check', outcome, { site: 'ps:findfolk' }, ago(quiet ? 20 * MIN : 3 * HOUR))

  const { waiting, ...playbook } = mockPlaybook(scene, note, (key) => sites.some((s) => s.key === key))

  const sum = (f: (c: AdminCustomer) => number) => customers.reduce((n, c) => n + f(c), 0)
  const plans = (plan: AdminPlanKind) => customers.filter((c) => c.plan === plan).length
  const ai30 = cents(sum((c) => c.ai.days30Usd))
  const usedEmail = { today: 60, trouble: 9_200, busy: 61_000 }[scene]
  const failing: AdminAlert[] = [
    { id: 'mail_plan', title: 'The email plan is nearly used up', detail: '9200 of 10000 emails (MAIL_PLAN_PER_MONTH) went out this month. Letters to brokers wait, so that sign-in links keep going out.' },
    { id: 'letters_failing', title: 'Letters failed to send', detail: '6 letters could not be sent in the last 24 hours (4 profiles). Check the mail provider.' },
    { id: 'browser_down', title: 'The browser service does not answer', detail: 'Web forms and people-search opt-outs cannot run. Restart the browser container.' },
    { id: 'cases_stuck', title: 'The investigator does not get on with its cases', detail: '2 rounds of searching are past the limit of 6 hours, the oldest started 11 hours ago. Nothing wakes them. See the API log, then restart the API.' },
    { id: 'requests_stuck', title: 'Requests are waiting on the stuck list', detail: `${sum((c) => c.counts.requestsStuck)} requests are stuck, the oldest since 5 days ago. See them with: pnpm --filter @sepia/api removals stuck` },
    { id: 'sites_changed', title: 'Two people-search sites stopped working', detail: 'Failed two checks in a row: FindFolk (turns us away), Lookup Lane (asks for a human check).' },
  ]
  const agent: AdminAgent | null =
    scene === 'today'
      ? { days: 30, cases: 1, running: 0, stuck: 0, steps: 40, refused: [], handedOver: { n: 1, oldestAt: ago(2 * DAY) }, unsettled: 0, usd: 0.8 }
      : { days: 30, cases: scene === 'busy' ? 900 : 20, running: scene === 'busy' ? 3 : 2, stuck: scene === 'trouble' ? 2 : 0, steps: scene === 'busy' ? 30_000 : 500, refused: [{ why: 'already_done', n: 12 }, { why: 'too_wide', n: 5 }, { why: 'resting', n: 3 }], handedOver: { n: 6, oldestAt: ago(3 * DAY) }, unsettled: 2, usd: scene === 'busy' ? 540 : 12 }
  const alerts: AdminAlert[] = scene === 'today' ? [] : scene === 'trouble' ? failing : [failing[5]!, failing[4]!, { id: 'spend_stop', title: 'An AI spend cap was reached', detail: 'AI work was stopped for 3 profiles.' }]

  return {
    ...playbook,
    async overview() {
      await wait()
      return {
        now: Date.now(),
        letters: { ...letters, today: { today: 0, trouble: 14, busy: 1_240 }[scene], lastSentAt: ago(scene === 'today' ? 19 * HOUR : 9 * MIN), failedToday: scene === 'trouble' ? 6 : 0 },
        email: { month: usedEmail, plan: scene === 'busy' ? 100_000 : 10_000 },
        alerts: { checkedAt: ago(MIN), list: alerts },
        waits: { stuck: { n: sum((c) => c.counts.requestsStuck), oldestAt: ago(5 * DAY) }, gaveUp: { n: sum((c) => c.counts.listingsFailed), oldestAt: ago(5 * HOUR) } },
        backup: { lastGoodAt: ago(11 * HOUR), failed: false },
        today: { today: { searches: 1, forms: 0, signUps: 0, audits: 0, requestsDone: 0, listingsGone: 0 }, trouble: { searches: 9, forms: 2, signUps: 1, audits: 1, requestsDone: 5, listingsGone: 2 }, busy: { searches: 412, forms: 96, signUps: 14, audits: 31, requestsDone: 530, listingsGone: 120 } }[scene],
        playbook: { waiting: waiting() },
        ai: { todayUsd: { today: 0.4, trouble: 4, busy: 85 }[scene], stopUsd: scene === 'busy' ? 100 : 20 },
      }
    },
    async sites() {
      await wait()
      const counts = Object.fromEntries((['turns_away', 'human_check', 'changed', 'working', 'not_checked'] as const).map((s) => [s, sites.filter((x) => x.state === s).length])) as Record<AdminSiteState, number>
      return { counts, checksOn: true, sites: sites.map((s) => ({ ...s })), unknown: quiet ? [] : ['find-folks.example', 'streetnames.example', 'who-was-where.example', 'kinpages.example', 'old-numbers.example', 'townrolls.example', 'nameindex.example'].slice(0, scene === 'busy' ? 7 : 2).map((domain, i) => ({ domain, seen: 9 - i })) }
    },
    async site(key) {
      await wait()
      const s = sites.find((x) => x.key === key)
      if (!s) throw gone()
      const people = s.kind === 'people_search'
      const recent: AdminSiteDetail['recent'] = Array.from({ length: Math.min(25, s.days30.tries) }, (_, i) => {
        const at = (s.state === 'working' ? s.lastSuccessAt! : s.lastFailureAt!) - i * 3 * HOUR
        const ok = s.state === 'working' ? i !== 5 : at < (s.since ?? 0)
        return { at, page: people ? 'search' : 'form', outcome: ok ? (people ? (i % 2 ? 'none' : 'found') : 'submitted') : ending(s.state), reason: null, customer: customers[(i * 11) % customers.length]!.number }
      })
      for (const [i, h] of [s.optOut, s.optOut].entries()) if (h?.days30.tries) recent.push({ at: (h.state === 'working' ? h.lastSuccessAt! : h.lastFailureAt!) - i * DAY, page: 'opt_out', outcome: h.state === 'working' ? 'submitted' : ending(h.state), reason: null, customer: customers[(i * 7 + 3) % customers.length]!.number })
      return {
        ...s,
        recent: recent.sort((a, b) => b.at - a.at).slice(0, 25),
        checkPage: people && !s.note ? `https://${s.domain}/` : null,
        optOutRoute: people
          ? { url: `https://${s.domain}/opt-out`, needsListingUrl: true, needsAccount: false, confirmation: 'email_link', requires: s.key === 'ps:lookuplane' ? ['birthYear'] : [], readAt: '2026-12-01' }
          : { url: `https://${s.domain}/privacy`, needsListingUrl: null, needsAccount: null, confirmation: null, requires: [], readAt: null },
        proof: null,
      }
    },
    async checkSite(key) {
      await wait()
      const s = sites.find((x) => x.key === key)
      if (!s || s.kind !== 'people_search') throw gone()
      note('site_check', 'asked', { site: key })
      note('site_check', 'done', { site: key })
      setTimeout(() => {
        const at = Date.now()
        const was = s.check
        s.check = was?.site ? { ...was, at, result: was.site.result, reason: was.site.reason, site: { ...was.site, at }, lastGoodAt: was.site.result === 'works' ? at : was.lastGoodAt } : { ...check('works', 0), at, site: { at, result: 'works', reason: null }, lastGoodAt: at }
        if (s.state === 'not_checked') Object.assign(s, { state: 'working', lastSuccessAt: at })
      }, 3_000)
      return { started: true }
    },
    async customers(q) {
      await wait()
      const all = { customers: customers.length, paying: customers.filter((c) => c.money?.paysUsd).length, trouble: customers.filter((c) => c.trouble.length).length }
      const some = customers.filter((c) => (!q.plan || c.plan === q.plan) && (!q.work || c.work === q.work) && (!q.number || String(c.number) === q.number) && (!q.show || (q.show === 'paying' ? !!c.money?.paysUsd : q.show === 'trouble' ? c.trouble.length > 0 : c.trouble.some((t) => t === q.show))))
      if (q.sort === 'ai') some.sort((a, b) => b.ai.days365Usd - a.ai.days365Usd)
      else if (!q.plan && !q.work && !q.number && !q.show) some.sort((a, b) => Number(b.trouble.length > 0) - Number(a.trouble.length > 0))
      const page = Number(q.page ?? 1)
      return { all, feesSet: scene === 'busy', agent, total: some.length, page, pages: Math.max(1, Math.ceil(some.length / 50)), customers: some.slice((page - 1) * 50, page * 50) }
    },
    async customer(number) {
      await wait()
      const c = customers.find((x) => String(x.number) === number)
      note('customer_opened', c ? 'done' : 'not_found', { customer: Number(number) })
      if (!c) throw gone()
      const { requests, requestsDone, requestsStuck, listings, listingsGone, listingsFailed, openTasks } = c.counts
      const paid = c.plan === 'bought'
      const noRecord = requests ? Math.min(5, requests - requestsDone - requestsStuck) : 0
      const done: AdminCustomerDetail['done'] = requests ? Array.from({ length: 5 }, (_, i) => [{ at: ago(5 * HOUR + i * 2 * DAY), kind: 'letter' as const, n: 8 + i }, { at: ago(7 * HOUR + i * 2 * DAY), kind: 'request_done' as const, n: 1 + i }, ...(i % 2 ? [] : [{ at: ago(9 * HOUR + i * 2 * DAY), kind: 'search' as const, n: quiet ? 1 : 16 }])]).flat() : []
      return {
        ...c,
        progress: {
          requests: requests ? { deleted: requestsDone, sent: requests - requestsDone - requestsStuck - noRecord, no_record: noRecord, ...(requestsStuck ? { stuck: requestsStuck } : {}) } : {},
          listings: { removed: listingsGone, submitted: requests ? 1 : 0, failed: listingsFailed, found: listings - listingsGone - listingsFailed - (requests ? 1 : 0) },
          lastRunAt: requests ? ago(5 * HOUR) : null,
          nextRunAt: requests ? ago(-19 * HOUR) : null,
          lastScan: { at: ago(2 * DAY), status: 'done', sitesSearched: 16, sitesTotal: 19 },
        },
        openTasks: openTasks ? [{ kind: 'confirm_listing', n: openTasks, oldestAt: ago(2 * DAY) }] : [],
        done,
        failures: logs.filter((l) => l.customer === c.number).slice(0, 25),
        limits: { days30Usd: 5, days365Usd: 150, shared: null, stop: c.work === 'ai_waits' ? 'month' : null },
        aiByKind: SHARES.map(([kind, part]) => ({ kind, days30Usd: cents(c.ai.days30Usd * part), days365Usd: cents(c.ai.days365Usd * part), runs365: 10 })),
        pays: paid ? { people: c.people, yearUsd: c.money!.paysUsd, store: c.number % 2 ? 'web' : 'app_store', endsAt: ago(-200 * DAY), renews: true } : { people: 0, yearUsd: 0, store: null, endsAt: null, renews: false },
        result: c.money && { incomeUsd: c.money.paysUsd ?? 0, saleCostsUsd: paid ? null : 0, aiUsd: c.money.costUsd, leftUsd: c.money.leftUsd ?? 0 },
      } satisfies AdminCustomerDetail
    },
    async email(number, reason) {
      await wait()
      const email = customers.find((x) => String(x.number) === number)?.kind === 'login'
      note('email_revealed', email ? 'done' : 'not_found', { customer: Number(number), reason })
      if (!email) throw gone()
      return { number: Number(number), email: `customer-${number}@example.com` }
    },
    async money() {
      await wait()
      const paying = customers.filter((c) => c.plan === 'bought')
      const byPlan = new Map<string, AdminMoney['paying']['byPlan'][number]>()
      for (const c of paying) {
        const store = (['web', 'app_store', 'web', 'play_store'] as const)[c.number % 4]!
        const l = byPlan.get(`${c.people}:${store}`) ?? { people: c.people, store, customers: 0, yearUsd: 0 }
        byPlan.set(`${c.people}:${store}`, { ...l, customers: l.customers + 1, yearUsd: l.yearUsd + price(c.people) })
      }
      const yearUsd = paying.reduce((n, c) => n + price(c.people), 0)
      const incomeUsd = cents(yearUsd / 12)
      const set = scene === 'busy'
      const saleCostsUsd = set ? cents(yearUsd / 120) : null
      const fixedUsd = scene === 'today' ? null : FIXED
      return {
        estimate: true,
        paying: { customers: paying.length, yearUsd, monthUsd: incomeUsd, byPlan: [...byPlan.values()], priceUnknown: 0 },
        unpaid: { code: plans('code'), given: plans('given'), test: 0, covered: plans('covered'), open: 0 },
        free: plans('free'),
        ai: { todayUsd: { today: 0.4, trouble: 4, busy: 85 }[scene], days30Usd: ai30, days365Usd: cents(sum((c) => c.ai.days365Usd)), byKind: SHARES.map(([kind, part]) => ({ kind, days30Usd: cents(ai30 * part), days365Usd: cents(sum((c) => c.ai.days365Usd) * part) })) },
        cases: agent && { n: agent.cases, usd: agent.usd },
        costs: { fixedMonthUsd: fixedUsd, perSaleUsd: set ? 0 : null, perSalePercent: set ? 10 : null },
        result: { incomeUsd, saleCostsUsd, fixedUsd, aiUsd: ai30, leftUsd: cents(incomeUsd - (saleCostsUsd ?? 0) - (fixedUsd ?? 0) - ai30) },
      }
    },
    async activity(q) {
      await wait()
      const has = (v: string | undefined, x: string | null) => !v || (x !== null && v.split(',').includes(x))
      const all = [...logs.map((l) => ({ log: 'trouble' as const, kindOf: l.kind as string, ...l })), ...own.map((l) => ({ log: 'admin' as const, kindOf: l.action as string, ...l }))]
        .filter((l) => has(q.kind, l.kindOf) && has(q.site, l.site) && (!q.customer || String(l.customer) === q.customer) && (!q.from || l.at >= Number(q.from)) && (!q.until || l.at < Number(q.until)))
        .sort((a, b) => b.at - a.at || (ADMIN_ACTIONS as readonly string[]).indexOf(b.kindOf) || ('id' in a && 'id' in b ? b.id - a.id : 0))
        .map(({ kindOf: _, ...l }) => l as AdminActivity['rows'][number])
      const from = q.cursor ? Number(q.cursor.split('~')[0]) : 0
      return { rows: all.slice(from, from + 100), next: all.length > from + 100 ? `${from + 100}~~` : null, errors: scene === 'trouble' ? [{ message: 'agent turn failed', n: 3 }, { message: 'mail webhook refused', n: 1 }] : [] }
    },
    async letters({ hold, reason }) {
      await wait()
      for (const outcome of ['asked', 'done'] as const) note(hold ? 'letters_held' : 'letters_resumed', outcome, { reason })
      letters = hold ? { state: 'held', hold: { since: Date.now(), reason, environment: false } } : { state: scene === 'trouble' ? 'waiting' : 'going', hold: null }
      return letters
    },
  }
}

const made = new Map<Scene, AdminApi>()
/** The same answers for as long as the page is open: what was pressed stays pressed. */
export function mockAdmin(scene: Scene): AdminApi {
  if (!made.has(scene)) made.set(scene, make(scene))
  return made.get(scene)!
}

/** What a check's picture looks like: the site's own page, drawn. */
export function mockPicture(name: string, result: SiteCheckResult): string {
  const page = {
    works: `<text x="640" y="330" font-size="50" font-weight="700" text-anchor="middle">Find anyone in the country</text><text x="640" y="380" font-size="24" text-anchor="middle" fill="#666">Phone numbers, addresses and relatives</text><g fill="#fff" stroke="#9aa5b1" stroke-width="2"><rect x="230" y="430" width="300" height="70" rx="6"/><rect x="546" y="430" width="300" height="70" rx="6"/></g><g fill="#8a939d" font-size="22"><text x="254" y="473">First and last name</text><text x="570" y="473">City or state</text></g><rect x="862" y="430" width="188" height="70" rx="6" fill="#2b5c8a"/><text x="956" y="474" font-size="24" text-anchor="middle" fill="#fff">Search</text>`,
    human_check: `<text x="640" y="370" font-size="38" text-anchor="middle">Checking that you are human</text><rect x="440" y="420" width="400" height="90" rx="4" fill="#fafafa" stroke="#bbb" stroke-width="2"/><rect x="466" y="448" width="34" height="34" fill="#fff" stroke="#777" stroke-width="2"/><text x="524" y="474" font-size="24">I am not a robot</text>`,
    turned_away: `<text x="640" y="380" font-size="54" font-weight="700" text-anchor="middle">Access denied</text><text x="640" y="434" font-size="24" text-anchor="middle" fill="#666">You do not have permission to open this page.</text>`,
    unreadable: `<text x="640" y="380" font-size="44" font-weight="700" text-anchor="middle">We have a new look</text><text x="640" y="434" font-size="24" text-anchor="middle" fill="#666">Search is moving to our app.</text>`,
    our_error: '',
  }[result]
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 900"><rect width="1280" height="900" fill="#fff"/><g font-family="Helvetica, Arial, sans-serif" fill="#2a3138"><rect width="1280" height="84" fill="#eef2f6"/><text x="60" y="54" font-size="30" font-weight="700">${name}</text><g font-size="20" fill="#566"><text x="880" y="52">People</text><text x="980" y="52">Phone</text><text x="1080" y="52">Address</text></g>${page}<text x="60" y="860" font-size="18" fill="#889">A made-up page of a made-up site</text></g></svg>`)}`
}
