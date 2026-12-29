// The two graphs of a case and the queue its jobs are claimed from, on a real Postgres. Every person here is invented.

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FillProof } from '@sepia/contracts'
import { directionKey, type Direction, type DirectionKind } from '@sepia/core'
import { closeDb, createCipher, createDb, createStore, isEncrypted, normalizeFact, ProfileGoneError, SUBMIT_GAP_MS, type AppStore, type CaseHealth, type Db, type NewIntent } from '../src/index.ts'
import { createTestDatabase } from '../src/testing.ts'

const DATABASE_URL = process.env.DATABASE_URL
const KEY = randomBytes(32).toString('base64')
const DAY = 86_400_000
const LEASE = 60_000

describe('normalizeFact', () => {
  it('one fact written in two ways is one fact', () => {
    expect(normalizeFact({ kind: 'city', text: 'Reno', region: 'NV' })).toBe(normalizeFact({ kind: 'city', text: 'reno, Nevada' }))
    expect(normalizeFact({ kind: 'phone', text: '+1 (555) 010-0199' })).toBe(normalizeFact({ kind: 'phone', text: '555-010-0199' }))
    expect(normalizeFact({ kind: 'relative', text: 'Edda M Tarrow' })).toBe(normalizeFact({ kind: 'relative', text: 'edda tarrow' }))
    expect(normalizeFact({ kind: 'city', text: 'Reno', region: 'NV' })).not.toBe(normalizeFact({ kind: 'city', text: 'Reno', region: 'TX' }))
    expect(normalizeFact({ kind: 'phone', text: '12' })).toBeNull()
  })
})

