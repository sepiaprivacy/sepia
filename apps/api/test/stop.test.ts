// What stops Sepia stops it everywhere, not only inside an agent turn: a card answer that would make Sepia write to
// a broker is refused while the agent is paused, after the authorization is withdrawn and without a plan; the same
// answer posted twice is applied once; and before any authorization is signed, "that's me" on an audit listing is
// recorded but starts no work. No network.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PEOPLE_SEARCH_TURN_NOTE } from '@sepia/agent'
import { type Dashboard, type Me, type PeopleSearchReport, type Task } from '@sepia/contracts'
import { brokers } from '@sepia/broker-data'
import { newRequest, transition, type Request } from '@sepia/core'
import { StubBrowserClient } from '../src/stubs.ts'
import { DATABASE_URL, setup, signed, type Harness } from './helpers.ts'

const LISTING = 'https://www.searchpeoplefree.com/find/jordan-lee-oakland'

/** A request that was sent, with a reply the agent could not classify: the open card a person answers. */
async function cardFor(h: Harness, profileId: string): Promise<{ request: Request; taskId: string }> {
  const draft = (await h.deps.store.listRequests(profileId)).find((r) => r.state === 'draft' && r.channel === 'email')!
  const request = transition(draft, { type: 'sent', at: Date.now() }).request
  await h.deps.store.saveRequest(profileId, request)
  const mailbox = (await h.deps.store.getCustomer(profileId))!.mailbox!
  await h.deps.store.addMessage(profileId, { ref: request.ref, direction: 'out', messageId: `<letter-${request.ref}@mail.localhost>`, mail: { from: mailbox, to: 'privacy@broker.example', subject: `Request [${request.ref}]`, text: 'Please delete my data.' } })
  const taskId = await h.deps.store.addTask(profileId, { ref: request.ref, kind: 'unclear_reply', title: 'A broker sent a reply that needs you', body: 'A reply needs a person to read it.', options: ['I dealt with it', 'Skip this broker'] })
  return { request, taskId }
}

/** A listing found by the audit, with its "Is this you?" card. */
async function listingFor(h: Harness, profileId: string, url = LISTING): Promise<{ listingId: string; taskId: string }> {
  const scanId = await h.deps.store.createScan(profileId, { trigger: 'audit', mode: 'approve', sitesTotal: 1 })
  await h.deps.store.updateScan(profileId, scanId, { status: 'done', finishedAt: Date.now() })
  const { listing } = await h.deps.store.upsertListing(profileId, { siteId: 'searchpeoplefree', listingUrl: url, verdict: 'match', details: { name: 'Jordan Lee', age: 38, locations: ['Oakland, CA'], relatives: [], phones: [], reasons: ['Name matches.'] }, screenshot: null, scanId, now: Date.now() })
  const taskId = await h.deps.store.addTask(profileId, { ref: null, kind: 'confirm_listing', title: 'Found you on SearchPeopleFree?', body: 'Is it you?', options: ["Yes, that's me", 'Not me'] })
  await h.deps.store.setListingTask(profileId, listing.id, taskId)
  return { listingId: listing.id, taskId }
}

