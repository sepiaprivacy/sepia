// "Needs you" cards a person can actually deal with: the message a card is about, choices that change the request,
// what happens after each, and the mailbox. Plus the notices that tell a person something happened. No network.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ATTESTATION_VERSION } from '@sepia/contracts'
import { PROFILE_HEADER, PUSH_CHANNEL, type Dashboard, type Household, type Me, type MessageDetail, type MessageRow, type RequestDetail, type SessionRow, type Task } from '@sepia/contracts'
import { newRequest, transition, type Request } from '@sepia/core'
import { MAILBOX_PAGE } from '../src/cards.ts'
import { refreshComplaints } from '../src/complaints.ts'
import { noticeTaskCreated, sendProgressNotices } from '../src/notices.ts'
import { describeDevice, ipHint } from '../src/device.ts'
import { PUSH_TEXT } from '../src/push.ts'
import { StubBrowserClient } from '../src/stubs.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const DAY = 86_400_000

describe.skipIf(!DATABASE_URL)('cards, mailbox and notices', () => {
  let h: Harness
  let token = ''
  let jordan = ''
  const pushes: { to: string; title: string; body: string; data: unknown }[] = []
  const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    pushes.push(...(JSON.parse(String(init?.body)) as typeof pushes))
    return new Response(JSON.stringify({ data: [{ status: 'ok' }] }), { headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  const dash = async (headers: Record<string, string> = {}) => (await h.callAs<Dashboard>(token, 'GET', '/api/dashboard', undefined, headers)).json
  const mailTo = (address: string, subject: RegExp) => h.mail.outbox.filter((m) => m.to === address && subject.test(m.subject))

  /** A request that was sent, with its letter stored and a reply from the broker. Returns the request and the reply's id. */
  async function sentWithReply(text: string): Promise<{ request: Request; messageId: string }> {
    const draft = (await h.deps.store.listRequests(jordan)).find((r) => r.state === 'draft' && r.channel === 'email')!
    const request = transition(draft, { type: 'sent', at: Date.now() }).request
    await h.deps.store.saveRequest(jordan, request)
    const mailbox = (await h.deps.store.getCustomer(jordan))!.mailbox!
    await h.deps.store.addMessage(jordan, { ref: request.ref, direction: 'out', messageId: `<letter-${request.ref}@mail.localhost>`, mail: { from: mailbox, to: 'privacy@broker.example', subject: `Request [${request.ref}]`, text: 'Please delete my data.' } })
    const stored = (await h.call<{ id: string }>('POST', '/api/dev/reply', { ref: request.ref, text })).json
    return { request, messageId: stored.id }
  }

  beforeAll(async () => {
    h = await setup('dev', { fetch: fakeFetch, browser: new StubBrowserClient() })
    token = await h.signIn('jordan@example.com')
    jordan = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Lee', jurisdiction: 'us-ca' })
    await h.authorize('Jordan Lee')
    await h.call('POST', '/api/onboarding/approve')
  })
  afterAll(async () => {
    await h?.close()
  })

  it('an unclear reply: the card shows the reply, offers what it could mean, and the answer changes the request', async () => {
    const { request, messageId } = await sentWithReply('Thanks. Ticket 4471 is closed, see https://broker.example/ticket/4471 for details.')
    // What core writes when the agent cannot classify a reply.
    const taskId = await h.deps.store.addTask(jordan, { ref: request.ref, kind: 'unclear_reply', title: 'A broker sent a reply that needs you', body: 'A reply needs a person to read it.', options: ['I dealt with it', 'Skip this broker'] })

    const card = (await dash()).tasks.find((t) => t.id === taskId)!
    expect(card.messageId).toBe(messageId)
    expect(card.options).toEqual(['They deleted my data', 'They hold nothing on me', 'They refused', 'They want more information', 'They want an ID document', 'They want their web form used', 'Keep asking them', 'Skip this broker'])
    expect(card.options).not.toContain('I dealt with it')
    // Every choice says what Sepia then does.
    for (const o of card.options) expect(card.outcomes?.[o], o).toMatch(/\w+/)
    expect(card.outcomes?.['They hold nothing on me']).toContain('not counted as a deletion')
    expect((await h.call<Task>('GET', `/api/tasks/${taskId}`)).json).toMatchObject({ id: taskId, messageId })

    // The full message, inside the app, with its links listed (never opened by the app itself).
    const message = (await h.call<MessageDetail>('GET', `/api/messages/${messageId}`)).json
    expect(message).toMatchObject({ direction: 'in', ref: request.ref, verified: true, text: expect.stringContaining('Ticket 4471 is closed'), links: ['https://broker.example/ticket/4471'] })
    // The request waits on the person while the card is open, and its page carries the card.
    const detail = (await h.call<RequestDetail>('GET', `/api/requests/${request.ref}`)).json
    expect(detail.request).toMatchObject({ group: 'needs_you', standing: 'needs_you', binding: true, regulator: { name: expect.any(String), url: expect.stringMatching(/^https:/) } })
    expect(detail.tasks?.map((t) => t.id)).toEqual([taskId])

    // An answer that is not on the card is refused; a real one closes the request.
    expect((await h.call('POST', `/api/tasks/${taskId}/resolve`, { answer: 'Whatever' })).status).toBe(400)
    expect((await h.deps.store.getTask(jordan, taskId))?.status).toBe('open')
    expect((await h.call<Task>('POST', `/api/tasks/${taskId}/resolve`, { answer: 'They deleted my data' })).json.status).toBe('done')
    expect(await h.deps.store.getRequest(jordan, request.ref)).toMatchObject({ state: 'deleted', closedAt: expect.any(Number) })
    const after = (await h.call<RequestDetail>('GET', `/api/requests/${request.ref}`)).json
    expect(after.request).toMatchObject({ group: 'removed', standing: 'deleted' })
    expect(after.messages.find((m) => m.id === messageId)?.classifiedAs).toBe('deleted')
    expect(after.timeline.some((e) => e.kind === 'request_updated' && /you read their reply as saying your data is deleted/.test(e.summary))).toBe(true)
  })

  it("the request page leaves out what is only for the agent and the operator, as Home does", async () => {
    const { request } = await sentWithReply('We received your request.')
    await h.deps.store.addEvent(jordan, { actor: 'agent', kind: 'agent.rejected', ref: request.ref, summary: `Skipped a form: ${request.ref} has none due.`, data: { tool: 'fill_form' } })
    await h.deps.store.addEvent(jordan, { actor: 'system', kind: 'letter_sent', ref: request.ref, summary: 'Sent a reminder to them.' })
    const { timeline } = (await h.call<RequestDetail>('GET', `/api/requests/${request.ref}`)).json
    expect(timeline.map((e) => e.summary)).toContain('Sent a reminder to them.')
    expect(timeline.filter((e) => e.kind === 'agent.rejected' || e.summary.includes('Skipped a form'))).toEqual([])
    await h.deps.store.saveRequest(jordan, { ...(await h.deps.store.getRequest(jordan, request.ref))!, state: 'skipped' })
  })

  it('"they hold nothing on me" closes the request as no record found, counted apart from deletions', async () => {
    const { request } = await sentWithReply('We have no record of you.')
    const taskId = await h.deps.store.addTask(jordan, { ref: request.ref, kind: 'unclear_reply', title: 'x', body: 'y', options: ['I dealt with it', 'Skip this broker'] })
    await h.call('POST', `/api/tasks/${taskId}/resolve`, { answer: 'They hold nothing on me' })
    const d = await dash()
    expect(d.requests.find((r) => r.ref === request.ref)).toMatchObject({ state: 'no_record', group: 'closed', standing: 'no_record', label: 'No record found' })
    expect(d.totals).toMatchObject({ confirmedDeleted: 1, noRecord: 1 })
  })

  it('a refused request: its complaint packet has one card that says who files, links the regulator, and "I filed it" closes the request', async () => {
    const { request } = await sentWithReply('We decline.')
    await h.deps.store.saveRequest(jordan, { ...(await h.deps.store.getRequest(jordan, request.ref))!, state: 'complaint_ready' })
    // What happens after an agent turn: one packet per regulator, and one card for it (complaints.ts).
    await refreshComplaints(h.deps, jordan)
    const card = (await dash()).tasks.find((t) => t.kind === 'complaint')!
    expect(card.ref).toBeNull()
    expect(card.title).toMatch(/1 company did not comply: your complaint packet is ready/)
    expect(card.body).toMatch(/You file it yourself/)
    expect(card.body).toMatch(/Sepia never files in your name/)
    expect(card.options).toEqual(['I filed it', 'Not now'])
    for (const o of card.options) expect(card.outcomes?.[o], o).toMatch(/\w+/)
    expect(card.link?.url).toMatch(/^https:\/\//)
    // The packet itself is one tap away.
    const packet = await h.call('GET', `/api/tasks/${card.id}/packet`)
    expect(packet.status).toBe(200)
    expect((await h.call<Task>('POST', `/api/tasks/${card.id}/resolve`, { answer: 'I filed it' })).json.status).toBe('done')
    expect(await h.deps.store.getRequest(jordan, request.ref)).toMatchObject({ state: 'complaint_filed' })
    expect((await h.deps.store.listEvents(jordan, {})).map((e) => e.kind)).toContain('complaint_filed')
    expect((await dash()).requests.find((r) => r.ref === request.ref)).toMatchObject({ group: 'closed', label: 'Complaint filed' })
  })

  it('the request page records an answer that came some other way; a complaint is filed on its packet, not on the request; neither sends anything', async () => {
    const letters = () => h.mail.outbox.filter((m) => m.to !== 'jordan@example.com').length
    const before = letters()
    const detail = async (ref: string) => (await h.call<RequestDetail>('GET', `/api/requests/${ref}`)).json
    const record = (ref: string, answer: string) => h.call<RequestDetail>('POST', `/api/requests/${ref}/answer`, { answer })

    // Sent and waiting: the broker phoned, or wrote to the person's own inbox.
    const { request } = await sentWithReply('We will get back to you.')
    const card = await h.deps.store.addTask(jordan, { ref: request.ref, kind: 'unclear_reply', title: 'x', body: 'y', options: ['I dealt with it', 'Skip this broker'] })
    expect(Object.keys((await detail(request.ref)).answers ?? {})).toEqual(['They deleted my data', 'They hold nothing on me'])
    // Only what the page offers: an answer that would make Sepia write a letter is not one of them.
    expect((await record(request.ref, 'They refused')).status).toBe(400)
    expect((await record('req-nope0000', 'They deleted my data')).status).toBe(404)
    const closed = await record(request.ref, 'They hold nothing on me')
    expect(closed.status).toBe(200)
    expect(closed.json.request).toMatchObject({ state: 'no_record', standing: 'no_record' })
    expect(closed.json.answers).toEqual({})
    expect(closed.json.timeline.some((e) => e.kind === 'request_updated' && /as saying they hold nothing on you/.test(e.summary))).toBe(true)
    // The card that still asked about it is gone with it.
    expect((await h.deps.store.getTask(jordan, card))?.status).toBe('dismissed')
    // A queued request has nothing to record yet.
    const queued = (await h.deps.store.listRequests(jordan)).find((r) => r.state === 'draft')!
    expect((await detail(queued.ref)).answers).toEqual({})
    expect((await record(queued.ref, 'They deleted my data')).status).toBe(400)

    // Refused twice. A complaint is filed per regulator, on its packet, never on the request page; a late deletion
    // by the broker can still be recorded there. A packet for this regulator was filed minutes ago, so no second
    // card comes this week: the packet waits on the complaints list, and is marked as filed from it.
    const refused = (await sentWithReply('We decline.')).request
    await h.deps.store.saveRequest(jordan, { ...(await h.deps.store.getRequest(jordan, refused.ref))!, state: 'complaint_ready' })
    await refreshComplaints(h.deps, jordan)
    expect((await dash()).tasks.some((t) => t.kind === 'complaint')).toBe(false)
    expect(Object.keys((await detail(refused.ref)).answers ?? {})).toEqual(['They deleted my data', 'They hold nothing on me'])
    expect((await record(refused.ref, 'I filed the complaint')).status).toBe(400)
    const packets = (await h.call<{ packets: { id: string; status: string; brokers: { ref: string }[] }[] }>('GET', '/api/complaints')).json.packets
    const open = packets.find((x) => x.status === 'ready' && x.brokers.some((b) => b.ref === refused.ref))!
    expect((await h.call('POST', `/api/complaints/${open.id}/filed`)).status).toBe(200)
    expect((await detail(refused.ref)).request).toMatchObject({ state: 'complaint_filed' })
    expect(letters()).toBe(before)
  })

  it('a blocked web form: the card links the broker’s page, and "I submitted it myself" marks the request sent', async () => {
    const draft = (await h.deps.store.listRequests(jordan)).find((r) => r.state === 'draft' && r.channel === 'email')!
    await h.deps.store.saveRequest(jordan, { ...draft, state: 'form_needed' })
    const before = (await dash()).requests.find((r) => r.ref === draft.ref)!
    // The agent's own work is not shown as the person's.
    expect(before).toMatchObject({ group: 'working', standing: 'with_sepia' })
    const taskId = await h.deps.store.addTask(jordan, { ref: draft.ref, kind: 'form_blocked', title: 'Their web form needs you', body: 'x', options: ['I submitted it myself', 'Skip this broker'] })
    const card = (await dash()).tasks.find((t) => t.id === taskId)!
    expect(card.link?.url).toMatch(/^https:\/\//)
    expect(Object.keys(card.outcomes ?? {})).toEqual(['I submitted it myself', 'Skip this broker'])
    await h.call('POST', `/api/tasks/${taskId}/resolve`, { answer: 'I submitted it myself' })
    expect(await h.deps.store.getRequest(jordan, draft.ref)).toMatchObject({ state: 'sent', channel: 'form', dueAt: expect.any(Number) })
  })

  it('the mailbox lists every message, including mail that matched no request, and marks what failed the sender check', async () => {
    const mailbox = (await h.deps.store.getCustomer(jordan))!.mailbox!
    await h.deps.store.addInbound(jordan, {
      ref: null,
      authentic: false,
      reason: 'no_reference',
      mail: { to: mailbox, from: 'promo@unknown.example', subject: 'Act now', text: 'Click https://unknown.example/win', messageId: '<junk-1@unknown.example>', references: [], spf: 'none', dkim: 'none', receivedAt: Date.now(), raw: 'From: promo@unknown.example\r\n\r\nClick' },
    })
    const list = (await h.call<MessageRow[]>('GET', '/api/messages')).json
    expect(list.length).toBeGreaterThanOrEqual(7)
    expect(list[0]!.at).toBeGreaterThanOrEqual(list.at(-1)!.at)
    const junk = list.find((m) => m.subject === 'Act now')!
    expect(junk).toMatchObject({ ref: null, broker: null, direction: 'in', verified: false })
    expect(list.find((m) => m.direction === 'out')).toMatchObject({ verified: null, broker: expect.any(String) })
    expect((await h.call('GET', '/api/messages/msg_nope')).status).toBe(404)

    // A card written for it by the agent carries the message, so it can be read (agent runner: setAsideUnverified).
    const taskId = await h.deps.store.addTask(jordan, { ref: null, kind: 'unclear_reply', title: 'A message we could not verify', body: 'From promo@unknown.example', options: ['It is genuine', 'Ignore it'], messageId: junk.id })
    const card = (await dash()).tasks.find((t) => t.id === taskId)!
    expect(card.messageId).toBe(junk.id)
    expect(card.options).toEqual(['It is genuine', 'Ignore it'])
    await h.call('POST', `/api/tasks/${taskId}/resolve`, { answer: 'Ignore it' })

    // Another customer cannot read any of it.
    const other = await h.signIn('eve@example.com')
    expect((await h.callAs(other, 'GET', `/api/messages/${junk.id}`)).status).toBe(404)
    expect((await h.callAs<MessageRow[]>(other, 'GET', '/api/messages')).json).toEqual([])
    h.setToken(token)
  })

  it('a long mailbox still shows today’s mail first, and the dashboard never reads the mailbox', async () => {
    const eve = await h.signIn('long@example.com')
    const id = (await h.callAs<Me>(eve, 'GET', '/api/me')).json.user!.id
    h.setToken(token)
    const add = (n: number) => h.deps.store.addMessage(id, { ref: null, direction: 'out', messageId: `<bulk-${n}@mail.localhost>`, mail: { from: 'long@mail.localhost', to: 'privacy@broker.example', subject: `Letter ${n}`, text: `Body ${n}` } })
    const oldest = await add(0)
    for (let n = 1; n <= MAILBOX_PAGE; n += 50) await Promise.all(Array.from({ length: 50 }, (_, i) => add(n + i)))
    await new Promise((r) => setTimeout(r, 5))
    const newest = await add(MAILBOX_PAGE + 1)

    const list = (await h.callAs<MessageRow[]>(eve, 'GET', '/api/messages')).json
    expect(list).toHaveLength(MAILBOX_PAGE)
    expect(list[0]).toMatchObject({ id: newest, subject: `Letter ${MAILBOX_PAGE + 1}` })
    // Older mail is not listed here, but is still read by its id (from its request's page).
    expect(list.some((m) => m.id === oldest)).toBe(false)
    expect((await h.callAs<MessageDetail>(eve, 'GET', `/api/messages/${oldest}`)).json).toMatchObject({ id: oldest, text: 'Body 0' })

    // The dashboard is polled every half minute: it looks up the one reply a card is about by id, nothing more.
    const { request, messageId } = await sentWithReply('Noted.')
    const taskId = await h.deps.store.addTask(jordan, { ref: request.ref, kind: 'unclear_reply', title: 'x', body: 'y', options: ['I dealt with it', 'Skip this broker'] })
    const reads = [vi.spyOn(h.deps.store, 'listMessages'), vi.spyOn(h.deps.store, 'getMessage')]
    expect((await dash()).tasks.find((t) => t.id === taskId)?.messageId).toBe(messageId)
    for (const spy of reads) {
      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
    }
    await h.call('POST', `/api/tasks/${taskId}/resolve`, { answer: 'Skip this broker' })
  })

  it('the activity feed leaves out the agent’s own budget and guard-rail notes', async () => {
    await h.deps.store.addEvent(jordan, { actor: 'system', kind: 'agent_budget', ref: null, summary: 'The agent stopped early: reached the cost limit ($0.25).' })
    await h.deps.store.addEvent(jordan, { actor: 'agent', kind: 'agent.rejected', ref: null, summary: 'Refused a call to a tool that does not exist.' })
    const feed = (await dash()).activity.map((a) => a.summary).join('\n')
    expect(feed).not.toMatch(/cost limit|tool that does not exist/)
    expect(feed).toMatch(/you read their reply/)
  })

  it('a push says nothing about the person, the broker or the listing; a guardian’s phone hears about a dependent', async () => {
    await h.call('POST', '/api/push-token', { token: 'ExponentPushToken[jordan-phone]', platform: 'ios' })
    pushes.length = 0
    await h.deps.store.addTask(jordan, { ref: null, kind: 'confirm_listing', title: 'Is this you on Spokeo?', body: 'Spokeo lists Jordan Lee, 38 (Oakland, CA). Lists a relative you named (Riley Lee).', options: ["Yes, that's me", 'Not me'] })
    await new Promise((r) => setTimeout(r, 80))
    expect(pushes).toEqual([{ to: 'ExponentPushToken[jordan-phone]', title: PUSH_TEXT.title, body: PUSH_TEXT.own, sound: 'default', channelId: PUSH_CHANNEL, data: expect.objectContaining({ kind: 'confirm_listing' }) }])
    expect(JSON.stringify(pushes)).not.toMatch(/Spokeo|Jordan|Oakland|Riley/)

    await h.call('POST', '/api/household', { name: 'Home' })
    const hh = (await h.call<Household>('POST', '/api/household/dependents', { legalName: 'Maya Lee', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json
    const maya = hh.members.find((m) => m.kind === 'dependent')!.profileId
    pushes.length = 0
    await h.deps.store.addTask(maya, { ref: null, kind: 'question', title: 'About Maya Lee', body: 'Maya Lee detail', options: [] })
    await new Promise((r) => setTimeout(r, 80))
    expect(pushes).toHaveLength(1)
    expect(pushes[0]).toMatchObject({ to: 'ExponentPushToken[jordan-phone]', body: PUSH_TEXT.other })
    expect(JSON.stringify(pushes)).not.toMatch(/Maya/)

    // Signing out takes the phone off.
    expect((await h.call('POST', '/api/push-token/remove', { token: 'ExponentPushToken[jordan-phone]' })).json).toEqual({ ok: true })
    expect(await h.deps.store.listPushTokens(jordan)).toEqual([])
  })

  it('email: one "needs you" a day, never with details, and not at all once turned off', async () => {
    const needsYou = () => mailTo('jordan@example.com', /needs you/)
    await h.deps.store.setNoticeState(jordan, { needsYouAt: 0 })
    const before = needsYou().length
    const now = Date.now()
    expect(await noticeTaskCreated(h.deps, jordan, { kind: 'question' }, now)).toBe(1)
    // More cards the same day: still one email.
    expect(await noticeTaskCreated(h.deps, jordan, { kind: 'confirm_listing' }, now + 3_600_000)).toBe(0)
    expect(needsYou().length).toBe(before + 1)
    const mail = needsYou().at(-1)!
    expect(mail.from).toContain('no-reply@')
    expect(mail.text).toContain('http://localhost:8081/home')
    expect(mail.text).toContain('turn these emails off in Settings')
    expect(mail.text).not.toMatch(/Jordan|Lee|Spokeo|broker\.example/)
    // The next day there may be another; the setup card never mails.
    expect(await noticeTaskCreated(h.deps, jordan, { kind: 'approve_first_letters' }, now + 2 * DAY)).toBe(0)
    expect(await noticeTaskCreated(h.deps, jordan, { kind: 'question' }, now + 2 * DAY)).toBe(1)

    // Opting out is respected, for own cards and for a dependent's.
    const off = (await h.call<Me>('POST', '/api/notifications', { email: false })).json
    expect(off.notifications).toEqual({ email: false })
    expect(await noticeTaskCreated(h.deps, jordan, { kind: 'question' }, now + 9 * DAY)).toBe(0)
    expect((await h.call<Me>('POST', '/api/notifications', { email: true })).json.notifications).toEqual({ email: true })
  })

  it('email: the first confirmed deletion once, and a weekly summary that keeps "no data held" apart', async () => {
    const digest = () => mailTo('jordan@example.com', /progress with Sepia Privacy this week/)
    const milestone = () => mailTo('jordan@example.com', /confirmed it deleted/)
    const now = Date.now()
    // A child with requests of their own is part of the guardian's summary, without their name.
    const maya = (await h.call<Household>('GET', '/api/household')).json.members.find((m) => m.kind === 'dependent')!.profileId
    await h.deps.store.seedRequests(maya, [newRequest('req-00maya01', (await h.deps.store.listRequests(jordan))[0]!.brokerId, 'us-ca')])
    const first = await sendProgressNotices(h.deps, now)
    expect(first).toEqual({ milestones: 1, digests: 1 })
    expect(milestone()).toHaveLength(1)
    const text = digest().at(-1)!.text
    expect(text).toContain('For you:')
    expect(text).toContain('For someone you manage:')
    expect(text).not.toMatch(/Maya/)
    expect(text).toMatch(/Say they deleted your data: 1/)
    expect(text).toMatch(/Said they found no record \(not counted as a removal\): 2/)
    // The two refused requests ended in a complaint the person filed: they are listed as ended, not as removed.
    expect(text).toMatch(/Ended without a removal: 2/)
    expect(text).toMatch(/Needs you: \d+ thing/)
    // The summary names no broker and quotes no reply.
    expect(text).not.toMatch(/broker\.example|Ticket 4471|We decline/)

    // Nothing twice: not the same day, and not the next week if nothing changed and nothing waits on the person.
    expect(await sendProgressNotices(h.deps, now + 3_600_000)).toEqual({ milestones: 0, digests: 0 })
    for (const t of await h.deps.store.listTasks(jordan, 'open')) await h.deps.store.resolveTask(jordan, t.id, null, 'dismissed')
    for (const id of (await h.call<Household>('GET', '/api/household')).json.members.filter((m) => m.kind === 'dependent').map((m) => m.profileId)) {
      for (const t of await h.deps.store.listTasks(id, 'open')) await h.deps.store.resolveTask(id, t.id, null, 'dismissed')
    }
    expect((await sendProgressNotices(h.deps, now + 8 * DAY)).digests).toBe(0)
    // While something waits on the person, the weekly summary keeps coming even if no count moved.
    const waiting = await h.deps.store.addTask(jordan, { ref: null, kind: 'question', title: 'q', body: 'b', options: [] })
    expect((await sendProgressNotices(h.deps, now + 9 * DAY)).digests).toBe(1)
    await h.deps.store.resolveTask(jordan, waiting, null, 'dismissed')
    expect((await sendProgressNotices(h.deps, now + 17 * DAY)).digests).toBe(0)
    // A change brings the next one.
    const draft = (await h.deps.store.listRequests(jordan)).find((r) => r.state === 'draft')!
    await h.deps.store.saveRequest(jordan, { ...draft, state: 'deleted', sentAt: now, closedAt: now })
    expect(await sendProgressNotices(h.deps, now + 24 * DAY)).toEqual({ milestones: 0, digests: 1 })
    expect(digest().at(-1)!.text).toMatch(/Say they deleted your data: 2/)
    // Turned off: none.
    await h.call('POST', '/api/notifications', { email: false })
    await h.deps.store.saveRequest(jordan, { ...draft, state: 'no_record', sentAt: now, closedAt: now })
    expect(await sendProgressNotices(h.deps, now + 40 * DAY)).toEqual({ milestones: 0, digests: 0 })
    await h.call('POST', '/api/notifications', { email: true })
  })

  it('a sign-in from a device not seen before is mailed to the account; so is a download of the export', async () => {
    const signIns = () => mailTo('jordan@example.com', /New sign-in/)
    const before = signIns().length
    // The same browser signing in again while its session is alive: no mail.
    await h.signIn('jordan@example.com')
    expect(signIns().length).toBe(before)
    /** A sign-in from some device: its browser string (none: the same as the sessions above) and its address. */
    const signInFrom = async (headers: Record<string, string>) => {
      const sent = await h.callAs(null, 'POST', '/api/auth/sign-in/magic-link', { email: 'jordan@example.com', callbackURL: 'http://localhost:8081/' })
      expect(sent.status).toBe(200)
      const link = h.mail.lastTo('jordan@example.com')!.text.match(/https?:\/\/\S+/)![0]
      const res = await h.app.request(link, { headers: { origin: 'http://localhost:8081', ...headers } })
      await new Promise((r) => setTimeout(r, 100))
      return res.headers.get('set-auth-token')!
    }
    // The same browser string from another address is somebody else's computer (millions share each string): mailed.
    await signInFrom({ 'x-forwarded-for': '198.51.100.7' })
    expect(signIns().length).toBe(before + 1)
    // Another device.
    const phone = await signInFrom({ 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 20_0 like Mac OS X) AppleWebKit/605.1.15 Version/20.0 Mobile Safari/604.1' })
    expect(signIns().length).toBe(before + 2)
    expect(signIns().at(-1)!.text).toMatch(/Safari on iPhone/)
    expect(signIns().at(-1)!.text).toMatch(/Sign out everywhere else/)
    // A brand-new account's first sign-in is not "new device" mail.
    await h.signIn('newcomer@example.com')
    expect(mailTo('newcomer@example.com', /New sign-in/)).toHaveLength(0)

    // Devices are listed without raw user agents or full addresses, and the others can be signed out.
    const sessions = (await h.callAs<SessionRow[]>(phone, 'GET', '/api/account/sessions')).json
    expect(sessions.length).toBeGreaterThanOrEqual(2)
    expect(sessions.filter((s) => s.current)).toHaveLength(1)
    expect(sessions.find((s) => s.current)).toMatchObject({ device: 'Safari on iPhone' })
    expect(JSON.stringify(sessions)).not.toMatch(/Mozilla|AppleWebKit/)
    expect((await h.callAs<{ ended: number }>(phone, 'POST', '/api/account/sessions/revoke')).json.ended).toBeGreaterThanOrEqual(1)
    expect((await h.callAs(token, 'GET', '/api/me')).status).toBe(401)
    expect((await h.callAs(phone, 'GET', '/api/me')).status).toBe(200)
    token = phone
    h.setToken(phone)

    const exportsBefore = mailTo('jordan@example.com', /data was downloaded/).length
    const zip = await h.app.request('/api/account/export', { headers: { origin: 'http://localhost:8081', authorization: `Bearer ${phone}` } })
    expect(zip.status).toBe(200)
    await zip.arrayBuffer()
    await new Promise((r) => setTimeout(r, 100))
    expect(mailTo('jordan@example.com', /data was downloaded/).length).toBe(exportsBefore + 1)
  })

  it('describes a device and shortens an address for the screen', () => {
    expect(describeDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36')).toBe('Chrome on Mac')
    expect(describeDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0')).toBe('Firefox on Windows')
    expect(describeDevice(null)).toBe('Unknown device')
    expect(ipHint('203.0.113.77')).toBe('203.0.113.x')
    expect(ipHint(null)).toBeNull()
  })

  it('a dependent’s cards are told to the adults who manage them, never to the dependent', async () => {
    const hh = (await h.call<Household>('GET', '/api/household')).json
    const maya = hh.members.find((m) => m.kind === 'dependent')!.profileId
    await h.deps.store.setNoticeState(jordan, { needsYouAt: 0 })
    const before = mailTo('jordan@example.com', /needs you/).length
    expect(await noticeTaskCreated(h.deps, maya, { kind: 'question' })).toBe(1)
    const mail = mailTo('jordan@example.com', /needs you/)
    expect(mail.length).toBe(before + 1)
    expect(mail.at(-1)!.text).toContain('Something in the Sepia Privacy profile of someone you manage needs a decision')
    expect(mail.at(-1)!.text).not.toMatch(/Maya/)
    expect((await h.call<Dashboard>('GET', '/api/dashboard', undefined, { [PROFILE_HEADER]: maya })).status).toBe(200)
  })
})
