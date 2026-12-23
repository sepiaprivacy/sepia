import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AgentTrigger, InboundMail } from '@sepia/contracts'
import { newRequest, transition } from '@sepia/core'
import { closeDb, createCipher, createDb, createStore, isEncrypted, newProfileId, type AppStore, type Db, type FileStore } from '../src/index.ts'
import { createTestDatabase } from '../src/testing.ts'

const KEY = randomBytes(32).toString('base64')

describe('crypto', () => {
  const c = createCipher(KEY)
  it('round-trips strings and bytes', () => {
    const s = c.encrypt('Jordan Lee')
    expect(isEncrypted(s)).toBe(true)
    expect(s).not.toContain('Jordan')
    expect(c.decrypt(s)).toBe('Jordan Lee')
    expect(c.encrypt('x')).not.toBe(c.encrypt('x')) // random IV
    const b = c.encryptBytes(Buffer.from('raw mail'))
    expect(c.decryptBytes(b).toString()).toBe('raw mail')
  })
  it('passes legacy plaintext through and rejects tampering', () => {
    expect(c.decrypt('plain')).toBe('plain')
    const s = c.encrypt('secret')
    // Change a character in the middle to a different one: near the end, base64 padding can make a change no change.
    const at = s.length - 8
    const tampered = s.slice(0, at) + (s[at] === 'A' ? 'B' : 'A') + s.slice(at + 1)
    expect(() => c.decrypt(tampered)).toThrow()
    expect(() => createCipher(KEY).decrypt(createCipher(randomBytes(32).toString('base64')).encrypt('x'))).toThrow()
  })
  it('requires a 32-byte key', () => {
    expect(() => createCipher(Buffer.from('short').toString('base64'))).toThrow(/32 bytes/)
  })
})

const DATABASE_URL = process.env.DATABASE_URL

