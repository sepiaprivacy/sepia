// What a copy of the database shows without ENCRYPTION_KEY: nothing a person wrote, was told or is described by.
// Each case writes through the store, then reads the row with plain SQL as someone holding only a dump would.

import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeDb, createCipher, createDb, createStore, isEncrypted, type AppStore, type Db, type FileStore } from '../src/index.ts'
import { createBackfillStore } from '../src/backfill.ts'
import { createTestDatabase } from '../src/testing.ts'

const DATABASE_URL = process.env.DATABASE_URL
const KEY = randomBytes(32).toString('base64')

describe.skipIf(!DATABASE_URL)('at rest (Postgres)', () => {
  let drop: () => Promise<void>
  let db: Db
  let store: AppStore
  const files = new Map<string, Buffer>()
  const memFiles: FileStore = {
    put: async (k, d) => void files.set(k, Buffer.from(d)),
    get: async (k) => files.get(k) ?? null,
    delete: async (k) => void files.delete(k),
    deletePrefix: async (p) => [...files.keys()].filter((k) => k.startsWith(p)).reduce((n, k) => (files.delete(k), n + 1), 0),
  }
  const userId = 'user_at_rest'
  let clock = Date.now()

  beforeAll(async () => {
    const t = await createTestDatabase(DATABASE_URL!)
    drop = t.drop
    db = createDb(t.url)
    store = createStore(db, { cipher: createCipher(KEY), files: memFiles, now: () => clock })
    await store.ensureCustomer(userId)
  })
  afterAll(async () => {
    await closeDb(db)
    await drop()
  })

  /** Everything in one table as text, the way `strings` on a dump would show it. */
  const dump = async (table: string) => JSON.stringify(await db.$client.unsafe(`select * from ${table}`))

  it('"Needs you" cards: title, body and the answer', async () => {
    const id = await store.addTask(userId, { ref: null, kind: 'confirm_listing', title: 'Is this you on Spokeo?', body: 'Spokeo lists Jordan Lee, 41 (Oakland, CA). Lists a relative you named (Jane Smith).', options: ['Yes', 'No'] })
    await store.resolveTask(userId, id, 'No, that is my cousin in Fresno')
    const raw = await dump('tasks')
    for (const secret of ['Spokeo', 'Jordan', 'Oakland', 'Jane Smith', 'cousin', 'Fresno']) expect(raw).not.toContain(secret)
    const [row] = await db.$client`select title, body, answer from tasks where id = ${id}`
    expect(isEncrypted(row!.title) && isEncrypted(row!.body) && isEncrypted(row!.answer)).toBe(true)
    // The app still reads it.
    expect(await store.getTask(userId, id)).toMatchObject({ title: 'Is this you on Spokeo?', body: expect.stringContaining('Jane Smith'), status: 'done' })
    expect((await store.listTasks(userId))[0]!.title).toBe('Is this you on Spokeo?')
  })

  it('the activity feed: the summary and the data kept with it', async () => {
    await store.addEvent(userId, { actor: 'agent', kind: 'agent.record_reply', ref: 'req-1', summary: 'Your mailbox jordan.lee.k7x2@mail.example is ready', data: { args: { quote: 'We hold your address at 12 Elm Street' }, ok: true } })
    const raw = await dump('events')
    for (const secret of ['jordan.lee', 'Elm Street', 'quote']) expect(raw).not.toContain(secret)
    const [row] = await db.$client`select id, summary, data, kind from events where user_id = ${userId}`
    expect(isEncrypted(row!.summary)).toBe(true)
    expect(isEncrypted(row!.data)).toBe(true)
    // What the operator's counts need stays readable: the kind, never the content.
    expect(row!.kind).toBe('agent.record_reply')
    const [item] = await store.listEvents(userId)
    expect(item!.summary).toBe('Your mailbox jordan.lee.k7x2@mail.example is ready')
    expect(await store.eventData(userId, row!.id)).toEqual({ args: { quote: 'We hold your address at 12 Elm Street' }, ok: true })
  })

  it('web form runs: the notes and the final address (a confirmation link carries a one-time token)', async () => {
    await db.$client`insert into requests (ref, user_id, broker_id, jurisdiction, channel, state, updated_at) values ('req-form', ${userId}, 'b1', 'us-ca', 'form', 'form_needed', 1)`
    const id = await store.addFormRun(userId, 'req-form', { outcome: 'submitted', finalUrl: 'https://broker.example/confirm?token=SECRET-TOKEN-123', screenshot: null, notes: 'Confirmation: request for Jordan Lee received', steps: 4, model: 'm', seconds: 20 })
    const raw = await dump('form_runs')
    expect(raw).not.toContain('SECRET-TOKEN-123')
    expect(raw).not.toContain('Jordan')
    expect(await store.getFormRun(userId, id)).toMatchObject({ finalUrl: 'https://broker.example/confirm?token=SECRET-TOKEN-123', notes: 'Confirmation: request for Jordan Lee received' })
    // The counts that steer retries read only the outcome and the model, which stay plain.
    expect(await store.formAttempts(userId)).toEqual([expect.objectContaining({ ref: 'req-form', outcome: 'submitted' })])
  })

  it('the signed authorization: where and with what it was signed', async () => {
    await store.updateCustomer(userId, { authorization: { signedName: 'Jordan Lee', signedAt: 1, ip: '203.0.113.77', userAgent: 'Mozilla/5.0 (Macintosh) TestBrowser', version: 'v1' } })
    const raw = await dump('customers')
    for (const secret of ['203.0.113.77', 'TestBrowser', 'Jordan']) expect(raw).not.toContain(secret)
    expect((await store.getCustomer(userId))!.authorization).toMatchObject({ signedName: 'Jordan Lee', ip: '203.0.113.77', userAgent: 'Mozilla/5.0 (Macintosh) TestBrowser' })
    // Signed where the address was not known (a guardian signing in person): nulls stay nulls.
    await store.updateCustomer(userId, { authorization: { signedName: 'Jordan Lee', signedAt: 1, ip: null, userAgent: null, version: 'v1' } })
    expect((await store.getCustomer(userId))!.authorization).toMatchObject({ ip: null, userAgent: null })
  })

  it('messages: who wrote to whom', async () => {
    await store.addMessage(userId, { ref: null, direction: 'out', messageId: '<m1@x>', mail: { from: 'jordan.lee.k7x2@mail.example', to: 'privacy@smallbroker.example', subject: 's', text: 't' } })
    const raw = await dump('messages')
    expect(raw).not.toContain('jordan.lee')
    expect(raw).not.toContain('smallbroker')
    expect((await store.listMessages(userId))[0]).toMatchObject({ from: 'jordan.lee.k7x2@mail.example', to: 'privacy@smallbroker.example' })
  })

  it('reads rows written before these columns were encrypted', async () => {
    await db.$client`insert into tasks (id, user_id, kind, title, body, status, answer, created_at) values ('task_old', ${userId}, 'question', 'Old title', 'Old body', 'done', 'Old answer', 1)`
    await db.$client`insert into events (id, user_id, actor, kind, summary, data, at) values ('evt_old', ${userId}, 'system', 'old', 'Old summary', '{"a":1}'::jsonb, 1)`
    expect(await store.getTask(userId, 'task_old')).toMatchObject({ title: 'Old title', body: 'Old body' })
    expect((await store.listEvents(userId)).find((e) => e.id === 'evt_old')!.summary).toBe('Old summary')
    expect(await store.eventData(userId, 'evt_old')).toEqual({ a: 1 })
  })

  it('deleting a profile still removes its id from other people\'s encrypted event data', async () => {
    const guardian = 'user_guardian_1234567890abcdef'
    const child = 'prf_' + 'c'.repeat(32)
    await store.ensureCustomer(guardian)
    await store.ensureCustomer(child)
    await store.addEvent(child, { actor: 'user', kind: 'dependent_added', ref: null, summary: 'added', data: { attestedBy: guardian, relationship: 'child' } })
    await store.addEvent(child, { actor: 'user', kind: 'something_else', ref: null, summary: 'x', data: { note: 'no ids here' } })
    await db.$client`insert into events (id, user_id, actor, kind, summary, data, at) values ('evt_plain', ${child}, 'user', 'dependent_removed', 'old row', ${JSON.stringify({ removedBy: guardian })}::jsonb, 1)`

    const counts = await store.deleteProfile(guardian, { login: false, kind: 'account', tombstoneDays: 1 })
    expect(counts.scrubbedEvents).toBe(2)
    const events = await store.listEvents(child)
    const data = await Promise.all(events.map((e) => store.eventData(child, e.id)))
    expect(JSON.stringify(data)).not.toContain(guardian)
    expect(data).toContainEqual({ attestedBy: 'deleted', relationship: 'child' })
    expect(data).toContainEqual({ removedBy: 'deleted' })
    expect(data).toContainEqual({ note: 'no ids here' })
  })

  describe('push registrations end with sign-out, not with time', () => {
    const session = async (id: string, userId: string, expires: string) => {
      await db.$client`insert into "user" (id, name, email, email_verified) values (${userId}, '', ${userId + '@example.com'}, true) on conflict do nothing`
      await db.$client`insert into session (id, expires_at, token, user_id) values (${id}, now() + ${expires}::interval, ${'tok-' + id}, ${userId})`
    }
    const phone = [{ token: 'ExponentPushToken[phone]', platform: 'ios' }]

    it('a device is still notified after its session ran out, and after that session row is cleaned away', async () => {
      await session('sess_a', 'login_a', '7 days')
      await store.addPushToken('login_a', 'ExponentPushToken[phone]', 'ios', 'sess_a')
      expect(await store.listPushTokens('login_a')).toEqual(phone)
      // A week without opening the app. The card that needs an answer often comes later than that.
      await db.$client`update session set expires_at = now() - interval '1 hour' where id = 'sess_a'`
      expect(await store.listPushTokens('login_a')).toEqual(phone)
      expect((await store.deleteExpiredAuthRows()).sessions).toBe(1)
      expect(await store.listPushTokens('login_a')).toEqual(phone)
    })

    it('signing out removes what that sign-in registered, for every profile, and nothing else', async () => {
      await session('sess_b', 'login_b', '7 days')
      await store.addPushToken('login_b', 'ExponentPushToken[b]', 'ios', 'sess_b')
      await store.addPushToken('prf_dependent_of_b', 'ExponentPushToken[b]', 'ios', 'sess_b')
      expect(await store.removeSessionPushTokens('sess_b')).toBe(2)
      expect(await store.listPushTokens('login_b')).toEqual([])
      expect(await store.listPushTokens('prf_dependent_of_b')).toEqual([])
      expect(await store.listPushTokens('login_a')).toEqual(phone)
    })

    it('the next person to sign in on the same phone takes the device over', async () => {
      await session('sess_c', 'login_c', '7 days')
      await session('sess_d', 'login_d', '7 days')
      await store.addPushToken('login_c', 'ExponentPushToken[shared]', 'ios', 'sess_c')
      // The same sign-in may register one phone for itself and a dependent it manages.
      await store.addPushToken('prf_dependent_of_c', 'ExponentPushToken[shared]', 'ios', 'sess_c')
      expect(await store.listPushTokens('login_c')).toHaveLength(1)
      expect(await store.listPushTokens('prf_dependent_of_c')).toHaveLength(1)

      await store.addPushToken('login_d', 'ExponentPushToken[shared]', 'ios', 'sess_d')
      expect(await store.listPushTokens('login_c')).toEqual([])
      expect(await store.listPushTokens('prf_dependent_of_c')).toEqual([])
      expect(await store.listPushTokens('login_d')).toHaveLength(1)
    })

    it('a registration with no session (self-hosted, or made before sessions were recorded) is kept', async () => {
      await store.addPushToken('local', 'ExponentPushToken[local]', 'ios')
      await store.deleteExpiredAuthRows()
      expect(await store.listPushTokens('local')).toHaveLength(1)
    })
  })

  it('rows written before a column was encrypted: `encryptExisting` seals them, once', async () => {
    const sql = db.$client
    const who = 'user_old_rows'
    const auth = { signedName: createCipher(KEY).encrypt('Robin Vale'), signedAt: 1, ip: '203.0.113.7', userAgent: 'OldPhone/1.0', version: 'v1' }
    await sql`insert into customers (user_id, created_at, "authorization") values (${who}, 1, ${JSON.stringify(auth)}::jsonb)`
    await sql`insert into tasks (id, user_id, kind, title, body, options, status, answer, created_at) values ('task_unsealed', ${who}, 'question', 'Is 12 Elm Street yours?', 'A broker asks about Robin Vale.', '[]'::jsonb, 'done', 'Yes, until 2019', 1)`
    await sql`insert into events (id, user_id, actor, kind, summary, data, at) values ('evt_unsealed', ${who}, 'agent', 'agent.record_reply', 'Acme replied about Robin Vale', ${JSON.stringify({ quote: 'We hold 12 Elm Street' })}::jsonb, 1)`
    await sql`insert into events (id, user_id, actor, kind, summary, at) values ('evt_unsealed_nodata', ${who}, 'system', 'deadline', 'Acme: the deadline passed', 1)`
    await sql`insert into form_runs (id, user_id, ref, outcome, model, steps, seconds, final_url, notes, at) values ('form_unsealed', ${who}, 'req-old', 'submitted', 'm', 1, 1, 'https://broker.example/done?email=robin@example.com', 'Typed Robin Vale', 1)`
    await sql`insert into messages (id, user_id, direction, message_id, from_addr, to_addr, subject, text, at) values ('msg_unsealed', ${who}, 'in', '<old@broker.example>', 'privacy@broker.example', 'robin.vale.k1@mail.example', ${createCipher(KEY).encrypt('Re: request')}, ${createCipher(KEY).encrypt('Done.')}, 1)`
    // A sign-in session from before sessions were shortened on creation: the full address and the browser's own string.
    const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    await sql`insert into "user" (id, name, email) values (${who}, '', 'old-rows@example.com')`
    await sql`insert into session (id, expires_at, token, ip_address, user_agent, user_id) values ('sess_old', now() + interval '1 day', 'tok_old', '198.51.100.24', ${UA}, ${who})`
    await sql`insert into session (id, expires_at, token, ip_address, user_agent, user_id) values ('sess_new', now() + interval '1 day', 'tok_new', '198.51.100.x', 'Firefox on Linux', ${who})`
    const secrets = ['Elm Street', 'Robin Vale', '2019', 'robin@example.com', 'robin.vale', 'privacy@broker.example', '203.0.113.7', 'OldPhone', '198.51.100.24', 'AppleWebKit']
    const everything = async () => (await Promise.all(['tasks', 'events', 'form_runs', 'messages', 'customers', 'session'].map(dump))).join('\n')
    for (const secret of secrets) expect(await everything()).toContain(secret)

    const counts = await store.encryptExisting(2)
    // At least these rows (other cases in this file leave old plain rows of their own).
    for (const [table, n] of Object.entries({ tasks: 1, events: 2, formRuns: 1, messages: 1, authorizations: 1 })) expect(counts[table as keyof typeof counts]).toBeGreaterThanOrEqual(n)
    // The old session keeps a device label and the network part of the address; the one already shortened is untouched.
    expect(counts.sessions).toBe(1)
    expect(await sql`select id, ip_address, user_agent from session where user_id = ${who} order by id`).toEqual([
      { id: 'sess_new', ip_address: '198.51.100.x', user_agent: 'Firefox on Linux' },
      { id: 'sess_old', ip_address: '198.51.100.x', user_agent: 'Chrome on Mac' },
    ])
    const after = await everything()
    for (const secret of secrets) expect(after).not.toContain(secret)
    const [task] = await sql`select title, body, answer from tasks where id = 'task_unsealed'`
    expect(isEncrypted(task!.title) && isEncrypted(task!.body) && isEncrypted(task!.answer)).toBe(true)

    // Everything still reads back as it was written.
    expect(await store.getTask(who, 'task_unsealed')).toMatchObject({ title: 'Is 12 Elm Street yours?', body: 'A broker asks about Robin Vale.' })
    expect(await store.eventData(who, 'evt_unsealed')).toEqual({ quote: 'We hold 12 Elm Street' })
    expect(await store.eventData(who, 'evt_unsealed_nodata')).toBeNull()
    expect((await store.listEvents(who)).map((e) => e.summary).sort()).toEqual(['Acme replied about Robin Vale', 'Acme: the deadline passed'])
    expect(await store.getFormRun(who, 'form_unsealed')).toMatchObject({ notes: 'Typed Robin Vale', finalUrl: 'https://broker.example/done?email=robin@example.com' })
    expect((await store.listMessages(who))[0]).toMatchObject({ from: 'privacy@broker.example', to: 'robin.vale.k1@mail.example', subject: 'Re: request', text: 'Done.' })
    expect((await store.getCustomer(who))!.authorization).toMatchObject({ signedName: 'Robin Vale', ip: '203.0.113.7', userAgent: 'OldPhone/1.0' })

    // A second run finds nothing, and changes nothing.
    const before = await everything()
    expect(await store.encryptExisting()).toEqual({ tasks: 0, events: 0, formRuns: 0, messages: 0, authorizations: 0, sessions: 0 })
    expect(await everything()).toBe(before)
  })

  it('`encryptExisting` while the API is running: a row changed between its read and its write keeps the change', async () => {
    const sql = db.$client
    const who = 'user_racing_rows'
    const cipher = createCipher(KEY)
    const auth = { signedName: cipher.encrypt('Robin Vale'), signedAt: 1, ip: '203.0.113.9', userAgent: 'OldPhone/2.0', version: 'v1' }
    await sql`insert into customers (user_id, created_at, "authorization") values (${who}, 1, ${JSON.stringify(auth)}::jsonb)`
    await sql`insert into tasks (id, user_id, kind, title, body, options, status, created_at) values ('task_racing', ${who}, 'question', 'Is 9 Oak Road yours?', 'A broker asks.', '[]'::jsonb, 'open', 1)`
    // An empty value is a value: it is sealed like any other, not selected again for ever.
    const empty = { signedName: cipher.encrypt('Sam Reed'), signedAt: 1, ip: null, userAgent: null, version: 'v1', onBehalfOf: '' }
    await sql`insert into customers (user_id, created_at, "authorization") values ('user_empty_behalf', 1, ${JSON.stringify(empty)}::jsonb)`

    // The API acts between the backfill's read and its write: the person withdraws the authorization and answers the card.
    let raced = false
    const racing = createBackfillStore(db, cipher, {
      afterRead: async () => {
        if (raced) return
        raced = true
        await store.updateCustomer(who, { authorization: null, authorizationRevokedAt: 5 })
        await store.resolveTask(who, 'task_racing', 'No, never')
      },
    })
    await racing.encryptExisting()
    expect(raced).toBe(true)
    // The withdrawal stands: the old authorization was not written back.
    expect(await store.getCustomer(who)).toMatchObject({ authorization: null, authorizationRevokedAt: 5 })
    // The answer stands, and the columns nobody touched are sealed.
    expect(await store.taskAnswer(who, 'task_racing')).toMatchObject({ status: 'done', answer: 'No, never', title: 'Is 9 Oak Road yours?' })
    const [task] = await sql`select title, body, answer from tasks where id = 'task_racing'`
    expect(isEncrypted(task!.title) && isEncrypted(task!.body) && isEncrypted(task!.answer)).toBe(true)
    expect((await store.getCustomer('user_empty_behalf'))!.authorization).toMatchObject({ signedName: 'Sam Reed', onBehalfOf: '' })
    expect(await store.encryptExisting()).toEqual({ tasks: 0, events: 0, formRuns: 0, messages: 0, authorizations: 0, sessions: 0 })
  })

  describe('people-search: a listing the person said is not them', () => {
    const details = { name: 'Jordan Lee', age: 58, locations: ['Tulsa, OK'], relatives: ['Pat Lee'], phones: ['555-0100'], reasons: ['Same name'] }
    const upsert = (scanId: string, shot: string | null = 'c2hvdA==') => store.upsertListing(userId, { siteId: 'spokeo', listingUrl: 'https://www.spokeo.com/Jordan-Lee/Oklahoma/Tulsa/p123', verdict: 'possible', details, screenshot: shot, scanId, now: clock })

    it('is emptied to a keyed hash after the waiting period, and nothing about it is stored again', async () => {
      const { listing } = await upsert('scan_1')
      const shot = listing.screenshotKey!
      expect(files.has(shot)).toBe(true)
      await store.setListingStatus(userId, listing.id, 'rejected')
      const rejectedAt = clock

      // Within the waiting period nothing is touched (a wrong tap can still be undone).
      expect(await store.rejectedListingsToEmpty(rejectedAt)).toEqual([])
      clock += 8 * 86_400_000
      const due = await store.rejectedListingsToEmpty(clock - 7 * 86_400_000)
      expect(due).toEqual([{ id: listing.id, userId, files: [shot] }])
      await store.deleteFile(shot)
      await store.emptyRejectedListing(userId, listing.id)

      expect(files.has(shot)).toBe(false)
      const emptied = (await store.getListing(userId, listing.id))!
      expect(emptied).toMatchObject({ status: 'rejected', listingUrl: '', name: '', age: null, locations: [], relatives: [], phones: [], reasons: [], screenshotKey: null })
      expect(await store.rejectedListingsToEmpty(clock)).toEqual([])

      // The next monthly scan finds the same page again: recognised by its hash, not asked again, nothing re-stored.
      const again = await upsert('scan_2')
      expect(again).toMatchObject({ created: false, previous: 'rejected' })
      expect(again.listing).toMatchObject({ id: listing.id, name: '', relatives: [], screenshotKey: null, listingUrl: '' })
      expect([...files.keys()].filter((k) => k.includes(listing.id))).toEqual([])
    })

    it('a rejected listing seen again before it is emptied gets no fresh details or screenshot either', async () => {
      const first = await store.upsertListing(userId, { siteId: 'radaris', listingUrl: 'https://radaris.com/p/Jordan/Lee/1', verdict: 'possible', details, screenshot: 'YQ==', scanId: 's1', now: clock })
      await store.setListingStatus(userId, first.listing.id, 'rejected')
      const before = [...files.keys()].length
      const second = await store.upsertListing(userId, { siteId: 'radaris', listingUrl: 'https://radaris.com/p/Jordan/Lee/1', verdict: 'match', details: { ...details, relatives: ['Someone New'] }, screenshot: 'Yg==', scanId: 's2', now: clock + 1 })
      expect(second.listing.relatives).toEqual(['Pat Lee'])
      expect([...files.keys()].length).toBe(before)
    })

    it('a listing that is theirs keeps one screenshot: the newer one replaces the older', async () => {
      const a = await store.upsertListing(userId, { siteId: 'whitepages', listingUrl: 'https://www.whitepages.com/name/Jordan-Lee/1', verdict: 'match', details, screenshot: 'YQ==', scanId: 's1', now: clock })
      clock += 1000
      const b = await store.upsertListing(userId, { siteId: 'whitepages', listingUrl: 'https://www.whitepages.com/name/Jordan-Lee/1', verdict: 'match', details, screenshot: 'Yg==', scanId: 's2', now: clock })
      expect(b.listing.screenshotKey).not.toBe(a.listing.screenshotKey)
      expect(files.has(a.listing.screenshotKey!)).toBe(false)
      expect(files.has(b.listing.screenshotKey!)).toBe(true)
    })

    it('results-page screenshots are found once they are old, and forgotten', async () => {
      const scanId = await store.createScan(userId, { trigger: 'manual', mode: 'dry_run', sitesTotal: 1 })
      const rid = await store.addSiteResult(userId, scanId, 'spokeo', { outcome: 'found', candidates: 3, notes: 'n', finalUrl: 'https://www.spokeo.com/Jordan-Lee', screenshot: 'cmVzdWx0cw==' })
      expect(await store.resultScreenshotsBefore(clock)).toEqual([])
      const old = await store.resultScreenshotsBefore(clock + 1)
      expect(old).toEqual([{ id: rid, userId, key: expect.stringContaining(rid) }])
      await store.forgetResultScreenshots([rid])
      expect(await store.resultScreenshotsBefore(clock + 1)).toEqual([])
      // The outcome of the search stays: the report still says the site was searched.
      expect((await store.latestSiteResults(userId)).find((r) => r.id === rid)).toMatchObject({ outcome: 'found', candidates: 3, screenshotKey: null })
    })
  })

  it('operator state: switches and heartbeats, by key', async () => {
    expect(await store.getOpsState('outbound_paused')).toBeNull()
    await store.setOpsState('outbound_paused', { on: true, reason: 'wrong template' })
    expect((await store.getOpsState('outbound_paused'))!.value).toEqual({ on: true, reason: 'wrong template' })
    await store.touchHeartbeat('inbound-webhook')
    const first = (await store.getOpsState('heartbeat:inbound-webhook'))!.value.at
    clock += 5_000
    await store.touchHeartbeat('inbound-webhook') // a burst of webhooks writes once a minute
    expect((await store.getOpsState('heartbeat:inbound-webhook'))!.value.at).toBe(first)
    clock += 61_000
    await store.touchHeartbeat('inbound-webhook')
    expect((await store.getOpsState('heartbeat:inbound-webhook'))!.value.at).toBe(clock)
  })
})
