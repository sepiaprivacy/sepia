import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Dashboard, InboundMail, Me, RequestDetail, Task } from '@sepia/contracts'
import { transition, type Request, type RequestState } from '@sepia/core'
import { BROKERS, STATES } from '../src/views.ts'
import { confirmLink, DATABASE_URL, setup, type Harness } from './helpers.ts'

describe.skipIf(!DATABASE_URL)('dev mode', () => {
  let h: Harness
  let userId: string
  const pushes: { url: string; body: any }[] = []
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    pushes.push({ url: String(url), body: JSON.parse(String(init?.body)) })
    return new Response(JSON.stringify({ data: [{ status: 'ok' }] }), { headers: { 'content-type': 'application/json' } })
  }) as typeof fetch

  beforeAll(async () => {
    h = await setup('dev', { fetch: fakeFetch })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('requires a session', async () => {
    expect((await h.call('GET', '/api/me')).status).toBe(401)
    expect((await h.call('GET', '/api/dashboard')).status).toBe(401)
    expect((await h.call('GET', '/api/health')).status).toBe(200)
  })

  it('signs in with a magic link sent through the MailDriver (bearer for the app)', async () => {
    await h.signIn('jordan@example.com')
    const me = (await h.call<Me>('GET', '/api/me')).json
    expect(me.mode).toBe('dev')
    expect(me.user?.email).toBe('jordan@example.com')
    expect(me.customer?.onboardingStep).toBe('profile')
    userId = me.user!.id
  })

  it('sends CORS headers for the app and Expo dev origins only', async () => {
    const ok = await h.app.request('/api/me', { method: 'OPTIONS', headers: { origin: 'http://localhost:8081', 'access-control-request-method': 'GET' } })
    expect(ok.headers.get('access-control-allow-origin')).toBe('http://localhost:8081')
    expect(ok.headers.get('access-control-allow-credentials')).toBe('true')
    const bad = await h.app.request('/api/me', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' } })
    expect(bad.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('onboards: profile → emails → authorize → mailbox → approve', async () => {
    let me = (await h.call<Me>('POST', '/api/onboarding/profile', { legalName: 'Jordan Lee', jurisdiction: 'us-ca' })).json
    // The sign-in email is not put into letters unless the person adds it; then it needs no confirmation link.
    expect(me.customer?.knownEmails).toEqual([])
    const mailsBefore = h.mail.outbox.length
    me = (await h.call<Me>('POST', '/api/onboarding/emails', { address: 'Jordan@example.com' })).json
    expect(me.customer?.knownEmails).toEqual([{ address: 'jordan@example.com', verifiedAt: expect.any(Number) }])
    expect(h.mail.outbox.length).toBe(mailsBefore)
    await h.call('POST', '/api/onboarding/emails', { address: 'jordan.lee@example.org' })
    await h.call('POST', '/api/onboarding/emails', { address: 'old@yahoo.com' })
    // The link lands on its own page, never in onboarding (a finished customer adding an address must not restart setup).
    const confirmed = await h.app.request(confirmLink(h.mail, 'jordan.lee@example.org'))
    expect(confirmed.status).toBe(302)
    expect(confirmed.headers.get('location')).toBe('http://localhost:8081/email-confirmed?status=ok')
    expect((await h.app.request('/api/emails/confirm?token=bogus')).headers.get('location')).toBe('http://localhost:8081/email-confirmed?status=invalid')

    me = (await h.call<Me>('GET', '/api/me')).json
    expect(me.customer?.onboardingStep).toBe('authorize')
    expect(me.customer?.mailbox).toBeNull()
    expect((await h.call('POST', '/api/onboarding/approve')).status).toBe(409)

    expect((await h.call('POST', '/api/onboarding/authorize', { signedName: 'Jordan Lee', agree: false })).status).toBe(400)
    expect((await h.authorize('Someone Else')).json).toMatchObject({ error: expect.stringMatching(/legal name/) })
    // A signature that does not say which text it was made on is not a signature.
    expect((await h.call('POST', '/api/onboarding/authorize', { signedName: 'Jordan Lee', agree: true })).status).toBe(400)
    expect((await h.deps.store.getCustomer(userId))!.authorization).toBeNull()
    me = (await h.authorize<Me>('jordan  lee', undefined, { 'user-agent': 'vitest', 'x-forwarded-for': '203.0.113.9, 10.0.0.1' })).json
    expect(me.customer?.authorizedAt).toEqual(expect.any(Number))
    expect(me.customer?.mailbox).toMatch(/^jordan\.lee\.[0-9a-f]{4}@mail\.localhost$/)
    expect(me.customer?.onboardingStep).toBe('approve')
    const auth = (await h.deps.store.getCustomer(userId))!.authorization
    expect(auth).toMatchObject({ signedName: 'jordan  lee', ip: '203.0.113.9', userAgent: 'vitest', version: expect.any(String) })

    // Only verified addresses reach the agent.
    expect((await h.deps.store.getProfile(userId))?.knownEmails).toEqual(['jordan@example.com', 'jordan.lee@example.org'])

    const approveTask = (await h.call<Dashboard>('GET', '/api/dashboard')).json.tasks.find((t) => t.kind === 'approve_first_letters')!
    const resolved = (await h.call<Task>('POST', `/api/tasks/${approveTask.id}/resolve`, {})).json
    expect(resolved.status).toBe('done')
    me = (await h.call<Me>('GET', '/api/me')).json
    expect(me.customer).toMatchObject({ onboardingStep: 'done', status: 'active' })
    await h.waitForTurn((t) => t.userId === userId && t.trigger.type === 'tick')
  })

  it('groups requests on the dashboard with human labels', async () => {
    const all = await h.deps.store.listRequests(userId)
    const states = Object.keys(STATES) as RequestState[]
    const now = Date.now()
    for (const [i, state] of states.entries()) {
      const r: Request = { ...all[i]!, state, sentAt: state === 'draft' ? undefined : now - 50 * 86_400_000, dueAt: state === 'sent' ? now - 1000 : state === 'acknowledged' ? now + 1e9 : undefined }
      await h.deps.store.saveRequest(userId, r)
    }
    const dash = (await h.call<Dashboard>('GET', '/api/dashboard')).json
    const byState = new Map(dash.requests.map((r) => [r.state, r]))
    const expected: Record<RequestState, string> = {
      deleted: 'removed', no_record: 'removed', opted_out: 'removed',
      sent: 'waiting', acknowledged: 'waiting', answered: 'waiting',
      // The agent's own work is not the person's: "needs you" is only for a request an open card asks about.
      form_needed: 'working', verify_needed: 'working',
      complaint_ready: 'stuck', bounced: 'stuck',
      draft: 'queued',
      skipped: 'off', not_a_broker: 'off',
    }
    for (const s of states) {
      expect(byState.get(s)?.group, s).toBe(expected[s])
      expect(byState.get(s)?.label).toBe(STATES[s].label)
    }
    const row = byState.get('sent')!
    expect(row.broker).not.toBe(row.brokerId) // name from broker-data
    expect(row.site).toMatch(/\./)
    expect(row.overdue).toBe(true)
    expect(byState.get('acknowledged')!.overdue).toBe(false)
    // "No data held" is counted apart from deletions; Sepia's own work apart from what waits on the person.
    expect(dash.totals).toMatchObject({ removed: 3, waiting: 3, needsYou: 0, withSepia: 2, stuck: 2, unreachable: 1, escalated: 1, overdue: 1, confirmedDeleted: 1, noRecord: 1, optedOut: 1, contacted: states.length - 1, brokersKnown: BROKERS.size })
    expect(byState.get('no_record')).toMatchObject({ standing: 'no_record', label: 'No data held' })
    expect(byState.get('bounced')).toMatchObject({ standing: 'unreachable' })
    // An open card about a request is what makes it "needs you".
    const formRef = byState.get('form_needed')!.ref
    const cardId = await h.deps.store.addTask(userId, { ref: formRef, kind: 'form_blocked', title: 'Their web form needs you', body: 'x', options: ['I submitted it myself', 'Skip this broker'] })
    const again = (await h.call<Dashboard>('GET', '/api/dashboard')).json
    expect(again.requests.find((r) => r.ref === formRef)).toMatchObject({ group: 'needs_you', standing: 'needs_you' })
    expect(again.totals).toMatchObject({ needsYou: 1, withSepia: 1 })
    await h.deps.store.resolveTask(userId, cardId, null, 'dismissed')
    expect(dash.totals.queued).toBe(dash.requests.length - 12)
    expect(dash.agent.status).toMatch(/idle|working/)
  })

  it('dev reply → inbound pipeline → authentic message stored → agent turn', async () => {
    // A letter that went out: request sent + outbound message with its Message-ID.
    const request = (await h.deps.store.listRequests(userId)).find((r) => r.state === 'draft' && r.channel === 'email')!
    await h.deps.store.saveRequest(userId, transition(request, { type: 'sent', at: Date.now() }).request)
    const mailbox = (await h.deps.store.getCustomer(userId))!.mailbox!
    await h.deps.store.addMessage(userId, {
      ref: request.ref,
      direction: 'out',
      messageId: '<letter-abc@mail.localhost>',
      mail: { from: mailbox, to: 'privacy@broker.example', subject: `CCPA deletion and opt-out request: Jordan Lee [${request.ref}]`, text: 'letter' },
    })

    const out = (await h.call('POST', '/api/dev/reply', { ref: request.ref, text: 'We have deleted your data.' })).json
    expect(out).toMatchObject({ status: 'stored', userId, ref: request.ref, authentic: true, duplicate: false })
    const turn = await h.waitForTurn((t) => t.trigger.type === 'inbound')
    expect(turn.trigger).toEqual({ type: 'inbound', messageId: out.id })

    const pending = await h.deps.store.unhandledInbound(userId)
    const msg = pending.find((p) => p.id === out.id)!
    expect(msg).toMatchObject({ ref: request.ref, authentic: true })
    expect(msg.mail).toMatchObject({ inReplyTo: '<letter-abc@mail.localhost>', references: ['<letter-abc@mail.localhost>'], spf: 'pass', dkim: 'pass', text: 'We have deleted your data.' })
    expect(msg.mail.subject).toContain(request.ref)

    const detail = (await h.call<RequestDetail>('GET', `/api/requests/${request.ref}`)).json
    expect(detail.request).toMatchObject({ ref: request.ref, law: 'California Consumer Privacy Act', escalation: 0, group: 'waiting' })
    expect(detail.messages.map((m) => m.direction)).toEqual(['out', 'in'])
    expect(detail.timeline.some((e) => e.kind === 'mail_received' && e.actor === 'broker')).toBe(true)
    expect((await h.call('GET', '/api/requests/req-ffffffff')).status).toBe(404)
  })

  it('refuses to trust a reply from the wrong domain', async () => {
    const request = (await h.deps.store.listRequests(userId)).find((r) => r.state === 'sent')!
    const out = (await h.call('POST', '/api/dev/reply', { ref: request.ref, text: 'Click here to verify', from: 'phish@evil.example' })).json
    expect(out).toMatchObject({ status: 'stored', ref: null, authentic: false, reason: 'sender_mismatch' })
  })

  it('accepts webhook mail on /api/inbound/ses through MailDriver.parseWebhook', async () => {
    const mailbox = (await h.deps.store.getCustomer(userId))!.mailbox!
    const mail: InboundMail = { to: mailbox, from: 'x@unknown.example', subject: 'hello', text: 'hi', messageId: '<ses-1@unknown.example>', references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: '' }
    const res = await h.call('POST', '/api/inbound/ses', { mails: [mail, { ...mail, to: 'nobody@mail.localhost', messageId: '<ses-2@x>' }] })
    expect(res.json).toMatchObject({ ok: true, received: 2, stored: 1 })
    const sub = await h.call('POST', '/api/inbound/ses', { Type: 'SubscriptionConfirmation', SubscribeURL: 'https://evil.example/confirm', TopicArn: 'arn' })
    expect(sub.status).toBe(400)
  })

  it('tasks: push on creation, resolve wakes the agent', async () => {
    expect((await h.call('POST', '/api/push-token', { token: 'short', platform: 'ios' })).status).toBe(400)
    expect((await h.call('POST', '/api/push-token', { token: 'ExponentPushToken[xyz123]', platform: 'ios' })).json).toEqual({ ok: true })
    const taskId = await h.deps.store.addTask(userId, { ref: null, kind: 'question', title: 'Use your old address?', body: 'A broker asks.', options: ['Yes', 'No'] })
    await new Promise((r) => setTimeout(r, 50))
    expect(pushes).toHaveLength(1)
    expect(pushes[0]!.url).toBe('https://exp.host/--/api/v2/push/send')
    // Fixed, generic words: the card's own title and text never leave through Expo, Apple and Google.
    expect(pushes[0]!.body[0]).toMatchObject({ to: 'ExponentPushToken[xyz123]', title: 'Sepia', body: 'Something in your account needs you.', data: { taskId } })
    expect(JSON.stringify(pushes[0]!.body)).not.toMatch(/old address|broker asks/i)

    const done = (await h.call<Task>('POST', `/api/tasks/${taskId}/resolve`, { answer: 'Yes' })).json
    expect(done).toMatchObject({ id: taskId, status: 'done' })
    await h.waitForTurn((t) => t.trigger.type === 'task_resolved' && t.trigger.taskId === taskId)
    expect((await h.call('POST', '/api/tasks/task_nope/resolve', {})).status).toBe(404)
  })

  it('serves form-run screenshots to their owner only', async () => {
    const request = (await h.deps.store.listRequests(userId))[0]!
    const png = Buffer.from('89504e470d0a1a0a', 'hex')
    await h.deps.store.addFormRun(userId, request.ref, { outcome: 'submitted', finalUrl: null, screenshot: png.toString('base64'), notes: 'done', steps: 3, model: 'm', seconds: 5 })
    const detail = (await h.call<RequestDetail>('GET', `/api/requests/${request.ref}`)).json
    const url = new URL(detail.formRuns[0]!.screenshotUrl!)
    const res = await h.app.request(url.pathname, { headers: { authorization: `Bearer ${await currentToken()}` } })
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await res.arrayBuffer())).toEqual(png)
    h.setToken(null)
    expect((await h.call('GET', url.pathname)).status).toBe(401)
  })

  async function currentToken() {
    // The harness keeps the bearer token internally; sign in again to get one we can use directly.
    return h.signIn('jordan@example.com')
  }

  it('cloud-only guard: /api/agent/run works in dev', async () => {
    await h.signIn('jordan@example.com')
    expect((await h.call('POST', '/api/agent/run')).json).toMatchObject({ queued: true })
  })
})
