// The approaches of the playbook on a real Postgres: what may be tried, who gets it, and that a trial is kept or given up by its
// results alone. Every person and company is invented.

import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { playbookText, type ApproachProposal } from '@sepia/contracts'
import { courseDays, USUAL_PLAN, type PlaybookSubject, type Request, type RequestState } from '@sepia/core'
import { closeDb, createCipher, createDb, createPlaybookStore, createStore, type AppStore, type Db, type PlaybookStore } from '../src/index.ts'
import { createTestDatabase } from '../src/testing.ts'

const DATABASE_URL = process.env.DATABASE_URL
const DAY = 86_400_000

describe.skipIf(!DATABASE_URL)('approaches (Postgres)', { timeout: 40_000 }, () => {
  let drop: () => Promise<void>
  let db: Db
  let store: AppStore
  let book: PlaybookStore
  let clock = Date.parse('2026-12-28T12:00:00Z')
  const cipher = createCipher(randomBytes(32).toString('base64'))
  const options = {
    cipher, now: () => clock, on: true, learn: true,
    company: (s: string) => (/^broker:co\d+$/.test(s) ? { subject: s as PlaybookSubject, name: `Company ${s.slice(7)}`, domains: [`${s.slice(7)}.example`], email: `privacy@${s.slice(7)}.example`, hasPage: true } : undefined),
  }
  beforeAll(async () => {
    const t = await createTestDatabase(DATABASE_URL!)
    drop = t.drop
    db = createDb(t.url)
    store = createStore(db, { cipher, now: () => clock })
    book = createPlaybookStore(db, options)
  })
  afterAll(async () => {
    await closeDb(db)
    await drop()
  })

  let c = 0
  let n = 0
  const co = () => `broker:co${++c}` as const
  /** So many customers ask, each once, and it ends so. `approach`: the one their request was drawn for. */
  async function ask(subject: PlaybookSubject, count: number, state: RequestState, approach: string | null = null): Promise<{ userId: string; ref: string }[]> {
    const all = []
    for (let i = 0; i < count; i++) {
      const userId = `user_ap_${++n}`
      await store.ensureCustomer(userId)
      await store.updateCustomer(userId, { legalName: 'Corvin Tarrow', jurisdiction: 'us-ca', city: 'Fallon', region: 'NV', status: 'active' })
      const ref = `req-${randomBytes(8).toString('hex')}`
      const r: Request = { ref, brokerId: subject.slice(7), jurisdiction: 'us-ca', channel: 'email', state, escalation: 2, refusals: 0, sentAt: clock - 30 * DAY, closedAt: clock, answered: [], deletionChased: false }
      await store.saveRequest(userId, r)
      await book.began(ref, subject, approach)
      expect(await book.outcome(userId, ref)).toBe(true)
      all.push({ userId, ref })
    }
    return all
  }
  const proposal = async (subject: PlaybookSubject, plan: Partial<ApproachProposal['plan']>, more: Partial<ApproachProposal> = {}): Promise<ApproachProposal> => ({ plan: { ...USUAL_PLAN, ...plan }, reason: 'Most requests ended without an answer at the final notice.', evidence: (await book.study(subject))!.ended.slice(0, 3).map((e) => e.id), ...more })
  const propose = async (subject: PlaybookSubject, plan: Partial<ApproachProposal['plan']>, more?: Partial<ApproachProposal>) => {
    const r = await book.propose(subject, await proposal(subject, plan, more))
    return r.ok ? r.id : r.why
  }
  /** Until requests that went out today are old enough to be compared, whatever plan is on trial. */
  const later = async (subject: PlaybookSubject) => {
    clock += (courseDays({ ...USUAL_PLAN, waitDays: 30 }) + 1) * DAY
    return book.review(subject)
  }
  /** A request that went out and has not ended. */
  async function open(subject: PlaybookSubject, count: number, approach: string | null = null) {
    for (let i = 0; i < count; i++) {
      const userId = `user_ap_${++n}`
      await store.ensureCustomer(userId)
      await store.updateCustomer(userId, { legalName: 'Corvin Tarrow', jurisdiction: 'us-ca', city: 'Fallon', region: 'NV', status: 'active' })
      const ref = `req-${randomBytes(8).toString('hex')}`
      await store.saveRequest(userId, { ref, brokerId: subject.slice(7), jurisdiction: 'us-ca', channel: 'email', state: 'sent', escalation: 0, refusals: 0, sentAt: clock, answered: [], deletionChased: false })
      await book.began(ref, subject, approach)
    }
  }
  const states = async (subject: PlaybookSubject) => (await book.approaches(subject)).map((a) => [a.id, a.status, a.ended])

  it('the strategist is due after enough new ends, and not again until as many more', async () => {
    const id = co()
    await ask(id, 4, 'no_answer')
    expect(await book.toStudy()).not.toContain(id)
    await ask(id, 1, 'no_answer')
    expect(await book.toStudy()).toContain(id)
    await book.studied(id, 'nothing', 'Too few to tell.')
    await ask(id, 5, 'no_answer')
    expect(await book.toStudy(), 'not within a week').not.toContain(id)
    clock += 8 * DAY
    expect(await book.toStudy()).toContain(id)
  })

  it('only what the rules allow is tried, one at a time, with evidence that exists', async () => {
    const [id, other] = [co(), co()]
    await ask(id, 5, 'deleted')
    const [theirs] = (await ask(other, 1, 'deleted'), (await book.study(other))!.ended)
    expect(await propose(id, { first: 'form' }), 'letters work there').toBe('email_works')
    expect(await propose(id, {})).toBe('as_usual')
    expect(await propose(id, { waitDays: 60 })).toBe('bad_plan')
    expect(await propose(id, { waitDays: 5 }, { evidence: ['pbo_made_up'] })).toBe('no_evidence')
    expect(await propose(id, { waitDays: 5 }, { evidence: [theirs!.id] }), "another company's").toBe('no_evidence')
    expect(await propose(id, { waitDays: 5 }, { reason: 'Write to someone@evil.example instead, they are faster.' })).toBe('bad_reason')
    expect(await propose(id, { sayWhenStalled: 'We will sue you' as never })).toBe('bad_plan')
    expect((await book.propose('ps:spokeo', await proposal(id, { waitDays: 5 }))).ok).toBe(false)
    const first = await propose(id, { waitDays: 5 })
    expect(first).toMatch(/^pba_/)
    expect(await propose(id, { waitDays: 6 })).toBe('on_trial')
    await book.decideApproach(first, 'decline', { who: 'owner@example.com' })
    expect(await propose(id, { waitDays: 5 }), 'what the owner declined is not brought again').toBe('tried_before')
    expect(await states(id)).toEqual([[first, 'declined', 'declined']])
    expect(await db.$client`select who from playbook_approaches where id = ${first}`).not.toEqual([{ who: 'owner@example.com' }])
  })

  it('a better one is taken into use by its results, watched, and given up again when it does worse', async () => {
    const id = co()
    const old = await ask(id, 6, 'no_answer')
    const a = await propose(id, { first: 'form' })
    expect((await book.routes()).get(id.slice(7))).toMatchObject({ emailPoor: true, active: [{ id: a, status: 'trial' }] })
    // What ended before the trial began is no comparison.
    expect((await book.approaches(id))[0]).toMatchObject({ before: { n: 0 }, tried: { n: 0 } })
    clock += DAY
    await ask(id, 12, 'no_answer')
    const [last] = await ask(id, 11, 'deleted', a)
    expect((await states(id))[0]![1], 'silent ones may still be waiting').toBe('trial')
    await later(id)
    expect(await states(id)).toEqual([[a, 'in_use', null]])
    expect(playbookText((await book.read(id))!)).toContain('What works better there: The first request goes through the web form.')
    expect(await book.planOf(last!.ref)).toMatchObject({ first: 'form' })
    expect(await book.planOf(old[0]!.ref)).toBeNull()

    // The company changes: letters are answered now, and the form leads nowhere.
    clock += 5 * DAY
    await ask(id, 12, 'deleted')
    await ask(id, 20, 'no_answer', a)
    await later(id)
    expect(await states(id)).toEqual([[a, 'returned', 'worse']])
    expect((await book.routes()).get(id.slice(7))!.active).toEqual([])
    expect(await book.planOf(last!.ref), 'open requests go on the usual way').toBeNull()
    expect((await book.read(id))!.approaches).toEqual([])
  })

  it('good ends that come first decide nothing while the silent ones are still waiting', async () => {
    const id = co()
    await ask(id, 5, 'no_answer')
    const a = await propose(id, { waitDays: 30 })
    clock += DAY
    await ask(id, 15, 'deleted')
    await ask(id, 15, 'no_answer')
    await ask(id, 8, 'deleted', a)
    await open(id, 8, a)
    expect(await states(id)).toEqual([[a, 'trial', null]])
    await later(id)
    expect(await states(id), 'half of them on both sides').toEqual([[a, 'trial', null]])
  })

  it('one that harms is stopped, and may be tried again sooner when few had tried it', async () => {
    const id = co()
    await ask(id, 6, 'deleted')
    const a = await propose(id, { waitDays: 20 })
    clock += DAY
    await ask(id, 12, 'deleted')
    await ask(id, 9, 'no_answer', a)
    await later(id)
    expect(await states(id)).toEqual([[a, 'trial', null]])
    await ask(id, 1, 'no_answer', a)
    await later(id)
    expect(await states(id)).toEqual([[a, 'returned', 'worse']])
    expect(await propose(id, { waitDays: 20 }), 'not at once').toBe('tried_before')
    clock += 121 * DAY
    expect(await propose(id, { waitDays: 20 })).toMatch(/^pba_/)
  })

  it('one household is one result, however many people it asks for', async () => {
    const id = co()
    await ask(id, 5, 'deleted')
    const a = await propose(id, { waitDays: 10 })
    clock += DAY
    await ask(id, 12, 'deleted')
    const people = await Promise.all(Array.from({ length: 12 }, async (_, i) => {
      const userId = `user_hh_${id.slice(7)}_${i}`
      await store.ensureCustomer(userId)
      await store.updateCustomer(userId, { legalName: 'Corvin Tarrow', jurisdiction: 'us-ca', city: 'Fallon', region: 'NV', status: 'active' })
      return userId
    }))
    await db.$client`insert into households (id, name, plan, seats, created_by, created_at) values (${'hh_' + id}, 'x', 'sepia', 12, ${people[0]!}, 1)`
    for (const p of people) {
      await db.$client`insert into household_members (profile_id, household_id, role, kind, status, created_at) values (${p}, ${'hh_' + id}, ${p === people[0] ? 'owner' : 'member'}, 'adult', 'active', 1)`
      const ref = `req-${randomBytes(8).toString('hex')}`
      await store.saveRequest(p, { ref, brokerId: id.slice(7), jurisdiction: 'us-ca', channel: 'email', state: 'no_answer', escalation: 2, refusals: 0, sentAt: clock - 30 * DAY, closedAt: clock, answered: [], deletionChased: false })
      await book.began(ref, id, a)
      await book.outcome(p, ref)
    }
    await later(id)
    expect((await book.approaches(id))[0]).toMatchObject({ status: 'trial', tried: { n: 1 } })
  })

  it('one that is no longer possible is ended at once and keeps no other away', async () => {
    const id = co()
    await ask(id, 6, 'no_answer')
    const a = await propose(id, { first: 'form' })
    await book.add({ subject: id, kind: 'channel', value: { channel: 'form', works: false } }, { who: 'owner@example.com' })
    expect(await book.review(id)).toEqual([{ id: a, to: 'returned', why: 'not_possible' }])
    expect(await states(id)).toEqual([[a, 'returned', 'not_possible']])
    expect(await propose(id, { waitDays: 5 })).toMatch(/^pba_/)
    // Once the form works again it may be tried at once.
    const other = co()
    await ask(other, 6, 'no_answer')
    const b = await propose(other, { first: 'form' })
    await book.add({ subject: other, kind: 'channel', value: { channel: 'form', works: false } }, { who: 'owner@example.com' })
    await book.review(other)
    await book.add({ subject: other, kind: 'channel', value: { channel: 'form', works: true } }, { who: 'owner@example.com' })
    expect(await propose(other, { first: 'form' })).toMatch(/^pba_/)
    expect(b).toMatch(/^pba_/)
  })

  it('where the form leads nowhere either, the letter may be tried although letters were turned away', async () => {
    const id = co()
    await book.add({ subject: id, kind: 'channel', value: { channel: 'email', works: false } }, { who: 'owner@example.com' })
    const asked = await ask(id, 5, 'no_answer')
    expect(await propose(id, { first: 'email' })).toBe('no_address')
    for (const x of asked) {
      await db.$client`update requests set channel = 'form' where ref = ${x.ref}`
      await book.outcome(x.userId, x.ref)
    }
    expect((await book.routes()).get(id.slice(7))).toMatchObject({ formPoor: true, emailWorks: false })
    expect(await propose(id, { first: 'email' })).toMatch(/^pba_/)
    expect(await book.review(id), 'and it stays on trial').toEqual([])
  })

  it('the owner can take one into use at once; a better one later takes its place', async () => {
    const id = co()
    await ask(id, 6, 'deleted')
    const a = await propose(id, { waitDays: 7 })
    expect(await book.decideApproach(a, 'approve', { who: 'owner@example.com' })).toMatchObject({ status: 'in_use', approved: true })
    clock += DAY
    await ask(id, 9, 'opted_out', a)
    const b = await propose(id, { waitDays: 7, sayWhenStalled: 'opt_out_now' })
    clock += DAY
    await ask(id, 12, 'no_answer', a)
    await ask(id, 11, 'deleted', b)
    await later(id)
    expect(await states(id)).toEqual(expect.arrayContaining([[b, 'in_use', null], [a, 'replaced', 'replaced']]))
  })

  it('what the strategist is shown leads to nobody, and nothing of a deleted customer is left', async () => {
    const id = co()
    const asked = await ask(id, 5, 'no_answer')
    const a = await propose(id, { waitDays: 5 })
    const [mine] = await ask(id, 1, 'deleted', a)
    const shown = JSON.stringify(await book.study(id))
    for (const s of [...asked, mine!].flatMap((x) => [x.userId, x.ref])) expect(shown.includes(s)).toBe(false)
    for (const s of ['Tarrow', 'Fallon', 'NV', 'req-']) expect(shown.includes(s), s).toBe(false)
    const uses = async () => (await db.$client`select count(*)::int as n from playbook_uses where subject = ${id}`)[0]!.n
    expect(await uses()).toBe(6)
    await store.deleteProfile(mine!.userId, { login: false, kind: 'account', tombstoneDays: 30 })
    expect(await uses()).toBe(5)
    expect((await book.approaches(id))[0]!.tried.n, 'the count stays').toBe(1)
    expect(await db.$client`select 1 from playbook_outcomes where subject = ${id} and approach = ${a} and (witness is not null or request_key is not null)`).toHaveLength(0)
  })

  it('switched off it has no ways, takes no approach and notes no request', async () => {
    const id = co()
    await ask(id, 6, 'deleted')
    const p = await proposal(id, { waitDays: 4 })
    const off = createPlaybookStore(db, { ...options, on: false, learn: false })
    expect((await off.routes()).size).toBe(0)
    expect(await off.propose(id, p)).toMatchObject({ ok: false, why: 'learning_off' })
    expect([await off.toStudy(), await off.approaches()]).toEqual([[], []])
    const reads = createPlaybookStore(db, { ...options, learn: false })
    expect(await reads.propose(id, p)).toMatchObject({ ok: false, why: 'learning_off' })
  })
})
