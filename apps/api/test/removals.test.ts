import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { newRequest, transition } from '@sepia/core'
import { CAP_MONTH_MS, CAP_YEAR_MS } from '@sepia/agent'
import type { SpendReport, WeeklyHealth } from '@sepia/db'
import { percentile, removalReport, weeklyReport } from '../src/removals.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const DAY = 86_400_000

it('lists what is stuck, worst first, and leaves out what works', () => {
  const b = (brokerId: string, states: Record<string, number>, forms = {}, mail = {}) => ({ brokerId, states, forms, mail, lastFormAt: null })
  const text = removalReport({ brokers: [b('fine', { deleted: 3 }), b('a', { form_needed: 1, sent: 1 }, { failed: 2 }), b('worst', { form_needed: 4 }, { captcha_failed: 8 })], sites: [{ siteId: 'ok', submitted: 1, failed: 0, captcha: 0 }, { siteId: 'hard', submitted: 0, failed: 1, captcha: 2 }], unverifiedMail: [{ domain: 'acme.helpdesk.example', reason: 'auth_failed', n: 7 }] }, new Map([['worst', 'Worst Broker']]))
  expect(text).toMatch(/^3 of 9 requests finished/)
  expect(text).toContain('Web form runs cost $0.00 so far.')
  expect(text.indexOf('Worst Broker')).toBeLessThan(text.indexOf('  a '))
  expect(text).toContain('human check 2')
  expect(text).not.toMatch(/fine|\bok\b/)
  // Mail that failed the sender check, by sender domain: where a broker's helpdesk first shows up.
  expect(text).toContain('acme.helpdesk.example')
  expect(text).toMatch(/auth failed 7/)
  expect(text).not.toMatch(/OUR SIDE|SPEND/)
})

it('puts what is wrong on our own side first: a long outage, and profiles over their spend cap', () => {
  const caps = { monthUsd: 3, yearUsd: 25, addedMonthUsd: 1.8, addedYearUsd: 15 }
  const text = removalReport({ brokers: [], sites: [], unverifiedMail: [], outageAlerts: 2, overCap: 1, householdsOverCap: 2 }, new Map(), false, caps)
  const lines = text.split('\n')
  expect(lines[0]).toBe("OUR SIDE: 2 times in the last 14 days a customer's browser work failed 8 tries in a row because our own browser or model was not available. Check the browser service, BROWSER_MODEL and the provider rules (OPENROUTER_ZDR, OPENROUTER_PROVIDERS). Each is retried once a day until it works.")
  expect(lines[1]).toBe('SPEND: 1 profile is over the spend cap ($3.00 in 30 days, $25.00 in a year). Their AI work (replies, forms, scans) waits until their spend is back under it; letters and deadlines go on.')
  expect(lines[2]).toBe('SPEND: 2 plans for several people are at the limit their people share ($4.80 in 30 days and $40.00 in a year for two people, $1.80 and $15.00 more for each one after that). The AI work of everyone on them waits; letters and deadlines go on.')
  expect(lines[3]).toMatch(/^0 of 0 requests finished/)
})

