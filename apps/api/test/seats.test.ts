// Seats over time: a plan covers its people plus one replacement in any 12 months, counted from a
// permanent record, not from who is in it today. Without that, one plan could serve any number of people in turn.
// Work is a letter, an opt-out or any model money spent (a scan); and however little was done, only so many people
// may be added in 30 days.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ATTESTATION_VERSION } from '@sepia/contracts'
import type { Household, Me } from '@sepia/contracts'
import { newRequest, transition } from '@sepia/core'
import { createFakeBrowser } from '@sepia/agent/testing'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const DAY = 86_400_000

/** These tests count on a plan for four people. */
const four = async (h: Harness, ownerId: string) => h.deps.store.setHouseholdPlan((await h.deps.store.membershipOf(ownerId))!.householdId, 'sepia', 4)

describe.skipIf(!DATABASE_URL)('seats', () => {
  let h: Harness
  let owner = ''
  let ownerId = ''
  let n = 0

  beforeAll(async () => {
    h = await setup('dev') // FAMILY_BETA is on in dev: a household has as many seats as a plan can have
    owner = await h.signIn('owner@example.com')
    h.setToken(null)
    ownerId = (await h.callAs<Me>(owner, 'GET', '/api/me')).json.user!.id
    expect((await h.callAs<Household>(owner, 'POST', '/api/household', { name: 'Home' })).json).toMatchObject({ seats: 10 })
    await four(h, ownerId)
  })
  afterAll(async () => {
    await h?.close()
  })

  const add = async (name: string) => {
    const res = await h.callAs<Household & { error?: string; message?: string }>(owner, 'POST', '/api/household/dependents', { legalName: name, relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })
    return { status: res.status, error: res.json?.error, id: res.status === 200 ? res.json.members.filter((m) => m.kind === 'dependent').at(-1)!.profileId : '' }
  }
  const remove = (id: string) => h.callAs(owner, 'DELETE', `/api/household/members/${id}`)
  /** The plan did work for this person: a letter went out in their name. */
  const letterSent = async (id: string) => h.deps.store.saveRequest(id, transition(newRequest(`req-${String(++n).padStart(8, '0')}`, 'acme', 'us-ca'), { type: 'sent', at: Date.now() }).request)
  const log = async () => (await h.deps.db.$client<{ n: number; open: number }[]>`select count(*)::int as n, count(*) filter (where ended_at is null)::int as open from seat_log`)[0]!

  it('fills the seats, and a seat nobody was served in can be given to someone else freely', async () => {
    const a = await add('Ann Child')
    const b = await add('Ben Child')
    const c = await add('Cat Child')
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200])
    expect((await add('Dan Child')).error).toBe('seats_full')
    expect(await log()).toEqual({ n: 4, open: 4 })
    // A mistake, undone before anything was sent or spent: it costs no replacement. The row stays, marked as no work.
    await remove(c.id)
    expect(await log()).toEqual({ n: 4, open: 3 })
    expect(await h.deps.db.$client`select worked from seat_log where ended_at is not null`).toEqual([{ worked: false }])
    expect((await add('Cay Child')).status).toBe(200)
  })

  it('one person whose letters went out may be replaced; a second replacement in the same year is refused', async () => {
    const members = (await h.callAs<Household>(owner, 'GET', '/api/household')).json.members.filter((m) => m.kind === 'dependent')
    const [a, b] = members
    await letterSent(a!.profileId)
    await letterSent(b!.profileId)
    await remove(a!.profileId)
    expect(await log()).toEqual({ n: 5, open: 3 }) // Ann's seat ended; the record keeps her
    const e = await add('Eve Child') // the one replacement
    expect(e.status).toBe(200)
    await letterSent(e.id)

    await remove(b!.profileId)
    const f = await add('Fay Child')
    expect(f).toMatchObject({ status: 409, error: 'seat_year_limit' })
    // Deleting the removed people's data for good does not free their place either.
    expect((await h.callAs(owner, 'DELETE', `/api/household/members/${a!.profileId}?purge=1`, { confirm: 'DELETE' })).status).toBe(200)
    expect((await add('Fay Child')).error).toBe('seat_year_limit')
    // The record names no one: only keyed hashes, none of them a profile id.
    const rows = await h.deps.db.$client<{ owner_key: string; person_key: string }[]>`select owner_key, person_key from seat_log`
    expect(rows.length).toBeGreaterThanOrEqual(5)
    expect(JSON.stringify(rows)).not.toMatch(/prf_|Child/)
    expect(rows.some((r) => r.owner_key === ownerId || r.person_key === ownerId)).toBe(false)
  })

  it('starting a new household does not reset the count', async () => {
    // A removed dependent's data is kept 30 days so they can be restored, and a household is not closed over it:
    // the owner deletes it for good first.
    const home = (await h.deps.store.membershipOf(ownerId))!.householdId
    for (const d of await h.deps.store.listDependents(home)) expect((await h.callAs(owner, 'DELETE', `/api/household/members/${d.profileId}?purge=1`, { confirm: 'DELETE' })).status).toBe(200)
    expect((await h.callAs(owner, 'POST', '/api/household/leave')).status).toBe(200)
    expect((await h.callAs<Household>(owner, 'POST', '/api/household', { name: 'New home' })).json).toMatchObject({ seats: 10 })
    await four(h, ownerId)
    // More than a month on, so only the year's count is in play (five people were added in the first month).
    await h.deps.db.$client`update seat_log set started_at = started_at - ${31 * DAY}`
    // Owner, Ann, Ben and Eve were served this year; Cay never was. One place is left, then the limit again.
    const g = await add('Gus Child')
    expect(g.status).toBe(200)
    await letterSent(g.id)
    expect((await add('Hal Child')).error).toBe('seat_year_limit')
  })

  it('a place opens a year after someone left', async () => {
    await h.deps.db.$client`update seat_log set ended_at = ${Date.now() - 366 * DAY} where ended_at is not null`
    expect((await add('Hal Child')).status).toBe(200)
  })

  it('an invited adult is counted when they accept', async () => {
    await h.deps.db.$client`update seat_log set ended_at = ${Date.now() - DAY} where ended_at is not null` // the year is full again
    await h.callAs(owner, 'POST', '/api/household/invites', { email: 'adult@example.com' })
    const link = [...h.mail.outbox].reverse().find((m) => m.to === 'adult@example.com' && /invite\?token=/.test(m.text))!.text.match(/https?:\/\/\S+invite\?token=\S+/)![0]
    const adult = await h.signIn('adult@example.com')
    h.setToken(null)
    const res = await h.callAs<{ error?: string }>(adult, 'POST', '/api/household/invites/accept', { token: decodeURIComponent(new URL(link).searchParams.get('token')!) })
    expect(res).toMatchObject({ status: 409, json: { error: 'seat_year_limit' } })
  })
})

