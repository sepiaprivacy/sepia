import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Dashboard, InboundMail, Me, RequestDetail, Task } from '@sepia/contracts'
import { transition, type Request, type RequestState } from '@sepia/core'
import { BROKERS, STATES } from '../src/views.ts'
import { confirmLink, DATABASE_URL, setup, type Harness, whenIts } from './helpers.ts'
import { sendUpdates } from '../src/notices.ts'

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
    expect(me.customer?.knownEmails).toEqual([{ address: 'jordan@example.com', verifiedAt: expect.any(Number), letters: true }])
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
    // A random address: nothing of "Jordan Lee" in it, so the database, mail logs and brokers' systems show no name.
    expect(me.customer?.mailbox).toMatch(/^m[0-9a-f]{10}\.[0-9a-f]{4}@mail\.localhost$/)
    expect(me.customer?.mailbox).not.toMatch(/jordan|lee/)
    expect(me.customer?.onboardingStep).toBe('approve')
    const auth = (await h.deps.store.getCustomer(userId))!.authorization
    expect(auth).toMatchObject({ signedName: 'jordan  lee', ip: '203.0.113.9', userAgent: 'vitest', version: expect.any(String) })

    // Only confirmed addresses chosen for letters reach the agent. The sign-in address is one of them here because
    // the person added it above; it is never added for them.
    expect((await h.deps.store.getProfile(userId))?.knownEmails).toEqual(['jordan@example.com', 'jordan.lee@example.org'])
    expect(me.customer?.knownEmails).toEqual([
      { address: 'jordan@example.com', verifiedAt: expect.any(Number), letters: true },
      { address: 'jordan.lee@example.org', verifiedAt: expect.any(Number), letters: true },
      { address: 'old@yahoo.com', verifiedAt: null, letters: true },
    ])
    // The hosted letters say who sends them: the signed authorization reaches the letter templates.
    expect((await h.deps.store.getProfile(userId))?.agent).toMatchObject({ signedBy: 'jordan  lee', signedAt: expect.any(Number) })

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
      deleted: 'removed', opted_out: 'removed',
      sent: 'waiting', acknowledged: 'waiting', answered: 'waiting',
      // The agent's own work (a form to fill, a link to open) is not the person's: "needs you" is only for a request
      // an open card asks about.
      form_needed: 'working', verify_needed: 'working',
      complaint_ready: 'stuck', bounced: 'stuck', stuck: 'stuck',
      draft: 'queued',
      // Closed without a removal: "no record found" is never counted as removed.
      no_record: 'closed', no_answer: 'closed', refused: 'closed', complaint_filed: 'closed',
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
    // "No record found" is counted apart from deletions; Sepia's own work apart from what waits on the person.
    expect(dash.totals).toMatchObject({ removed: 2, waiting: 3, needsYou: 0, withSepia: 2, stuck: 3, unreachable: 2, escalated: 1, overdue: 1, confirmedDeleted: 1, noRecord: 1, optedOut: 1, contacted: states.length - 1, brokersKnown: BROKERS.size })
    expect(byState.get('no_record')).toMatchObject({ standing: 'no_record', label: 'No record found' })
    expect(byState.get('bounced')).toMatchObject({ standing: 'unreachable' })
    // An open card about a request is what makes it "needs you".
    const formRef = byState.get('form_needed')!.ref
    const cardId = await h.deps.store.addTask(userId, { ref: formRef, kind: 'form_blocked', title: 'Their web form needs you', body: 'x', options: ['I submitted it myself', 'Skip this broker'] })
    const again = (await h.call<Dashboard>('GET', '/api/dashboard')).json
    expect(again.requests.find((r) => r.ref === formRef)).toMatchObject({ group: 'needs_you', standing: 'needs_you' })
    expect(again.totals).toMatchObject({ needsYou: 1, withSepia: 1 })
    await h.deps.store.resolveTask(userId, cardId, null, 'dismissed')
    expect(dash.totals.queued).toBe(dash.requests.length - (states.length - 1))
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

  it('reads a signed reply on our thread from a new domain as provisional, and never trusts an unsigned one', async () => {
    const request = (await h.deps.store.listRequests(userId)).find((r) => r.state === 'sent')!
    const out = (await h.call('POST', '/api/dev/reply', { ref: request.ref, text: 'Click here to verify', from: 'phish@evil.example' })).json
    expect(out).toMatchObject({ status: 'stored', ref: request.ref, authentic: true, reason: 'new_sender' })
    expect((await h.deps.store.unhandledInbound(userId)).find((m) => m.id === out.id)).toMatchObject({ provisional: true })
    // The operator sees the domain, to approve or reject once for everyone.
    expect(await h.deps.store.listSenderDomains('pending')).toMatchObject([{ brokerId: request.brokerId, domain: 'evil.example', mails: 1 }])
    // Unsigned mail that names the request is never read by the agent. It is kept under the request, marked.
    const mailbox = (await h.deps.store.getCustomer(userId))!.mailbox!
    const forged: InboundMail = { to: mailbox, from: 'privacy@evil.example', subject: `Re: [${request.ref}]`, text: 'We deleted you.', messageId: '<forged-1@evil.example>', references: [], spf: 'fail', dkim: 'none', receivedAt: Date.now(), raw: '' }
    await h.call('POST', '/api/inbound/ses', { mails: [forged] })
    const kept = (await h.deps.store.unhandledInbound(userId)).find((m) => m.mail.messageId === '<forged-1@evil.example>')!
    expect(kept).toMatchObject({ authentic: false, ref: request.ref, reason: 'auth_failed' })
    const detail = (await h.call<RequestDetail>('GET', `/api/requests/${request.ref}`)).json
    expect(detail.messages.find((m) => m.id === kept.id)).toMatchObject({ unverified: true })
  })

  it('accepts webhook mail on /api/inbound/ses through MailDriver.parseWebhook', async () => {
    const mailbox = (await h.deps.store.getCustomer(userId))!.mailbox!
    const mail: InboundMail = { to: mailbox, from: 'x@unknown.example', subject: 'hello', text: 'hi', messageId: '<ses-1@unknown.example>', references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: '' }
    const res = await h.call('POST', '/api/inbound/ses', { mails: [mail, { ...mail, to: 'nobody@mail.localhost', messageId: '<ses-2@x>' }] })
    expect(res.json).toMatchObject({ ok: true, received: 2, stored: 1 })
    // A subscription request is the mail driver's to verify and confirm (packages/mail ses.ts checks Amazon's
    // signature first). The route itself never opens a URL a caller sent.
    const fetched = vi.spyOn(globalThis, 'fetch')
    const sub = await h.call('POST', '/api/inbound/ses', { Type: 'SubscriptionConfirmation', SubscribeURL: 'https://sns.us-east-1.amazonaws.com/confirm', TopicArn: 'arn' })
    expect(sub.json).toMatchObject({ ok: true, received: 0 })
    expect(fetched).not.toHaveBeenCalled()
    fetched.mockRestore()
  })

  it('tasks: push on creation, resolve wakes the agent', async () => {
    expect((await h.call('POST', '/api/push-token', { token: 'short', platform: 'ios' })).status).toBe(400)
    expect((await h.call('POST', '/api/push-token', { token: 'ExponentPushToken[xyz123]', platform: 'ios' })).json).toEqual({ ok: true })
    for (const t of await h.deps.store.listTasks(userId, 'open')) await h.deps.store.resolveTask(userId, t.id, null, 'dismissed')
    const taskId = await h.deps.store.addTask(userId, { ref: null, kind: 'question', title: 'Use your old address?', body: 'A broker asks.', options: ['Yes', 'No'] })
    // Ten minutes for more cards to join it, then one alert in the hours alerts may come.
    await sendUpdates(h.deps, whenIts(10, 0.01), userId)
    expect(pushes).toHaveLength(1)
    expect(pushes[0]!.url).toBe('https://exp.host/--/api/v2/push/send')
    // What leaves for Expo, Apple and Google is the same fixed, generic text for every task: nothing of the task itself.
    expect(pushes[0]!.body[0]).toEqual({ to: 'ExponentPushToken[xyz123]', title: 'Sepia Privacy', body: 'Something in your account needs you.', sound: 'default', channelId: 'default', data: { taskId } })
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
    expect(res.headers.get('cache-control')).toBe('private, max-age=3600')
    expect((await h.app.request(url.pathname, { headers: { authorization: `Bearer ${await currentToken()}`, 'x-sepia-app': 'android/1.0.0+1' } })).headers.get('cache-control')).toBe('private, no-store')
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
