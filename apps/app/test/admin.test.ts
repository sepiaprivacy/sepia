// The admin panel in the web app (docs/admin.md): what it asks the server, and what it says, in every case the data can be in. Who gets to
// download it: test/admin-app.test.ts. Times are built from local ones, so this holds in every time zone.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ADMIN_ACTIONS, ADMIN_LOG_KINDS, ADMIN_PLAN_KINDS, ADMIN_ROUTES, ADMIN_SITE_STATES, SITE_CHECK_REASONS, type AdminActionRow, type AdminActivity, type AdminAgent, type AdminCustomer, type AdminCustomerDetail, type AdminMoney, type AdminOverview, type AdminPageHealth, type AdminSite, type AdminSiteCheck, type AdminSiteDetail } from '@sepia/contracts'
import { address, SCENES } from '../src/admin/client'
import { mockAdmin } from '../src/admin/mock'
import { aiStop, checkedSaid, limitsSaid, needsOf } from '../src/admin/needs'
import { reasonProblem } from '../src/admin/reason'
import { agentSaid, caseCostSaid, customerFix, customerInShort, customerMoney, customerSaid, customersSaid, didToday, formsSaid, freeSaid, lettersSaid, missingCosts, moneySaid, monthSum, payersSaid, planSaid, progressSaid, removalSaid, siteSaid, sitesInShort, sitesSaid, todaySaid, troubleSaid, waitsFor } from '../src/admin/say'
import { answer, brokeLately, brokenSince, findUnknown, fineLine, groupSites, inTrouble, why } from '../src/admin/sites'
import { activityLines, byDay, customerLines, lookUp, read, siteLines, SUGGESTED, TOPICS, troubleLine } from '../src/admin/timeline'
import { ago, CHECK_REASON, clock, count, date, day, listed, month, mostlyRefused, next, plain, PLAN, SITE_STATE, span, times, usd } from '../src/admin/words'

const { asked } = vi.hoisted(() => ({ asked: [] as unknown[][] }))
vi.mock('../src/api/http', () => ({ ask: async (...a: unknown[]) => void asked.push(a) }))
vi.mock('../src/lib/config', () => ({ config: { mock: false } }))
beforeEach(() => void asked.splice(0))

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
/** Thursday, 3 in the afternoon, wherever this runs. */
const NOW = new Date(2026, 6, 16, 15, 0).getTime()
/** So many days before, at the same hour. */
const back = (days: number, h = 15) => new Date(2026, 6, 16 - days, h, 0).getTime()

const idle: AdminPageHealth = { state: 'not_checked', since: null, workingSince: null, lastSuccessAt: null, lastFailureAt: null, days30: { tries: 0, worked: 0 } }
const works = (tries = 1, worked = tries, workingSince: number | null = back(6)): AdminPageHealth => ({ ...idle, state: 'working', workingSince, lastSuccessAt: NOW - HOUR, days30: { tries, worked } })
const bad = (state: 'turns_away' | 'human_check' | 'changed', since: number | null = back(6), tries = 4, worked = 1): AdminPageHealth => ({ ...idle, state, since, lastFailureAt: NOW - HOUR, days30: { tries, worked } })
const site = (h: AdminPageHealth, optOut: AdminPageHealth = idle, more: Partial<AdminSiteDetail> = {}): AdminSiteDetail => ({ key: 'ps:findfolk', kind: 'people_search', name: 'FindFolk', domain: 'findfolk.example', ...h, optOut, check: null, note: null, recent: [], checkPage: 'https://findfolk.example/', optOutRoute: { url: 'https://findfolk.example/opt-out', needsListingUrl: true, needsAccount: false, confirmation: 'email_link', requires: [], readAt: null }, proof: null, ...more })
const form = (h: AdminPageHealth) => site(h, idle, { key: 'broker:x', kind: 'broker_form', name: 'List Supply', optOut: null, checkPage: null })
const check = (result: NonNullable<AdminSiteCheck['site']>['result'], reason: AdminSiteCheck['reason'], more: Partial<AdminSiteCheck> = {}): AdminSiteCheck => ({ at: NOW - HOUR, result, reason, site: { at: NOW - HOUR, result, reason }, failingSince: null, lastGoodAt: null, lastChangeAt: null, failedInARow: 0, screenshot: true, ...more })
const overview = (more: Partial<AdminOverview> = {}): AdminOverview => ({ now: NOW, letters: { state: 'going', hold: null, today: 0, lastSentAt: null, failedToday: 0 }, email: { month: 10, plan: 1000 }, alerts: { checkedAt: NOW - 2 * MIN, list: [] }, backup: { lastGoodAt: null, failed: false }, waits: { stuck: { n: 0, oldestAt: null }, gaveUp: { n: 0, oldestAt: null } }, today: { searches: 0, forms: 0, signUps: 0, audits: 0, requestsDone: 0, listingsGone: 0 }, playbook: { waiting: 0 }, ai: { todayUsd: 0, stopUsd: 20 }, ...more })
const alert = (id: string, title = 'Title', detail = 'Detail') => ({ id, title, detail })

describe('what it asks the server', () => {
  it('fills in addresses, and leaves empty filters out', () => {
    expect(address('site', { key: 'ps:findfolk' })).toEqual({ method: 'GET', path: '/api/admin/sites/ps%3Afindfolk' })
    expect(address('siteScreenshot', { key: 'ps:findfolk' }).path).toBe('/api/admin/sites/ps%3Afindfolk/check.png')
    expect(address('customers', {}, { plan: 'code', work: '', sort: undefined, page: '2' }).path).toBe('/api/admin/customers?plan=code&page=2')
    for (const name of Object.keys(ADMIN_ROUTES) as (keyof typeof ADMIN_ROUTES)[]) expect(address(name, { key: 'k', number: '1' }).path).toMatch(/^\/api\/admin\/[a-z0-9/.-]+$/)
  })
  it('sends what each action needs, and never a profile', async () => {
    const { admin } = await import('../src/admin/client')
    await admin.letters({ hold: true, reason: 'Ticket 1', confirm: true })
    await admin.email('12', 'Ticket 2')
    await admin.checkSite('ps:findfolk')
    await admin.overview(5)
    await admin.activity({ kind: 'letter_failed,letter_bounced', customer: '3' })
    expect(asked).toEqual([
      ['POST', '/api/admin/letters', { hold: true, reason: 'Ticket 1', confirm: true }],
      ['POST', '/api/admin/customers/12/email', { reason: 'Ticket 2' }],
      ['POST', '/api/admin/sites/ps%3Afindfolk/check', undefined],
      ['GET', '/api/admin/overview?since=5', undefined],
      ['GET', '/api/admin/activity?kind=letter_failed%2Cletter_bounced&customer=3', undefined],
    ])
  })
  it('asks for a reason the server will take', () => {
    expect(reasonProblem('  abc  ')).toBe(true)
    expect(reasonProblem('Ticket 1')).toBe(false)
    for (const nothing of ['.....', '\u200b'.repeat(5), '\0'.repeat(5), '\u3164'.repeat(5)]) expect(reasonProblem(nothing)).toBe(true)
  })
})