describe.skipIf(!DATABASE_URL)('what stops Sepia stops card answers too', () => {
  let h: Harness
  let token = ''
  let jordan = ''
  /** Letters that went to brokers about one request (card answers that "send" are these). */
  const lettersFor = (ref: string) => h.mail.outbox.filter((m) => m.subject.includes(ref))
  /** Everything sent to anyone but the account itself (its own notices go there): mail to brokers. */
  const toBrokers = () => h.mail.outbox.filter((m) => m.to !== 'jordan@example.com').length
  const resolve = (taskId: string, answer: string) => h.callAs<Task & { error?: string; message?: string }>(token, 'POST', `/api/tasks/${taskId}/resolve`, { answer })

  beforeAll(async () => {
    h = await setup('dev', { browser: new StubBrowserClient(), env: { PEOPLE_SEARCH_MODE: 'approve' } })
    token = await h.signIn('jordan@example.com')
    jordan = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Lee', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
    await h.authorize('Jordan Lee')
    await h.call('POST', '/api/onboarding/approve')
  })
  afterAll(async () => {
    await h?.close()
  })

  it('while the agent is paused, an answer that would send a letter is refused and the card stays open; closing answers still work', async () => {
    const sends = await cardFor(h, jordan)
    const closes = await cardFor(h, jordan)
    await h.call('POST', '/api/agent/pause')
    const mailBefore = toBrokers()

    for (const answer of ['They want an ID document', 'They refused', 'They want more information', 'They want their web form used']) {
      const r = await resolve(sends.taskId, answer)
      expect(r.status, answer).toBe(409)
      expect(r.json, answer).toMatchObject({ error: 'paused', message: expect.stringMatching(/paused/) })
    }
    expect(toBrokers()).toBe(mailBefore)
    expect((await h.deps.store.getTask(jordan, sends.taskId))?.status).toBe('open')
    expect(await h.deps.store.getRequest(jordan, sends.request.ref)).toMatchObject({ state: 'sent', refusals: 0, answered: [] })
    // Recording what a broker said, or stopping, never sends anything: allowed whatever the agent's state.
    expect((await resolve(closes.taskId, 'They deleted my data')).status).toBe(200)
    expect((await h.deps.store.getRequest(jordan, closes.request.ref))?.state).toBe('deleted')
    expect(toBrokers()).toBe(mailBefore)

    // Resumed: the same answer is taken, and one letter goes out.
    await h.call('POST', '/api/agent/resume')
    expect((await resolve(sends.taskId, 'They want an ID document')).json.status).toBe('done')
    expect(lettersFor(sends.request.ref)).toHaveLength(1)
  })

  it('the same answer posted twice at once is applied once', async () => {
    const { request, taskId } = await cardFor(h, jordan)
    const [a, b] = await Promise.all([resolve(taskId, 'They refused'), resolve(taskId, 'They refused')])
    expect([a.status, b.status]).toEqual([200, 200])
    expect([a.json.status, b.json.status]).toEqual(['done', 'done'])
    // One real refusal: one answer to it, and no "refused twice" complaint.
    expect(await h.deps.store.getRequest(jordan, request.ref)).toMatchObject({ state: 'answered', refusals: 1 })
    expect(lettersFor(request.ref)).toHaveLength(1)
    expect((await h.deps.store.listTasks(jordan, 'open')).filter((t) => t.ref === request.ref && t.kind === 'complaint')).toEqual([])
    expect((await h.deps.store.listEvents(jordan, { ref: request.ref })).filter((e) => e.kind === 'task_resolved')).toHaveLength(1)
    // A third try, later, gets the stored card back and changes nothing.
    expect((await resolve(taskId, 'They refused')).json.status).toBe('done')
    expect((await h.deps.store.getRequest(jordan, request.ref))?.refusals).toBe(1)
  })

  it('after the authorization is withdrawn, no card answer sends or asks for a removal until a new one is signed', async () => {
    const letter = await cardFor(h, jordan)
    const skip = await cardFor(h, jordan)
    const mine = await listingFor(h, jordan)
    const notMine = await listingFor(h, jordan, `${LISTING}-2`)
    expect((await h.call<Me>('POST', '/api/authorization/revoke')).json.customer?.authorizationRevokedAt).toEqual(expect.any(Number))
    const mailBefore = toBrokers()
    const turnsBefore = h.agent.calls.length

    const refused = await resolve(letter.taskId, 'They want an ID document')
    expect(refused.status).toBe(409)
    expect(refused.json).toMatchObject({ error: 'authorization_required', message: expect.stringMatching(/withdrawn/) })
    expect(lettersFor(letter.request.ref)).toHaveLength(0)
    expect((await h.deps.store.getTask(jordan, letter.taskId))?.status).toBe('open')

    // "That's me" asks for a removal: refused on the card and on the listing itself. "Not me" stops one: accepted.
    const yes = await resolve(mine.taskId, "Yes, that's me")
    expect(yes.status).toBe(409)
    expect(yes.json).toMatchObject({ error: 'authorization_required' })
    expect((await h.call('POST', `/api/people-search/listings/${mine.listingId}/confirm`, { isMe: true })).status).toBe(409)
    expect(await h.deps.store.getListing(jordan, mine.listingId)).toMatchObject({ status: 'found', approved: false })
    expect((await h.deps.store.getTask(jordan, mine.taskId))?.status).toBe('open')
    expect((await h.call<PeopleSearchReport>('POST', `/api/people-search/listings/${notMine.listingId}/confirm`, { isMe: false })).status).toBe(200)
    expect((await h.deps.store.getListing(jordan, notMine.listingId))?.status).toBe('rejected')

    // Stopping is always possible.
    expect((await resolve(skip.taskId, 'Skip this broker')).status).toBe(200)
    expect((await h.deps.store.getRequest(jordan, skip.request.ref))?.state).toBe('skipped')
    expect(toBrokers()).toBe(mailBefore)
    await h.deps.jobs.drain('agent-turn')
    expect(h.agent.calls.length).toBe(turnsBefore)

    // Signed again: the answers are taken.
    await h.authorize('Jordan Lee')
    expect((await resolve(letter.taskId, 'They want an ID document')).json.status).toBe('done')
    expect(lettersFor(letter.request.ref)).toHaveLength(1)
    expect((await resolve(mine.taskId, "Yes, that's me")).json.status).toBe('done')
    expect(await h.deps.store.getListing(jordan, mine.listingId)).toMatchObject({ status: 'confirmed', approved: true })
  })

  it('before anything is signed, "that\'s me" on an audit listing is recorded and starts no agent turn; signing starts it', async () => {
    const t2 = await h.signIn('sam@example.com')
    const sam = (await h.callAs<Me>(t2, 'GET', '/api/me')).json.user!.id
    await h.callAs(t2, 'POST', '/api/onboarding/profile', { legalName: 'Sam Lee', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
    expect((await h.callAs<Me>(t2, 'GET', '/api/me')).json.customer).toMatchObject({ onboardingStep: 'authorize', authorizedAt: null })
    const { listingId } = await listingFor(h, sam)

    expect((await h.callAs(t2, 'POST', `/api/people-search/listings/${listingId}/confirm`, { isMe: true })).status).toBe(200)
    expect(await h.deps.store.getListing(sam, listingId)).toMatchObject({ status: 'confirmed', approved: true })
    // Nothing queued, nothing run, and the feed does not say a removal is under way.
    const [queued] = await h.deps.db.$client`select count(*)::int as n from pgboss.job where name = 'agent-turn' and data->>'userId' = ${sam}`
    expect(queued!.n).toBe(0)
    await h.deps.jobs.drain('agent-turn')
    expect(h.agent.calls.filter((c) => c.userId === sam)).toEqual([])
    const said = (await h.callAs<Dashboard>(t2, 'GET', '/api/dashboard')).json.activity.find((e) => e.kind === 'ps_listing_confirmed')!.summary
    expect(said).toMatch(/once you sign the authorization/)
    expect(said).not.toMatch(/is asking them/)

    expect((await h.authorize<Me>('Sam Lee', t2)).json.customer?.authorizedAt).toEqual(expect.any(Number))
    await h.waitForTurn((c) => c.userId === sam && c.trigger.type === 'user' && c.trigger.note === PEOPLE_SEARCH_TURN_NOTE)
    h.setToken(token)
  })

  it('one account cannot take another account’s phone off its alerts', async () => {
    const other = await h.signIn('riley@example.com')
    h.setToken(token)
    const phone = 'ExponentPushToken[jordans-phone]'
    expect((await h.call('POST', '/api/push-token', { token: phone, platform: 'ios' })).status).toBe(200)
    expect((await h.callAs(other, 'POST', '/api/push-token/remove', { token: phone })).status).toBe(200)
    expect(await h.deps.store.listPushTokens(jordan)).toEqual([{ token: phone, platform: 'ios' }])
    expect((await h.call('POST', '/api/push-token/remove', { token: phone })).status).toBe(200)
    expect(await h.deps.store.listPushTokens(jordan)).toEqual([])
  })
})

describe.skipIf(!DATABASE_URL)('card answers with plans enforced (BILLING_MODE=live)', () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('dev', { browser: new StubBrowserClient(), env: { BILLING_MODE: 'live' } })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('without a plan, an answer that would send a letter is refused; closing the request is not', async () => {
    await h.signIn('free@example.com')
    const free = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Free Person', jurisdiction: 'us-ca' })
    // As after a plan ended: set up, letters out, replies still arriving.
    await h.deps.store.updateCustomer(free, { ...signed('Free Person'), mailbox: 'free.person@mail.localhost', firstLettersApprovedAt: Date.now(), status: 'active' })
    await h.deps.store.seedRequests(free, [transition(newRequest('req-00free01', brokers.find((b) => b.email)!.id, 'us-ca'), { type: 'sent', at: Date.now() }).request])
    const taskId = await h.deps.store.addTask(free, { ref: 'req-00free01', kind: 'unclear_reply', title: 'x', body: 'y', options: ['I dealt with it', 'Skip this broker'] })
    // Mail to anyone but the account itself (the "needs you" notice goes there): letters to brokers.
    const letters = () => h.mail.outbox.filter((m) => m.to !== 'free@example.com')
    expect(letters()).toEqual([])

    const r = await h.call('POST', `/api/tasks/${taskId}/resolve`, { answer: 'They refused' })
    expect(r.status).toBe(409)
    expect(r.json).toMatchObject({ error: 'no_plan', message: expect.stringMatching(/needs a plan/) })
    expect(letters()).toEqual([])
    expect((await h.deps.store.getTask(free, taskId))?.status).toBe('open')
    expect((await h.call<Task>('POST', `/api/tasks/${taskId}/resolve`, { answer: 'They hold nothing on me' })).json.status).toBe('done')
    expect((await h.deps.store.getRequest(free, 'req-00free01'))?.state).toBe('no_record')
    expect(letters()).toEqual([])
  })
})