describe('the weekly report', () => {
  const NOW = Date.UTC(2027, 0, 11, 12)
  const emptyHealth: WeeklyHealth = { since: NOW - 7 * DAY, forms: [], mail: [], searches: [], optOuts: [], stuckRequests: [], stuckListings: [], events: [], openTasks: [], repliesWaiting: { unread: 0, filed: 0 } }
  const emptySpend: SpendReport = { since: NOW - 7 * DAY, profiles: [], outcomes: [], targets: [] }
  const base = { now: NOW, days: 7, caps: { monthUsd: 3, yearUsd: 25, addedMonthUsd: 1.8, addedYearUsd: 15, globalDayUsd: 20 }, spend: emptySpend, month: [], year: [], households: [], todayUsd: 0, health: emptyHealth, names: new Map<string, string>() }

  it('percentiles are nearest-rank', () => {
    const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    expect([percentile(xs, 50), percentile(xs, 90), percentile(xs, 99), percentile([], 50), percentile([4], 99)]).toEqual([5, 9, 10, 0, 4])
  })

  it('an empty week says so plainly', () => {
    const text = weeklyReport(base)
    expect(text).toContain('2027-01-04 to 2027-01-11 (7 days)')
    expect(text).toContain('Spent in the window: $0.00')
    expect(text).toContain('nobody has cost anything')
    expect(text).toContain('Stopped by a spend cap now: 0 profiles')
    expect(text).toContain('nothing failed')
  })

  it('shows cost per customer, per kind and per outcome, the dearest profiles, and who a cap stopped', () => {
    const profiles = [{ userId: 'u_big', usd: 3.2 }, { userId: 'u_mid', usd: 1 }, { userId: 'u_small', usd: 0.2 }, { userId: 'deleted', usd: 0.5 }]
    const text = weeklyReport({
      ...base,
      todayUsd: 21,
      spend: {
        since: base.spend.since,
        profiles,
        outcomes: [
          { kind: 'form', outcome: 'submitted', runs: 4, usd: 0.4, estimatedUsd: 0 },
          { kind: 'form', outcome: 'failed', runs: 10, usd: 2.5, estimatedUsd: 2.5 },
          { kind: 'turn', outcome: 'done', runs: 200, usd: 0.3, estimatedUsd: 0 },
          { kind: 'scan', outcome: 'none', runs: 30, usd: 1.7, estimatedUsd: 0 },
        ],
        targets: [{ target: 'acme', runs: 12, usd: 2.6 }, { target: 'ps:spokeo', runs: 30, usd: 1.7 }],
      },
      month: profiles,
      year: [{ userId: 'u_year', usd: 26 }, ...profiles],
      names: new Map([['acme', 'Acme Data'], ['ps:spokeo', 'Spokeo']]),
    })
    expect(text).toContain('Spent in the window: $4.90, of which $2.50 is estimated')
    expect(text).toContain('$0.50 for accounts since deleted')
    expect(text).toContain('Today so far: $21.00 of the $20.00 daily stop  << REACHED')
    // Deleted accounts are not a customer: three profiles, median the middle one.
    expect(text).toMatch(/7 days\s+3 profiles\s+median \$1\.00\s+p90 \$3\.20\s+p99 \$3\.20\s+most \$3\.20/)
    expect(text).toMatch(/broker web forms\s+14 runs\s+\$2\.90\s+\$0\.21 each/)
    expect(text).toMatch(/failed\s+10 runs\s+\$2\.50\s+\$0\.25 each/)
    expect(text).toMatch(/submitted\s+4 runs\s+\$0\.40\s+\$0\.10 each/)
    expect(text).toMatch(/agent turns \(model\)\s+200 runs\s+\$0\.30\s+\$0\.0015 each/)
    expect(text.indexOf('u_big')).toBeLessThan(text.indexOf('u_mid'))
    // Over the monthly cap, and over the yearly cap: both are on the list; the others are not.
    const stopped = text.slice(text.indexOf('Stopped by a spend cap now'), text.indexOf('Most expensive brokers'))
    expect(stopped).toContain('2 profiles')
    expect(stopped).toMatch(/u_year\s+30 days \$0\.00\s+365 days \$26\.00/)
    expect(stopped).toContain('u_big')
    expect(stopped).not.toMatch(/u_mid|u_small|deleted/)
    expect(text).toMatch(/Acme Data\s+12 runs\s+\$2\.60/)
    expect(text).toMatch(/Spokeo\s+30 runs/)
  })

  it('names the plans for several people that are at the limit for their size, by payer, and says when there are none', () => {
    expect(weeklyReport(base)).toMatch(/Plans for several people at the limit those people share now: 0 of 0 .*\n {4}none/)
    const size = (people: number, peopleBefore: number | null = null, beforeAt: number | null = null) => ({ people, peopleBefore, beforeAt })
    const text = weeklyReport({
      ...base,
      households: [
        { payerId: 'u_two_low', ...size(2), month: 4.7, year: 39 },
        { payerId: 'u_two_month', ...size(2), month: 4.8, year: 20 },
        { payerId: 'u_five_low', ...size(5), month: 9, year: 61 },
        { payerId: 'u_three_year', ...size(3), month: 0, year: 55 },
        // Made smaller a week ago: what five people used until then does not count against the plan for two. What two used since does.
        { payerId: 'u_smaller', ...size(2, 5, NOW - 7 * DAY), month: 9, year: 61, monthBefore: 5, yearBefore: 57 },
        { payerId: 'u_both_month', ...size(2, 5, NOW - 7 * DAY), month: 9, year: 61, monthBefore: 4, yearBefore: 57 },
      ],
    })
    const at = text.slice(text.indexOf('Plans for several people'), text.indexOf('Most expensive brokers'))
    expect(at).toContain('3 of 6 ($4.80 in 30 days and $40.00 in a year for two people, $1.80 and $15.00 more for each one after that)')
    expect(at).toMatch(/u_three_year\s+3 people\s+30 days \$0\.00\s+365 days \$55\.00/)
    expect(at).toContain('u_two_month')
    expect(at).toContain('u_both_month')
    expect(at).not.toMatch(/low|smaller/)
  })

  it('lists failures by reason, worst first, and what is stuck by state and age', () => {
    const text = weeklyReport({
      ...base,
      names: new Map([['acme', 'Acme Data'], ['ps:spokeo', 'Spokeo']]),
      health: {
        ...emptyHealth,
        forms: [{ brokerId: 'fine', outcome: 'submitted', n: 5 }, { brokerId: 'acme', outcome: 'captcha_failed', n: 6 }, { brokerId: 'acme', outcome: 'submitted', n: 1 }, { brokerId: 'meh', outcome: 'failed', n: 2 }],
        mail: [{ brokerId: 'acme', kind: 'letter_bounced', n: 2 }],
        searches: [{ siteId: 'spokeo', audit: false, outcome: 'blocked', n: 3 }, { siteId: 'spokeo', audit: true, outcome: 'failed', n: 9 }, { siteId: 'spokeo', audit: false, outcome: 'found', n: 4 }],
        optOuts: [{ siteId: 'spokeo', kind: 'opt_out', outcome: 'submitted', n: 2 }, { siteId: 'spokeo', kind: 'verify', outcome: 'failed', n: 1 }],
        stuckRequests: [{ state: 'form_needed', age: 'over 90 days', n: 7 }, { state: 'sent', age: 'under 7 days', n: 40 }],
        stuckListings: [{ status: 'awaiting_email', age: '30 to 90 days', n: 2 }],
        events: [{ kind: 'agent_error', n: 5, profiles: 2 }, { kind: 'spend_cap', n: 1, profiles: 1 }],
        openTasks: [{ kind: 'form_blocked', n: 3 }, { kind: 'confirm_listing', n: 8 }],
        repliesWaiting: { unread: 2, filed: 4 },
      },
    })
    const forms = text.slice(text.indexOf('Broker web forms:'), text.indexOf('Letters to brokers:'))
    expect(forms).toMatch(/Acme Data\s+captcha_failed 6 \| worked: submitted 1/)
    expect(forms.indexOf('Acme Data')).toBeLessThan(forms.indexOf('meh'))
    expect(forms).not.toContain('fine') // nothing failed there
    expect(text).toMatch(/Letters to brokers:\n\s+Acme Data\s+letter_bounced 2/)
    // Paid scans and free audits are counted apart: an audit failure says nothing about the model.
    expect(text).toMatch(/paid scans:\n\s+Spokeo\s+blocked 3 \| worked: found 4/)
    expect(text).toMatch(/free audits \(plain code, no model\):\n\s+Spokeo\s+failed 9/)
    expect(text).toMatch(/confirmation links:\n\s+Spokeo\s+link failed 1 \| worked: submitted 2/)
    expect(text).toMatch(/5 {2}turns stopped by a model error \(2 profiles\)/)
    expect(text).toMatch(/form_needed\s+0\s+0\s+0\s+7/)
    expect(text).toMatch(/sent\s+40\s+0\s+0\s+0/)
    expect(text).toMatch(/awaiting_email\s+0\s+0\s+2\s+0/)
    expect(text).toContain('Verified replies waiting three days or more: 2 unread, 4 filed while on hold')
    expect(text).toContain('Tasks waiting for customers: confirm_listing 8, form_blocked 3')
  })
})