describe('numbers, amounts and times', () => {
  it('writes numbers and amounts', () => {
    expect([usd(0), usd(0.001), usd(1234.5), usd(1200), usd(-3), usd(-0.001), usd(5, true)]).toEqual(['$0', 'less than $0.01', '$1,234.50', '$1,200', '−$3', '$0', '$5.00'])
    expect([count(1, 'site'), count(2000, 'site'), count(2, 'reply', 'replies')]).toEqual(['1 site', '2,000 sites', '2 replies'])
    expect([times(1), times(2), times(12)]).toEqual(['once', 'twice', '12 times'])
    expect([listed([]), listed(['a']), listed(['a', 'b']), listed(['a', 'b', 'c'])]).toEqual(['', 'a', 'a and b', 'a, b and c'])
    expect(plain('timeout_before_start')).toBe('timeout before start')
  })
  it('writes times as the reader sees the clock and the calendar', () => {
    expect(clock(NOW)).toBe('3:00 PM')
    expect([date(NOW, NOW), date(new Date(2025, 11, 24).getTime(), NOW), month('2026-12')]).toEqual(['Jul 16', 'Dec 24, 2025', 'December 2026'])
    expect([day(back(0, 0), NOW), day(back(1, 23), NOW), day(back(3), NOW), day(back(9), NOW)]).toEqual(['Today', 'Yesterday', 'Monday, Jul 13', 'Jul 7'])
    expect([ago(NOW, NOW), ago(NOW - MIN, NOW), ago(NOW - 59 * MIN, NOW), ago(NOW - 3 * HOUR, NOW), ago(back(1, 1), NOW), ago(back(5), NOW), ago(back(40), NOW)]).toEqual(['just now', '1 minute ago', '59 minutes ago', '3 hours ago', 'yesterday', '5 days ago', 'on Jun 6'])
    expect([span(NOW, NOW), span(NOW - 2 * HOUR, NOW), span(back(1, 1), NOW), span(back(6), NOW), span(back(90), NOW)]).toEqual(['for 1 minute', 'for 2 hours', 'since yesterday', 'for 6 days', 'since Apr 17'])
    // Just after midnight an hour ago is an hour ago, and not yesterday.
    const night = back(0, 0) + 30 * MIN
    expect([ago(night - HOUR, night), span(night - HOUR, night)]).toEqual(['1 hour ago', 'for 1 hour'])
    expect([next(NOW - 1, NOW), next(NOW + 6 * HOUR, NOW), next(back(-1, 3), NOW), next(back(-5), NOW)]).toEqual(['in a moment', 'today at 9:00 PM', 'tomorrow at 3:00 AM', 'on Jul 21'])
  })
  it('has words for everything the server can say', () => {
    for (const [words, keys] of [[SITE_STATE, ADMIN_SITE_STATES], [CHECK_REASON, SITE_CHECK_REASONS], [PLAN, ADMIN_PLAN_KINDS]] as const) expect(Object.keys(words).sort()).toEqual([...keys].sort())
  })
})