describe.skipIf(!DATABASE_URL)('seats: what counts as work, and how many people a month', { timeout: 60_000 }, () => {
  let h: Harness
  let owner = ''
  const browser = createFakeBrowser(undefined, (req) => (req.useAi === false ? { outcome: 'none', model: '', steps: 0 } : { outcome: 'none', costUsd: 0.06, model: 'vision', steps: 9 }))

  beforeAll(async () => {
    // Every scan may use a model; the cap is low so each scan is a few paid searches and the rest wait.
    h = await setup('dev', { browser, env: { PEOPLE_SEARCH_AI: 'on', PEOPLE_SEARCH_RETRY_DELAY_MS: '0', SPEND_CAP_MONTH_USD: '0.2' } })
    owner = await h.signIn('payer@example.com')
    h.setToken(null)
    expect((await h.callAs<Household>(owner, 'POST', '/api/household', { name: 'Home' })).json).toMatchObject({ seats: 10 })
    await four(h, (await h.callAs<Me>(owner, 'GET', '/api/me')).json.user!.id)
  })
  afterAll(async () => {
    await h?.close()
  })

  const add = async (name: string) => {
    const res = await h.callAs<Household & { error?: string }>(owner, 'POST', '/api/household/dependents', { legalName: name, relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })
    return { status: res.status, error: res.json?.error, id: res.status === 200 ? res.json.members.filter((m) => m.kind === 'dependent').at(-1)!.profileId : '' }
  }
  const remove = (id: string) => h.callAs(owner, 'DELETE', `/api/household/members/${id}`)
  const scanFor = async (id: string) => {
    expect((await h.callAs(owner, 'POST', '/api/people-search/scan', undefined, { 'x-sepia-profile': id })).status).toBe(200)
    for (let i = 0; i < 200; i++) {
      await h.deps.jobs.drain('people-search-scan')
      const s = await h.deps.store.latestScan(id)
      if (s && s.status !== 'queued' && s.status !== 'running') return
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('scan did not finish')
  }

  it('adding people and removing them before any work is limited too: seats plus one in 30 days', async () => {
    for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) {
      const p = await add(`${name} Child`)
      expect(p.status).toBe(200)
      await remove(p.id)
    }
    expect(await add('Six Child')).toMatchObject({ status: 409, error: 'seat_month_limit' })
    // The record kept all five, none of them counted as served.
    expect(await h.deps.db.$client`select count(*)::int as n from seat_log where ended_at is not null and not worked`).toEqual([{ n: 5 }])
    // A month on, the household can add people again, and none of the five used up the year's replacement.
    await h.deps.db.$client`update seat_log set started_at = started_at - ${31 * DAY}`
    const six = await add('Six Child')
    expect(six.status).toBe(200)
    await remove(six.id)
    await h.deps.db.$client`update seat_log set started_at = started_at - ${31 * DAY}`
  })

  it('a scan that spent model money counts as work: add, scan, remove in turn reaches the limit for the year', async () => {
    const served: string[] = []
    for (const name of ['Ann', 'Ben', 'Cat', 'Dan']) {
      const p = await add(`${name} Testperson`)
      expect(p.status, name).toBe(200)
      await scanFor(p.id)
      expect(await h.deps.store.spentSince(p.id, 0), name).toBeGreaterThan(0)
      await remove(p.id)
      served.push(p.id)
    }
    // No letter and no opt-out was ever sent for any of them. The scans alone used the seats and the replacement.
    expect(await add('Eve Testperson')).toMatchObject({ status: 409, error: 'seat_year_limit' })
    expect(await h.deps.db.$client`select count(*)::int as n from seat_log where ended_at is not null and worked`).toEqual([{ n: 4 }])
    // Deleting one of them for good does not hand the place back: their spend rows were seen before they were moved.
    expect((await h.callAs(owner, 'DELETE', `/api/household/members/${served[0]}?purge=1`, { confirm: 'DELETE' })).status).toBe(200)
    expect((await add('Eve Testperson')).error).toBe('seat_year_limit')
  })

  it('a member deleted outright while still in the household counts by what was spent for them', async () => {
    await h.deps.db.$client`delete from seat_log where ended_at is not null` // a fresh year
    const p = await add('Fay Testperson')
    expect(p.status).toBe(200)
    await h.deps.store.addSpend(p.id, { kind: 'scan', model: 'vision', usd: 0.06 })
    expect((await h.callAs(owner, 'DELETE', `/api/household/members/${p.id}?purge=1`, { confirm: 'DELETE' })).status).toBe(200)
    expect(await h.deps.db.$client`select worked from seat_log where ended_at is not null`).toEqual([{ worked: true }])
  })
})
