// Long jobs: a turn is never started a second time while it is still running, a job whose worker died is handed out
// again, and the retention run deletes what it says it deletes. Needs DATABASE_URL.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AgentTrigger, BrowserClient, Me } from '@sepia/contracts'
import { closeDb, createDb } from '@sepia/db'
import { createTestDatabase } from '@sepia/db/testing'
import { transition } from '@sepia/core'
import { collectUnhandled, createInboundCopies, sesObjectOf } from '../src/inbound-copy.ts'
import { BROKERS } from '../src/views.ts'
import { createJobs, HEARTBEAT_SECONDS, QUEUES, SCAN_EXPIRE_SECONDS, TURN_EXPIRE_SECONDS } from '../src/jobs.ts'
import { createLogger } from '../src/log.ts'
import { runRetention } from '../src/retention.ts'
import { runAgentTurn, runScanOnce, withLock } from '../src/runtime.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const DAY = 86_400_000
const noBrowser: BrowserClient = {
  fill: async () => ({ outcome: 'failed', finalUrl: null, screenshot: null, notes: 'no browser in this test', steps: 0, model: '', seconds: 0 }),
  search: async () => ({ outcome: 'failed', candidates: [], finalUrl: null, screenshot: null, notes: 'no browser in this test', steps: 0, model: '', seconds: 0 }),
}