describe('sites', () => {
  it('answers for search and removal, and how long it has been so', () => {
    expect(answer(works(), NOW)).toEqual({ word: 'Works', bad: false, time: 'for 6 days' })
    // An hour or a day says little about how a site does.
    expect(answer(works(1, 1, back(1)), NOW)).toEqual({ word: 'Works', bad: false, time: '' })
    // A check saw the page open. Nobody was searched there.
    expect(answer(works(0), NOW)).toEqual({ word: 'Opens', bad: false, time: 'for 6 days' })
    expect(answer(bad('turns_away', back(1)), NOW)).toEqual({ word: 'Turns us away', bad: true, time: 'since yesterday' })
    expect(answer(bad('changed', null), NOW)).toEqual({ word: 'Page changed', bad: true, time: 'on and off' })
    // Nothing instead of "never".
    expect(answer(idle, NOW)).toEqual({ word: 'Not tried yet', bad: false, time: '' })
    expect(answer({ ...idle, lastSuccessAt: back(40) }, NOW)).toEqual({ word: 'Not tried lately', bad: false, time: 'worked on Jun 6' })
  })
  it('writes a site without trouble in one line', () => {
    const line = (s: AdminSite, removals = true) => fineLine(s, removals, NOW)
    expect(line(site(works(9), works(3, 3, back(20))))).toBe('for 6 days')
    expect(line(site(works(1, 1, back(0, 14)), works(3)))).toBe('worked 1 hour ago')
    expect(line(site(works(0, 0, null)), false)).toBe('opened 1 hour ago')
    expect(line(site(works(9)))).toBe('for 6 days, removal not tried')
    expect(line(site(idle, works(3), { note: 'No search.' }))).toBe('for 6 days, only the removal, it has no search')
    expect(line(form(works(2)))).toBe('for 6 days')
  })
  it('gives a reason only where it says more than the state', () => {
    for (const s of [site(bad('human_check')), site(bad('turns_away')), site(works(), bad('changed')), site(works()), form(bad('changed'))]) expect(why(s)).toBe('')
    expect(why(site(bad('changed'), idle, { check: check('unreadable', 'page_gone') }))).toBe('The search page is gone.')
    // The page opens while searches on it fail: the check is not the reason.
    expect(why(site(bad('changed'), idle, { check: check('works', null) }))).toBe('')
  })
  it('puts trouble first, the newest first, and the untried last', () => {
    const all = [site(works(), idle, { name: 'B' }), site(idle, idle, { name: 'C' }), site(bad('changed', back(9)), idle, { name: 'D' }), site(works(), bad('turns_away', back(1)), { name: 'E' }), site(works(), idle, { name: 'A' }), site(idle, works(), { name: 'F' }), site(works(0), idle, { name: 'G' })]
    const names = (g: ReturnType<typeof groupSites>) => [g.bad, g.good, g.opens, g.untried].map((x) => x.map((s) => s.name).join(''))
    expect(names(groupSites(all))).toEqual(['ED', 'ABF', 'G', 'C'])
    expect(groupSites(all, ' FINDFOLK.ex ').bad).toHaveLength(2)
    const one = [...all, site(works(), idle, { name: 'Lookup Lane', domain: null })]
    expect(names(groupSites(one, ' lookup '))).toEqual(['', 'Lookup Lane', '', ''])
    expect(names(groupSites(all, 'nothing like it'))).toEqual(['', '', '', ''])
    expect(all.map(inTrouble)).toEqual([false, false, true, true, false, false, false])
  })
  it('calls trouble new only where nothing was wrong before', () => {
    expect(brokenSince(site(works(), bad('changed', back(1))))).toBe(back(1))
    const [fresh, long, flaky] = [site(bad('changed', back(1))), site(bad('changed', back(9)), bad('changed', back(1))), site(bad('changed', back(1)), bad('changed', null))]
    expect([fresh, long, flaky].map((s) => brokeLately(s, NOW))).toEqual([true, false, false])
  })
  it('sums them up: one, none, many, all, new and old trouble', () => {
    const n = (k: number, s: AdminSite) => Array.from({ length: k }, () => s)
    const [ok, fresh, old, untried, opens] = [site(works()), site(bad('turns_away', back(1, 2))), site(bad('changed')), site(idle), site(works(0))]
    expect(sitesInShort([], NOW)).toBe('No site has been tried yet.')
    expect(sitesInShort(n(3, untried), NOW)).toBe('No site has been tried yet.')
    expect(sitesInShort([ok, untried], NOW)).toBe('The one site we have tried works.')
    expect(sitesInShort(n(4, ok), NOW)).toBe('All 4 sites we have tried work.')
    // That a page opens is not yet a site that works.
    expect(sitesInShort([ok, opens, opens], NOW)).toBe('All 3 sites we have checked open for us.')
    expect(sitesInShort([...n(44, ok), fresh, fresh], NOW)).toBe('2 of 46 sites stopped working since yesterday.')
    expect(sitesInShort([...n(3, ok), old], NOW)).toBe('1 of 4 sites has a problem.')
    expect(sitesInShort([ok, fresh, old], NOW)).toBe('1 of 3 sites stopped working since yesterday, and 1 had a problem before that.')
    expect([sitesInShort([ok, fresh, old, form(bad('changed'))], NOW, true), sitesInShort([ok, old], NOW, true)]).toEqual(['1 of 3 sites stopped working since yesterday.', ''])
    // Forms are no sites, here and on the page of the sites.
    expect(sitesInShort([ok, ok, form(works()), form(bad('changed'))], NOW)).toBe('All 2 sites we have tried work. 1 of 2 broker forms does not work.')
  })
  it('opens the list with which can be searched and removed from', () => {
    const say = (sites: AdminSite[], checksOn = true, down = false) => Object.values(sitesSaid({ sites, checksOn }, NOW, down)).join(' ').trim()
    const named = (name: string) => site(bad('turns_away', back(1)), idle, { name })
    expect(say([site(idle)])).toBe('No site has been tried yet.')
    expect(say([site(idle)], false)).toMatch(/The daily check is off, so we only know this from work for customers\.$/)
    expect(say([site(works())])).toBe('We can search the one site we have tried. No removal has been needed yet.')
    expect(say([site(works()), site(works(), works()), site(idle)])).toBe('We can search all 2 sites we have tried. The one we asked for a removal accepted it.')
    expect(say([site(works()), site(works(0)), site(works(0))])).toBe('All 3 sites we have checked open for us. One has been searched for a customer, and it worked. No removal has been needed yet.')
    expect(say([site(works(0)), site(works(0))])).toMatch(/^All 2 sites we have checked open for us\. No customer has been searched there yet\./)
    expect(say([site(works(), works()), site(bad('turns_away', back(1)), bad('changed', back(1)))])).toBe('1 of 2 sites cannot be searched. FindFolk stopped working since yesterday. 1 of 2 does not accept our removal requests.')
    expect(say(['A', 'B', 'C'].map(named))).toMatch(/^3 of 3 sites cannot be searched\. A, B and C stopped/)
    expect(say(['A', 'B', 'C', 'D'].map(named))).toMatch(/ 4 stopped working since yesterday\./)
    expect(say([site(bad('changed'))])).toMatch(/^We cannot search the one site we have tried\./)
    expect(say([site(works())], true, true)).toBe('Our browser is down, so nothing can be searched now. This is how the sites were before that.')
    // A broker's form is not a site to search.
    expect(say([form(works())])).toBe('No site has been tried yet.')
    expect([formsSaid([form(idle)]), formsSaid([form(works())]), formsSaid([form(works()), form(works())]), formsSaid([form(works()), form(bad('changed'))])].map((x) => x.replace(/^.*?site\. /, ''))).toEqual(['None has been needed yet.', 'The one we have used works.', 'All 2 we have used work.', '1 of the 2 we have used works.'])
  })
  it('says how one site does', () => {
    const say = (s: AdminSiteDetail) => Object.values(siteSaid(s, NOW)).join(' ').trim()
    expect(say(site(works()))).toBe('FindFolk works. We searched it once in the last 30 days and it answered. No one has needed a removal there yet.')
    expect(say(site(works(12, 11), works()))).toBe('FindFolk works. It answered 11 of 12 searches in the last 30 days. It accepts removal requests too.')
    expect(say(site(works(3), { ...idle, lastSuccessAt: back(50) }))).toBe('FindFolk works. It answered all 3 searches in the last 30 days. No one has needed a removal there lately.')
    expect(say(site(works(20, 12, null)))).toMatch(/^FindFolk works, but not every time\. It answered 12 of 20/)
    // It was down once and has been fine since.
    expect(say(site(works(20, 12)))).toMatch(/^FindFolk works\. /)
    expect(say(site(works(0), idle, { check: check('works', null) }))).toBe('FindFolk opens for us. No customer has been searched there lately. No one has needed a removal there yet.')
    expect(say(site(works(), bad('turns_away')))).toBe('FindFolk can be searched, but takes no removals. Its opt-out page has turned us away for 6 days. We searched it once in the last 30 days and it answered.')
    expect(say(site(bad('turns_away', back(1), 1, 0), works()))).toBe('FindFolk has turned us away since yesterday. We searched it once in the last 30 days and it did not work. It still accepts removal requests.')
    expect(say(site(bad('turns_away', back(1)), bad('turns_away', back(1, 9))))).toBe('FindFolk has turned us away since yesterday, for searches and removals. It answered 1 of 4 searches in the last 30 days.')
    expect(say(site(bad('human_check', null, 4, 0), bad('changed')))).toBe('FindFolk asks for a human check on and off. It waits until the site drops it. It answered none of 4 searches in the last 30 days. Removals do not work either.')
    expect(say(site(bad('changed'), idle, { check: check('unreadable', 'no_form') }))).toMatch(/^We have not been able to use FindFolk for 6 days\. The page opens, but we find no search form on it\./)
    expect(say(site(idle))).toBe('FindFolk has not been tried yet. The daily check will open it when its turn comes.')
    expect(say(site(idle, idle, { checkPage: null }))).toBe('FindFolk has not been tried yet. The daily check is off, so we learn about it from the next search for a customer.')
    expect(say(site({ ...idle, lastFailureAt: back(40) }))).toMatch(/^FindFolk was not tried lately\. It last failed on Jun 6\./)
    expect(say(site(idle, idle, { note: 'The site has no public search.' }))).toBe('We do not search FindFolk. The site has no public search.')
    expect(say(form(idle))).toBe('The form of List Supply has not been needed yet.')
    expect(say(form({ ...idle, lastSuccessAt: back(40) }))).toBe('The form of List Supply was not needed lately. It last worked on Jun 6.')
    expect(say(form(works(2)))).toBe('The form of List Supply works. It took all 2 forms in the last 30 days.')
    expect(say(form(bad('turns_away')))).toBe('The form of List Supply has turned us away for 6 days. It took 1 of 4 forms in the last 30 days.')
    // No percentage anywhere, however many tries there were.
    expect(say(site(works(800, 790)))).not.toMatch(/%/)
  })
  it('explains the removal', () => {
    const say = (s: AdminSiteDetail) => removalSaid(s)
    const route = (r: Partial<AdminSiteDetail['optOutRoute']>, h: AdminPageHealth = idle) => site(works(), h, { optOutRoute: { ...site(works()).optOutRoute, ...r } })
    expect(say(route({}))).toBe('Sepia fills in the site’s opt-out page with the link to the person’s listing and then opens the link the site sends by email.')
    expect(say(route({ needsListingUrl: null, confirmation: null, needsAccount: true, requires: ['birthYear'] }))).toBe('Sepia fills in the site’s opt-out page. The site wants an account for that. It also asks for the birth year.')
    expect(say(route({ confirmation: 'phone' }))).toMatch(/confirm it by phone\.$/)
    expect(say(route({ url: null }))).toBe('We do not know yet where to ask for a removal.')
    // What a site accepts is not yet a listing that is gone.
    expect(say(route({}, bad('changed')))).toMatch(/It accepted 1 of 4 removal requests in the last 30 days\.$/)
    expect(say(form(works()))).toBe('Sepia fills in the company’s own form.')
  })
  it('tells what happened there once, checks and tries together', () => {
    const at = (days: number, h: number, outcome: string, customer: number | null, page: 'search' | 'audit' | 'opt_out' = 'search') => ({ at: back(days, h), page, outcome, reason: null, customer })
    const s = site(works(), idle, { check: check('works', null, { lastGoodAt: NOW - HOUR, lastChangeAt: back(4) }), recent: [at(0, 13, 'none', 3), at(0, 12, 'none', 3), at(0, 11, 'blocked', 4), at(1, 11, 'blocked', 5), at(1, 10, 'failed', null, 'audit'), at(2, 9, 'submitted', 8, 'opt_out')] })
    expect(siteLines(s).map((l) => read(l.say))).toEqual(['We opened the search page and could read it.', '2 searches worked for customer 3.', 'A search was turned away for customer 4.', 'A search was turned away for customer 5.', 'A free audit could not read the page. Audits read without AI, so this says nothing about the site.', 'A removal was sent for customer 8.', 'It began to work again.'])
    expect(byDay(siteLines(s)).map((d) => d.lines.length)).toEqual([3, 2, 1, 1])
    // A visit that failed is said once, with the turning points around it.
    const down = site(bad('turns_away'), idle, { check: check('turned_away', 'refused', { failingSince: NOW - HOUR, lastGoodAt: back(1) }) })
    expect(siteLines(down).map((l) => read(l.say))).toEqual(['We opened the search page. The site turned us away.', 'Our visit still worked.'])
    const ours = site(works(), idle, { check: check('works', null, { at: NOW, result: 'our_error', reason: 'network' }) })
    expect(read(siteLines(ours)[0]!.say)).toMatch(/our own side failed/)
    expect(siteLines(site(idle))).toEqual([])
    // Many customers are not all named.
    const many = site(works(), idle, { recent: Array.from({ length: 6 }, (_, i) => at(0, 12 - i, 'found', i + 1)) })
    expect(siteLines(many).map((l) => read(l.say))).toEqual(['6 searches worked for customers 1, 2, 3 and 3 more.'])
  })
})