describe.skipIf(!DATABASE_URL)('the weekly report from the database', () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('dev')
  })
  afterAll(async () => {
    await h?.close()
  })

  it('reads the ledger and what failed, and names no customer outside the money section', async () => {
    const { store } = h.deps
    const now = Date.now()
    for (const id of ['cust_a', 'cust_b']) await store.ensureCustomer(id)
    await store.updateCustomer('cust_a', { legalName: 'Jordan Secret' })
    const sent = transition(newRequest('req-0000aaaa', 'acme', 'us-ca'), { type: 'sent', at: now }).request
    await store.saveRequest('cust_a', { ...sent, state: 'form_needed' })
    await store.saveRequest('cust_b', newRequest('req-0000bbbb', 'acme', 'us-ca'))
    const run = (outcome: 'failed' | 'submitted', costUsd: number) => ({ outcome, finalUrl: null, screenshot: null, notes: 'Jordan Secret', steps: 8, model: 'vision', seconds: 30, costUsd })
    for (const r of [run('failed', 0.25), run('failed', 0.25), run('submitted', 0.1)]) {
      await store.addFormRun('cust_a', 'req-0000aaaa', r)
      await store.addBrowserSpend('cust_a', 'form', r, { ref: 'req-0000aaaa', target: 'acme' })
    }
    await store.addSpend('cust_a', { kind: 'turn', model: 'cheap', usd: 0.002, outcome: 'done', steps: 3 })
    await store.addSpend('cust_b', { kind: 'turn', model: 'cheap', usd: 0.004, outcome: 'max_steps', steps: 30 })
    await store.addEvent('cust_b', { actor: 'system', kind: 'agent_budget', ref: null, summary: 'stopped' })
    await store.addTask('cust_a', { ref: 'req-0000aaaa', kind: 'form_blocked', title: 't', body: 'b', options: [] })
    const scan = await store.createScan('cust_a', { trigger: 'audit', mode: 'dry_run', sitesTotal: 1 })
    await store.addSiteResult('cust_a', scan, 'spokeo', { outcome: 'failed', candidates: 0, notes: 'Jordan Secret', finalUrl: null, screenshot: null })

    const since = now - 7 * DAY
    const health = await store.weeklyHealth(since)
    expect(health.forms).toEqual(expect.arrayContaining([{ brokerId: 'acme', outcome: 'failed', n: 2 }, { brokerId: 'acme', outcome: 'submitted', n: 1 }]))
    expect(health.searches).toEqual([{ siteId: 'spokeo', audit: true, outcome: 'failed', n: 1 }])
    expect(health.stuckRequests).toEqual(expect.arrayContaining([{ state: 'form_needed', age: 'under 7 days', n: 1 }, { state: 'draft', age: 'under 7 days', n: 1 }]))
    expect(health.events).toEqual([{ kind: 'agent_budget', n: 1, profiles: 1 }])
    expect(health.openTasks).toEqual([{ kind: 'form_blocked', n: 1 }])
    // Nothing from before the window.
    expect((await store.weeklyHealth(now + DAY)).forms).toEqual([])

    const spend = await store.spendReport(since)
    expect(spend.profiles.map((p) => p.userId)).toEqual(['cust_a', 'cust_b'])
    expect(spend.profiles[0]!.usd).toBeCloseTo(0.602, 6)
    expect(spend.outcomes.find((o) => o.kind === 'form' && o.outcome === 'failed')).toMatchObject({ runs: 2, usd: 0.5, estimatedUsd: 0 })
    expect(spend.targets).toEqual([{ target: 'acme', runs: 3, usd: 0.6 }])

    const text = weeklyReport({
      now,
      days: 7,
      caps: { monthUsd: 0.5, yearUsd: 25, addedMonthUsd: 1.8, addedYearUsd: 15, globalDayUsd: 20 },
      households: [],
      spend,
      month: await store.spendByProfile(now - CAP_MONTH_MS),
      year: await store.spendByProfile(now - CAP_YEAR_MS),
      todayUsd: await store.spentByAllSince(now - (now % DAY)),
      health,
      names: new Map([['acme', 'Acme Data'], ['ps:spokeo', 'Spokeo']]),
    })
    expect(text).toMatch(/Stopped by a spend cap now: 1 profile\./)
    expect(text).toMatch(/Acme Data\s+failed 2 \| worked: submitted 1/)
    expect(text).toMatch(/broker web forms\s+3 runs\s+\$0\.60\s+\$0\.20 each/)
    expect(text).not.toContain('Jordan')
    // Profile ids appear only where money is counted per customer.
    expect(text.slice(text.indexOf('WHAT FAILED'))).not.toMatch(/cust_/)
  })
})