describe.skipIf(!DATABASE_URL)('one turn per customer, however long it runs', () => {
  let h: Harness
  let userId: string
  beforeAll(async () => {
    h = await setup('dev', { browser: noBrowser })
    await h.signIn('tess@example.com')
    userId = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Tess Lee', jurisdiction: 'us-ca' })
    await h.call('POST', '/api/onboarding/authorize', { signedName: 'Tess Lee', agree: true })
    await h.call('POST', '/api/onboarding/approve')
    await h.waitForTurn((t) => t.userId === userId)
  })
  afterAll(async () => {
    await h?.close()
  })

  it('a second start for the same customer does nothing while the first turn is still working', async () => {
    const started: AgentTrigger[] = []
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const real = h.deps.agent
    h.deps.agent = {
      runTurn: async (id, trigger) => {
        started.push(trigger)
        await gate
        return { userId: id, trigger, toolCalls: [], model: '', costUsd: null, nextWakeAt: null }
      },
    }
    try {
      // The long turn (a web form can take 14 minutes; five may be due).
      const first = runAgentTurn(h.deps, { userId, trigger: { type: 'tick' } })
      while (!started.length) await new Promise((r) => setTimeout(r, 10))

      // What the queue used to do after 15 minutes: hand the same customer to another worker.
      await runAgentTurn(h.deps, { userId, trigger: { type: 'tick' } })
      await runAgentTurn(h.deps, { userId, trigger: { type: 'inbound', messageId: 'msg_new' } })
      expect(started).toHaveLength(1)

      // New mail that arrived meanwhile is not dropped: its turn is queued again for a few minutes later.
      const queued = (await h.deps.jobs.boss.findJobs<{ trigger: AgentTrigger }>(QUEUES.turn, { key: userId, limit: 50 })).filter((j) => (j as { state?: string }).state === 'created')
      expect(queued.map((j) => j.data.trigger)).toEqual([{ type: 'inbound', messageId: 'msg_new' }])
      expect(queued[0]!.startAfter.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000)

      // Another customer is not held up by this one.
      await runAgentTurn(h.deps, { userId: 'someone-else', trigger: { type: 'tick' } })

      release()
      await first
      // Once the turn is over the customer can be worked on again.
      const again = runAgentTurn(h.deps, { userId, trigger: { type: 'tick' } })
      await again
      expect(started).toHaveLength(2)
    } finally {
      release()
      h.deps.agent = real
    }
  })

  it('a turn that throws frees the customer for the retry', async () => {
    const real = h.deps.agent
    let calls = 0
    h.deps.agent = {
      runTurn: async (id, trigger) => {
        if (++calls === 1) throw new Error('model provider down')
        return { userId: id, trigger, toolCalls: [], model: '', costUsd: null, nextWakeAt: null }
      },
    }
    try {
      await expect(runAgentTurn(h.deps, { userId, trigger: { type: 'tick' } })).rejects.toThrow('model provider down')
      await runAgentTurn(h.deps, { userId, trigger: { type: 'tick' } })
      expect(calls).toBe(2)
    } finally {
      h.deps.agent = real
    }
  })

  it('when the lock is lost (its connection dropped), the turn is told to stop before its next step, and no second one starts beside it', async () => {
    const sql = h.deps.db.$client
    const key = `sepia-turn:${userId}`
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    let steps = 0
    let stoppedAtStep: number | null = null
    let finish!: () => void
    const stillReturning = new Promise<void>((r) => (finish = r))
    // A turn as the real runner works: step after step, asking before each one whether it must stop.
    const first = withLock(
      h.deps,
      key,
      async (signal) => {
        for (;;) {
          if (signal.aborted) break
          steps++
          await sleep(20)
        }
        stoppedAtStep = steps
        await stillReturning // a browser call that was already in flight
      },
      50,
    )
    while (steps < 2) await sleep(10)
    const holder = await sql<{ pid: number }[]>`select pid from pg_locks where locktype = 'advisory' and granted and ((classid::bigint << 32) | objid::bigint) = hashtextextended(${key}, 0)`
    expect(holder).toHaveLength(1)
    // The database drops the connection that holds the lock (an outage, a failover). Postgres frees the lock at once.
    await sql`select pg_terminate_backend(${holder[0]!.pid})`
    while (stoppedAtStep === null) await sleep(10)
    const stepsWhenStopped = steps
    const [free] = await sql.begin((tx) => tx<{ free: boolean }[]>`select pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) as free`)
    expect(free!.free).toBe(true)

    // The queue's retry arrives while the first turn has not returned yet. It must not start, lock or no lock.
    let second = 0
    expect(await withLock(h.deps, key, async () => void second++, 50)).toBe(false)
    await sleep(100)
    expect(steps).toBe(stepsWhenStopped) // and the first turn took no further step
    finish()
    expect(await first).toBe(true)
    // Once it has really returned, the customer can be worked on again.
    expect(await withLock(h.deps, key, async () => void second++, 50)).toBe(true)
    expect(second).toBe(1)
  })

  it('hands every turn the signal that says "stop": the lock was lost', async () => {
    const real = h.deps.agent
    let got: AbortSignal | undefined
    h.deps.agent = {
      runTurn: async (id, trigger, opts) => {
        got = opts?.signal
        return { userId: id, trigger, toolCalls: [], model: '', costUsd: null, nextWakeAt: null }
      },
    }
    try {
      await runAgentTurn(h.deps, { userId, trigger: { type: 'tick' } })
      expect(got).toBeInstanceOf(AbortSignal)
      expect(got!.aborted).toBe(false)
    } finally {
      h.deps.agent = real
    }
  })

  it('turns and scans prove they are alive with a heartbeat instead of a 15 minute limit', async () => {
    const boss = h.deps.jobs.boss
    expect(await boss.getQueue(QUEUES.turn)).toMatchObject({ policy: 'singleton', expireInSeconds: TURN_EXPIRE_SECONDS, heartbeatSeconds: HEARTBEAT_SECONDS, retryLimit: 2 })
    expect(await boss.getQueue(QUEUES.scan)).toMatchObject({ policy: 'singleton', expireInSeconds: SCAN_EXPIRE_SECONDS, heartbeatSeconds: HEARTBEAT_SECONDS, retryLimit: 2 })
    expect(TURN_EXPIRE_SECONDS).toBeGreaterThanOrEqual(6 * 3600)
  })
})