describe('today', () => {
  const need = (what: string) => ({ id: 'x', what, why: '', go: null, details: '' })
  const say = (o: Partial<Parameters<typeof todaySaid>[0]>) => Object.values(todaySaid({ needs: [], stop: null, letters: 'going', sites: [site(works())], now: NOW, ...o })).join(' ').trim()
  it('says if anything is broken, by its name', () => {
    expect(say({})).toBe('Everything is running. The one site we have tried works.')
    expect(say({ sites: null })).toBe('Everything is running.')
    expect(say({ sites: [site(works()), site(bad('changed'))] })).toBe('Nothing needs you. 1 of 2 sites has a problem.')
    expect(say({ needs: [need('It broke.')] })).toBe('It broke.')
    const fresh = [site(works()), site(bad('changed', back(1)))]
    expect(say({ needs: [need('It broke.'), need('b'), need('c')], sites: fresh })).toBe('It broke. 2 more things need you. 1 of 2 sites stopped working since yesterday.')
    expect(say({ needs: [need('It broke.'), need('b')], letters: 'held' })).toBe('It broke. Letters are on hold. 1 more thing needs you.')
    expect(say({ letters: 'held' })).toMatch(/^Letters are on hold\. Nothing else needs you\. /)
    // All AI work stands still: that is not "everything is running".
    const stop = aiStop(overview({ ai: { todayUsd: 21, stopUsd: 20 } }))
    expect(say({ stop })).toMatch(/^AI work has stopped until .*(AM|PM)\. It reached today’s limit of \$20\. Letters still go out\. /)
    expect([aiStop(overview()), aiStop(overview({ ai: { todayUsd: 500, stopUsd: null } }))]).toEqual([null, null])
  })
  it('says what was done, and nothing that was not', () => {
    expect(didToday(overview(), [], NOW)).toBe('Sepia has had nothing to do yet today.')
    expect(didToday(overview(), [site(works(), idle, { check: check('works', null) }), site(works(), idle, { check: check('works', null, { at: back(1), site: { at: back(1), result: 'works', reason: null } }) }), site(works(), idle, { check: check('works', null, { result: 'our_error', site: null }) })], NOW)).toBe('Today Sepia checked 1 site.')
    const o = overview({ today: { searches: 12, forms: 1, signUps: 1, audits: 4, requestsDone: 5, listingsGone: 2 } })
    expect(didToday({ ...o, letters: { ...o.letters, today: 40 } }, [], NOW)).toBe('Today Sepia ran 12 searches and sent 40 letters and 1 web form. 7 removals were confirmed. 1 person signed up and 4 started a free audit.')
  })
  it('says how the letters are', () => {
    const l = (x: Partial<AdminOverview['letters']>) => lettersSaid({ ...overview().letters, ...x }, NOW)
    expect(l({})).toBe('No letter has gone out yet.')
    expect(l({ lastSentAt: NOW - 9 * MIN })).toBe('The last letter went out 9 minutes ago.')
    expect(l({ state: 'held', hold: { since: back(1), reason: 'Ticket 1', environment: false } })).toBe('No letter and no form has gone out since yesterday. The reason: Ticket 1.')
    expect(l({ state: 'held', hold: { since: null, reason: null, environment: true } })).toMatch(/can only be ended there/)
    // A need says these.
    expect([l({ state: 'refused' }), l({ state: 'waiting' })]).toEqual(['', ''])
  })
  it('asks for the owner only where the owner can do something', () => {
    const ids = (o: Partial<AdminOverview>, sites: AdminSite[] = []) => needsOf(overview(o), sites).map((n) => n.id)
    const list = (...a: string[]) => ({ alerts: { checkedAt: NOW, list: a.map((id) => alert(id)) } })
    expect(ids({})).toEqual([])
    expect(ids(list('sites_changed', 'outbound_paused', 'spend_stop'))).toEqual([])
    expect(ids(list('backup_failed', 'letters_failing'))).toEqual(['backup_failed', 'letters_failing'])
    expect(ids({ alerts: { checkedAt: NOW, list: null } })).toEqual(['unknown'])
    // The worst first, whatever order the check found them in.
    expect(ids(list('senders_waiting', 'requests_stuck', 'mail_plan', 'letters_failing', 'waiting_agent-turn', 'browser_down', 'brand_new', 'backup_failed', 'mail_refused'))).toEqual(['mail_refused', 'backup_failed', 'browser_down', 'waiting_agent-turn', 'letters_failing', 'mail_plan', 'requests_stuck', 'senders_waiting', 'brand_new'])
    // The letters are read afresh, and said once.
    const waiting = { letters: { ...overview().letters, state: 'waiting' as const } }
    expect(ids(waiting)).toEqual(['mail_plan'])
    expect(ids({ ...waiting, ...list('mail_plan') })).toEqual(['mail_plan'])
    expect(ids({ letters: { ...overview().letters, state: 'refused' } })).toEqual(['mail_refused'])
    const fresh = Array.from({ length: 5 }, () => site(bad('changed', back(1))))
    expect(ids({}, fresh)).toEqual(['many_sites'])
    expect(ids({}, fresh.slice(1))).toEqual([])
  })
  it('leads to whose work is stuck, and always has instructions to copy', () => {
    const waits = { stuck: { n: 3, oldestAt: back(4) }, gaveUp: { n: 1, oldestAt: back(1) } }
    const of = (id: string, more: Partial<AdminOverview> = {}) => needsOf(overview({ waits, alerts: { checkedAt: NOW, list: [alert(id)] }, ...more }))[0]!
    expect(of('requests_stuck')).toMatchObject({ what: '3 requests are stuck, the oldest for 4 days.', go: { to: '/admin/customers?show=stuck' }, calm: true })
    expect(of('listings_failed')).toMatchObject({ what: 'Sepia gave up on 1 removal.', go: { to: '/admin/customers?show=gave_up' } })
    // Then it is about removals that were sent and not seen done, and nobody is on that list.
    expect(of('listings_failed', { waits: { ...waits, gaveUp: { n: 0, oldestAt: null } } }).go).toBeNull()
    for (const state of ['refused', 'waiting'] as const) expect(needsOf(overview({ letters: { ...overview().letters, state } }))[0]!.details.split('\n')[1]).toMatch(/plan/)
  })
  it('shows an alert it has no words for as the server says it', () => {
    expect(needsOf(overview({ alerts: { checkedAt: NOW, list: [alert('brand_new', 'Something new', 'Why.')] } }))).toEqual([{ id: 'brand_new', what: 'Something new.', why: 'Why.', go: null, details: 'Something new\nWhy.' }])
  })
  it('names limits only when they are close, and not twice', () => {
    const said = (o: Partial<AdminOverview>) => limitsSaid(overview(o), needsOf(overview(o))).map((l) => l.text)
    expect(said({})).toEqual([])
    expect(said({ email: { month: 5000, plan: null }, ai: { todayUsd: 500, stopUsd: null } })).toEqual([])
    expect(said({ email: { month: 760, plan: 1000 } })).toEqual(['760 of this month’s 1,000 emails are used.'])
    expect(said({ email: { month: 860, plan: 1000 }, alerts: { checkedAt: NOW, list: [alert('mail_plan')] } })).toEqual([])
    expect(said({ ai: { todayUsd: 16, stopUsd: 20 } })[0]).toMatch(/^AI work has cost \$16 today\. At \$20 it stops until .*M\.$/)
    expect(said({ ai: { todayUsd: 20, stopUsd: 20 } })[0]).toMatch(/^AI work has stopped until .*limit of \$20\./)
    expect(said({ alerts: { checkedAt: NOW, list: [alert('spend_stop')] } })[0]).toMatch(/reached their own AI limit/)
  })
  it('says when it was checked, and nothing about a backup that is not on record', () => {
    expect(checkedSaid(overview())).toBe('Checked 2 minutes ago.')
    expect(checkedSaid(overview({ backup: { lastGoodAt: NOW - 3 * HOUR, failed: false } }))).toBe('Checked 2 minutes ago. Last backup 3 hours ago.')
    expect(checkedSaid(overview({ alerts: { checkedAt: NOW, list: null } }))).toBe('')
  })
})