describe.skipIf(!DATABASE_URL)('store (Postgres)', () => {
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
  const wakes: { userId: string; at: number; trigger: AgentTrigger }[] = []
  const tasksCreated: string[] = []
  const userId = 'user_store_test'

  beforeAll(async () => {
    const t = await createTestDatabase(DATABASE_URL!)
    drop = t.drop
    db = createDb(t.url)
    store = createStore(db, {
      cipher: createCipher(KEY),
      files: memFiles,
      scheduleWake: async (u, at, trigger) => void wakes.push({ userId: u, at, trigger }),
      onTaskCreated: (_u, task) => void tasksCreated.push(task.id),
    })
  })
  afterAll(async () => {
    await closeDb(db)
    await drop()
  })

  it('stores customer PII encrypted and returns plaintext', async () => {
    await store.ensureCustomer(userId)
    await store.updateCustomer(userId, { legalName: 'Jordan Lee', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA', mailbox: 'Jordan.K7X2@mail.localhost' })
    await store.addKnownEmail(userId, 'Jordan@example.com')
    const raw = await db.$client`select legal_name, city, known_emails, mailbox from customers where user_id = ${userId}`
    expect(isEncrypted(raw[0]!.legal_name)).toBe(true)
    expect(isEncrypted(raw[0]!.city)).toBe(true)
    expect(JSON.stringify(raw[0]!.known_emails)).not.toContain('gmail')
    expect(raw[0]!.mailbox).toBe('jordan.k7x2@mail.localhost')

    const c = await store.getCustomer(userId)
    expect(c).toMatchObject({ legalName: 'Jordan Lee', city: 'Oakland', knownEmails: [{ address: 'jordan@example.com', verifiedAt: null }] })
    expect((await store.findCustomerByMailbox('Jordan <JORDAN.k7x2@mail.localhost>'))?.userId).toBe(userId)
  })

  it('confirms known emails by token; only verified ones reach the profile', async () => {
    let p = await store.getProfile(userId)
    expect(p?.knownEmails).toEqual([])
    const { token } = await store.addKnownEmail(userId, 'jordan@example.com')
    expect(await store.confirmEmailToken('nope')).toBeNull()
    expect(await store.confirmEmailToken(token!)).toEqual({ userId, address: 'jordan@example.com' })
    p = await store.getProfile(userId)
    expect(p).toMatchObject({ userId, legalName: 'Jordan Lee', replyTo: 'jordan.k7x2@mail.localhost', knownEmails: ['jordan@example.com'], jurisdiction: 'us-ca', paused: false, firstLettersApprovedAt: null })
    expect((await store.addKnownEmail(userId, 'JORDAN@example.com')).alreadyVerified).toBe(true)
  })

  it('round-trips requests through transitions, scoped to the user', async () => {
    const r0 = newRequest('req-0000aaaa', '01advertising-inc', 'us-ca')
    await store.saveRequest(userId, r0)
    expect(await store.getRequest(userId, r0.ref)).toEqual(r0)
    const sent = transition(r0, { type: 'sent', at: 1_700_000_000_000 }).request
    await store.saveRequest(userId, sent)
    expect(await store.getRequest(userId, r0.ref)).toEqual(sent)
    expect(await store.getRequest('someone-else', r0.ref)).toBeNull()
    await store.ensureCustomer('someone-else')
    await expect(store.saveRequest('someone-else', sent)).rejects.toThrow(/another user/)
    expect(await store.seedRequests(userId, [newRequest('req-0000bbbb', '01advertising-inc', 'us-ca'), newRequest('req-0000cccc', '33across-inc', 'us-ca')])).toBe(1)
    expect((await store.listRequests(userId)).map((r) => r.ref).sort()).toEqual(['req-0000aaaa', 'req-0000cccc'])
  })

  it('stores messages encrypted, matches threads and tracks handling', async () => {
    const outId = await store.addMessage(userId, {
      ref: 'req-0000aaaa',
      direction: 'out',
      messageId: '<letter-1@mail.localhost>',
      mail: { from: 'jordan.k7x2@mail.localhost', to: 'privacy@01advertising.com', subject: 'CCPA request: Jordan Lee [req-0000aaaa]', text: 'Name: Jordan Lee' },
    })
    const ids = await store.sentMessageIds(userId)
    expect(ids.get('<letter-1@mail.localhost>')).toBe('req-0000aaaa')
    expect(ids.get('letter-1@mail.localhost')).toBe('req-0000aaaa')

    const inbound: InboundMail = {
      to: 'jordan.k7x2@mail.localhost',
      from: 'privacy@01advertising.com',
      subject: 'Re: CCPA request: Jordan Lee [req-0000aaaa]',
      text: 'We deleted Jordan Lee.',
      messageId: '<reply-1@01advertising.com>',
      inReplyTo: '<letter-1@mail.localhost>',
      references: ['<letter-1@mail.localhost>'],
      spf: 'pass',
      dkim: 'pass',
      receivedAt: Date.now() + 1000,
      raw: 'From: privacy@01advertising.com\r\nReferences: <letter-1@mail.localhost>\r\n <older@x>\r\n\r\nWe deleted Jordan Lee.',
    }
    const first = await store.addInbound(userId, { mail: inbound, ref: 'req-0000aaaa', authentic: true })
    expect(first.duplicate).toBe(false)
    expect(await store.addInbound(userId, { mail: inbound, ref: 'req-0000aaaa', authentic: true })).toEqual({ id: first.id, duplicate: true })

    const rows = await db.$client`select subject, text from messages where user_id = ${userId}`
    for (const r of rows) {
      expect(isEncrypted(r.subject)).toBe(true)
      expect(isEncrypted(r.text)).toBe(true)
    }
    const rawKey = (await db.$client`select raw_key from messages where id = ${first.id}`)[0]!.raw_key as string
    expect(files.get(rawKey)!.toString()).not.toContain('Jordan') // encrypted at rest

    const pending = await store.unhandledInbound(userId)
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ id: first.id, ref: 'req-0000aaaa', authentic: true })
    expect(pending[0]!.mail).toMatchObject({ text: 'We deleted Jordan Lee.', subject: inbound.subject, references: ['<letter-1@mail.localhost>', '<older@x>'], spf: 'pass', receivedAt: inbound.receivedAt, raw: inbound.raw })

    await store.markHandled(userId, first.id)
    expect(await store.unhandledInbound(userId)).toHaveLength(0)
    const listed = await store.listMessages(userId, { ref: 'req-0000aaaa' })
    expect(listed.map((m) => m.id)).toEqual([outId, first.id])
    expect((await store.lastOutbound(userId, 'req-0000aaaa'))?.messageId).toBe('<letter-1@mail.localhost>')
    // The mailbox reads the newest first, one message by its id, and a card's reply without loading any text.
    expect((await store.listMessages(userId, { newestFirst: true, limit: 1 })).map((m) => m.id)).toEqual([first.id])
    expect(await store.getMessage(userId, first.id)).toMatchObject({ id: first.id, text: 'We deleted Jordan Lee.' })
    expect(await store.getMessage('someone_else', first.id)).toBeNull()
    expect(await store.latestInboundId(userId, 'req-0000aaaa')).toBe(first.id)
    expect(await store.latestInboundId(userId, 'req-none')).toBeNull()
  })

  it('deletes only never-sent drafts of the named brokers', async () => {
    const u = 'user_drafts'
    const sent = transition(newRequest('req-0000dd01', 'broker-sent', 'us-ca'), { type: 'sent', at: Date.now() }).request
    await store.seedRequests(u, [newRequest('req-0000dd02', 'broker-draft', 'us-ca'), newRequest('req-0000dd03', 'broker-kept', 'us-ca'), sent])
    expect(await store.deleteDrafts(u, ['broker-draft', 'broker-sent'])).toBe(1)
    expect((await store.listRequests(u)).map((r) => r.brokerId).sort()).toEqual(['broker-kept', 'broker-sent'])
    expect(await store.deleteDrafts(u, [])).toBe(0)
  })

  it('records form runs with an encrypted screenshot', async () => {
    const png = Buffer.from('89504e47', 'hex')
    const id = await store.addFormRun(userId, 'req-0000aaaa', { outcome: 'submitted', finalUrl: 'https://x.example/done', screenshot: png.toString('base64'), notes: 'ok', steps: 7, model: 'm', seconds: 12.6 })
    const run = await store.getFormRun(userId, id)
    expect(run).toMatchObject({ outcome: 'submitted', seconds: 13, steps: 7 })
    expect(await store.readFile(run!.screenshotKey!)).toEqual(png)
  })

  it('keeps a run\'s evidence and cost; what was written from the broker\'s page is encrypted; one job key is one run', async () => {
    const result = {
      outcome: 'unconfirmed' as const, finalUrl: 'https://x.example/confirm?token=SECRET', screenshot: null, notes: 'Agent note: Jordan Lee saw nothing.', steps: 9, model: 'm', seconds: 40,
      kind: 'confirm' as const, confirmation: 'Thank you, Jordan Lee', filled: ['fullName', 'email'], submitPressed: true, missing: ['birth_date' as const], reason: 'confirmation_not_on_page', costUsd: 0.0421, promptTokens: 9000, completionTokens: 300,
    }
    const meta = { url: 'https://x.example/start?token=SECRET', jobKey: 'req-0000aaaa:confirm:3' }
    const id = await store.addFormRun(userId, 'req-0000aaaa', result, meta)
    // Two copies of one turn storing the same attempt: one row.
    expect(await store.addFormRun(userId, 'req-0000aaaa', result, meta)).toBe(id)
    expect(await store.getFormRun(userId, id)).toMatchObject({
      outcome: 'unconfirmed', kind: 'confirm', finalUrl: result.finalUrl, startUrl: meta.url, notes: result.notes, confirmation: result.confirmation,
      filled: ['fullName', 'email'], submitPressed: true, missing: ['birth_date'], reason: 'confirmation_not_on_page', costUsd: 0.0421,
    })
    const [row] = await db.$client`select notes, final_url, start_url, confirmation, cost_usd, prompt_tokens, completion_tokens from form_runs where id = ${id}`
    for (const col of ['notes', 'final_url', 'start_url', 'confirmation']) expect(isEncrypted(row![col]), col).toBe(true)
    expect(JSON.stringify(row)).not.toMatch(/SECRET|Jordan/)
    expect(row).toMatchObject({ cost_usd: 0.0421, prompt_tokens: 9000, completion_tokens: 300 })
    const mine = (await store.formAttempts(userId)).filter((a) => a.kind === 'confirm')
    expect(mine).toEqual([{ ref: 'req-0000aaaa', outcome: 'unconfirmed', at: expect.any(Number), kind: 'confirm', startUrl: meta.url, finalUrl: result.finalUrl, submitPressed: true, missing: ['birth_date'], reason: 'confirmation_not_on_page' }])
    // A run stored before notes were encrypted still reads back.
    await db.$client`update form_runs set notes = 'plain old note', final_url = 'https://x.example/old' where id = ${id}`
    expect(await store.getFormRun(userId, id)).toMatchObject({ notes: 'plain old note', finalUrl: 'https://x.example/old' })
  })

  it('stores what a people-search search and opt-out cost', async () => {
    const who = 'user_cost_test'
    await store.ensureCustomer(who)
    await store.addSiteResult(who, 'scan1', 'spokeo', { outcome: 'found', candidates: 1, notes: '', finalUrl: null, screenshot: null, steps: 12, costUsd: 0.061 })
    await store.addOptOutRun(who, 'lst1', { kind: 'opt_out', dryRun: false, result: { outcome: 'submitted', finalUrl: null, screenshot: null, notes: '', steps: 18, model: 'm', seconds: 60, costUsd: 0.12 } })
    expect((await db.$client`select steps, cost_usd from people_search_results where user_id = ${who}`)[0]).toEqual({ steps: 12, cost_usd: 0.061 })
    expect((await db.$client`select steps, cost_usd from people_search_opt_outs where user_id = ${who}`)[0]).toEqual({ steps: 18, cost_usd: 0.12 })
  })

  it('counts a profile\'s browser outages in a row, across forms and opt-outs, and passes over a job that merely hung', async () => {
    const who = 'user_outage_test'
    await store.ensureCustomer(who)
    const run = (outcome: 'failed' | 'unavailable', reason?: string) => ({ outcome, finalUrl: null, screenshot: null, notes: '', steps: 0, model: '', seconds: 1, ...(reason ? { reason } : {}) })
    const tick = () => new Promise((ok) => setTimeout(ok, 3))
    expect(await store.browserOutages(who)).toEqual({ outages: 0, lastAt: 0 })
    await store.addFormRun(who, 'req-out1', run('unavailable', 'model_error'))
    await tick()
    await store.addFormRun(who, 'req-out1', run('failed'))
    await tick()
    // Since the last run that reached a site: a form, an opt-out, and a job that hung (not our service being down).
    await store.addFormRun(who, 'req-out2', run('unavailable', 'unreachable'))
    await tick()
    await store.addOptOutRun(who, 'lst-out', { kind: 'opt_out', dryRun: false, result: run('unavailable') })
    await tick()
    await store.addFormRun(who, 'req-out3', run('unavailable', 'abandoned'))
    const o = await store.browserOutages(who)
    expect(o.outages).toBe(2)
    expect(Date.now() - o.lastAt).toBeLessThan(5000)
    expect((await store.formAttempts(who)).map((a) => a.reason)).toEqual(['model_error', null, 'unreachable', 'abandoned'])
    // Another profile's outages are not this one's.
    expect(await store.browserOutages('user_outage_other')).toEqual({ outages: 0, lastAt: 0 })
    await store.addFormRun(who, 'req-out1', run('failed'))
    expect((await store.browserOutages(who)).outages).toBe(0)
    // "Every browser was taken" as the latest outage is marked: a busy hour is waited out for less long.
    await tick()
    await store.addFormRun(who, 'req-out1', run('unavailable', 'queue_full'))
    expect(await store.browserOutages(who)).toMatchObject({ outages: 1, busy: true })
  })

  it('counts profiles over the cap for the operator from the spend ledger, the one record the caps go by', async () => {
    const who = 'user_spend_test'
    await store.ensureCustomer(who)
    const base = { finalUrl: null, screenshot: null, notes: '', steps: 1, model: 'm', seconds: 1 }
    // What a run cost is kept with the run for the per-broker report. It is not what the caps are counted from:
    await store.addFormRun(who, 'req-sp1', { ...base, outcome: 'failed', costUsd: 100 })
    expect(await store.spentSince(who, 0)).toBe(0)
    // the ledger is (every browser run and every model run of a turn is written there once).
    expect(await store.addBrowserSpend(who, 'form', { ...base, outcome: 'failed', costUsd: 1.25 }, { ref: 'req-sp1' })).toBeCloseTo(1.25, 6)
    await store.addBrowserSpend(who, 'opt_out', { ...base, outcome: 'submitted', costUsd: 0.75 }, { ref: 'lst-sp' })
    await store.addSpend(who, { kind: 'turn', model: 'm', usd: 1.5, steps: 3 })
    expect(await store.spentSince(who, 0)).toBeCloseTo(3.5, 6)
    expect(await store.spentSince(who, Date.now() + 1000)).toBe(0)
    expect(await store.spentSince('user_spend_nobody', 0)).toBe(0)
    const before = (await store.removalHealth({ monthUsd: 1000, yearUsd: 1000 })).overCap
    expect((await store.removalHealth({ monthUsd: 3, yearUsd: 1000 })).overCap).toBe((before ?? 0) + 1)
    // Asked for without caps, nobody is counted; a cap of 0 is switched off.
    expect((await store.removalHealth()).overCap).toBeUndefined()
    expect((await store.removalHealth({ monthUsd: 0, yearUsd: 0 })).overCap).toBe(0)
    // A long outage is on the report too.
    await store.addEvent(who, { actor: 'system', kind: 'browser_outage', ref: null, summary: 'x' })
    expect((await store.removalHealth()).outageAlerts).toBeGreaterThanOrEqual(1)
  })

  it('a stuck request keeps its reason and the broker\'s links (encrypted), and is on the operator\'s list with its last run', async () => {
    const who = 'user_stuck_test'
    await store.ensureCustomer(who)
    const asked = transition(transition(newRequest('req-0000ssss', 'stuck-broker', 'us-ca'), { type: 'sent', at: 1000 }).request, { type: 'reply', at: 2000, kind: 'verify_link', links: ['https://stuck-broker.example/confirm?t=SECRET'] }).request
    await store.saveRequest(who, asked)
    expect(await store.getRequest(who, asked.ref)).toMatchObject({ state: 'verify_needed', links: ['https://stuck-broker.example/confirm?t=SECRET'], retryFrom: 2000 })
    const [raw] = await db.$client`select links from requests where ref = ${asked.ref}`
    expect(JSON.stringify(raw)).not.toContain('SECRET')
    await store.addFormRun(who, asked.ref, { outcome: 'failed', finalUrl: 'https://stuck-broker.example/expired', screenshot: Buffer.from('89504e47', 'hex').toString('base64'), notes: 'The page says this link no longer works.', steps: 0, model: 'm', seconds: 3, kind: 'confirm', reason: 'link_expired', costUsd: 0 })
    await store.saveRequest(who, transition(asked, { type: 'stuck', at: 3000, reason: 'verify_failed' }).request)
    expect(await store.getRequest(who, asked.ref)).toMatchObject({ state: 'stuck', stuckReason: 'verify_failed' })
    const stuck = (await store.stuckRequests()).filter((s) => s.brokerId === 'stuck-broker')
    expect(stuck).toMatchObject([{ userId: who, ref: asked.ref, reason: 'verify_failed', lastRun: { outcome: 'failed', reason: 'link_expired', notes: 'The page says this link no longer works.', screenshotKey: expect.any(String) } }])
    const health = (await store.removalHealth()).brokers.find((b) => b.brokerId === 'stuck-broker')!
    expect(health).toMatchObject({ states: { stuck: 1 }, stuckWhy: { verify_failed: 1 } })
    // Re-queued by the operator: back to waiting for the link, and off the list.
    await store.saveRequest(who, transition((await store.getRequest(who, asked.ref))!, { type: 'retry', at: 4000 }).request)
    expect(await store.getRequest(who, asked.ref)).toMatchObject({ state: 'verify_needed', retryFrom: 4000 })
    expect((await store.getRequest(who, asked.ref))!.stuckReason).toBeUndefined()
    expect((await store.stuckRequests()).filter((s) => s.brokerId === 'stuck-broker')).toEqual([])
  })

  it('sums up how removal goes per broker, with nobody named', async () => {
    const other = 'user_health_test'
    const r = { ...newRequest('req-0000hhhh', 'health-broker', 'us-ca', 'form'), state: 'form_needed' as const }
    await store.ensureCustomer(other)
    await store.saveRequest(other, r)
    for (const outcome of ['failed', 'captcha_failed', 'failed'] as const) await store.addFormRun(other, r.ref, { outcome, finalUrl: null, screenshot: null, notes: 'Jordan Lee', steps: 1, model: 'm', seconds: 1, costUsd: 0.05 })
    await store.addEvent(other, { actor: 'agent', kind: 'letter_failed', ref: r.ref, summary: 'x' })
    expect((await store.formAttempts(other)).map((a) => a.outcome)).toEqual(['failed', 'captcha_failed', 'failed'])
    const health = await store.removalHealth()
    // What the form runs cost is summed per broker, so the operator sees where the money goes.
    expect(health.brokers.find((b) => b.brokerId === 'health-broker')).toEqual({ brokerId: 'health-broker', states: { form_needed: 1 }, forms: { failed: 2, captcha_failed: 1 }, mail: { letter_failed: 1 }, lastFormAt: expect.any(Number), formCostUsd: 0.15 })
    expect(JSON.stringify(health)).not.toMatch(/Jordan|user_/)
  })

  it('leaves alone what fails for everyone, until a week passes or it works', async () => {
    const run = async (n: number, broker: string, outcome: 'failed' | 'submitted' | 'unavailable', model = 'm', kind: 'form' | 'confirm' = 'form') => {
      const r = newRequest(`req-dead-${broker}-${n}`, broker, 'us-ca', 'form')
      await store.ensureCustomer(`dead_user_${n}`)
      await store.saveRequest(`dead_user_${n}`, r)
      await store.addFormRun(`dead_user_${n}`, r.ref, { outcome, finalUrl: null, screenshot: null, notes: '', steps: 1, model, seconds: 1, kind })
      await new Promise((ok) => setTimeout(ok, 2))
    }
    for (let n = 0; n < 4; n++) await run(n, 'dead-form', 'failed')
    for (let n = 0; n < 4; n++) await run(n, 'outage', 'failed', '')
    // Our own outages, and confirmation links that failed, say nothing about a broker's form.
    for (let n = 0; n < 4; n++) await run(n, 'our-outage', 'unavailable')
    for (let n = 0; n < 4; n++) await run(n, 'bad-links', 'failed', 'm', 'confirm')
    for (let n = 0; n < 3; n++) await run(n, 'unlucky', 'failed')
    expect((await store.deadEnds()).brokers.size).toBe(0) // nothing has worked since: it may be us
    await run(9, 'works', 'submitted')
    expect([...(await store.deadEnds()).brokers]).toEqual(['dead-form'])
    expect((await store.deadEnds(Date.now() + 8 * 86_400_000)).brokers.size).toBe(0)
    await run(5, 'dead-form', 'submitted')
    expect((await store.deadEnds()).brokers.size).toBe(0)
    await store.ensureCustomer('dead_user')
    for (const [i, outcome] of (['failed', 'captcha_failed', 'blocked', 'failed'] as const).entries()) await store.addSiteResult('dead_user', `scan${i}`, 'dead-site', { outcome, candidates: 0, notes: '', finalUrl: null, screenshot: null })
    // Searches our own side could not run say nothing about the site.
    for (let i = 0; i < 4; i++) await store.addSiteResult('dead_user', `out${i}`, 'healthy-site', { outcome: 'failed', candidates: 0, notes: '', finalUrl: null, screenshot: null, reason: 'unreachable' })
    await store.addSiteResult('dead_user', 'scan9', 'good-site', { outcome: 'none', candidates: 0, notes: '', finalUrl: null, screenshot: null })
    expect([...(await store.deadEnds()).sites]).toEqual(['dead-site'])
  })

  it('tasks, events, wakes and push tokens', async () => {
    const taskId = await store.addTask(userId, { ref: 'req-0000aaaa', kind: 'question', title: 'Q', body: 'B', options: ['Yes', 'No'] })
    expect(tasksCreated).toContain(taskId)
    expect(await store.listTasks(userId, 'open')).toMatchObject([{ id: taskId, options: ['Yes', 'No'], status: 'open' }])
    expect(await store.resolveTask(userId, taskId, 'Yes')).toMatchObject({ status: 'done' })
    // A second answer to the same card changes nothing and says so.
    expect(await store.resolveTask(userId, taskId, 'No')).toBeNull()
    // Read as the app reads it: the answer is encrypted at rest.
    expect((await store.taskAnswer(userId, taskId))!.answer).toBe('Yes')
    expect((await db.$client`select answer from tasks where id = ${taskId}`)[0]!.answer).not.toBe('No')

    await store.addEvent(userId, { actor: 'agent', kind: 'sent', ref: 'req-0000aaaa', summary: 'Sent', data: { a: 1 } })
    expect((await store.listEvents(userId, { ref: 'req-0000aaaa' }))[0]).toMatchObject({ actor: 'agent', kind: 'sent', summary: 'Sent' })

    const at = Date.now() + 86_400_000
    await store.scheduleWake(userId, at, { type: 'deadline', ref: 'req-0000aaaa' })
    expect(wakes).toEqual([{ userId, at, trigger: { type: 'deadline', ref: 'req-0000aaaa' } }])
    expect((await store.getCustomer(userId))?.nextAgentRunAt).toBe(at)
    await store.scheduleWake(userId, at + 1000, { type: 'tick' })
    expect((await store.getCustomer(userId))?.nextAgentRunAt).toBe(at) // keeps the earliest

    await store.addPushToken(userId, 'ExponentPushToken[abc]', 'ios')
    await store.addPushToken(userId, 'ExponentPushToken[abc]', 'android')
    expect(await store.listPushTokens(userId)).toEqual([{ token: 'ExponentPushToken[abc]', platform: 'android' }])
    // Another login cannot take this phone off; its own login can.
    await store.removePushToken('someone_else', 'ExponentPushToken[abc]')
    expect(await store.listPushTokens(userId)).toHaveLength(1)
    await store.removePushToken(userId, 'ExponentPushToken[abc]')
    expect(await store.listPushTokens(userId)).toEqual([])
    await store.addPushToken(userId, 'ExponentPushToken[abc]', 'ios')
    await store.removePushTokens(['ExponentPushToken[abc]'])
    expect(await store.listPushTokens(userId)).toEqual([])
  })

  it('throws on scheduleWake without a scheduler', async () => {
    const bare = createStore(db, { cipher: createCipher(KEY) })
    await expect(bare.scheduleWake(userId, Date.now(), { type: 'tick' })).rejects.toThrow(/no scheduler/)
  })

  it('households: one check decides cross-profile access; seats hold under concurrency; a profile joins one household', async () => {
    const hh = await store.createHousehold({ name: 'The Lees', plan: 'family', seats: 3, ownerProfileId: 'u_owner' })
    const [raw] = await db.$client`select name from households where id = ${hh.id}`
    expect(isEncrypted(raw!.name)).toBe(true)
    expect((await store.getHousehold(hh.id))?.name).toBe('The Lees')
    await expect(store.createHousehold({ name: 'x', plan: 'family', seats: 4, ownerProfileId: 'u_owner' })).rejects.toThrow(/already_in_household/)

    const kid = newProfileId()
    await store.addDependent({ householdId: hh.id, profileId: kid, relationship: 'child', createdBy: 'u_owner' })
    expect(await store.canManageDependent('u_owner', kid)).toBe(true)
    expect(await store.canManageDependent('u_stranger', kid)).toBe(false)
    expect(await store.canManageDependent('u_owner', 'u_owner')).toBe(false)

    // Two concurrent seat grabs for the last seat: exactly one wins.
    const results = await Promise.allSettled([
      store.addDependent({ householdId: hh.id, profileId: newProfileId(), relationship: 'child', createdBy: 'u_owner' }),
      store.addInvite({ householdId: hh.id, email: 'a@example.com', role: 'member', tokenHash: 'h'.repeat(64), expiresAt: Date.now() + 1e6, invitedBy: 'u_owner' }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(String((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason)).toMatch(/seats_full/)

    // A member (not admin) never manages the dependent; a removed dependent is unreachable for everyone.
    const other = await store.createHousehold({ name: 'Other', plan: 'family', seats: 4, ownerProfileId: 'u_other' })
    const tok = 'f'.repeat(64)
    await store.addInvite({ householdId: other.id, email: 'm@example.com', role: 'member', tokenHash: tok, expiresAt: Date.now() + 1e6, invitedBy: 'u_other' })
    expect(await store.acceptInvite(tok, 'u_member')).toBe(other.id)
    await expect(store.acceptInvite(tok, 'u_member2')).rejects.toThrow(/invalid_invite/)
    const kid2 = newProfileId()
    await store.addDependent({ householdId: other.id, profileId: kid2, relationship: 'child', createdBy: 'u_other' })
    expect(await store.canManageDependent('u_member', kid2)).toBe(false)
    expect(await store.canManageDependent('u_other', kid2)).toBe(true)
    expect(await store.markDependentRemoved(other.id, kid2)).toBe(true)
    expect(await store.canManageDependent('u_other', kid2)).toBe(false)
    expect(await store.membershipOf(kid2)).toBeNull()
  })
})
