// The operator's side: the switch that holds every outgoing letter, and the health check that emails when the
// service stops doing its work. Needs DATABASE_URL.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { BrowserClient, InboundMail, Me } from '@sepia/contracts'
import { transition } from '@sepia/core'
import { QUEUES } from '../src/jobs.ts'
import { createLogger, errorsSince } from '../src/log.ts'
import { TurnHalted } from '@sepia/agent'
import { checkOps, createOutboundHold, holdForms, OUTBOUND_PAUSED_KEY, OutboundPausedError, releaseHeldTurns, runOpsCheck, setOutboundPaused, type OpsProbes } from '../src/ops.ts'
import { runAgentTurn } from '../src/runtime.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const HOUR = 3_600_000
const healthy: OpsProbes = { diskPercent: async () => 40, fetch: (async () => new Response('ok')) as typeof fetch, errors: () => ({}) }
const ids = (alerts: { id: string }[]) => alerts.map((a) => a.id).sort()
const noBrowser: BrowserClient = {
  fill: async () => ({ outcome: 'failed', finalUrl: null, screenshot: null, notes: 'no browser in this test', steps: 0, model: '', seconds: 0 }),
  search: async () => ({ outcome: 'failed', candidates: [], finalUrl: null, screenshot: null, notes: 'no browser in this test', steps: 0, model: '', seconds: 0 }),
}

async function onboard(h: Harness, name: string) {
  await h.signIn(`${name}@example.com`)
  const userId = (await h.call<Me>('GET', '/api/me')).json.user!.id
  await h.call('POST', '/api/onboarding/profile', { legalName: `${name} Lee`, jurisdiction: 'us-ca' })
  await h.authorize(`${name} Lee`)
  await h.call('POST', '/api/onboarding/approve')
  return { userId, mailbox: (await h.deps.store.getCustomer(userId))!.mailbox! }
}