const customer = (more: Partial<AdminCustomer> = {}): AdminCustomer => ({ number: 7, kind: 'login', joined: '2026-07', plan: 'bought', people: 1, payer: null, work: 'working', counts: { requests: 36, requestsDone: 10, requestsStuck: 0, listings: 4, listingsGone: 2, listingsFailed: 0, openTasks: 0 }, ai: { days30Usd: 2, days365Usd: 12 }, money: { paysUsd: 100, costUsd: 12, leftUsd: 88 }, trouble: [], ...more })
const detail = (more: Partial<AdminCustomerDetail> = {}): AdminCustomerDetail => ({ ...customer(), progress: { requests: {}, listings: {}, lastRunAt: null, nextRunAt: null, lastScan: null }, openTasks: [], done: [], failures: [], limits: { days30Usd: 5, days365Usd: 30, shared: null, stop: null }, aiByKind: [], pays: { people: 1, yearUsd: 100, store: 'web', endsAt: null, renews: true }, result: { incomeUsd: 100, saleCostsUsd: 10, aiUsd: 12, leftUsd: 78 }, ...more })
const NO_COUNTS = { requests: 0, requestsDone: 0, requestsStuck: 0, listings: 0, listingsGone: 0, listingsFailed: 0, openTasks: 0 }