describe.skipIf(!DATABASE_URL)('queues across releases and crashes', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>
  const log = createLogger({}, 'error')
  beforeAll(async () => {
    db = await createTestDatabase(DATABASE_URL!)
  })
  afterAll(async () => {
    await db?.drop()
  })

  it('a queue created by an older release gets today\'s limits on the next start', async () => {
    const old = createJobs(db.url, log)
    await old.start()
    // What production has today: the turn queue as the first release created it.
    await old.boss.updateQueue(QUEUES.turn, { expireInSeconds: 15 * 60, heartbeatSeconds: null })
    await old.boss.updateQueue(QUEUES.scan, { retryLimit: 0, expireInSeconds: 60 * 60, heartbeatSeconds: null })
    expect(await old.boss.getQueue(QUEUES.turn)).toMatchObject({ expireInSeconds: 900 })
    await old.stop()

    const jobs = createJobs(db.url, log)
    await jobs.start()
    expect(await jobs.boss.getQueue(QUEUES.turn)).toMatchObject({ expireInSeconds: TURN_EXPIRE_SECONDS, heartbeatSeconds: HEARTBEAT_SECONDS })
    expect(await jobs.boss.getQueue(QUEUES.scan)).toMatchObject({ retryLimit: 2, heartbeatSeconds: HEARTBEAT_SECONDS })
    await jobs.stop()
  })

  it('a scan whose worker died (no heartbeat) is handed out again, not left as failed', async () => {
    const jobs = createJobs(db.url, log)
    await jobs.start()
    const boss = jobs.boss
    const id = await jobs.enqueueScan({ userId: 'u1', scanId: 'scan_1', siteIds: ['spokeo'], audit: true })
    const [taken] = await boss.fetch(QUEUES.scan)
    expect(taken!.id).toBe(id)
    // The API restarts here: the job stays "active" in the table and nothing refreshes its heartbeat any more.
    const conn = createDb(db.url, { max: 1 })
    const sql = conn.$client
    try {
      await sql`update pgboss.job set heartbeat_on = now() - interval '5 minutes' where id = ${id}`
      await boss.supervise(QUEUES.scan)
      const [row] = await sql`select state, retry_count from pgboss.job where id = ${id}`
      expect(row).toMatchObject({ state: 'retry' })
      await sql`update pgboss.job set start_after = now() where id = ${id}`
      const [again] = await boss.fetch<{ scanId: string }>(QUEUES.scan)
      expect(again).toMatchObject({ id, data: { scanId: 'scan_1' } })
    } finally {
      await closeDb(conn)
      await jobs.stop()
    }
  })
})

