// Family seats over time: a household covers its seats plus one replacement in any 12 months, counted from a
// permanent record, not from who is in it today. Without that, one plan could serve any number of people in turn.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Household, Me } from '@sepia/contracts'
import { newRequest, transition } from '@sepia/core'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const DAY = 86_400_000

describe.skipIf(!DATABASE_URL)('family seats', () => {
  let h: Harness
  let owner = ''
  let ownerId = ''
  let n = 0

  beforeAll(async () => {
    h = await setup('dev') // FAMILY_BETA is on in dev: a household has 4 seats
    owner = await h.signIn('owner@example.com')
    h.setToken(null)
    ownerId = (await h.callAs<Me>(owner, 'GET', '/api/me')).json.user!.id
    expect((await h.callAs<Household>(owner, 'POST', '/api/household', { name: 'Home' })).json).toMatchObject({ seats: 4 })
  })
  afterAll(async () => {
    await h?.close()
  })

  const add = async (name: string) => {
    const res = await h.callAs<Household & { error?: string; message?: string }>(owner, 'POST', '/api/household/dependents', { legalName: name, relationship: 'child', attest: true })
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
    // A mistake, undone before anything was sent: forgotten, costs no replacement.
    await remove(c.id)
    expect(await log()).toEqual({ n: 3, open: 3 })
    expect((await add('Cay Child')).status).toBe(200)
  })

  it('one person whose letters went out may be replaced; a second replacement in the same year is refused', async () => {
    const members = (await h.callAs<Household>(owner, 'GET', '/api/household')).json.members.filter((m) => m.kind === 'dependent')
    const [a, b] = members
    await letterSent(a!.profileId)
    await letterSent(b!.profileId)
    await remove(a!.profileId)
    expect(await log()).toEqual({ n: 4, open: 3 }) // Ann's seat ended; the record keeps her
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
    for (const m of (await h.callAs<Household>(owner, 'GET', '/api/household')).json.members.filter((x) => x.kind === 'dependent')) await remove(m.profileId)
    expect((await h.callAs(owner, 'POST', '/api/household/leave')).status).toBe(200)
    expect((await h.callAs<Household>(owner, 'POST', '/api/household', { name: 'New home' })).json).toMatchObject({ seats: 4 })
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