describe('customers', () => {
  it('sums them up', () => {
    const say = (customers: number, paying: number, trouble: number, list: AdminCustomer[] = [], filtered: string | null = null, total = customers) => Object.values(customersSaid({ all: { customers, paying, trouble }, total, page: 1, pages: 1, feesSet: false, agent: null, customers: list }, filtered)).join(' ').trim()
    expect(say(0, 0, 0)).toBe('No customers yet.')
    expect(say(1, 0, 0, [customer()])).toBe('One customer.')
    expect(say(2000, 1200, 31)).toBe('2,000 customers, 1,200 of them paying. 31 need a look.')
    expect(say(3, 3, 0)).toBe('3 customers, all paying. None needs a look.')
    expect(say(3, 0, 0)).toBe('3 customers, none paying yet. None needs a look.')
    expect(say(9, 3, 0, [], 'on an access code', 1)).toBe('1 customer on an access code.')
    expect(say(9, 3, 0, [], 'on an access code', 0)).toBe('No customer on an access code.')
  })
  it('writes one as a line', () => {
    expect(customerInShort(customer())).toBe('Paid. 12 of 40 removed. Pays $100 a year, cost $12 so far, leaves $88.')
    expect(customerInShort(customer({ plan: 'code', people: 3, money: { paysUsd: 0, costUsd: 2.4, leftUsd: -2.4 } }))).toBe('Access code, 3 people. 12 of 40 removed. Pays nothing, cost $2.40.')
    expect(customerInShort(customer({ plan: 'free', counts: NO_COUNTS, money: { paysUsd: 0, costUsd: 0, leftUsd: 0 } }))).toBe('Free audit. Pays nothing.')
    expect(customerInShort(customer({ money: { paysUsd: 100, costUsd: 120, leftUsd: -20 } }))).toMatch(/loses \$20\.$/)
    expect(customerInShort(customer({ money: { paysUsd: null, costUsd: 1, leftUsd: null } }))).toMatch(/Pays a price we do not know, cost \$1 so far\.$/)
    expect([planSaid(customer({ payer: 3 })), customerInShort(customer({ payer: 3, money: null }))]).toEqual(['On customer 3’s plan', 'On customer 3’s plan. 12 of 40 removed.'])
    expect(progressSaid(customer({ counts: NO_COUNTS }))).toBe('')
    // An audit removes nothing.
    expect(progressSaid(customer({ plan: 'free', counts: { ...NO_COUNTS, listings: 12 } }))).toBe('12 found')
    expect(troubleSaid(customer({ trouble: ['stuck', 'gave_up', 'ai_waits', 'loss'], counts: { ...NO_COUNTS, requestsStuck: 1, listingsFailed: 2 } }))).toEqual(['1 request stuck', '2 removals given up on', 'reached the AI limit', 'costs more than they pay'])
  })
  it('says how one is served, and what waits for whom', () => {
    const say = (more: Partial<AdminCustomerDetail>) => Object.values(customerSaid(detail(more), NOW)).join(' ').trim()
    const done = (days: number) => ({ done: [{ at: back(days), kind: 'letter' as const, n: 1 }] })
    const runs = { progress: { ...detail().progress, nextRunAt: back(-1, 3) } }
    expect(say({ ...done(1), ...runs })).toBe('Customer 7: 12 of 40 removed. Nothing is stuck. Sepia works on this again tomorrow at 3:00 AM.')
    expect(say(done(9))).toBe('Customer 7: 12 of 40 removed. Nothing has been done for them since Jul 7.')
    expect(say({})).toBe('Customer 7: 12 of 40 removed. Nothing has been done for them lately.')
    // What is stuck is the headline, and not a footnote.
    expect(say({ ...done(1), ...runs, counts: { ...detail().counts, requestsStuck: 2, listingsFailed: 1 } })).toBe('Customer 7 has 2 requests and 1 removal that Sepia could not finish. 12 of 40 removed. Sepia works on this again tomorrow at 3:00 AM.')
    expect(say({ ...done(1), work: 'paused', counts: { ...detail().counts, requestsStuck: 1 } })).toMatch(/This customer has paused their removals\.$/)
    expect(say({ work: 'ai_waits' })).toBe('Customer 7 has reached the AI limit. 12 of 40 removed.')
    expect(say({ work: 'audit_only', counts: NO_COUNTS })).toBe('Customer 7 has only the free audit. It has found nothing yet.')
    expect(say({ kind: 'dependent', counts: NO_COUNTS })).toBe('There is nothing to remove for customer 7 yet. Somebody else looks after them, so they have no sign-in.')
    expect(waitsFor(detail(), NOW)).toEqual([])
    const w = waitsFor(detail({ counts: { ...detail().counts, requestsStuck: 1, listingsFailed: 1 }, progress: { requests: { sent: 20, acknowledged: 1, deleted: 9 }, listings: { submitted: 2, failed: 1 }, lastRunAt: null, nextRunAt: back(-1, 3), lastScan: null }, openTasks: [{ kind: 'question', n: 2, oldestAt: back(2) }, { kind: 'brand_new', n: 1, oldestAt: NOW }], limits: { ...detail().limits, stop: 'month' } }), NOW)
    expect(w.map((x) => `${x.who}: ${x.what}`)).toEqual([
      'You: 1 request and 1 removal that Sepia gave up on. Find out why, then put the work back.',
      'The AI limit: They reached their limit for 30 days. Letters go on, the rest waits.',
      'The customer: 2 questions and 1 brand new, asked 2 days ago.',
      'Brokers: 21 letters, no final answer yet.',
      'Sites: 2 removals asked for, not confirmed yet.',
    ])
  })
  it('gives the commands that move what is stuck, without anything personal', () => {
    const failures = [{ at: NOW, kind: 'request_stuck' as const, site: 'broker:list-supply', siteName: 'List Supply', customer: 7, outcome: null, reason: null }]
    const text = customerFix(detail({ failures, counts: { ...detail().counts, requestsStuck: 1 } }))
    expect(text).toMatch(/removals stuck\n.*removals retry <broker id>\n.*: list-supply$/)
    expect(text).not.toMatch(/people-search/)
    expect(customerFix(detail({ counts: { ...detail().counts, listingsFailed: 2 } }))).toMatch(/people-search retry <site id>$/)
  })
  it('writes the money as one line that adds up', () => {
    const say = (more: Partial<AdminCustomerDetail>) => customerMoney(detail(more), NOW)
    expect(say({})).toBe('Pays $100 a year through the website. AI work has cost $12 so far and the sale $10, which leaves $78.')
    expect(say({ result: { incomeUsd: 100, saleCostsUsd: null, aiUsd: 130, leftUsd: -30 } })).toBe('Pays $100 a year through the website. AI work has cost $130 so far, which loses $30 before card fees.') // word-list-ok: invented numbers
    expect(say({ result: { incomeUsd: 100, saleCostsUsd: null, aiUsd: 0, leftUsd: 100 }, pays: { ...detail().pays, endsAt: back(-10), renews: false } })).toBe('Pays $100 a year through the website. No AI work has been needed yet, which leaves $100 before card fees. The plan ends on Jul 26.')
    expect(say({ plan: 'code', result: { incomeUsd: 0, saleCostsUsd: 0, aiUsd: 2.4, leftUsd: -2.4 } })).toBe('Pays nothing, on an access code. AI work has cost $2.40 so far.')
    expect(say({ plan: 'free', result: { incomeUsd: 0, saleCostsUsd: 0, aiUsd: 0, leftUsd: 0 } })).toBe('Pays nothing. No AI work has been needed yet.')
    // The sum looks back a year.
    expect(say({ plan: 'code', joined: '2024-01', result: { incomeUsd: 0, saleCostsUsd: 0, aiUsd: 2, leftUsd: -2 } })).toMatch(/cost \$2 in the last year\.$/)
    expect(say({ payer: 3, result: null })).toMatch(/^Customer 3 pays for this one\./)
    expect(say({ result: null, pays: { ...detail().pays, yearUsd: null } })).toMatch(/price we do not know/)
  })
  it('tells their days, work and trouble together', () => {
    const lines = customerLines({
      done: [{ at: back(0, 12), kind: 'letter', n: 3 }, { at: back(0, 10), kind: 'letter', n: 5 }, { at: back(1, 9), kind: 'listing_gone', n: 1 }],
      failures: [{ at: back(0, 11), kind: 'letter_failed', site: null, siteName: null, customer: 7, outcome: null, reason: null }, { at: back(0, 9), kind: 'letter_failed', site: null, siteName: null, customer: 7, outcome: null, reason: null }],
    })
    expect(lines.map((l) => [read(l.say), l.note])).toEqual([['8 letters went out.', undefined], ['A letter was not sent.', '2 times'], ['A listing is gone.', undefined]])
  })
})