describe.skipIf(!DATABASE_URL)('the retention run', () => {
  let h: Harness
  let userId: string
  beforeAll(async () => {
    h = await setup('dev', { browser: noBrowser, env: { RETENTION_REJECTED_LISTING_DAYS: '7', RETENTION_RESULTS_SCREENSHOT_DAYS: '30' } })
    await h.signIn('uma@example.com')
    userId = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Uma Reyes', jurisdiction: 'us-ca' })
  })
  afterAll(async () => {
    await h?.close()
  })
  const onDisk = (key: string) => existsSync(join(h.deps.env.filesDir, key))
  const PNG = Buffer.from('not really a png').toString('base64')
  const details = { name: 'Uma Reyes', age: 63, locations: ['Reno, NV'], relatives: ['Ines Reyes'], phones: ['555-0199'], reasons: ['Same name'] }

  it('"not me" deletes the details and picture at once; after 7 days the link and run records go; results screenshots after 30', async () => {
    const { store } = h.deps
    const scanId = await store.createScan(userId, { trigger: 'manual', mode: 'dry_run', sitesTotal: 1 })
    await store.updateScan(userId, scanId, { status: 'done', finishedAt: Date.now() })
    const resultId = await store.addSiteResult(userId, scanId, 'spokeo', { outcome: 'found', candidates: 2, notes: 'n', finalUrl: 'https://www.spokeo.com/Uma-Reyes', screenshot: PNG })
    const stranger = (await store.upsertListing(userId, { siteId: 'spokeo', listingUrl: 'https://www.spokeo.com/Uma-Reyes/Nevada/Reno/p9', verdict: 'possible', details, screenshot: PNG, scanId, now: Date.now() })).listing
    const mine = (await store.upsertListing(userId, { siteId: 'spokeo', listingUrl: 'https://www.spokeo.com/Uma-Reyes/California/Napa/p1', verdict: 'match', details, screenshot: PNG, scanId, now: Date.now() })).listing
    await store.approveListing(userId, mine.id, true)
    // The customer taps "No, that's not me".
    expect((await h.call('POST', `/api/people-search/listings/${stranger.id}/confirm`, { isMe: false })).status).toBe(200)
    const resultShot = (await store.latestSiteResults(userId))[0]!.screenshotKey!
    // What described the stranger goes at once: the details and the picture. Only keyed digests of their phone and
    // relatives stay, so their other listings are not taken for the customer's.
    expect(onDisk(stranger.screenshotKey!)).toBe(false)
    expect(onDisk(mine.screenshotKey!) && onDisk(resultShot)).toBe(true)
    // (The fixture's seven-digit phone number is too short to be anyone's key; the relative's name is one.)
    const digests = { phones: [], relatives: [expect.stringMatching(/^[0-9a-f]{64}$/)] }
    expect(await store.getListing(userId, stranger.id)).toMatchObject({ status: 'rejected', name: '', relatives: [], phones: [], locations: [], screenshotKey: null, notMine: digests })

    // The same day the row still has its link: a wrong tap can be taken back, and the next scan reads the listing again.
    expect(await runRetention(h.deps, Date.now())).toMatchObject({ rejectedListings: 0, resultScreenshots: 0, files: 0 })
    expect((await store.getListing(userId, stranger.id))!.listingUrl).toBe('https://www.spokeo.com/Uma-Reyes/Nevada/Reno/p9')

    // Eight days on: the link and the run records go too; the digests stay. The customer's own listing is untouched.
    expect(await runRetention(h.deps, Date.now() + 8 * DAY)).toMatchObject({ rejectedListings: 1, resultScreenshots: 0, files: 0 })
    expect(await store.getListing(userId, stranger.id)).toMatchObject({ status: 'rejected', name: '', relatives: [], phones: [], locations: [], listingUrl: '', screenshotKey: null, notMine: digests })
    expect(await store.getListing(userId, mine.id)).toMatchObject({ name: 'Uma Reyes', relatives: ['Ines Reyes'], screenshotKey: mine.screenshotKey })
    expect(onDisk(mine.screenshotKey!)).toBe(true)
    // Nothing about it comes out of the API or the export any more, and it cannot be "confirmed" back to life.
    const report = (await h.call<{ sites: { listings: { id: string }[] }[] }>('GET', '/api/people-search')).json
    expect(report.sites.flatMap((s) => s.listings).map((l) => l.id)).toEqual([mine.id])
    expect((await h.call('POST', `/api/people-search/listings/${stranger.id}/confirm`, { isMe: true })).status).toBe(404)
    expect((await store.getListing(userId, stranger.id))!.status).toBe('rejected')

    // Thirty-one days on: the results-page screenshot goes; that the site was searched stays.
    expect(await runRetention(h.deps, Date.now() + 31 * DAY)).toMatchObject({ rejectedListings: 0, resultScreenshots: 1, files: 1 })
    expect(onDisk(resultShot)).toBe(false)
    expect((await store.latestSiteResults(userId)).find((r) => r.id === resultId)).toMatchObject({ outcome: 'found', screenshotKey: null })
    // A second run finds nothing left to do.
    expect(await runRetention(h.deps, Date.now() + 31 * DAY)).toMatchObject({ rejectedListings: 0, resultScreenshots: 0, files: 0 })
  })

  it('removes ended sessions and used-up sign-in links, and keeps the devices those sessions registered', async () => {
    const sql = h.deps.db.$client
    await h.call('POST', '/api/push-token', { token: 'ExponentPushToken[uma-phone]', platform: 'ios' })
    await h.callAs(null, 'POST', '/api/auth/sign-in/magic-link', { email: 'never-clicked@example.com', callbackURL: 'http://localhost:8081/' })
    expect((await sql`select count(*)::int as n from verification where value like '%never-clicked@example.com%'`)[0]!.n).toBe(1)
    // Time passes: the link's 15 minutes are over and the session ran out.
    await sql`update verification set expires_at = now() - interval '1 minute'`
    await sql`update session set expires_at = now() - interval '1 minute' where user_id = ${userId}`

    const counts = await runRetention(h.deps, Date.now())
    expect(counts.sessions).toBeGreaterThanOrEqual(1)
    expect(counts.signInLinks).toBeGreaterThanOrEqual(1)
    expect((await sql`select count(*)::int as n from verification where value like '%never-clicked@example.com%'`)[0]!.n).toBe(0)
    expect((await sql`select count(*)::int as n from session where user_id = ${userId}`)[0]!.n).toBe(0)
    // The phone still hears about a card that needs an answer: only signing out ends that (security.test.ts).
    expect((await h.deps.store.listPushTokens(userId)).map((t) => t.token)).toEqual(['ExponentPushToken[uma-phone]'])
  })

  it('a scan runs once: a retry that overlaps the first run, or comes after it finished, does nothing', async () => {
    const { store } = h.deps
    const SITE = 'spokeo'
    const searches: string[] = []
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const real = h.deps.browser
    h.deps.browser = {
      fill: real.fill,
      search: async (req) => {
        searches.push(req.url)
        await gate
        return { outcome: 'none', candidates: [], finalUrl: req.url, screenshot: null, notes: '', steps: 1, model: '', seconds: 1 }
      },
    }
    try {
      const scanId = await store.createScan(userId, { trigger: 'audit', mode: 'dry_run', sitesTotal: 1 })
      const job = { userId, scanId, siteIds: [SITE], audit: true }
      const first = runScanOnce(h.deps, job)
      while (!searches.length) await new Promise((r) => setTimeout(r, 10))
      // The queue lost track of the first run and hands the scan out again while it is still searching.
      await runScanOnce(h.deps, job)
      expect(searches).toHaveLength(1)
      release()
      await first
      expect(await store.scanStatus(userId, scanId)).toBe('done')
      // And once more after it is done.
      await runScanOnce(h.deps, job)
      expect(searches).toHaveLength(1)
    } finally {
      release()
      h.deps.browser = real
    }
  })

  it('a scan left "running" with no job behind it is marked failed; one still queued is left alone', async () => {
    const { store, jobs } = h.deps
    const dead = await store.createScan(userId, { trigger: 'audit', mode: 'dry_run', sitesTotal: 3 })
    const queued = await store.createScan(userId, { trigger: 'audit', mode: 'dry_run', sitesTotal: 3 })
    await jobs.boss.send(QUEUES.scan, { userId: 'other-user', scanId: queued }, { singletonKey: 'other-user', startAfter: new Date(Date.now() + DAY) })
    const counts = await runRetention(h.deps, Date.now() + 7 * 3_600_000)
    expect(counts.staleScans).toBe(1)
    const rows = await h.deps.db.$client`select id, status from people_search_scans where id in (${dead}, ${queued})`
    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({ [dead]: 'failed', [queued]: 'running' })
  })
})

