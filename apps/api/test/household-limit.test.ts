// One plan for several people, one limit on AI work, through the API with a database: who shares it (the payer, a dependent, an
// invited adult, a household from an access code) and who does not (a plan of one's own, a plan for one, somebody who
// left or has no place), and that nobody gets money back by leaving, being deleted or starting a new household. No network.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkBudget, readConfig } from '@sepia/agent'
import { createFakeBrowser } from '@sepia/agent/testing'
import { ATTESTATION_VERSION, entitlementsFor, productId, type Household, type Me, type RevenueCatEvent } from '@sepia/contracts'
import { randomCode } from '../src/access-codes.ts'
import { sharedLimitOf } from '../src/billing.ts'
import { scanMayUseAi } from '../src/people-search.ts'
import { DATABASE_URL, eventsOf, setup, signed, type Harness } from './helpers.ts'

const AUTH = 'Bearer whsec_test_only'
const DAY = 86_400_000

let seq = 0
function event(userId: string, people: number, type = 'INITIAL_PURCHASE', over: Partial<RevenueCatEvent> = {}): RevenueCatEvent {
  const now = Date.now()
  return {
    id: `evt_${now}_${++seq}`,
    type,
    app_user_id: userId,
    original_app_user_id: userId,
    aliases: [userId],
    product_id: productId(people),
    entitlement_ids: entitlementsFor(people),
    event_timestamp_ms: now + seq,
    purchased_at_ms: now,
    expiration_at_ms: now + 365 * DAY,
    environment: 'PRODUCTION',
    store: 'APP_STORE',
    ...over,
  }
}

type Who = { token: string; id: string; email: string }