describe('the agent', () => {
  const agent = (more: Partial<AdminAgent> = {}): AdminAgent => ({ days: 30, cases: 20, running: 0, stuck: 0, steps: 500, refused: [], handedOver: { n: 0, oldestAt: null }, unsettled: 0, usd: 12, ...more })
  const say = (more: Partial<AdminAgent> = {}) => agentSaid(agent(more), NOW).map((l) => l.text)
  it('says how it gets on, and only what there is', () => {
    expect(say()).toEqual(['No case is running now, and 20 were worked on in the last 30 days.'])
    expect(say({ running: 1, cases: 0 })).toEqual(['1 case is running now.'])
    expect(say({ running: 3, stuck: 2, handedOver: { n: 6, oldestAt: back(3) }, unsettled: 1, refused: [{ why: 'already_done', n: 12 }, { why: 'asked_already', n: 3 }, { why: 'too_wide', n: 5 }] })).toEqual([
      '3 cases are running now, and 20 were worked on in the last 30 days.',
      '2 cases are stuck.',
      '6 steps wait for customers, because the site lets only their own browser in. The oldest is from 3 days ago.',
      '1 removal request may have gone out without a sign that it arrived. Sepia looks at the listing before it sends another.',
      'Our rules refused 20 steps the agent asked for, mostly because they were done already. 500 went ahead.',
    ])
    expect(agentSaid(agent({ stuck: 1 }), NOW).filter((l) => l.bad).map((l) => l.text)).toEqual(['1 case is stuck.'])
  })
  it('gives a reason for refusals only when most of them share one', () => {
    expect(mostlyRefused([{ why: 'already_done', n: 2 }, { why: 'too_wide', n: 2 }])).toBe('')
    expect(mostlyRefused([{ why: 'a_new_rule', n: 9 }, { why: 'too_wide', n: 2 }])).toBe('')
  })
  it('says what a case costs', () => {
    expect(caseCostSaid({ cases: null })).toBe('')
    expect(caseCostSaid({ cases: { n: 1, usd: 0.8 } })).toBe('AI work for people-search sites cost $0.80 for the one case of the last 30 days.')
    expect(caseCostSaid({ cases: { n: 20, usd: 12 } })).toBe('AI work for people-search sites cost $0.60 a case in the last 30 days, over 20 cases.')
  })
  it('is on Today only when cases are stuck', () => {
    expect(needsOf(overview({ alerts: { checkedAt: NOW, list: [alert('cases_stuck')] } }))[0]).toMatchObject({ what: 'The search for listings has stopped for some customers.', go: null })
  })
  it('finds a site that is not on our list by its address', () => {
    const u = ['find-folks.example', 'kinpages.example'].map((domain) => ({ domain, seen: 1 }))
    expect([findUnknown(u).length, findUnknown(u, ' KIN ').map((x) => x.domain)]).toEqual([2, ['kinpages.example']])
  })
})

describe('money', () => {
  const money = (more: Partial<AdminMoney> = {}): AdminMoney => ({ estimate: true, paying: { customers: 2, yearUsd: 240, monthUsd: 20, byPlan: [{ people: 1, store: 'web', customers: 1, yearUsd: 100 }, { people: 3, store: 'app_store', customers: 1, yearUsd: 140 }], priceUnknown: 0 }, unpaid: { code: 1, given: 0, test: 0, covered: 2, open: 0 }, free: 0, ai: { todayUsd: 0, days30Usd: 5, days365Usd: 5, byKind: [] }, cases: null, costs: { fixedMonthUsd: 3, perSaleUsd: 1, perSalePercent: 0 }, result: { incomeUsd: 20, saleCostsUsd: 1, fixedUsd: 3, aiUsd: 5, leftUsd: 11 }, ...more })
  it('opens with what is left', () => {
    expect(moneySaid(money())).toEqual({ lead: 'About $11 a month is left.', more: '2 customers pay, about $20 a month in all.' })
    expect(moneySaid(money({ result: { ...money().result, leftUsd: -4.5 } })).lead).toBe('We lose about $4.50 a month.') // word-list-ok: invented numbers
    expect(moneySaid(money({ result: { ...money().result, leftUsd: 0 } })).lead).toBe('What comes in goes out again.')
    const none = { paying: { customers: 0, yearUsd: 0, monthUsd: 0, byPlan: [], priceUnknown: 0 } }
    expect(moneySaid(money({ ...none, result: { incomeUsd: 0, saleCostsUsd: null, fixedUsd: null, aiUsd: 2.4, leftUsd: -2.4 }, costs: { fixedMonthUsd: null, perSaleUsd: null, perSalePercent: null } }))).toEqual({ lead: 'Nobody pays yet.', more: 'AI work cost $2.40 in the last 30 days.' })
    // A sum with costs missing says so where it says what is left.
    expect(moneySaid(money({ costs: { fixedMonthUsd: 3, perSaleUsd: null, perSalePercent: null } })).lead).toBe('About $11 a month is left, before store and card fees.')
    expect(moneySaid(money({ paying: { ...money().paying, priceUnknown: 1 } })).more).toMatch(/1 customer pays a price we do not know, which is not counted\.$/)
  })
  it('names each missing cost once', () => {
    expect(missingCosts(money())).toBeNull()
    const missing = (fixedMonthUsd: number | null, perSaleUsd: number | null, perSalePercent: number | null) => missingCosts(money({ costs: { fixedMonthUsd, perSaleUsd, perSalePercent } }))!
    expect(missing(null, null, null).what).toEqual(['store and card fees', 'the cost of running the service'])
    expect(missing(3, null, 5).what).toEqual(['part of the store and card fees'])
    expect(missing(null, null, 5).copy.match(/ADMIN_COST_\w+/g)).toEqual(['ADMIN_COST_FIXED_MONTH_USD', 'ADMIN_COST_PER_SALE_USD'])
  })
  it('is a sum that adds up, in every made-up state', async () => {
    for (const m of [money(), ...(await Promise.all(SCENES.map((s) => mockAdmin(s).money())))]) {
      const lines = monthSum(m)
      expect(lines.slice(0, -1).reduce((n, l) => n + l.usd, 0)).toBeCloseTo(lines.at(-1)!.usd, 2)
    }
    expect(monthSum(money({ result: { ...money().result, saleCostsUsd: null, fixedUsd: null } })).map((l) => l.what)).toEqual(['Customers pay', 'AI work', 'Left'])
  })
  it('says who pays and who does not', () => {
    expect(payersSaid(money())).toEqual(['1 customer pays for 1 person, $100 a year through the website.', '1 customer pays for 3 people, $140 a year through the App Store.'])
    expect(payersSaid(money({ paying: { ...money().paying, byPlan: [{ people: 1, store: 'web', customers: 2, yearUsd: 200 }, { people: 1, store: 'play_store', customers: 5, yearUsd: 500 }] } }))).toEqual(['7 customers pay for 1 person, $700 a year: 5 through Google Play and 2 through the website.'])
    expect(freeSaid(money()).map((l) => `${l.who} ${l.how}`)).toEqual(['1 customer uses an access code.', '2 customers are on somebody else’s plan.'])
  })
})