describe('the second copy of inbound mail (Amazon\'s original)', () => {
  const notification = (action: Record<string, unknown>) => ({ Type: 'Notification', Message: JSON.stringify({ notificationType: 'Received', receipt: { action } }) })

  it('finds the original a notification points at, only in our own inbound bucket', () => {
    expect(sesObjectOf(notification({ type: 'S3', bucketName: 'sepia-inbound', objectKey: 'inbound/abc123' }), 'sepia-inbound')).toBe('inbound/abc123')
    expect(sesObjectOf(notification({ type: 'S3', bucketName: 'someone-elses-bucket', objectKey: 'inbound/abc123' }), 'sepia-inbound')).toBeNull()
    expect(sesObjectOf(notification({ type: 'SNS' }), 'sepia-inbound')).toBeNull()
    expect(sesObjectOf({ Type: 'SubscriptionConfirmation', Message: 'x' }, 'sepia-inbound')).toBeNull()
    expect(sesObjectOf({ Type: 'Notification', Message: 'not json' }, 'sepia-inbound')).toBeNull()
    expect(sesObjectOf('raw text', 'sepia-inbound')).toBeNull()
  })

  it('exists only where mail arrives through SES', async () => {
    expect(createInboundCopies({ MAIL_DRIVER: 'mailpit', SES_INBOUND_BUCKET: 'b' })).toBeNull()
    expect(createInboundCopies({ MAIL_DRIVER: 'ses' })).toBeNull()
    const deleted: string[] = []
    const copies = createInboundCopies({ MAIL_DRIVER: 'ses', SES_INBOUND_BUCKET: 'sepia-inbound' }, async (bucket, key) => void deleted.push(`${bucket}/${key}`))!
    expect(await copies.remove(notification({ type: 'S3', bucketName: 'sepia-inbound', objectKey: 'inbound/abc123' }))).toBe(true)
    expect(await copies.remove(notification({ type: 'S3', bucketName: 'other', objectKey: 'inbound/zzz' }))).toBe(false)
    expect(deleted).toEqual(['sepia-inbound/inbound/abc123'])
  })
})