describe.skipIf(!DATABASE_URL)('hold outgoing letters', () => {
  let h: Harness
  let who: { userId: string; mailbox: string }
  // Mail that names one of the customer's requests: it is kept for the agent and starts a turn. (Mail that names
  // none is junk: set aside on arrival, no turn, so the hold has nothing to do with it.)
  let subject: string
  const letter = () => ({ from: `Ada Lee <${who.mailbox}>`, to: 'privacy@broker.example', subject: 'Deletion request', text: 'Please delete my data.' })

  beforeAll(async () => {
    h = await setup('dev')
    who = await onboard(h, 'ada')
    await h.waitForTurn((t) => t.userId === who.userId)
    subject = `Re: Your privacy request [${(await h.deps.store.listRequests(who.userId))[0]!.ref}]`
  })
  afterAll(async () => {
    await h?.close()
  })

  it('while the switch is on: no letter leaves, no turn starts, and inbound mail is still stored', async () => {
    await h.deps.mail.send(letter())
    const lettersBefore = h.mail.outbox.length
    const turnsBefore = h.agent.calls.length

    await setOutboundPaused(h.deps, true, 'wrong template in release 123')

    // A letter, from anywhere in the code (a turn already running included), is refused at the mail driver.
    await expect(h.deps.mail.send(letter())).rejects.toBeInstanceOf(OutboundPausedError)
    expect(h.mail.outbox.length).toBe(lettersBefore)
    // No turn starts.
    await runAgentTurn(h.deps, { userId: who.userId, trigger: { type: 'tick' } })
    expect(h.agent.calls.length).toBe(turnsBefore)

    // Customers can still sign in, and are still asked to confirm an address: that mail is not a letter.
    expect((await h.callAs(null, 'POST', '/api/auth/sign-in/magic-link', { email: 'someone@example.com', callbackURL: 'http://localhost:8081/' })).status).toBe(200)
    expect(h.mail.lastTo('someone@example.com')).toBeTruthy()

    // Inbound keeps working: a reply that arrives now is checked and stored, waiting for the first turn afterwards.
    const mail: InboundMail = { to: who.mailbox, from: 'privacy@broker.example', subject, text: 'We deleted it.', messageId: '<held-1@broker.example>', references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: '' }
    expect((await h.callAs(null, 'POST', '/api/inbound/ses', { mails: [mail] })).json).toMatchObject({ stored: 1 })
    expect((await h.deps.store.unhandledInbound(who.userId)).map((m) => m.mail.messageId)).toContain('<held-1@broker.example>')
    await h.deps.jobs.drain(QUEUES.turn)
    expect(h.agent.calls.length).toBe(turnsBefore)
  })

  it('the health check keeps saying so while it is on', async () => {
    expect(ids(await checkOps(h.deps, Date.now(), healthy))).toContain('outbound_paused')
  })

  it('clearing it sends letters again and wakes every active customer', async () => {
    const { woken } = await setOutboundPaused(h.deps, false)
    expect(woken).toBe(1)
    await h.deps.mail.send(letter())
    expect(h.mail.lastTo('privacy@broker.example')).toBeTruthy()
    await runAgentTurn(h.deps, { userId: who.userId, trigger: { type: 'tick' } })
    expect(h.agent.calls.at(-1)).toMatchObject({ userId: who.userId })
    expect(ids(await checkOps(h.deps, Date.now(), healthy))).not.toContain('outbound_paused')
  })

  const heldRows = async () => (await h.deps.db.$client<{ kind: string }[]>`select kind from held_turns where user_id = ${who.userId} order by kind`).map((r) => r.kind)

  it('mail that arrives during the hold is acted on when it is cleared, not at the next daily run', async () => {
    await h.deps.jobs.drain(QUEUES.turn)
    await h.deps.store.takeHeldTurns() // what the cases above left
    await setOutboundPaused(h.deps, true, 'incident')
    const mail: InboundMail = { to: who.mailbox, from: 'privacy@broker.example', subject, text: 'Please confirm.', messageId: '<held-2@broker.example>', references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: '' }
    expect((await h.callAs(null, 'POST', '/api/inbound/ses', { mails: [mail] })).json).toMatchObject({ stored: 1 })
    const stored = (await h.deps.store.unhandledInbound(who.userId)).find((m) => m.mail.messageId === '<held-2@broker.example>')!
    // The turn the mail queued is consumed by the queue without running. Who was skipped, and why, is remembered.
    await h.deps.jobs.drain(QUEUES.turn)
    expect(h.agent.calls.some((c) => c.trigger.type === 'inbound' && c.trigger.messageId === stored.id)).toBe(false)
    expect(await heldRows()).toEqual(['inbound'])
    // While the hold lasts they stay where they are.
    expect(await releaseHeldTurns(h.deps)).toBe(0)
    expect(await heldRows()).toEqual(['inbound'])

    const { released } = await setOutboundPaused(h.deps, false)
    expect(released).toBe(1)
    expect(await heldRows()).toEqual([])
    await h.waitForTurn((c) => c.trigger.type === 'inbound' && c.trigger.messageId === stored.id, 20_000)
  }, 30_000)

  it('a hold set in the environment and removed by a restart: the next health check queues the held turns', async () => {
    // What a held API leaves behind when it stops: turns it skipped. After the restart no hold is on any more.
    await h.deps.store.holdTurn(who.userId, { type: 'deadline', ref: 'req-held-timer' })
    await h.deps.store.holdTurn(who.userId, { type: 'deadline', ref: 'req-held-timer' }) // the same kind twice is one turn
    expect(await heldRows()).toEqual(['deadline'])
    await h.deps.jobs.boss.send(QUEUES.ops, {})
    await h.deps.jobs.drain(QUEUES.ops)
    await h.waitForTurn((c) => c.trigger.type === 'deadline' && c.trigger.ref === 'req-held-timer')
    expect(await heldRows()).toEqual([])
  })

  it('a turn the hold stops part-way is remembered like a skipped one, and is not a failed job', async () => {
    const real = h.deps.agent
    h.deps.agent = {
      runTurn: async () => {
        throw new TurnHalted('held')
      },
    }
    try {
      await expect(runAgentTurn(h.deps, { userId: who.userId, trigger: { type: 'task_resolved', taskId: 'task_1' } })).resolves.toBeUndefined()
      expect(await heldRows()).toEqual(['task_resolved'])
    } finally {
      h.deps.agent = real
    }
    // A deleted profile leaves nothing here either.
    await h.deps.store.ensureCustomer('prf_held_then_deleted')
    await h.deps.store.holdTurn('prf_held_then_deleted', { type: 'tick' })
    await h.deps.store.deleteProfile('prf_held_then_deleted', { login: false, kind: 'dependent', tombstoneDays: 1 })
    expect((await h.deps.store.takeHeldTurns()).map((t) => t.userId)).toEqual([who.userId])
  })

  it('forms are refused like letters, by the browser client itself; searching is not', async () => {
    const form = { url: 'https://broker.example/opt-out', values: {}, goal: 'Submit the form.', timeoutSeconds: 5 }
    const inner: BrowserClient = { fill: noBrowser.fill, search: async () => ({ outcome: 'none', candidates: [], finalUrl: null, screenshot: null, notes: '', steps: 0, model: '', seconds: 0 }) }
    const browser = holdForms(inner, h.deps.outbound)
    await setOutboundPaused(h.deps, true, 'incident')
    try {
      await expect(browser.fill(form)).rejects.toBeInstanceOf(OutboundPausedError)
      // The client every turn and every API route uses is this wrapper: refused before any browser is contacted.
      await expect(h.deps.browser.fill(form)).rejects.toMatchObject({ held: true })
      expect((await browser.search!({ url: 'https://people.example/search', domains: ['people.example'], inputs: { fullName: 'Ada Lee' }, maxCandidates: 1, timeoutSeconds: 5 })).outcome).toBe('none')
    } finally {
      await h.deps.store.setOpsState(OUTBOUND_PAUSED_KEY, { on: false, reason: '', at: Date.now() })
      h.deps.outbound.forget()
    }
    expect((await browser.fill(form)).outcome).toBe('failed') // reaches the browser again (this one always fails)
  })

  it('OUTBOUND_PAUSED in the environment holds without touching the database', async () => {
    const hold = createOutboundHold({ env: { outboundPaused: true }, store: () => ({ getOpsState: async () => null }) })
    expect(await hold.paused()).toBe(true)
    expect(await createOutboundHold({ env: { outboundPaused: false }, store: () => ({ getOpsState: async () => null }) }).paused()).toBe(false)
  })
})