describe('activity', () => {
  const row = (more: Partial<Parameters<typeof troubleLine>[0]>) => read(troubleLine({ at: NOW, kind: 'search_failed', site: 'ps:findfolk', siteName: 'FindFolk', customer: 12, outcome: 'blocked', reason: null, ...more }).say)
  it('writes every kind as a sentence', () => {
    expect(row({})).toBe('FindFolk turned a search away for customer 12.')
    expect(row({ outcome: 'failed', reason: 'no_form' })).toBe('A search failed on FindFolk for customer 12: we found no form.')
    expect(row({ kind: 'letter_failed', site: null, siteName: null, outcome: null })).toBe('A letter was not sent for customer 12.')
    expect(row({ kind: 'audit_failed', outcome: 'failed', customer: null })).toBe('A free audit could not read FindFolk.')
    for (const kind of ADMIN_LOG_KINDS) for (const about of [{}, { site: null, siteName: null }]) expect(row({ kind, ...about })).toMatch(/^[A-Z][^_]+ for customer 12\.$/)
  })
  it('writes the same trouble of one day once', () => {
    const t = (customer: number | null, at = NOW, more = {}): AdminActivity['rows'][number] => ({ log: 'trouble', at, kind: 'search_failed', site: 'ps:findfolk', siteName: 'FindFolk', customer, outcome: 'blocked', reason: null, ...more })
    const say = (...rows: AdminActivity['rows']) => activityLines(rows, () => '').map((l) => read(l.say) + (l.note ? ` ${l.note}` : ''))
    expect(say(t(40), t(18, NOW - HOUR), t(37, back(1)))).toEqual(['FindFolk turned a search away for customers 40 and 18.', 'FindFolk turned a search away for customer 37.'])
    expect(say(t(40), t(40), t(18))).toEqual(['FindFolk turned a search away for customers 40 and 18. 3 times'])
    expect(say(t(null), t(null))).toEqual(['FindFolk turned a search away. 2 times'])
    expect(say(t(40), t(40, NOW, { outcome: 'captcha_failed' }))).toHaveLength(2)
  })
  const own = (action: AdminActionRow['action'], outcome: AdminActionRow['outcome'], more: Partial<AdminActionRow> = {}): AdminActivity['rows'][number] => ({ log: 'admin', id: 1, at: NOW, who: 'staff@example.com', action, outcome, customer: null, site: null, reason: null, ...more })
  const lines = (...rows: AdminActivity['rows']) => activityLines(rows, () => 'FindFolk').map((l) => read(l.say).replace('staff@example.com ', ''))
  it('writes what was pressed, and how it ended', () => {
    expect(lines(own('customer_opened', 'done', { customer: 3 }), own('email_revealed', 'refused', { customer: 3 }), own('site_check', 'refused', { site: 'ps:findfolk' }), own('letters_held', 'failed'), own('email_revealed', 'not_found'))).toEqual(['opened customer 3.', 'asked for the email address of customer 3 without a good reason, and did not get it.', 'asked for a check of FindFolk, which could not run then.', 'tried to put all letters on hold, and it went wrong.', 'asked for the email address of nobody we know, which was not found.'])
    for (const action of ADMIN_ACTIONS) for (const outcome of ['asked', 'done', 'refused', 'not_found', 'failed'] as const) expect(lines(own(action, outcome, { customer: 3 }))[0]).not.toMatch(/undefined|_/)
  })
  it('calls whoever looks at it "You"', () => {
    const say = (me: string | null) => read(activityLines([own('customer_opened', 'done', { customer: 3 })], () => '', me)[0]!.say)
    expect([say('Staff@example.com'), say('other@example.com'), say(null)]).toEqual(['You opened customer 3.', 'staff@example.com opened customer 3.', 'staff@example.com opened customer 3.'])
  })
  it('says a press once, and one without an end as such', () => {
    const r = { reason: 'Ticket 1' }
    expect(lines(own('letters_held', 'done', r), own('letters_held', 'asked', r))).toEqual(['put all letters on hold.'])
    expect(lines(own('letters_held', 'done', r), own('letters_held', 'asked', r), own('letters_held', 'asked', r))).toHaveLength(2)
    expect(lines(own('letters_held', 'asked', r))[0]).toMatch(/how it ended is not on record/)
    expect(lines(own('site_check', 'done', { site: 'ps:a' }), own('site_check', 'asked', { site: 'ps:b' }))).toHaveLength(2)
  })
  it('understands what is typed', () => {
    const sites = [{ key: 'ps:findfolk', name: 'FindFolk', domain: 'findfolk.example' }, { key: 'broker:findfolk', name: 'FindFolk', domain: 'findfolk.example' }, { key: 'ps:411', name: '411', domain: '411.example' }, { key: 'ps:letterbox', name: 'Letterbox Search', domain: 'letterbox.example' }]
    const kinds = (w: string) => TOPICS.find((t) => t.word === w)!.kinds.join(',')
    expect(lookUp('', sites)).toEqual({})
    for (const q of ['12', '#12', 'customer 12', ' 012 ']) expect(lookUp(q, sites)).toEqual({ customer: '12' })
    expect(lookUp('findfolk', sites)).toEqual({ site: 'ps:findfolk,broker:findfolk' })
    expect(lookUp('411', sites)).toEqual({ site: 'ps:411' })
    expect(lookUp('letters', sites)).toEqual({ kind: kinds('letters') })
    expect(lookUp('Letter 12', sites)).toEqual({ customer: '12', kind: kinds('letters') })
    expect(lookUp('letterb', sites)).toEqual({ site: 'ps:letterbox' })
    expect(lookUp('opt-out', sites)).toEqual({ kind: kinds('removals') })
    expect(lookUp('zzz', sites)).toBeNull()
    for (const w of SUGGESTED) expect(lookUp(w, sites)?.kind).toBeTruthy()
    const all = new Set<string>([...ADMIN_LOG_KINDS, ...ADMIN_ACTIONS])
    for (const t of TOPICS) expect(t.kinds.length > 0 && t.kinds.every((k) => all.has(k)), t.word).toBe(true)
  })
})

describe('the made-up answers', () => {
  it.each(SCENES)('%s: names no real site, and shows nothing personal but the address that was asked for', async (scene) => {
    const m = mockAdmin(scene)
    const { sites } = await m.sites()
    expect(sites.every((s) => s.domain!.endsWith('.example'))).toBe(true)
    const first = String((await m.customers({})).customers.find((c) => c.kind === 'login')!.number)
    const activity = await m.activity({ kind: ADMIN_LOG_KINDS.join(',') })
    expect(JSON.stringify([await m.overview(0), sites, await m.site('ps:findfolk'), await m.customers({}), await m.customer(first), await m.money(), activity]).replaceAll('@sepia/api', '')).not.toContain('@')
    expect((await m.email(first, 'Ticket 3')).email).toBe(`customer-${first}@example.com`)
    expect((await m.activity({})).rows.slice(0, 2)).toMatchObject([{ action: 'email_revealed', reason: 'Ticket 3' }, { action: 'customer_opened' }])
  })
  it('are the three states they are for', async () => {
    const [quiet, bad, busy] = await Promise.all(SCENES.map(async (s) => ({ o: await mockAdmin(s).overview(0), s: (await mockAdmin(s).sites()).sites, c: (await mockAdmin(s).customers({})).all })))
    expect([needsOf(quiet!.o, quiet!.s).length, quiet!.s.filter(inTrouble).length, quiet!.c.customers]).toEqual([0, 0, 1])
    expect(needsOf(bad!.o, bad!.s).map((n) => n.id)).toEqual(['browser_down', 'cases_stuck', 'letters_failing', 'mail_plan', 'requests_stuck'])
    expect(busy!.c.customers).toBe(2_000)
  })
  it('page through the activity without losing or repeating a line', async () => {
    const seen: string[] = []
    let cursor: string | undefined
    do {
      const page = await mockAdmin('busy').activity({ cursor })
      seen.push(...page.rows.map((r) => (r.log === 'admin' ? `a${r.id}` : `t${r.at}`)))
      cursor = page.next ?? undefined
    } while (cursor)
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen.length).toBeGreaterThan(200)
  })
})