describe.skipIf(!DATABASE_URL)('cases (Postgres)', () => {
  let url: string
  let drop: () => Promise<void>
  let db: Db
  let store: AppStore
  /** A second worker, with connections of its own. */
  let db2: Db
  let store2: AppStore
  let clock = Date.now()
  const files = new Map<string, Buffer>()
  const memFiles = {
    put: async (k: string, d: Uint8Array) => void files.set(k, Buffer.from(d)),
    get: async (k: string) => files.get(k) ?? null,
    delete: async (k: string) => void files.delete(k),
    deletePrefix: async (p: string) => [...files.keys()].filter((k) => k.startsWith(p)).reduce((n, k) => (files.delete(k), n + 1), 0),
  }

  beforeAll(async () => {
    const t = await createTestDatabase(DATABASE_URL!)
    ;({ url, drop } = t)
    db = createDb(t.url)
    db2 = createDb(t.url)
    const options = { cipher: createCipher(KEY), files: memFiles, now: () => clock }
    store = createStore(db, options)
    store2 = createStore(db2, options)
  })
  afterAll(async () => {
    await closeDb(db)
    await closeDb(db2)
    await drop()
  })
  beforeEach(async () => {
    clock = Date.now()
    await db.$client`truncate customers, case_submissions, case_intents, case_fact_links, case_facts, people_search_listings, people_search_sightings, people_search_attempts, people_search_opt_outs, tasks, messages, form_runs restart identity`
  })

  let n = 0
  const signature = { signedName: 'Corvin Tarrow', signedAt: 1, ip: null, userAgent: null, version: 'v1' }
  async function person(o: { signed?: boolean } = {}) {
    const id = `user_case_${++n}`
    await store.ensureCustomer(id)
    await store.updateCustomer(id, { legalName: 'Corvin Tarrow', jurisdiction: 'us-ca', city: 'Reno', region: 'NV', status: 'active', ...(o.signed === false ? {} : { authorization: signature }) })
    return id
  }
  const listing = async (userId: string, siteId: string, slug = 'corvin-tarrow') =>
    (await store.upsertListing(userId, { siteId, listingUrl: `https://${siteId}.example/p/${slug}`, verdict: 'possible', details: { name: 'Corvin Tarrow', age: 46, locations: ['Reno, NV'], relatives: ['Edda Tarrow'], phones: [], reasons: ['Same name'] }, screenshot: null, scanId: 'scan_1', now: clock })).listing.id
  const given = async (userId: string) => {
    const { facts } = await store.syncGivenFacts(userId, [{ kind: 'name', role: 'legal', text: 'Corvin Tarrow' }, { kind: 'city', role: 'current', text: 'Reno', region: 'NV' }])
    return { name: facts.find((f) => f.kind === 'name')!.id, city: facts.find((f) => f.kind === 'city')!.id }
  }
  const job = (d: Partial<Direction> & Pick<Direction, 'key' | 'kind' | 'siteId'>, more: Partial<NewIntent> = {}): NewIntent => ({
    direction: { reason: 'never_searched', nameId: null, cityId: null, listingId: null, needsModel: false, rank: 1, ...d },
    chosenBy: 'lead',
    ...more,
  })
  const search = (siteId: string, nameId: string, cityId: string | null, more: Partial<NewIntent> = {}) => job({ key: directionKey.search(siteId, nameId, cityId), kind: 'search_site', siteId, nameId, cityId, rank: 4500 }, more)
  const about = (kind: Exclude<DirectionKind, 'search_site' | 'web_search' | 'hand_over_search'>, siteId: string, listingId: string, round: string | number = 0, more: Partial<NewIntent> = {}) =>
    job({ key: directionKey.listing(kind, listingId, round), kind, siteId, listingId, reason: 'person_confirmed', rank: 8000 }, more)
  const claim = (o: Partial<Parameters<AppStore['claimIntent']>[0]> = {}, s = store) => s.claimIntent({ worker: 'w1', leaseMs: LEASE, ...o })
  const look = (userId: string, siteId: string, listingId: string, outcome = 'read') =>
    store.addSearchAttempt(userId, { scanId: 'scan_1', siteId, listingId, label: 'Corvin Tarrow', outcome, notes: '', screenshot: null, page: { lines: [{ text: 'Corvin Tarrow, 46, Sparks NV', kind: 'main' }], textHash: 'hash1' }, proof: { startUrl: 'https://a.example', finalUrl: null, pageTitle: null, searchedName: 'Corvin Tarrow', searchedPlace: null, startedAt: clock, finishedAt: clock, answer: null, browser: 'local' } })
  const statusOf = async (id: string) => (await db.$client`select status, outcome from case_intents where id = ${id}`)[0] as { status: string; outcome: string | null }
  const dump = async (table: string) => JSON.stringify(await db.$client.unsafe(`select * from ${table}`))

  /** An opt-out that is claimed and may send. */
  async function claimedOptOut(userId: string, siteId = 'alpha') {
    const l = await listing(userId, siteId)
    await store.approveListing(userId, l, true)
    await store.addIntents(userId, [about('opt_out', siteId, l)])
    const c = (await claim({ userId }))!
    return { listingId: l, c }
  }

  // ───────────── facts ─────────────

  describe('facts', () => {
    it('are encrypted, and equal values of two people have different keys', async () => {
      const [a, b] = [await person(), await person()]
      await given(a)
      await given(b)
      const l = await listing(a, 'alpha')
      await store.addListingFacts(a, l, [{ kind: 'relative', text: 'Edda Tarrow', quote: 'Related to Edda Tarrow' }])
      await store.addIntents(a, [search('alpha', (await given(a)).name, null, { why: 'Corvin may be listed under Sparks' })])
      for (const table of ['case_facts', 'case_fact_links', 'case_intents']) {
        const raw = await dump(table)
        for (const secret of ['Corvin', 'Tarrow', 'Edda', 'Reno', 'Sparks', 'corvin']) expect(raw, table).not.toContain(secret)
      }
      const keys = await db.$client`select value_key from case_facts where kind = 'name'`
      expect(new Set(keys.map((r) => r.value_key)).size).toBe(2)
      expect(isEncrypted((await db.$client`select value from case_facts limit 1`)[0]!.value)).toBe(true)
      expect((await store.listFacts(a)).find((f) => f.kind === 'relative')).toMatchObject({ text: 'Edda Tarrow', standing: 'lead', sources: [{ listingId: l, siteId: 'alpha', approved: false, quote: 'Related to Edda Tarrow' }] })
    })

    it('one a listing shows is a lead; the person giving it makes it theirs, and taking it back leaves the lead', async () => {
      const u = await person()
      await given(u)
      const l = await listing(u, 'alpha')
      const [sparks] = await store.addListingFacts(u, l, [{ kind: 'city', text: 'Sparks', region: 'NV', quote: 'Sparks NV' }])
      expect(sparks).toMatchObject({ standing: 'lead', created: true })
      const base = [{ kind: 'name', role: 'legal', text: 'Corvin Tarrow' }, { kind: 'city', role: 'current', text: 'Reno', region: 'NV' }] as const
      const r = await store.syncGivenFacts(u, [...base, { kind: 'city', role: 'past', text: 'sparks, Nevada' }])
      expect(r.facts.filter((f) => f.id === sparks!.id)).toMatchObject([{ standing: 'given' }])
      expect(r.judgeAgain).toEqual([l])
      await store.saveVerdict(u, l, { verdict: 'match', score: 9, reasons: ['ok'], facts: [], missing: [], uses: [{ factId: sparks!.id, effect: 'agrees' }], readAt: clock + 1 })
      expect(await store.listingsToJudge(u)).toEqual([])
      clock += 1000
      const back = await store.syncGivenFacts(u, base)
      expect(back.facts.find((f) => f.id === sparks!.id)).toMatchObject({ standing: 'lead' })
      expect(back.judgeAgain).toEqual([l])
      expect(await store.listingsToJudge(u)).toEqual([l])
    })

    it('come back in the order they were given', async () => {
      const u = await person()
      const cities = ['Reno', 'Elko', 'Ely', 'Fallon', 'Sparks', 'Winnemucca', 'Tonopah', 'Yerington']
      await store.syncGivenFacts(u, cities.map((text, i) => ({ kind: 'city', role: i ? 'past' : 'current', text, region: 'NV' })))
      expect((await store.listFacts(u)).map((f) => f.text)).toEqual(cities)
      expect((await store.factOutlines(u))[0]).toEqual({ id: expect.any(String), kind: 'city', role: 'current', standing: 'given', siteIds: [] })
    })

    it('one that is withdrawn takes its waiting searches along', async () => {
      const u = await person()
      const { name, city } = await given(u)
      const { facts } = await store.syncGivenFacts(u, [{ kind: 'name', role: 'legal', text: 'Corvin Tarrow' }, { kind: 'name', role: 'other', text: 'Corvin Ashby' }, { kind: 'city', role: 'current', text: 'Reno', region: 'NV' }])
      const other = facts.find((f) => f.role === 'other')!.id
      const [mine, theirs] = await store.addIntents(u, [search('alpha', name, city), search('beta', other, city)])
      await given(u)
      expect(await statusOf(theirs!.id!)).toEqual({ status: 'stopped', outcome: 'fact_withdrawn' })
      expect((await statusOf(mine!.id!)).status).toBe('queued')
    })

    it('a rejected fact is forgotten, stays rejected and judges its listings again', async () => {
      const u = await person()
      const l = await listing(u, 'alpha')
      const [f] = await store.addListingFacts(u, l, [{ kind: 'relative', text: 'Odo Brant', quote: 'Odo Brant' }])
      await store.saveVerdict(u, l, { verdict: 'match', score: 9, reasons: [], facts: [], missing: [], uses: [{ factId: f!.id, effect: 'agrees' }], readAt: clock })
      expect(await store.setFactStanding(u, f!.id, 'proven')).toBe(true)
      expect(await store.setFactStanding(u, f!.id, 'rejected')).toBe(true)
      expect(await store.listingsToJudge(u)).toEqual([l])
      expect((await store.addListingFacts(u, l, [{ kind: 'relative', text: 'Odo Brant', quote: 'Odo Brant' }]))[0]).toMatchObject({ id: f!.id, standing: 'rejected', created: false })
      expect(await store.listFacts(u)).toMatchObject([{ standing: 'rejected', text: null, sources: [] }])
      expect(await store.setFactStanding(u, f!.id, 'proven')).toBe(false)
    })

    it('a fact that changes while a listing is judged leaves it to be judged once more', async () => {
      const u = await person()
      const l = await listing(u, 'alpha')
      const [f] = await store.addListingFacts(u, l, [{ kind: 'phone', text: '555-010-0199' }])
      const readAt = clock
      clock += 5
      await store.setFactStanding(u, f!.id, 'proven')
      await store.saveVerdict(u, l, { verdict: 'match', score: 9, reasons: [], facts: [], missing: [], uses: [{ factId: f!.id, effect: 'agrees' }], readAt })
      expect(await store.listingsToJudge(u)).toEqual([l])
    })

    it('a verdict keeps what it rests on, and leaves an answered listing alone', async () => {
      const u = await person()
      const l = await listing(u, 'alpha')
      const facts = [{ kind: 'age' as const, effect: 'agrees' as const, telling: 0, ours: '1980', shown: '46' }]
      await store.saveVerdict(u, l, { verdict: 'match', score: 9, reasons: ['Same age'], facts, missing: [], uses: [], readAt: clock })
      expect(await store.getListing(u, l)).toMatchObject({ verdict: 'match', facts, missing: [], reasons: ['Same age'] })
      expect(await dump('people_search_listings')).not.toContain('Same age')
      await store.approveListing(u, l, true)
      await store.saveVerdict(u, l, { verdict: 'possible', score: 1, reasons: ['Unsure'], facts: [], missing: [], uses: [], readAt: clock })
      expect(await store.getListing(u, l)).toMatchObject({ verdict: 'match', reasons: ['Same age'] })
    })

    it('"Not me" forgets what that listing showed, unless another one shows it too', async () => {
      const u = await person()
      const [a, b] = [await listing(u, 'alpha'), await listing(u, 'beta')]
      await store.addListingFacts(u, a, [{ kind: 'relative', text: 'Odo Brant', quote: 'q' }, { kind: 'relative', text: 'Edda Tarrow', quote: 'q' }])
      await store.addListingFacts(u, b, [{ kind: 'relative', text: 'Edda Tarrow', quote: 'q' }])
      const edda = (await store.listFacts(u)).find((f) => f.text === 'Edda Tarrow')!.id
      await store.setFactStanding(u, edda, 'proven')
      const [open] = await store.addIntents(u, [about('open_listing', 'alpha', a)])
      await store.setListingStatus(u, a, 'rejected')
      await store.forgetListing(u, a)
      expect(await store.listFacts(u)).toMatchObject([{ id: edda, standing: 'lead', sources: [{ listingId: b }] }])
      expect(await statusOf(open!.id!)).toEqual({ status: 'stopped', outcome: 'not_theirs' })
      expect(await store.addListingFacts(u, a, [{ kind: 'relative', text: 'Odo Brant' }])).toEqual([])
      expect((await store.addIntents(u, [about('open_listing', 'alpha', a)]))[0]!.result).toBe('unknown')
    })
  })

  // ───────────── jobs ─────────────

  describe('jobs', () => {
    it('the same work is there once, also under new ids, and a dropped one is not offered again', async () => {
      const u = await person()
      const { name, city } = await given(u)
      const [first] = await store.addIntents(u, [search('alpha', name, city)])
      expect(first!.result).toBe('added')
      expect((await store.addIntents(u, [search('alpha', name, city)]))[0]).toMatchObject({ result: 'repeat', id: first!.id })
      expect((await store.intentOutlines(u))[0]).toMatchObject({ repeats: 1, key: directionKey.search('alpha', name, city) })

      const l = await listing(u, 'beta')
      const drop = await store.dropDirection(u, about('open_listing', 'beta', l))
      expect(drop.result).toBe('added')
      // The listing is deleted and found again: another id, the same page.
      await store.dropUnanswered(u, [l])
      await db.$client`update case_intents set status = 'dropped' where id = ${drop.id}`
      const again = await listing(u, 'beta')
      expect(again).not.toBe(l)
      expect((await store.addIntents(u, [about('open_listing', 'beta', again)]))[0]).toMatchObject({ result: 'repeat', id: drop.id })
      expect(await store.reviveDirection(u, drop.id!)).toBe(true)
      expect((await store.addIntents(u, [about('open_listing', 'beta', again)]))[0]!.result).toBe('added')
      // A later round is other work.
      expect((await store.addIntents(u, [about('recheck', 'beta', again, '1.0'), about('recheck', 'beta', again, '1.1')])).map((r) => r.result)).toEqual(['added', 'added'])
    })

    it('the same job added by two at once is one job', async () => {
      const u = await person()
      const { name, city } = await given(u)
      const out = (await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? store : store2).addIntents(u, [search('alpha', name, city)])))).flat()
      expect(out.filter((r) => r.result === 'added')).toHaveLength(1)
      expect(new Set(out.map((r) => r.id)).size).toBe(1)
    })

    it('takes only ids of this case, and only as many jobs as allowed', async () => {
      const [u, stranger] = [await person(), await person()]
      const { name, city } = await given(u)
      const theirs = await given(stranger)
      const theirListing = await listing(stranger, 'alpha')
      const goalOfOther = await store.openGoal(stranger, { kind: 'find_listings' })
      const out = await store.addIntents(u, [search('alpha', theirs.name, city), about('open_listing', 'alpha', theirListing), search('alpha', name, city, { parentId: goalOfOther }), search('alpha', city, null), about('open_listing', 'beta', 'nope')])
      expect(out.map((r) => r.result)).toEqual(['unknown', 'unknown', 'unknown', 'unknown', 'unknown'])
      const full = await store.addIntents(u, [search('a1', name, city), search('a2', name, city), search('a3', name, city)], { maxLive: 2 })
      expect(full.map((r) => r.result)).toEqual(['added', 'added', 'full'])
    })

    it('a refusal is kept with why; asked again, it is counted and not repeated', async () => {
      const u = await person()
      const ask = { key: 'search_site|made-up|Corvin Tarrow', why: 'maybe there', chosenBy: 'lead' as const, outcome: 'site_not_allowed' }
      const first = await store.refuseIntent(u, ask)
      expect(await store.refuseIntent(u, ask)).toEqual({ id: first.id, repeats: 1 })
      expect(await dump('case_intents')).not.toContain('Corvin')
      expect(await store.listIntents(u)).toMatchObject([{ status: 'refused', outcome: 'site_not_allowed', why: 'maybe there', detail: { asked: ask.key } }])
      await expect(store.refuseIntent(u, { ...ask, outcome: 'Corvin Tarrow' })).rejects.toThrow(/fixed word/)
    })

    it('goals: one per kind, done only with evidence, and closing one calls off its jobs', async () => {
      const u = await person()
      const { name, city } = await given(u)
      const goal = await store.openGoal(u, { kind: 'find_listings' })
      expect(await store.openGoal(u, { kind: 'find_listings' })).toBe(goal)
      const [child] = await store.addIntents(u, [search('alpha', name, city, { parentId: goal })])
      const [grandchild] = await store.addIntents(u, [search('beta', name, city, { parentId: child!.id })])
      await expect(store.closeGoal(u, goal, { status: 'done', outcome: 'found', evidence: { kind: 'attempt', id: 'psa_nothing' } })).rejects.toThrow(/evidence/)
      expect((await statusOf(goal)).status).toBe('open')
      const l = await listing(u, 'alpha')
      expect(await store.closeGoal(u, goal, { status: 'done', outcome: 'found', evidence: { kind: 'attempt', id: await look(u, 'alpha', l) } })).toBe(true)
      for (const id of [child!.id!, grandchild!.id!]) expect(await statusOf(id)).toEqual({ status: 'stopped', outcome: 'goal_closed' })
    })

    it('the plan of a goal is unreadable at rest, nobody else can write it, and it goes when the goal closes', async () => {
      const [u, stranger] = [await person(), await person()]
      const goal = await store.openGoal(u, { kind: 'find_listings' })
      const plan = { scanId: 's1', steps: [{ siteId: 'alpha', nameId: 'n1', cityId: null, why: 'Corvin was never asked for here' }] }
      const kept = async () => (await store.listIntents(u)).find((i) => i.id === goal)!.detail
      await store.planGoal(u, goal, plan)
      await store.planGoal(stranger, goal, { scanId: 's1', steps: [] })
      expect(await kept()).toEqual(plan)
      expect(await dump('case_intents')).not.toContain('Corvin')
      await store.closeGoal(u, goal, { status: 'dropped', outcome: 'round_ended' })
      expect(await kept()).toBeNull()
      await store.planGoal(u, goal, plan)
      expect(await kept()).toBeNull()
    })

    it('shadow choices are written down and never run, and do not stand in the way of real ones', async () => {
      const u = await person()
      const { name, city } = await given(u)
      const [shadow] = await store.addIntents(u, [search('alpha', name, city)], { shadow: true })
      expect(await claim()).toBeNull()
      expect((await store.addIntents(u, [search('alpha', name, city)]))[0]!.result).toBe('added')
      expect((await claim())!.id).not.toBe(shadow!.id)
      expect(await store.settleShadow(u, shadow!.id!, { good: true, outcome: 'would_have_found' })).toBe(true)
      expect(await store.intentOutlines(u, { shadow: true })).toMatchObject([{ status: 'done', shadow: true }])
    })
  })

  // ───────────── claiming ─────────────

  describe('claiming', () => {
    it('two workers at once never get the same job, nor two on one site', async () => {
      const people = await Promise.all(Array.from({ length: 6 }, () => person()))
      for (const u of people) {
        const { name, city } = await given(u)
        await store.addIntents(u, ['s1', 's2', 's3', 's4'].map((s) => search(s, name, city)))
      }
      const got = (await Promise.all(Array.from({ length: 30 }, (_, i) => claim({ worker: `w${i}` }, i % 2 ? store : store2)))).filter((c) => c !== null)
      expect(got).toHaveLength(4)
      expect(new Set(got.map((c) => c.id)).size).toBe(4)
      expect(new Set(got.map((c) => c.siteId)).size).toBe(4)
      // Fair: everybody's first job goes before anybody's second.
      expect(new Set(got.map((c) => c.userId)).size).toBe(4)
      // The database says no too, whatever the code does.
      const site = got[0]!.siteId!
      await expect(db.$client`update case_intents set status = 'running' where status = 'queued' and site_id = ${site}`).rejects.toThrow(/case_intents_site_visit/)
      // When one is done, its site is free again.
      await store.finishIntent(got[0]!.id, got[0]!.token, { status: 'failed', outcome: 'refused' })
      expect(await claim()).toMatchObject({ siteId: site })
    })

    it('two worker processes share the work without a double', async () => {
      const u = await person()
      const { name, city } = await given(u)
      await store.addIntents(u, Array.from({ length: 20 }, (_, i) => search(`p${i}`, name, city)))
      const runs = await Promise.all([worker('claim').all(), worker('claim').all()])
      const ids = runs.flat().map((r) => r.id)
      expect(ids).toHaveLength(20)
      expect(new Set(ids).size).toBe(20)
    })

    it('removal goes before searching, and limits are kept', async () => {
      const u = await person()
      const { name, city } = await given(u)
      const l = await listing(u, 'beta')
      await store.addIntents(u, [search('alpha', name, city), about('opt_out', 'beta', l), search('later', name, city, { runAfter: clock + 1000 })])
      expect(await claim({ kinds: [] })).toBeNull()
      expect((await claim())!.kind).toBe('opt_out')
      expect(await claim({ perPerson: 1 })).toBeNull()
      expect((await claim({ perPerson: 2 }))!.siteId).toBe('alpha')
      expect(await claim()).toBeNull()
      clock += 1000
      expect((await claim())!.siteId).toBe('later')
    })

    it('one past its deadline does not start', async () => {
      const u = await person()
      const { name, city } = await given(u)
      const [i] = await store.addIntents(u, [search('alpha', name, city, { limits: { deadlineAt: clock + 10 } })])
      clock += 20
      expect(await claim()).toBeNull()
      await store.recoverIntents()
      expect(await statusOf(i!.id!)).toEqual({ status: 'stopped', outcome: 'too_late' })
    })

    it('tries and dollars run out; a busy browser does not count as a try', async () => {
      const u = await person()
      const { name, city } = await given(u)
      const [a] = await store.addIntents(u, [search('alpha', name, city, { limits: { attempts: 2, usd: 0.1 } })])
      let c = (await claim())!
      expect(c).toMatchObject({ attempts: 1, leftUsd: 0.1 })
      await store.finishIntent(c.id, c.token, { status: 'put_back', outcome: 'browsers_busy', retryAt: clock + 100 })
      expect(await claim()).toBeNull()
      clock += 100
      c = (await claim())!
      expect(c.attempts).toBe(1)
      await store.finishIntent(c.id, c.token, { status: 'retry', outcome: 'timed_out', costUsd: 0.04 })
      c = (await claim())!
      expect(c).toMatchObject({ attempts: 2, leftUsd: 0.06 })
      await store.finishIntent(c.id, c.token, { status: 'retry', outcome: 'timed_out', costUsd: 0.01 })
      expect(await statusOf(a!.id!)).toEqual({ status: 'failed', outcome: 'timed_out' })
      const [b] = await store.addIntents(u, [search('beta', name, city, { limits: { attempts: 9, usd: 0.05 } })])
      c = (await claim())!
      await store.finishIntent(c.id, c.token, { status: 'retry', outcome: 'timed_out', costUsd: 0.05 })
      expect((await statusOf(b!.id!)).status).toBe('failed')
    })

    it('done needs evidence that exists and is this person’s', async () => {
      const [u, other] = [await person(), await person()]
      const l = await listing(u, 'alpha')
      const foreign = await look(other, 'alpha', await listing(other, 'alpha'))
      await store.addIntents(u, [about('open_listing', 'alpha', l)])
      const c = (await claim())!
      await expect(store.finishIntent(c.id, c.token, { status: 'done', outcome: 'read' })).rejects.toThrow(/evidence/)
      await expect(store.finishIntent(c.id, c.token, { status: 'done', outcome: 'read', evidence: { kind: 'attempt', id: foreign } })).rejects.toThrow(/evidence/)
      const mine = await look(u, 'alpha', l)
      expect(await store.finishIntent(c.id, c.token, { status: 'done', outcome: 'read', evidence: { kind: 'attempt', id: mine }, detail: { note: 'Corvin is there' } })).toBe(true)
      expect(await store.listIntents(u)).toMatchObject([{ status: 'done', evidence: { kind: 'attempt', id: mine }, detail: { note: 'Corvin is there' } }])
      expect(await store.finishIntent(c.id, c.token, { status: 'failed', outcome: 'again' })).toBe(false)
    })
  })

  // ───────────── crashes ─────────────

  function worker(mode: string, leaseMs = LEASE) {
    const child = spawn(process.execPath, ['--experimental-transform-types', '--no-warnings', fileURLToPath(new URL('./case-worker.ts', import.meta.url)), mode, url, KEY, String(leaseMs)], { stdio: ['ignore', 'pipe', 'inherit'] })
    const lines = createInterface({ input: child.stdout })
    const ended = new Promise<void>((res) => child.on('close', () => res()))
    return {
      first: () => new Promise<any>((res, rej) => (lines.once('line', (l) => res(JSON.parse(l))), child.once('close', () => rej(new Error('the worker ended without a word'))))),
      all: async () => {
        const out: any[] = []
        lines.on('line', (l) => out.push(JSON.parse(l)))
        await ended
        return out as { id: string; siteId: string }[]
      },
      kill: async () => (child.kill('SIGKILL'), ended),
    }
  }

  describe('a worker that dies', () => {
    it('before anything was sent: the job goes back in line, and the dead one can write nothing', async () => {
      const u = await person()
      const l = await listing(u, 'alpha')
      const [i] = await store.addIntents(u, [about('opt_out', 'alpha', l)])
      const w = worker('crash-before')
      const held = await w.first()
      await w.kill()
      expect(held.id).toBe(i!.id)
      expect(await store.recoverIntents()).toEqual([]) // its lease still runs
      expect(await claim()).toBeNull()
      clock += LEASE + 5000
      expect(await store.recoverIntents()).toMatchObject([{ id: i!.id, result: 'queued', mayHaveSent: false }])
      const c = (await claim())!
      expect(c).toMatchObject({ id: i!.id, attempts: 2 })
      expect(await store.renewIntent(held.id, held.token, LEASE)).toEqual({ state: 'lost' })
      expect(await store.beginSubmission(held.id, held.token)).toEqual({ ok: false, why: 'lost' })
      expect(await store.finishIntent(held.id, held.token, { status: 'failed', outcome: 'late' })).toBe(false)
      // The second try was the last: a job that keeps killing its worker ends.
      clock += LEASE + 5000
      expect(await store.recoverIntents()).toMatchObject([{ id: c.id, result: 'failed', mayHaveSent: false }])
    })

    it('after the key was out: it is not sent again until a look settles it', async () => {
      const u = await person()
      const l = await listing(u, 'alpha')
      await store.approveListing(u, l, true)
      const [i] = await store.addIntents(u, [about('opt_out', 'alpha', l)])
      const w = worker('crash-after')
      const held = await w.first()
      await w.kill()
      expect(held.submission.ok).toBe(true)
      clock += LEASE + 5000
      expect(await store.recoverIntents()).toMatchObject([{ id: i!.id, listingId: l, result: 'failed', mayHaveSent: true }])
      expect(await store.unsettledSubmissions(u)).toMatchObject([{ key: held.submission.key, state: 'unclear', listingId: l }])
      // Another job for the same listing is refused at the last moment.
      await store.addIntents(u, [about('opt_out', 'alpha', l, 'x.1')])
      const c = (await claim())!
      expect(await store.beginSubmission(c.id, c.token)).toEqual({ ok: false, why: 'unsettled' })
      const seen = await look(u, 'alpha', l, 'listed')
      expect(await store.settleSubmission(u, held.submission.key, 'not_sent', { kind: 'attempt', id: seen })).toBe(true)
      expect(await store.settleSubmission(u, held.submission.key, 'sent', { kind: 'attempt', id: seen })).toBe(false)
      expect((await store.beginSubmission(c.id, c.token)).ok).toBe(true)
    })

    it('in the middle of a transaction: nothing of it is kept', async () => {
      const u = await person()
      const { name, city } = await given(u)
      const [i] = await store.addIntents(u, [search('alpha', name, city)])
      const w = worker('crash-inside')
      await w.first()
      expect((await statusOf(i!.id!)).status).toBe('queued')
      await w.kill()
      expect(await claim()).toMatchObject({ id: i!.id, attempts: 1 })
    })

    it('one that was only slow can still tell how its submission ended', async () => {
      const u = await person()
      const { c, listingId } = await claimedOptOut(u)
      await store.beginSubmission(c.id, c.token)
      clock += LEASE + 1
      await store.recoverIntents()
      const run = await store.addOptOutRun(u, listingId, { kind: 'opt_out', dryRun: false, result: { outcome: 'submitted', finalUrl: null, screenshot: null, notes: '', steps: 1, model: 'm', seconds: 1 } })
      expect(await store.finishIntent(c.id, c.token, { status: 'done', outcome: 'submitted', evidence: { kind: 'opt_out', id: run }, submission: 'sent' })).toBe(true)
      expect((await statusOf(c.id)).status).toBe('done')
      expect(await store.listSubmissions(u)).toMatchObject([{ state: 'sent', evidence: { id: run } }])
    })
  })

  // ───────────── submissions ─────────────

  describe('submissions', () => {
    it('one key per try, the same when asked twice, and none for a job that only looks', async () => {
      const u = await person()
      const { c } = await claimedOptOut(u)
      const [a, b] = await Promise.all([store.beginSubmission(c.id, c.token), store2.beginSubmission(c.id, c.token)])
      expect(a).toEqual(b)
      expect(a).toMatchObject({ ok: true, key: expect.stringMatching(/^[A-Za-z0-9_.:-]{8,120}$/) })
      const { name, city } = await given(u)
      await store.addIntents(u, [search('gamma', name, city)])
      const s = (await claim())!
      expect(await store.beginSubmission(s.id, s.token)).toEqual({ ok: false, why: 'sends_nothing' })
    })

    it('a job that says nothing about its submission leaves it unclear, and is not tried again', async () => {
      const u = await person()
      const { c } = await claimedOptOut(u)
      await store.beginSubmission(c.id, c.token)
      await store.finishIntent(c.id, c.token, { status: 'retry', outcome: 'timed_out' })
      expect((await statusOf(c.id)).status).toBe('failed')
      expect(await store.unsettledSubmissions(u)).toMatchObject([{ state: 'unclear' }])
    })

    it('one that surely did not go out may be tried again; one that went out may not, for a day', async () => {
      const u = await person()
      const { listingId, c } = await claimedOptOut(u)
      const first = await store.beginSubmission(c.id, c.token)
      await store.finishIntent(c.id, c.token, { status: 'retry', outcome: 'form_not_reached', submission: 'not_sent' })
      const again = (await claim())!
      const second = await store.beginSubmission(again.id, again.token)
      expect(second.ok && first.ok && second.key !== first.key).toBe(true)
      const run = await store.addOptOutRun(u, listingId, { kind: 'opt_out', dryRun: false, result: { outcome: 'submitted', finalUrl: null, screenshot: null, notes: '', steps: 1, model: 'm', seconds: 1 } })
      await store.finishIntent(again.id, again.token, { status: 'done', outcome: 'submitted', evidence: { kind: 'opt_out', id: run }, submission: 'sent' })
      await store.addIntents(u, [about('opt_out', 'alpha', listingId, 'next')])
      let c3 = (await claim())!
      expect(await store.beginSubmission(c3.id, c3.token)).toEqual({ ok: false, why: 'just_sent' })
      await store.finishIntent(c3.id, c3.token, { status: 'refused', outcome: 'just_sent' })
      clock += SUBMIT_GAP_MS + 1
      await store.addIntents(u, [about('opt_out', 'alpha', listingId, 'next')])
      c3 = (await claim())!
      expect((await store.beginSubmission(c3.id, c3.token)).ok).toBe(true)
    })

    it('the proof of a run is kept encrypted', async () => {
      const u = await person()
      const l = await listing(u, 'alpha')
      const proof: FillProof = { startUrl: 'https://alpha.example/confirm?t=ONE-TIME', finalUrl: 'https://alpha.example/done', pageTitle: 'Done', startedAt: 1, finishedAt: 2, answer: null, httpStatus: 200, browser: 'local', pressedAt: 2, humanCheck: false }
      await store.addOptOutRun(u, l, { kind: 'verify', dryRun: false, result: { outcome: 'submitted', finalUrl: null, screenshot: null, notes: '', steps: 1, model: 'm', seconds: 1, proof } })
      expect(await dump('people_search_opt_outs')).not.toContain('ONE-TIME')
      expect((await store.listOptOutRuns(u))[0]!.proof).toEqual(proof)
    })
  })

  // ───────────── consent ─────────────

  describe('consent', () => {
    it('withdrawn while an opt-out runs: nothing goes out, waiting ones are called off, looking goes on', async () => {
      const u = await person()
      const { name, city } = await given(u)
      const { c } = await claimedOptOut(u)
      const l2 = await listing(u, 'beta')
      const [waiting, looking] = await store.addIntents(u, [about('opt_out', 'beta', l2), search('gamma', name, city)])
      await store.updateCustomer(u, { authorization: null, authorizationRevokedAt: clock })
      expect(await store.beginSubmission(c.id, c.token)).toEqual({ ok: false, why: 'no_consent' })
      expect(await store.renewIntent(c.id, c.token, LEASE)).toEqual({ state: 'stop', why: 'consent_withdrawn' })
      expect(await statusOf(waiting!.id!)).toEqual({ status: 'stopped', outcome: 'consent_withdrawn' })
      expect((await claim())!.id).toBe(looking!.id)
      // A retry does not bring it back.
      await store.finishIntent(c.id, c.token, { status: 'retry', outcome: 'stopped' })
      expect(await statusOf(c.id)).toEqual({ status: 'stopped', outcome: 'consent_withdrawn' })
      expect(await dump('case_submissions')).toBe('[]')
    })

    it('withdrawing and submitting at the same moment: either the key was out first, or there is none', async () => {
      for (let round = 0; round < 12; round++) {
        const u = await person()
        const { c } = await claimedOptOut(u, `race${round}`)
        const [sub] = await Promise.all([store2.beginSubmission(c.id, c.token), store.updateCustomer(u, { authorization: null, authorizationRevokedAt: clock })])
        expect((await store.listSubmissions(u)).length).toBe(sub.ok ? 1 : 0)
        if (!sub.ok) expect(sub.why).toBe('no_consent')
        // Whoever came first, nothing more goes out for them.
        expect(await store.renewIntent(c.id, c.token, LEASE)).toMatchObject({ state: 'stop' })
        expect(await claim({ userId: u })).toBeNull()
      }
    })

    it('the yes to a listing taken back: its waiting jobs are called off, one that runs gets no key, others go on', async () => {
      const u = await person()
      const { listingId, c } = await claimedOptOut(u)
      const other = await listing(u, 'beta')
      const [letter, elsewhere] = await store.addIntents(u, [about('send_letter', 'alpha', listingId), about('recheck', 'beta', other)])
      await store.reopenListing(u, listingId, ['It shows somebody else.'])
      expect(await statusOf(letter!.id!)).toEqual({ status: 'stopped', outcome: 'yes_taken_back' })
      expect(await store.beginSubmission(c.id, c.token)).toEqual({ ok: false, why: 'stopped' })
      expect(await store.renewIntent(c.id, c.token, LEASE)).toEqual({ state: 'stop', why: 'yes_taken_back' })
      expect((await statusOf(elsewhere!.id!)).status).toBe('queued')
      // It turns out to be a stranger's while the job still runs: nothing seen of it is kept.
      await store.approveListing(u, listingId, false)
      await store.setListingStatus(u, listingId, 'rejected')
      await store.forgetListing(u, listingId)
      expect(await store.renewIntent(c.id, c.token, LEASE)).toEqual({ state: 'stop', why: 'not_theirs' })
    })

    it('without a signature nothing acts, and it works where none is needed', async () => {
      const u = await person({ signed: false })
      const l = await listing(u, 'alpha')
      await store.approveListing(u, l, true)
      await store.addIntents(u, [about('opt_out', 'alpha', l)])
      expect(await claim()).toBeNull()
      const self = createStore(db, { cipher: createCipher(KEY), now: () => clock, signatureNeeded: false })
      const c = (await claim({}, self))!
      expect((await self.beginSubmission(c.id, c.token)).ok).toBe(true)
    })

    it('a paused person’s work waits; a person who stopped everything has none left', async () => {
      const u = await person()
      const { name, city } = await given(u)
      const [i] = await store.addIntents(u, [search('alpha', name, city)])
      await store.updateCustomer(u, { status: 'paused' })
      expect(await claim()).toBeNull()
      await store.updateCustomer(u, { status: 'active' })
      const c = (await claim())!
      expect(c.id).toBe(i!.id)
      await store.updateCustomer(u, { stoppedByPersonAt: clock })
      expect(await store.renewIntent(c.id, c.token, LEASE)).toEqual({ state: 'stop', why: 'consent_withdrawn' })
    })
  })

  // ───────────── deletion, retention, the operator's view ─────────────

  describe('deletion and retention', () => {
    const caseRows = async (u: string) => (await db.$client`select (select count(*) from case_facts where user_id = ${u}) + (select count(*) from case_fact_links where user_id = ${u}) + (select count(*) from case_intents where user_id = ${u}) + (select count(*) from case_submissions where user_id = ${u}) as n`)[0]!.n

    it('deleting the person deletes the whole case and nobody else’s, and refuses late writes', async () => {
      const [u, other] = [await person(), await person()]
      const { name, city } = await given(u)
      await given(other)
      const { c, listingId } = await claimedOptOut(u)
      await store.addListingFacts(u, listingId, [{ kind: 'relative', text: 'Edda Tarrow', quote: 'q' }])
      await store.addIntents(u, [search('beta', name, city)])
      await store.beginSubmission(c.id, c.token)
      const before = await caseRows(other)
      await store.updateCustomer(u, { status: 'deleting' })
      expect(await store.renewIntent(c.id, c.token, LEASE)).toMatchObject({ state: 'stop' })
      await expect(given(u)).rejects.toThrow(ProfileGoneError)
      const counts = await store.deleteProfile(u, { login: false, kind: 'account', tombstoneDays: 1 })
      expect(counts).toMatchObject({ caseFacts: 3, caseFactLinks: 1, caseIntents: 2, caseSubmissions: 1 })
      expect(Number(await caseRows(u))).toBe(0)
      expect(await caseRows(other)).toBe(before)
      expect(await store.finishIntent(c.id, c.token, { status: 'failed', outcome: 'late' })).toBe(false)
      await expect(store.addIntents(u, [search('beta', name, city)])).rejects.toThrow(ProfileGoneError)
    })

    it('deleting while workers write leaves nothing behind', async () => {
      const u = await person()
      const { name, city } = await given(u)
      const busy = Promise.allSettled(Array.from({ length: 25 }, (_, i) => (i % 2 ? store : store2).addIntents(u, [search(`d${i}`, name, city)])))
      await store.updateCustomer(u, { status: 'deleting' })
      await store.deleteProfile(u, { login: false, kind: 'account', tombstoneDays: 1 })
      for (const r of await busy) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(ProfileGoneError)
      expect(Number(await caseRows(u))).toBe(0)
    })

    it('the orphan sweep covers the case tables', async () => {
      const u = await person()
      const { name, city } = await given(u)
      await store.addIntents(u, [search('alpha', name, city)])
      await db.$client`delete from customers where user_id = ${u}`
      expect((await store.sweepOrphans()).profileIds).toEqual([u])
      expect(Number(await caseRows(u))).toBe(0)
    })

    it('retention empties texts and shadow choices, keeps the record, and finishes a forgotten "Not me"', async () => {
      const u = await person()
      const { name, city } = await given(u)
      const l = await listing(u, 'alpha')
      await store.addListingFacts(u, l, [{ kind: 'relative', text: 'Edda Tarrow', quote: 'Edda Tarrow is related' }])
      const [real] = await store.addIntents(u, [search('beta', name, city, { why: 'words' })])
      await store.addIntents(u, [search('beta', name, city)], { shadow: true })
      const c = (await claim())!
      await store.finishIntent(c.id, c.token, { status: 'failed', outcome: 'no_answer', detail: { said: 'words' } })
      expect(await store.forgetCaseTexts(clock - DAY)).toEqual({ texts: 0, shadow: 0, facts: 0 })
      clock += 2 * DAY
      expect(await store.forgetCaseTexts(clock - DAY)).toEqual({ texts: 2, shadow: 1, facts: 0 })
      expect(await store.listIntents(u)).toMatchObject([{ id: real!.id, why: null, detail: null, outcome: 'no_answer' }])
      expect((await store.listFacts(u)).find((f) => f.kind === 'relative')).toMatchObject({ text: 'Edda Tarrow', sources: [{ quote: null }] })
      await store.setListingStatus(u, l, 'rejected') // and the process dies before the case forgets it
      expect(await store.forgetCaseTexts(clock - DAY)).toEqual({ texts: 0, shadow: 0, facts: 1 })
    })

    it('the text of a listing’s page goes with what the page said', async () => {
      const u = await person()
      const l = await listing(u, 'alpha')
      const id = await look(u, 'alpha', l)
      expect(await dump('people_search_attempts')).not.toContain('Sparks')
      expect(await store.getAttempt(u, id)).toMatchObject({ pageLines: [{ text: 'Corvin Tarrow, 46, Sparks NV', kind: 'main' }], pageHash: 'hash1' })
      expect(await store.latestPageChecks(u)).toEqual([]) // opened to compare, not to see whether it is gone
      clock += 2 * DAY
      await store.forgetQuotedPeople(clock - DAY)
      const later = (await store.getAttempt(u, id))!
      expect(later.pageLines).toBeUndefined()
      expect(later.pageHash).toBe('hash1')
    })

    it('the operator sees counts and money, and no person', async () => {
      const u = await person()
      const { c } = await claimedOptOut(u)
      await store.beginSubmission(c.id, c.token)
      await store.finishIntent(c.id, c.token, { status: 'failed', outcome: 'timed_out', costUsd: 0.02 })
      for (let i = 0; i < 3; i++) await store.refuseIntent(u, { key: 'k', chosenBy: 'lead', outcome: 'over_budget' })
      const h: CaseHealth = await store.caseHealth(0)
      expect(h.jobs).toEqual(expect.arrayContaining([{ siteId: 'alpha', kind: 'opt_out', status: 'failed', outcome: 'timed_out', shadow: false, n: 1, usd: 0.02 }, { siteId: null, kind: null, status: 'refused', outcome: 'over_budget', shadow: false, n: 3, usd: 0 }]))
      expect(h).toMatchObject({ unsettled: 1, oldestUnsettledAt: clock })
      expect(JSON.stringify(h)).not.toContain(u)
    })
  })
})
