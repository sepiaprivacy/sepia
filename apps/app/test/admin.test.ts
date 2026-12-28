// The admin panel in the web app (docs/admin.md): what it asks the server, and what it calls things. Who gets to download it:
// test/admin-app.test.ts.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ADMIN_ACTIONS, ADMIN_LOG_KINDS, ADMIN_PLAN_KINDS, ADMIN_ROUTES, ADMIN_SITE_STATES, ADMIN_WORK_STATES, SITE_CHECK_REASONS, SITE_CHECK_RESULTS, type AdminLogRow } from '@sepia/contracts'
import { address } from '../src/admin/client'
import { mockAdmin } from '../src/admin/mock'
import { reasonProblem } from '../src/admin/reason'
import { brokenSince, inTrouble, pickSites } from '../src/admin/sites'
import { ACTION, CHECK_REASON, CHECK_RESULT, LOG_KIND, month, outcome, plain, PLAN, SITE_STATE, SITE_STATES, tries, usd, utc, WORK } from '../src/admin/words'

const { asked } = vi.hoisted(() => ({ asked: [] as unknown[][] }))
vi.mock('../src/api/http', () => ({ ask: async (...a: unknown[]) => void asked.push(a) }))
vi.mock('../src/lib/config', () => ({ config: { mock: false } }))
beforeEach(() => void asked.splice(0))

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
    expect(asked).toEqual([
      ['POST', '/api/admin/letters', { hold: true, reason: 'Ticket 1', confirm: true }],
      ['POST', '/api/admin/customers/12/email', { reason: 'Ticket 2' }],
      ['POST', '/api/admin/sites/ps%3Afindfolk/check', undefined],
    ])
  })
  it('asks for a reason the server will take', () => {
    expect(reasonProblem('  abc  ')).toBe(true)
    expect(reasonProblem('Ticket 1')).toBe(false)
    for (const nothing of ['.....', '\u200b'.repeat(5), '\0'.repeat(5), '\u3164'.repeat(5)]) expect(reasonProblem(nothing)).toBe(true)
  })
})

describe('words', () => {
  it('has one for everything the server can say', () => {
    expect([...SITE_STATES].sort()).toEqual([...ADMIN_SITE_STATES].sort())
    for (const [words, keys] of [[SITE_STATE, ADMIN_SITE_STATES], [CHECK_RESULT, SITE_CHECK_RESULTS], [CHECK_REASON, SITE_CHECK_REASONS], [LOG_KIND, ADMIN_LOG_KINDS], [PLAN, ADMIN_PLAN_KINDS], [WORK, ADMIN_WORK_STATES], [ACTION, ADMIN_ACTIONS]] as const) expect(Object.keys(words).sort()).toEqual([...keys].sort())
    // One that is new to this version still reads as words.
    expect(outcome('timeout_before_start')).toEqual({ label: 'Timeout before start', tone: 'neutral' })
    expect(plain('opted_out')).toBe('Opted out')
  })
  it('writes amounts, times and rates', () => {
    expect([usd(0), usd(0.001), usd(1234.5), usd(-3), usd(-0.001)]).toEqual(['$0.00', '< $0.01', '$1,234.50', '−$3.00', '$0.00'])
    const at = Date.UTC(2026, 11, 27, 4, 5)
    expect([utc(at, at), utc(at, Date.UTC(2027, 0, 2))]).toEqual(['Dec 27, 04:05', 'Dec 27 2026, 04:05'])
    expect(month('2026-12')).toBe('Dec 2026')
    expect([tries({ tries: 34, worked: 28, rate: 28 / 34 }), tries({ tries: 0, worked: 0, rate: null })]).toEqual(['82% of 34', 'No tries'])
  })
})

describe('the made-up answers', () => {
  let sites: Awaited<ReturnType<typeof mockAdmin.sites>>
  beforeAll(async () => {
    sites = await mockAdmin.sites()
  })
  it('filters sites by state, kind and what is typed', () => {
    const { sites: s, counts } = sites
    expect(pickSites(s, {})).toHaveLength(s.length)
    for (const state of SITE_STATES) expect(pickSites(s, { state })).toHaveLength(counts[state])
    expect(pickSites(s, { q: ' LOOKUP lane ' }).map((x) => x.key)).toEqual(['ps:lookuplane'])
    expect(pickSites(s, { q: 'findfolk.ex' })).toHaveLength(1)
    expect(pickSites(s, { kind: 'broker_form' }).every((x) => x.key.startsWith('broker:'))).toBe(true)
  })
  it('a site whose search works and whose opt-out does not is in trouble too', () => {
    const one = sites.sites.find((s) => s.key === 'ps:oldneighbor')!
    expect([one.state, inTrouble(one)]).toEqual(['working', true])
    expect(brokenSince(one)).toEqual({ at: one.optOut!.since, optOut: true })
    for (const s of sites.sites) expect(brokenSince(s) !== null).toBe(inTrouble(s))
    expect(sites.sites.filter((s) => s.state === 'not_checked' && !s.optOut).some(inTrouble)).toBe(false)
  })
  it('names no real site, and shows nothing personal but the address that was asked for', async () => {
    expect(sites.sites.every((s) => s.domain!.endsWith('.example'))).toBe(true)
    const pages = [await mockAdmin.overview(), sites, await mockAdmin.site('ps:findfolk'), await mockAdmin.cases(), await mockAdmin.customers({}), await mockAdmin.customer('12'), await mockAdmin.money(), await mockAdmin.logs({})]
    expect(JSON.stringify(pages)).not.toContain('@')
    expect((await mockAdmin.email('12', 'Ticket 3')).email).toBe('customer-12@example.com')
    const { rows } = await mockAdmin.adminLog()
    expect(rows.slice(0, 2)).toMatchObject([{ action: 'email_revealed', customer: 12, reason: 'Ticket 3' }, { action: 'customer_opened', customer: 12 }])
  })
  it('pages through a log without losing or repeating a line', async () => {
    const seen: AdminLogRow[] = []
    let cursor: string | undefined
    do {
      const page = await mockAdmin.logs({ cursor })
      seen.push(...page.rows)
      cursor = page.next ?? undefined
    } while (cursor)
    expect(new Set(seen.map((r) => r.at)).size).toBe(seen.length)
    expect(seen.length).toBeGreaterThan(100)
  })
})