describe.skipIf(!DATABASE_URL)('inbound webhook: the original is deleted once the mail is handled', () => {
  let h: Harness
  const removed: unknown[] = []
  /** Amazon's inbound bucket: what SES wrote and the API has not deleted yet. */
  const bucket = new Map<string, { at: number; raw: string }>()
  let failHandling = false
  beforeAll(async () => {
    h = await setup('dev')
    h.deps.inboundCopies = {
      remove: async (body) => (removed.push(body), true),
      leftBehind: async (before, limit) => [...bucket].filter(([, o]) => o.at < before).map(([key, o]) => ({ key, at: o.at })).sort((a, b) => a.at - b.at).slice(0, limit),
      read: async (key) => {
        const o = bucket.get(key)
        if (o?.raw === 'unreadable') throw new Error('S3 is not answering')
        return o ? Buffer.from(o.raw) : null
      },
      removeKey: async (key) => void bucket.delete(key),
    }
    const realAdd = h.deps.store.addInbound.bind(h.deps.store)
    h.deps.store.addInbound = async (...args) => {
      if (failHandling) throw new Error('database unavailable')
      return realAdd(...args)
    }
  })
  afterAll(async () => {
    await h?.close()
  })

  it('after storing it, after dropping mail for nobody, and never when handling failed', async () => {
    await h.signIn('vic@example.com')
    const userId = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Vic Lee', jurisdiction: 'us-ca' })
    await h.call('POST', '/api/onboarding/authorize', { signedName: 'Vic Lee', agree: true })
    const mailbox = (await h.deps.store.getCustomer(userId))!.mailbox!
    const mail = (to: string, id: string) => ({ to, from: 'x@unknown.example', subject: 'hi', text: 'hi', messageId: id, references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: 'raw' })
    const post = (m: unknown) => h.callAs(null, 'POST', '/api/inbound/ses', { mails: [m] })

    expect((await post(mail(mailbox, '<c1@x>'))).json).toMatchObject({ stored: 1 })
    expect(removed).toHaveLength(1)
    // Mail for an address nobody has is not kept by us, so it is not kept at Amazon either.
    expect((await post(mail('nobody@mail.localhost', '<c2@x>'))).json).toMatchObject({ received: 1, stored: 0 })
    expect(removed).toHaveLength(2)

    // Storing failed: answer 500 so Amazon delivers again, and leave the original where it is.
    failHandling = true
    expect((await post(mail(mailbox, '<c3@x>'))).status).toBe(500)
    expect(removed).toHaveLength(2)
    failHandling = false
    expect((await post(mail(mailbox, '<c3@x>'))).json).toMatchObject({ stored: 1 })
    expect(removed).toHaveLength(3)
  })

  it('mail that arrived while the API was down is collected from the bucket afterwards', async () => {
    const userId = (await h.call<Me>('GET', '/api/me')).json.user!.id
    const { store } = h.deps
    const mailbox = (await store.getCustomer(userId))!.mailbox!
    // A letter went out; the broker answered while the API was down, and Amazon gave up delivering the notification.
    const request = (await store.listRequests(userId)).find((r) => r.channel === 'email')!
    const broker = BROKERS.get(request.brokerId)!
    await store.saveRequest(userId, transition(request, { type: 'sent', at: Date.now() }).request)
    await store.addMessage(userId, { ref: request.ref, direction: 'out', messageId: '<letter-1@mail.localhost>', mail: { from: mailbox, to: `privacy@${broker.domains[0]}`, subject: `Deletion request [${request.ref}]`, text: 'Please delete.' } })
    const reply = (id: string, to: string, authResults: string) =>
      [
        // SES puts its own verdicts on top of the message it stores.
        `Authentication-Results: amazonses.com; ${authResults}`,
        `From: Privacy Team <privacy@${broker.domains[0]}>`,
        `To: ${to}`,
        `Subject: Re: Deletion request [${request.ref}]`,
        `Message-ID: ${id}`,
        'In-Reply-To: <letter-1@mail.localhost>',
        'References: <letter-1@mail.localhost>',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'We have deleted your personal information.',
      ].join('\r\n')
    // The shape SES writes: the envelope sender as its own `envelope-from=` part, DKIM by `header.i`.
    const pass = `spf=pass (spfCheck: domain of ${broker.domains[0]} designates 198.51.100.5 as permitted sender) client-ip=198.51.100.5; envelope-from=bounce@${broker.domains[0]}; helo=mail.${broker.domains[0]}; dkim=pass header.i=@${broker.domains[0]}; dmarc=pass header.from=${broker.domains[0]};`
    const now = Date.now()
    const twoHoursAgo = now - 2 * 3_600_000
    bucket.set('inbound/reply-during-outage', { at: twoHoursAgo, raw: reply('<r1@broker>', mailbox, pass) })
    bucket.set('inbound/forged', { at: twoHoursAgo + 1, raw: reply('<r2@broker>', mailbox, 'spf=fail client-ip=203.0.113.9; envelope-from=x@evil.example; dkim=none;') })
    // Amazon's header missing, and the sender wrote one of their own claiming to be Amazon's verdict from elsewhere.
    bucket.set('inbound/own-header', { at: twoHoursAgo + 1, raw: reply('<r6@broker>', mailbox, pass).replace('Authentication-Results: amazonses.com;', 'Authentication-Results: mx.evil.example;') })
    bucket.set('inbound/for-nobody', { at: twoHoursAgo + 2, raw: reply('<r3@broker>', 'nobody@mail.localhost', pass) })
    bucket.set('inbound/AMAZON_SES_SETUP_NOTIFICATION', { at: twoHoursAgo + 3, raw: 'not mail' })
    bucket.set('inbound/unreadable', { at: twoHoursAgo + 4, raw: 'unreadable' })
    // Ten minutes old: Amazon is still trying to deliver this one, so it is left alone.
    bucket.set('inbound/still-being-delivered', { at: now - 10 * 60_000, raw: reply('<r5@broker>', mailbox, pass) })

    const errors: string[] = []
    const log = { ...h.deps.log, error: (msg: string) => void errors.push(msg) }
    const byId = async (id: string) => (await store.listMessages(userId)).find((m) => m.messageId === id)

    // By default a stored message's headers prove nothing: the reply is kept, as mail that could not be verified.
    expect(await collectUnhandled({ ...h.deps, log }, now, 1)).toEqual({ found: 1, handled: 1 })
    expect(await byId('<r1@broker>')).toMatchObject({ direction: 'in', authentic: false, text: expect.stringContaining('deleted your personal information'), at: twoHoursAgo })
    expect(bucket.has('inbound/reply-during-outage')).toBe(false)

    // With INBOUND_TRUST_STORED_VERDICTS=1 (the operator checked what SES writes) the same reply is verified.
    await h.deps.db.$client`delete from messages where message_id = '<r1@broker>'`
    bucket.set('inbound/reply-during-outage', { at: twoHoursAgo, raw: reply('<r1@broker>', mailbox, pass) })
    const deps = { ...h.deps, log, env: { ...h.deps.env, raw: { ...h.deps.env.raw, INBOUND_TRUST_STORED_VERDICTS: '1' } } }
    expect(await collectUnhandled(deps, now)).toEqual({ found: 6, handled: 5 })

    const got = (await byId('<r1@broker>'))!
    expect(got).toMatchObject({ direction: 'in', authentic: true, ref: request.ref, at: twoHoursAgo })
    // A failed check, and a header that is not Amazon's, stay unverified even then. They name the request, so they
    // are kept under it for the person to read (inbound.ts); the agent never acts on them.
    expect(await byId('<r2@broker>')).toMatchObject({ authentic: false, ref: request.ref })
    expect(await byId('<r6@broker>')).toMatchObject({ authentic: false, ref: request.ref })
    await h.waitForTurn((t) => t.userId === userId && t.trigger.type === 'inbound' && t.trigger.messageId === got.id)
    // Handled originals are gone; the unreadable one and the fresh one stay for a later run.
    expect([...bucket.keys()].sort()).toEqual(['inbound/still-being-delivered', 'inbound/unreadable'])
    expect(errors).toEqual(['inbound mail left in the bucket could not be handled'])
    // Running again changes nothing but the retry of the unreadable one.
    expect(await collectUnhandled(deps, now)).toEqual({ found: 1, handled: 0 })
  })

  it('a notification Amazon sends twice is answered, not retried for an hour', async () => {
    const parse = h.deps.mail.parseWebhook!
    // What the mail driver throws when it goes to read an original that the first delivery already deleted.
    h.deps.mail.parseWebhook = async () => {
      throw Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' })
    }
    try {
      const res = await h.callAs(null, 'POST', '/api/inbound/ses', { Type: 'Notification' })
      expect(res.status).toBe(200)
      expect(res.json).toEqual({ ok: true, received: 0, stored: 0 })
      // Any other failure to read still answers 500, so Amazon tries again.
      h.deps.mail.parseWebhook = async () => {
        throw Object.assign(new Error('Access Denied'), { name: 'AccessDenied' })
      }
      expect((await h.callAs(null, 'POST', '/api/inbound/ses', { Type: 'Notification' })).status).toBe(500)
    } finally {
      h.deps.mail.parseWebhook = parse
    }
  })
})