describe.skipIf(!DATABASE_URL)('the health check', () => {
  let h: Harness
  let who: { userId: string; mailbox: string }
  const t0 = Date.now()

  beforeAll(async () => {
    h = await setup('dev', { browser: noBrowser, env: { OPERATOR_EMAIL: 'ops@example.com', MAIL_OUTBOUND_DRIVER: 'postmark', POSTMARK_WEBHOOK_SECRET: 'test-webhook-secret-0123456789abcdef' } })
    who = await onboard(h, 'bea')
    await h.waitForTurn((t) => t.userId === who.userId)
    // Approving starts the first scan. Let it finish, so no real job is waiting when a case looks a day ahead.
    await h.deps.jobs.drain(QUEUES.scan)
  })
  afterAll(async () => {
    await h?.close()
  })
  const sql = () => h.deps.db.$client
  const event = (kind: string) => h.deps.store.addEvent(who.userId, { actor: 'system', kind, ref: null, summary: `Private summary naming Bea Lee and ${who.mailbox}` })
  const clearEvents = () => sql()`delete from events where kind in ('agent_error', 'agent_budget', 'letter_failed', 'spend_cap')`

  it('a working service raises nothing', async () => {
    expect(await checkOps(h.deps, t0, healthy)).toEqual([])
  })

  it('model errors, failed letters and spend stops', async () => {
    await event('agent_error')
    await event('agent_error')
    expect(ids(await checkOps(h.deps, Date.now(), healthy))).toEqual([]) // two errors are a blip
    await event('agent_error')
    await event('letter_failed')
    await event('spend_cap')
    for (let i = 0; i < 4; i++) await event('agent_budget')
    // A turn that reaches its own limit now and then is normal: four in a day is not worth an email.
    expect(ids(await checkOps(h.deps, Date.now(), healthy))).toEqual(['ai_failing', 'letters_failing', 'spend_stop'])
    await event('agent_budget')
    const alerts = await checkOps(h.deps, Date.now(), healthy)
    expect(ids(alerts)).toEqual(['ai_failing', 'letters_failing', 'spend_stop', 'turn_budget'])
    expect(alerts.find((a) => a.id === 'spend_stop')!.detail).toMatch(/1 profiles that reached their spend cap/)
    // Counts only: nothing of the events' own text reaches the operator's inbox.
    expect(JSON.stringify(alerts)).not.toMatch(/Bea|Private summary|mail\.localhost/)
    await clearEvents()
  })

  it('a run of errors in the API log', async () => {
    const errors = (n: Record<string, number>): OpsProbes => ({ ...healthy, errors: () => n })
    expect(ids(await checkOps(h.deps, Date.now(), errors({ unhandled: 2 })))).toEqual([])
    const alerts = await checkOps(h.deps, Date.now(), errors({ unhandled: 2, 'agent turn failed': 4, 'ops alert': 50 }))
    expect(ids(alerts)).toEqual(['errors_logged'])
    expect(alerts[0]!.detail).toBe('6 errors in the last hour: "agent turn failed" 4, "unhandled" 2. See the API container\'s log.')
  })

  it('counts the errors this process logged, for an hour', () => {
    const log = createLogger({}, 'error')
    const mark = `test error ${Math.random()}`
    const realWrite = process.stderr.write.bind(process.stderr)
    process.stderr.write = (() => true) as typeof process.stderr.write // keep the test output clean
    try {
      log.error(mark)
      log.error(mark)
      log.warn(mark)
    } finally {
      process.stderr.write = realWrite
    }
    expect(errorsSince(Date.now() - 60_000)[mark]).toBe(2)
    expect(errorsSince(Date.now() + 1)[mark]).toBeUndefined()
    expect(errorsSince(0, Date.now() + 2 * HOUR)[mark]).toBeUndefined()
  })

  it('jobs that failed for good, jobs that hang, jobs nobody picks up', async () => {
    const boss = h.deps.jobs.boss
    const later = new Date(Date.now() + 86_400_000)
    const failedId = await boss.send(QUEUES.billing, { userId: 'nobody' }, { startAfter: later })
    await sql()`update pgboss.job set state = 'failed', completed_on = now() where id = ${failedId}`
    const hungId = await boss.send(QUEUES.turn, { userId: 'nobody-1', trigger: { type: 'tick' } }, { singletonKey: 'nobody-1', startAfter: later })
    await sql()`update pgboss.job set state = 'active', started_on = now() - interval '4 hours' where id = ${hungId}`
    const waitingId = await boss.send(QUEUES.turn, { userId: 'nobody-2', trigger: { type: 'tick' } }, { singletonKey: 'nobody-2', startAfter: later })
    await sql()`update pgboss.job set start_after = now() - interval '2 hours' where id = ${waitingId}`

    const alerts = await checkOps(h.deps, Date.now(), healthy)
    expect(ids(alerts)).toEqual(['jobs_failed', `stuck_${QUEUES.turn}`, `waiting_${QUEUES.turn}`])
    expect(alerts.find((a) => a.id === 'jobs_failed')!.detail).toContain(`${QUEUES.billing} 1`)
    await sql()`delete from pgboss.job where id in (${failedId}, ${hungId}, ${waitingId})`
  })

  it('the daily run and the nightly backup, once they are overdue', async () => {
    const deps = { ...h.deps, env: { ...h.deps.env, raw: { ...h.deps.env.raw, OPS_EXPECT_BACKUP: '1' } } }
    const later = Date.now() + 27 * HOUR
    // Not at once: a service that started a minute ago has not missed anything yet.
    expect(ids(await checkOps(deps, Date.now(), healthy))).toEqual([])
    expect(ids(await checkOps(deps, later, healthy))).toEqual(['backup_stale', 'tick_missed'])

    // deploy/backup/backup.sh writes this row after each run.
    await h.deps.store.setOpsState('heartbeat:backup', { ok: true, at: later - HOUR, okAt: later - HOUR })
    expect(ids(await checkOps(deps, later, healthy))).toEqual(['tick_missed'])
    await h.deps.store.setOpsState('heartbeat:backup', { ok: false, at: later - 60_000, okAt: later - 25 * HOUR })
    const failed = await checkOps(deps, later, healthy)
    expect(ids(failed)).toEqual(['backup_failed', 'tick_missed'])
    expect(failed.find((a) => a.id === 'backup_failed')!.detail).toMatch(/last good one was 25 hours ago/)
    await sql()`delete from ops_state where key = 'heartbeat:backup'`
  })

  it('a full disk and a browser service that does not answer', async () => {
    const deps = { ...h.deps, env: { ...h.deps.env, raw: { ...h.deps.env.raw, BROWSER_URL: 'http://browser:8790' } } }
    const asked: string[] = []
    const down: OpsProbes = { diskPercent: async () => 91, fetch: (async (url: unknown) => (asked.push(String(url)), Promise.reject(new Error('connect ECONNREFUSED')))) as typeof fetch }
    expect(ids(await checkOps(deps, Date.now(), down))).toEqual(['browser_down', 'disk_full'])
    expect(asked).toEqual(['http://browser:8790/health'])
    expect(ids(await checkOps(deps, Date.now(), healthy))).toEqual([])
  })

  it('mail webhooks that went silent: delivery reports (Postmark) and inbound mail (SES)', async () => {
    const now = Date.now()
    for (let i = 0; i < 20; i++) {
      await h.deps.store.addMessage(who.userId, { ref: `req-ops-${i}`, direction: 'out', messageId: `<ops-${i}@mail.localhost>`, mail: { from: who.mailbox, to: 'privacy@broker.example', subject: 's', text: 't' } })
    }
    // Letters that only just left prove nothing yet.
    expect(ids(await checkOps(h.deps, now, healthy))).toEqual([])
    await sql()`update messages set at = ${now - 7 * HOUR} where message_id like '<ops-%'`
    expect(ids(await checkOps(h.deps, now, healthy))).toEqual(['delivery_silent'])

    // Any authenticated Postmark event is a sign of life.
    const auth = { authorization: `Basic ${Buffer.from('postmark:test-webhook-secret-0123456789abcdef').toString('base64')}` }
    const delivery = { RecordType: 'Delivery', MessageStream: 'broker-letters', Recipient: 'privacy@broker.example', DeliveredAt: new Date().toISOString(), Metadata: { sepia_message_id: '<ops-1@mail.localhost>', sepia_from: who.mailbox } }
    expect((await h.callAs(null, 'POST', '/api/mail/postmark', delivery, auth)).status).toBe(200)
    expect(ids(await checkOps(h.deps, now, healthy))).toEqual([])
    // A request that fails the password check is not one.
    await sql()`delete from ops_state where key = 'heartbeat:delivery-webhook'`
    expect((await h.callAs(null, 'POST', '/api/mail/postmark', delivery, {})).status).toBe(401)
    expect(ids(await checkOps(h.deps, now, healthy))).toEqual(['delivery_silent'])
    await h.callAs(null, 'POST', '/api/mail/postmark', delivery, auth)

    // Inbound: 20 letters out for four days and not one webhook from Amazon.
    await sql()`update messages set at = ${now - 96 * HOUR} where message_id like '<ops-%'`
    const ses = { ...h.deps, mail: { ...h.deps.mail, kind: 'ses' as const } }
    // (The check has been watching for four days too, so in this case the daily run counts as missed as well.)
    await h.deps.store.setOpsState('ops_watch_started', { at: now - 96 * HOUR })
    expect(ids(await checkOps(ses, now, healthy))).toEqual(['inbound_silent', 'tick_missed'])
    await h.callAs(null, 'POST', '/api/inbound/ses', { mails: [] })
    expect(ids(await checkOps(ses, now, healthy))).toEqual(['tick_missed'])
    await sql()`delete from messages where message_id like '<ops-%'`
    await h.deps.store.setOpsState('ops_watch_started', { at: Date.now() })
  })

  it('what waits on the operator is said: stuck requests, replies held for a sender decision, listings given up on', async () => {
    const DAY = 24 * HOUR
    const now = Date.now()
    const [first, second] = (await h.deps.store.listRequests(who.userId)).filter((r) => r.state === 'draft' && r.channel === 'email')
    // A request on the stuck list ("It is on our list to fix. You do not need to do anything.").
    const sent = transition(first!, { type: 'sent', at: now - 20 * DAY }).request
    await h.deps.store.saveRequest(who.userId, transition(transition(sent, { type: 'reply', at: now - 19 * DAY, kind: 'wants_form' }).request, { type: 'stuck', at: now - 10 * DAY, reason: 'form_failing' }).request)
    // A reply held until the operator decides about its sender.
    await h.deps.store.saveRequest(who.userId, transition(second!, { type: 'sent', at: now - 20 * DAY }).request)
    const held = await h.deps.store.addMessage(who.userId, { ref: second!.ref, direction: 'in', messageId: '<held-1@vendor.example>', mail: { from: 'privacy@vendor.example', to: who.mailbox, subject: 'Re: request', text: 'We confirm your data has been deleted.' } })
    await h.deps.store.holdMessage(who.userId, held, 'deleted', 'We confirm your data has been deleted.')
    // A people-search listing whose opt-out Sepia gave up on, and one sent long ago that nothing has proven gone.
    const scanId = await h.deps.store.createScan(who.userId, { trigger: 'manual', mode: 'approve', sitesTotal: 2 })
    await h.deps.store.updateScan(who.userId, scanId, { status: 'done', finishedAt: now })
    const details = { name: 'Bea Lee', age: 40, locations: ['Oakland, CA'], relatives: [], phones: [], reasons: [] }
    const failed = (await h.deps.store.upsertListing(who.userId, { siteId: 'spokeo', listingUrl: 'https://www.spokeo.com/Bea-Lee/p1', verdict: 'match', details, screenshot: null, scanId, now })).listing
    const waiting = (await h.deps.store.upsertListing(who.userId, { siteId: 'mylife', listingUrl: 'https://www.mylife.com/bea-lee/p2', verdict: 'match', details, screenshot: null, scanId, now })).listing
    await h.deps.store.setListingStatus(who.userId, failed.id, 'failed')
    await h.deps.store.setListingStatus(who.userId, waiting.id, 'submitted', { submittedAt: now - 5 * DAY })
    expect(await h.deps.store.waitingOnOperator()).toMatchObject({ stuck: { n: 1 }, heldReplies: { n: 1 }, failedListings: { n: 1 }, unprovenOptOuts: { n: 1 } })

    // A day or two is ordinary: nothing is said yet.
    expect(ids(await checkOps(h.deps, now, healthy))).toEqual([])
    // After three days each is said, with the command that shows it, and with no customer in it.
    const ago = now - 4 * DAY
    await sql()`update requests set updated_at = ${ago} where user_id = ${who.userId} and state = 'stuck'`
    await sql()`update messages set held_at = ${ago} where id = ${held}`
    await sql()`update people_search_listings set updated_at = ${ago} where id = ${failed.id}`
    const alerts = await checkOps(h.deps, now, healthy)
    expect(ids(alerts)).toEqual(['listings_failed', 'requests_stuck', 'senders_waiting'])
    const text = (id: string) => alerts.find((a) => a.id === id)!.detail
    expect(text('requests_stuck')).toMatch(/^1 request is stuck, the oldest since 4 days ago\. .* pnpm --filter @sepia\/api removals stuck$/)
    expect(text('senders_waiting')).toMatch(/^1 reply is held .* no reminder, no complaint\. .* pnpm --filter @sepia\/api removals senders$/)
    expect(text('listings_failed')).toMatch(/^1 listing was given up on .* pnpm --filter @sepia\/api people-search retry <site id>$/)
    expect(JSON.stringify(alerts)).not.toMatch(/Bea|vendor\.example|spokeo|mail\.localhost/)
    // An opt-out that was sent and is still not proven gone after a month is worth a look by itself.
    await sql()`delete from people_search_listings where id = ${failed.id}`
    expect(ids(await checkOps(h.deps, now, healthy))).toEqual(['requests_stuck', 'senders_waiting'])
    await sql()`update people_search_listings set submitted_at = ${now - 31 * DAY} where id = ${waiting.id}`
    const month = await checkOps(h.deps, now, healthy)
    expect(month.find((a) => a.id === 'listings_failed')!.detail).toMatch(/^The oldest opt-out that was sent and is not proven gone went out 31 days ago\./)

    // Dealt with, each stops being said: the sender decided, the request re-queued or closed, the listing settled.
    await h.deps.store.releaseHeld(who.userId, held)
    await sql()`delete from people_search_listings where id = ${waiting.id}`
    await sql()`delete from requests where user_id = ${who.userId} and ref in (${first!.ref}, ${second!.ref})`
    await sql()`delete from messages where id = ${held}`
    expect(ids(await checkOps(h.deps, now, healthy))).toEqual([])
  })

  it('emails the operator when a problem starts, reminds while it lasts, and says when it is over', async () => {
    const toOps = () => h.mail.outbox.filter((m) => m.to === 'ops@example.com')
    const now = Date.now()
    expect(await runOpsCheck(h.deps, now, healthy)).toMatchObject({ alerts: [], emailed: false })
    expect(toOps()).toHaveLength(0)

    for (let i = 0; i < 3; i++) await event('agent_error')
    expect((await runOpsCheck(h.deps, now, healthy)).emailed).toBe(true)
    expect(toOps()).toHaveLength(1)
    expect(toOps()[0]).toMatchObject({ subject: 'Sepia needs attention: AI calls are failing', from: expect.stringContaining('no-reply@') })
    expect(toOps()[0]!.text).toMatch(/3 agent turns stopped on a model error in the last hour/)
    expect(toOps()[0]!.text).not.toMatch(/Bea|Private summary/)

    // Ten minutes later, same problem: no second email.
    expect((await runOpsCheck(h.deps, now + 600_000, healthy)).emailed).toBe(false)
    expect(toOps()).toHaveLength(1)
    // A second problem is news at once; the first is marked as still going on.
    await event('letter_failed')
    expect((await runOpsCheck(h.deps, now + 1_200_000, healthy)).emailed).toBe(true)
    expect(toOps()[1]!.subject).toBe('Sepia needs attention: Letters failed to send (and 1 more)')
    expect(toOps()[1]!.text).toContain('(still) AI calls are failing')

    // Fixed: one "all clear", then silence.
    await clearEvents()
    expect((await runOpsCheck(h.deps, now + 1_800_000, healthy)).emailed).toBe(true)
    expect(toOps()[2]!.subject).toBe('Sepia: all clear')
    expect((await runOpsCheck(h.deps, now + 2_400_000, healthy)).emailed).toBe(false)
    expect(toOps()).toHaveLength(3)
  })

  it('reminds every 12 hours while a problem lasts', async () => {
    const toOps = () => h.mail.outbox.filter((m) => m.to === 'ops@example.com').length
    const deps = { ...h.deps, env: { ...h.deps.env, raw: { ...h.deps.env.raw, BROWSER_URL: 'http://browser:8790' } } }
    const down: OpsProbes = { diskPercent: async () => 40, fetch: (async () => Promise.reject(new Error('down'))) as typeof fetch }
    const now = Date.now()
    const before = toOps()
    await runOpsCheck(deps, now, down)
    await runOpsCheck(deps, now + 11 * HOUR, down)
    expect(toOps()).toBe(before + 1)
    await runOpsCheck(deps, now + 12 * HOUR + 1, down)
    expect(toOps()).toBe(before + 2)
    await runOpsCheck(deps, now + 13 * HOUR, healthy) // all clear, so later cases start clean
  })

  it('a problem that comes back while another one lasts is announced again', async () => {
    const toOps = () => h.mail.outbox.filter((m) => m.to === 'ops@example.com')
    const deps = { ...h.deps, env: { ...h.deps.env, raw: { ...h.deps.env.raw, BROWSER_URL: 'http://browser:8790' } } }
    const refuse = (async () => Promise.reject(new Error('down'))) as typeof fetch
    const diskFull = async () => 91
    const both: OpsProbes = { ...healthy, diskPercent: diskFull, fetch: refuse }
    const diskOnly: OpsProbes = { ...healthy, diskPercent: diskFull }
    const t = Date.now()
    const before = toOps().length

    // The browser is down and the disk is full: one email.
    expect(await runOpsCheck(deps, t, both)).toMatchObject({ emailed: true })
    expect(toOps()).toHaveLength(before + 1)
    // An hour later the browser is back. The disk is still full, so there is no "all clear" and no email.
    expect(await runOpsCheck(deps, t + HOUR, diskOnly)).toMatchObject({ emailed: false })
    // Another hour later the browser is down again. That is news, whatever else is still open.
    expect(await runOpsCheck(deps, t + 2 * HOUR, both)).toMatchObject({ emailed: true })
    expect(toOps()).toHaveLength(before + 2)
    expect(toOps().at(-1)!.subject).toBe('Sepia needs attention: The browser service does not answer (and 1 more)')
    expect(toOps().at(-1)!.text).toContain('(still) The disk is filling up')
    // And while it stays down, the usual 12 hours between reminders.
    expect(await runOpsCheck(deps, t + 3 * HOUR, both)).toMatchObject({ emailed: false })
    expect(toOps()).toHaveLength(before + 2)
    await runOpsCheck(deps, t + 4 * HOUR, healthy) // all clear, so later cases start clean
  })

  it('without OPERATOR_EMAIL the alert is logged as an error and no mail is attempted', async () => {
    const errors: string[] = []
    const log = { ...h.deps.log, error: (msg: string) => void errors.push(msg) }
    const deps = { ...h.deps, log, env: { ...h.deps.env, operatorEmail: null } }
    const sent = h.mail.outbox.length
    const res = await runOpsCheck(deps, Date.now(), { ...healthy, diskPercent: async () => 99 })
    expect(res).toMatchObject({ emailed: false, alerts: [{ id: 'disk_full' }] })
    expect(h.mail.outbox.length).toBe(sent)
    expect(errors).toEqual(['ops alert', 'ops alerts cannot be emailed: OPERATOR_EMAIL is not set'])
    // The check's own log lines are not counted as new errors, or one alert would raise the next.
    const own = await checkOps(h.deps, Date.now(), { ...healthy, errors: () => ({ 'ops alert': 40, 'ops alerts cannot be emailed: OPERATOR_EMAIL is not set': 40 }) })
    expect(ids(own)).toEqual([])
  })
})