describe.skipIf(!DATABASE_URL)('the limit the people on one plan share', { timeout: 60_000 }, () => {
  let h: Harness
  let n = 0
  // Small limits, whatever the plan's own are: these tests are about who shares one, not how big it is.
  const CAPS = { SPEND_CAP_MONTH_USD: '3', SPEND_CAP_YEAR_USD: '25', SPEND_CAP_ADDED_MONTH_USD: '1.80', SPEND_CAP_ADDED_YEAR_USD: '15' }
  const caps = readConfig(CAPS).caps

  beforeAll(async () => {
    h = await setup('dev', { browser: createFakeBrowser(), env: { BILLING_MODE: 'live', REVENUECAT_WEBHOOK_AUTH: AUTH, OPENROUTER_API_KEY: 'x', ...CAPS } })
  })
  afterAll(async () => {
    await h?.close()
  })

  const send = async (ev: RevenueCatEvent) => expect((await h.callAs<{ outcome: string }>(null, 'POST', '/api/billing/revenuecat', { api_version: '1.0', event: ev }, { authorization: AUTH })).json.outcome).toBe('applied')
  const person = async (name: string): Promise<Who> => {
    const email = `${name}${++n}@example.com`
    const token = await h.signIn(email)
    h.setToken(null)
    const id = (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id
    await h.deps.store.updateCustomer(id, { legalName: 'Test Person', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA', firstLettersApprovedAt: Date.now(), status: 'active', ...signed('Test Person') })
    return { token, id, email }
  }
  const home = async (owner: Who) => expect((await h.callAs<Household>(owner.token, 'POST', '/api/household', { name: 'Home' })).json).toMatchObject({ plan: 'sepia', seats: 4 })
  const child = async (owner: Who) => {
    const res = await h.callAs<Household>(owner.token, 'POST', '/api/household/dependents', { legalName: 'Kid Person', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })
    expect(res.status).toBe(200)
    return res.json.members.filter((m) => m.kind === 'dependent').at(-1)!.profileId
  }
  const invite = async (owner: Who, adult: Who) => {
    await h.callAs(owner.token, 'POST', '/api/household/invites', { email: adult.email })
    const link = [...h.mail.outbox].reverse().find((m) => m.to === adult.email && /invite\?token=/.test(m.text))!.text.match(/https?:\/\/\S+invite\?token=\S+/)![0]
    expect((await h.callAs(adult.token, 'POST', '/api/household/invites/accept', { token: decodeURIComponent(new URL(link).searchParams.get('token')!) })).status).toBe(200)
  }
  /** Somebody with a plan for four and a household: they share $8.40 in 30 days and $70 in a year. */
  const family = async (name: string) => {
    const owner = await person(name)
    await send(event(owner.id, 4))
    await home(owner)
    return owner
  }
  const spend = (id: string, usd: number, kind: 'form' | 'scan' = 'form') => h.deps.store.addSpend(id, { kind, model: 'vision', usd })
  const total = async (payer: string) => (await h.deps.store.sharedSpend(payer, 0)).reduce((sum, r) => sum + r.usd, 0)
  // The day's stop for the whole service is another rule, and these tests spend more than a day's worth.
  const stopOf = async (id: string) => (await checkBudget(h.deps.store, { ...caps, globalDayUsd: 0 }, id, Date.now(), await h.agentDeps.shared(id))).stop
  /** Move what was spent so far out of the 30-day window, and keep it in the year. */
  const monthLater = () => h.deps.db.$client`update spend set at = at - ${31 * DAY}`

  it('the payer, a dependent and an invited adult share it; the agent is told the same as the scans', async () => {
    const owner = await family('owner')
    const kid = await child(owner)
    const adult = await person('adult')
    expect(await h.agentDeps.shared(adult.id)).toBeNull()
    await invite(owner, adult)
    for (const id of [owner.id, kid, adult.id]) {
      const s = (await h.agentDeps.shared(id))!
      expect(s).toMatchObject({ payerId: owner.id, people: 4 })
      expect([...s.memberIds].sort()).toEqual([owner.id, kid, adult.id].sort())
    }
    // An invitation nobody took is not a person: nothing is kept for it.
    await h.callAs(owner.token, 'POST', '/api/household/invites', { email: 'nobody@example.com' })
    expect((await h.agentDeps.shared(owner.id))!.memberIds).toHaveLength(3)

    for (const id of [owner.id, kid, adult.id]) await spend(id, 2.8)
    for (const id of [owner.id, kid, adult.id]) expect(await stopOf(id), id).toBe('household_month')
    // A scan asks the same question, and tells the person once, in their own feed.
    expect(await scanMayUseAi(h.deps, kid)).toBe(false)
    expect(await scanMayUseAi(h.deps, kid)).toBe(false)
    const told = await eventsOf(h, kid, 'spend_cap')
    expect(told).toHaveLength(1)
    expect(told[0]!.summary).toContain('Your household shares one limit on AI work, and the part open to you for the last 30 days is used up. Letters and deadlines continue.')
    expect(await eventsOf(h, adult.id, 'spend_cap')).toHaveLength(0)
    // The ledger names who paid by a key only, never by an id.
    const rows = await h.deps.db.$client<{ payer_key: string | null }[]>`select payer_key from spend where user_id in ${h.deps.db.$client([owner.id, kid, adult.id])}`
    expect(new Set(rows.map((r) => r.payer_key)).size).toBe(1)
    expect(rows[0]!.payer_key).toBeTruthy()
    expect(rows[0]!.payer_key).not.toContain(owner.id)
  })

  it('somebody who leaves or is deleted takes nothing out of what the household spent, and a new person starts inside it', async () => {
    const owner = await family('stay')
    const kid = await child(owner)
    const adult = await person('goes')
    await invite(owner, adult)
    await spend(kid, 24)
    await spend(adult.id, 24)
    expect(await total(owner.id)).toBeCloseTo(48, 6)
    // The adult leaves; the child is removed, then deleted for good (their rows go to no one's id).
    expect((await h.callAs(adult.token, 'POST', '/api/household/leave')).status).toBe(200)
    expect((await h.callAs(owner.token, 'DELETE', `/api/household/members/${kid}`)).status).toBe(200)
    expect(await total(owner.id)).toBeCloseTo(48, 6)
    expect((await h.callAs(owner.token, 'DELETE', `/api/household/members/${kid}?purge=1`, { confirm: 'DELETE' })).status).toBe(200)
    expect(await h.deps.store.spentSince(kid, 0)).toBe(0)
    expect(await total(owner.id)).toBeCloseTo(48, 6)
    // The one who left is on no shared limit now. What they did on it still counts for them, so leaving and coming
    // back, or buying a plan, does not start them again from nothing.
    expect(await h.agentDeps.shared(adult.id)).toBeNull()
    expect(await h.deps.store.spentSince(adult.id, 0)).toBeCloseTo(24, 6)
    await spend(adult.id, 1)
    expect(await total(owner.id)).toBeCloseTo(48, 6)
    expect(await stopOf(adult.id)).toBe('year')
    // A new child finds $22 left of the $70, not a fresh limit.
    await monthLater()
    const next = await child(owner)
    expect(await stopOf(next)).toBeNull()
    await spend(next, 2.9)
    await spend(owner.id, 2.9)
    await monthLater()
    await spend(next, 2.9)
    await spend(owner.id, 2.9)
    for (let i = 0; i < 2; i++) {
      await monthLater()
      await spend(next, 2.6)
      await spend(owner.id, 2.6)
    }
    expect(await total(owner.id)).toBeCloseTo(70, 6)
    expect(await stopOf(next)).toBe('household_year')
    expect(await stopOf(owner.id)).toBe('household_year')
    // Nor does closing the household and starting another one.
    expect((await h.callAs(owner.token, 'DELETE', `/api/household/members/${next}?purge=1`, { confirm: 'DELETE' })).status).toBe(200)
    expect((await h.callAs(owner.token, 'POST', '/api/household/leave')).status).toBe(200)
    await home(owner)
    expect(await stopOf(owner.id)).toBe('household_year')
  })

  it('what the payer spent before the household counts; what a member spent on a plan of their own does not', async () => {
    const owner = await person('single')
    await send(event(owner.id, 1))
    expect(await h.agentDeps.shared(owner.id)).toBeNull()
    await spend(owner.id, 2)
    const joiner = await person('joiner')
    await spend(joiner.id, 1)
    await send(event(owner.id, 4, 'INITIAL_PURCHASE'))
    await home(owner)
    await invite(owner, joiner)
    expect(await total(owner.id)).toBeCloseTo(2, 6)
    await spend(joiner.id, 1)
    expect(await total(owner.id)).toBeCloseTo(3, 6)
    // Their own cap knows both, so joining erased nothing.
    expect(await h.deps.store.spentSince(joiner.id, 0)).toBeCloseTo(2, 6)
  })

  it('a member who buys a plan of their own leaves the shared limit, and is not counted among those it is kept for', async () => {
    const owner = await family('payer')
    const adult = await person('buys')
    await invite(owner, adult)
    await spend(adult.id, 1)
    await send(event(adult.id, 1))
    expect(await h.agentDeps.shared(adult.id)).toBeNull()
    expect((await h.agentDeps.shared(owner.id))!.memberIds).toEqual([owner.id])
    await spend(adult.id, 1)
    expect(await total(owner.id)).toBeCloseTo(1, 6)
    // Their plan ends: the household's plan pays again.
    await send(event(adult.id, 1, 'EXPIRATION', { expiration_at_ms: Date.now() - 1000 }))
    expect((await h.agentDeps.shared(adult.id))!.payerId).toBe(owner.id)
  })

  it('a household on an access code for several people shares it, until the code ends', async () => {
    const owner = await person('code')
    const code = randomCode()
    await h.deps.store.createAccessCode({ code, plan: 'sepia', people: 4, days: 90, maxUses: 1, redeemUntil: Date.now() + 30 * DAY, label: null })
    expect((await h.callAs(owner.token, 'POST', '/api/billing/code', { code })).status).toBe(200)
    await home(owner)
    const kid = await child(owner)
    expect(await sharedLimitOf(h.deps, kid)).toEqual({ payerId: owner.id, memberIds: [owner.id, kid], people: 4 })
    await spend(kid, 2)
    expect(await total(owner.id)).toBeCloseTo(2, 6)
    expect(await sharedLimitOf(h.deps, kid, Date.now() + 91 * DAY)).toBeNull()
  })

  it('two members spending at the same moment: every amount is counted, and nobody starts another run', async () => {
    const owner = await family('both')
    const kid = await child(owner)
    const adult = await person('both2')
    await invite(owner, adult)
    await spend(adult.id, 2.9)
    await spend(owner.id, 1.5)
    await spend(kid, 1.3)
    // Everyone looks and everyone has room ($5.70 of $8.40), and 24 runs are written down at once.
    expect(await Promise.all([owner.id, kid].map(stopOf))).toEqual([null, null])
    await Promise.all(Array.from({ length: 24 }, (_, i) => spend(i % 2 ? owner.id : kid, 0.115)))
    expect(await total(owner.id)).toBeCloseTo(8.46, 6)
    expect(await Promise.all([owner.id, kid, adult.id].map(stopOf))).toEqual(Array(3).fill('household_month'))
  })

  it('the operator sees which households are at the limit, and deleting the payer takes their key off every row', async () => {
    const owner = await family('report')
    const adult = await person('member')
    await invite(owner, adult)
    const over = async () => (await h.deps.store.removalHealth(caps)).householdsOverCap ?? 0
    const before = await over()
    await spend(owner.id, 4.2)
    await spend(adult.id, 4.2)
    expect(await over()).toBe(before + 1)
    expect((await h.deps.store.sharedPayers()).find((p) => p.payerId === owner.id)).toEqual({ payerId: owner.id, people: 4, peopleBefore: null, beforeAt: null })
    expect(await h.deps.store.sharedTotals([owner.id, 'nobody'], 0)).toEqual([{ payerId: owner.id, usd: 8.4 }, { payerId: 'nobody', usd: 0 }])
    await h.deps.store.deleteProfile(owner.id, { login: true, kind: 'account', tombstoneDays: 1 })
    expect(await total(owner.id)).toBe(0)
    expect(await h.deps.db.$client`select count(*)::int as n from spend where user_id = ${adult.id} and payer_key is not null`).toEqual([{ n: 0 }])
    expect(await h.deps.store.spentSince(adult.id, 0)).toBeCloseTo(4.2, 6)
  })
})

describe.skipIf(!DATABASE_URL)('who has no shared limit', { timeout: 60_000 }, () => {
  it('a self-hosted install: one person, their own caps', async () => {
    const h = await setup('self')
    try {
      expect(await h.agentDeps.shared('local')).toBeNull()
      await h.deps.store.addSpend('local', { kind: 'form', model: 'vision', usd: 1 })
      expect(await h.deps.db.$client`select payer_key from spend`).toEqual([{ payer_key: null }])
    } finally {
      await h.close()
    }
  })

  it('in the beta, a household with seats for several shares it like a bought one', async () => {
    const h = await setup('dev', { env: { FAMILY_BETA: '1' } })
    try {
      const token = await h.signIn('beta@example.com')
      const id = (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id
      expect(await h.agentDeps.shared(id)).toBeNull() // no household yet
      await h.callAs(token, 'POST', '/api/household', { name: 'Home' })
      expect(await h.agentDeps.shared(id)).toEqual({ payerId: id, memberIds: [id], people: 10 })
    } finally {
      await h.close()
    }
  })
})
