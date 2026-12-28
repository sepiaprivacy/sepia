// Multi-tenant isolation, households, invites and dependents (contracts "Accounts, households and profiles").
// Each `it` builds on the previous ones: alice owns a household, sam is her child (dependent), carol is an invited
// adult, bob is an unrelated user, dave owns another household.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ATTESTATION_VERSION } from '@sepia/contracts'
import { PROFILE_HEADER, type Dashboard, type Household, type InboundMail, type Me, type RequestDetail, type Task } from '@sepia/contracts'
import { isEncrypted } from '@sepia/db'
import { transition } from '@sepia/core'
import { canInviteAs, canRemove, resolveProfile, visibility } from '../src/tenancy.ts'
import { confirmLink, DATABASE_URL, setup, type Harness } from './helpers.ts'

const as = (profileId: string) => ({ [PROFILE_HEADER]: profileId })
const FAKE_PRF = 'prf_' + '0'.repeat(32)

describe.skipIf(!DATABASE_URL)('tenancy', () => {
  let h: Harness
  const t: Record<string, string> = {} // bearer tokens
  const id: Record<string, string> = {} // profile ids (= user ids for logins)

  beforeAll(async () => {
    h = await setup('dev')
  })
  afterAll(async () => {
    await h?.close()
  })

  async function signUp(name: string) {
    t[name] = await h.signIn(`${name}@example.com`)
    h.setToken(null)
    const me = await h.callAs<Me>(t[name]!, 'GET', '/api/me')
    id[name] = me.json.user!.id
    return id[name]!
  }

  /** Profile + authorization: lands on the 'approve' step with a mailbox and seeded requests. */
  async function onboardSelf(name: string, legalName: string) {
    await h.callAs(t[name]!, 'POST', '/api/onboarding/profile', { legalName, jurisdiction: 'us-ca' })
    const me = (await h.authorize<Me>(legalName, t[name]!)).json
    expect(me.customer?.onboardingStep).toBe('approve')
  }

  const household = async (name: string) => (await h.callAs<Household | null>(t[name]!, 'GET', '/api/household')).json
  const inviteToken = (email: string) => {
    const m = [...h.mail.outbox].reverse().find((x) => x.to === email && /invite\?token=/.test(x.text))
    const link = m?.text.match(/https?:\/\/\S+invite\?token=\S+/)?.[0]
    if (!link) throw new Error('no invite mail for ' + email)
    expect(link.startsWith('http://localhost:8081/invite?token=')).toBe(true)
    return decodeURIComponent(new URL(link).searchParams.get('token')!)
  }

  it('registration first: every customer and household route needs a session', async () => {
    const routes: [string, string][] = [
      ['GET', '/api/me'], ['POST', '/api/onboarding/profile'], ['POST', '/api/onboarding/emails'], ['POST', '/api/onboarding/authorize'],
      ['POST', '/api/onboarding/approve'], ['GET', '/api/dashboard'], ['GET', '/api/requests/req-00000000'],
      ['GET', '/api/requests/req-00000000/form-runs/form_x/screenshot'], ['POST', '/api/tasks/task_x/resolve'], ['POST', '/api/agent/pause'],
      ['POST', '/api/agent/resume'], ['POST', '/api/agent/run'], ['POST', '/api/push-token'], ['POST', '/api/dev/reply'],
      ['GET', '/api/household'], ['POST', '/api/household'], ['POST', '/api/household/invites'], ['DELETE', '/api/household/invites/inv_x'],
      ['POST', '/api/household/invites/accept'], ['POST', '/api/household/dependents'], ['DELETE', '/api/household/members/x'], ['POST', '/api/household/leave'],
    ]
    for (const [method, path] of routes) expect((await h.callAs(null, method, path, method === 'GET' ? undefined : {}, as(FAKE_PRF))).status, `${method} ${path}`).toBe(401)
  })

  it('sign-up creates the login and its own profile (profile id = user id) in one go', async () => {
    for (const n of ['alice', 'bob', 'carol', 'dave', 'eve']) await signUp(n)
    for (const n of ['alice', 'bob', 'carol', 'dave', 'eve']) expect((await h.deps.store.getCustomer(id[n]!))?.userId).toBe(id[n])
    const cors = await h.app.request('/api/household/members/x', { method: 'OPTIONS', headers: { origin: 'http://localhost:8081', 'access-control-request-method': 'DELETE', 'access-control-request-headers': PROFILE_HEADER } })
    expect(cors.headers.get('access-control-allow-methods')).toContain('DELETE')
    expect(cors.headers.get('access-control-allow-headers')?.toLowerCase()).toContain(PROFILE_HEADER.toLowerCase())
  })

  it('two unrelated users cannot read or change anything of each other, with or without a forged header', async () => {
    await onboardSelf('alice', 'Alice Lee')
    await onboardSelf('bob', 'Bob Stone')
    const aliceReq = (await h.deps.store.listRequests(id.alice!))[0]!
    const aliceTask = (await h.deps.store.listTasks(id.alice!, 'open'))[0]!
    const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
    const runId = await h.deps.store.addFormRun(id.alice!, aliceReq.ref, { outcome: 'submitted', finalUrl: null, screenshot: png, notes: '', steps: 1, model: 'm', seconds: 1 })

    // Bob's own scope: alice's ids simply do not exist.
    expect((await h.callAs(t.bob!, 'GET', `/api/requests/${aliceReq.ref}`)).status).toBe(404)
    expect((await h.callAs(t.bob!, 'GET', `/api/requests/${aliceReq.ref}/form-runs/${runId}/screenshot`)).status).toBe(404)
    expect((await h.callAs(t.bob!, 'POST', `/api/tasks/${aliceTask.id}/resolve`, {})).status).toBe(404)
    expect((await h.callAs(t.bob!, 'POST', '/api/dev/reply', { ref: aliceReq.ref, text: 'x' })).status).toBe(404)
    const bobDash = (await h.callAs<Dashboard>(t.bob!, 'GET', '/api/dashboard')).json
    expect(bobDash.requests.some((r) => r.ref === aliceReq.ref)).toBe(false)
    expect(bobDash.tasks.some((x) => x.id === aliceTask.id)).toBe(false)

    // Forged header: alice's real id, a well-formed unknown id, garbage. Every route refuses with 403 before acting.
    const routes: [string, string, unknown?][] = [
      ['GET', '/api/me'], ['POST', '/api/onboarding/profile', { legalName: 'Mallory', jurisdiction: 'us-ca' }], ['POST', '/api/onboarding/emails', { address: 'm@evil.example' }],
      ['POST', '/api/onboarding/authorize', { signedName: 'Alice Lee', agree: true }], ['POST', '/api/onboarding/approve'], ['GET', '/api/dashboard'],
      ['GET', `/api/requests/${aliceReq.ref}`], ['GET', `/api/requests/${aliceReq.ref}/form-runs/${runId}/screenshot`], ['POST', `/api/tasks/${aliceTask.id}/resolve`, {}],
      ['POST', '/api/agent/pause'], ['POST', '/api/agent/resume'], ['POST', '/api/agent/run'], ['POST', '/api/push-token', { token: 'ExponentPushToken[evil]', platform: 'ios' }],
      ['POST', '/api/dev/reply', { ref: aliceReq.ref, text: 'x' }],
    ]
    for (const forged of [id.alice!, FAKE_PRF, 'prf_nope', '../alice', ' ' + id.alice!]) {
      for (const [method, path, body] of routes) {
        const r = await h.callAs(t.bob!, method, path, body, as(forged))
        expect(r.status, `${method} ${path} as ${forged}`).toBe(403)
        expect(r.json).toMatchObject({ error: 'profile_forbidden' })
      }
    }
    const alice = (await h.deps.store.getCustomer(id.alice!))!
    expect(alice).toMatchObject({ legalName: 'Alice Lee', status: 'onboarding', firstLettersApprovedAt: null })
    // Nothing bob tried added an address, and alice's sign-in email is not in her letters unless she adds it.
    expect(alice.knownEmails.map((e) => e.address)).toEqual([])
    expect(await h.deps.store.listPushTokens(id.alice!)).toEqual([])
    expect((await h.deps.store.getTask(id.alice!, aliceTask.id))?.status).toBe('open')
    // Your own id in the header is just your own profile.
    expect((await h.callAs<Me>(t.alice!, 'GET', '/api/me', undefined, as(id.alice!))).json.customer?.legalName).toBe('Alice Lee')
  })

  it('creates a household: the caller becomes owner; seats come from the plan (FAMILY_BETA in dev)', async () => {
    expect(await household('alice')).toBeNull()
    const hh = (await h.callAs<Household>(t.alice!, 'POST', '/api/household', { name: 'The Lees' })).json
    expect(hh).toMatchObject({ name: 'The Lees', plan: 'sepia', seats: 10, members: [{ profileId: id.alice, role: 'owner', kind: 'adult', status: 'active', isMe: true, canManage: true, name: 'Alice Lee' }] })
    expect((await h.callAs(t.alice!, 'POST', '/api/household', { name: 'Again' })).json).toMatchObject({ error: 'already_in_household' })
    expect(await household('bob')).toBeNull()
  })

  it('owner adds a dependent (attestation recorded) and manages them end to end through the header', async () => {
    expect((await h.callAs(t.alice!, 'POST', '/api/household/dependents', { legalName: 'Sam Lee', relationship: 'child' })).status).toBe(400) // no attest
    const hh = (await h.callAs<Household>(t.alice!, 'POST', '/api/household/dependents', { legalName: 'Sam Lee', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json
    const sam = hh.members.find((m) => m.kind === 'dependent')!
    expect(sam).toMatchObject({ name: 'Sam Lee', role: 'member', status: 'active', isMe: false, canManage: true, onboardingStep: 'profile' })
    expect(sam.profileId).toMatch(/^prf_[0-9a-f]{32}$/)
    id.sam = sam.profileId
    const attest = (await h.deps.store.listEvents(id.sam, {})).find((e) => e.kind === 'dependent_added')!
    expect(attest.actor).toBe('user')
    expect(await h.deps.store.eventData(id.sam, attest.id)).toMatchObject({ attestedBy: id.alice, relationship: 'child', attestedAt: expect.any(Number) })
    // In the database the attestation is one encrypted value: nobody reading the table learns who acts for whom.
    const [row] = await h.deps.db.$client`select data from events where id = ${attest.id}`
    expect(isEncrypted(row!.data)).toBe(true)

    const S = as(id.sam)
    let me = (await h.callAs<Me>(t.alice!, 'GET', '/api/me', undefined, S)).json
    expect(me.user?.id).toBe(id.alice) // the login stays alice
    expect(me.customer).toMatchObject({ legalName: 'Sam Lee', onboardingStep: 'profile' })

    me = (await h.callAs<Me>(t.alice!, 'POST', '/api/onboarding/profile', { legalName: 'Sam Lee', jurisdiction: 'us-ca' }, S)).json
    expect(me.customer?.knownEmails).toEqual([]) // alice's sign-in email is not added to Sam
    // A child with no email address is set up all the same: no address is required to go on.
    expect(me.customer?.onboardingStep).toBe('authorize')
    // The guardian's own sign-in email is not "already proven" for the child: it gets a link like any other.
    me = (await h.callAs<Me>(t.alice!, 'POST', '/api/onboarding/emails', { address: 'alice@example.com' }, S)).json
    expect(me.customer?.knownEmails).toEqual([{ address: 'alice@example.com', verifiedAt: null, letters: true }])
    me = (await h.callAs<Me>(t.alice!, 'POST', '/api/emails/remove', { address: 'alice@example.com' }, S)).json
    expect(me.customer?.knownEmails).toEqual([])

    // The guardian signs with their own legal name, on Sam's behalf.
    expect((await h.authorize('Sam Lee', t.alice!, S)).status).toBe(400)
    me = (await h.authorize<Me>('Alice Lee', t.alice!, S)).json
    expect(me.customer).toMatchObject({ onboardingStep: 'approve', authorizedAt: expect.any(Number), mailbox: expect.stringMatching(/^m[0-9a-f]{10}\.[0-9a-f]{4}@mail\.localhost$/) })
    expect((await h.deps.store.getCustomer(id.sam))!.authorization).toMatchObject({ signedName: 'Alice Lee', onBehalfOf: 'Sam Lee', signedByUserId: id.alice, relationship: 'child' })
    const [raw] = await h.deps.db.$client`select "authorization" from customers where user_id = ${id.sam}`
    expect(isEncrypted(raw!.authorization.signedName) && isEncrypted(raw!.authorization.onBehalfOf)).toBe(true)

    const dash = (await h.callAs<Dashboard>(t.alice!, 'GET', '/api/dashboard', undefined, S)).json
    const approve = dash.tasks.find((x) => x.kind === 'approve_first_letters')!
    expect(dash.totals.queued).toBeGreaterThan(500)
    // Sam's task is not on alice's own dashboard, and cannot be resolved without the header.
    expect((await h.callAs<Dashboard>(t.alice!, 'GET', '/api/dashboard')).json.tasks.some((x) => x.id === approve.id)).toBe(false)
    expect((await h.callAs(t.alice!, 'POST', `/api/tasks/${approve.id}/resolve`, {})).status).toBe(404)
    expect((await h.callAs<Task>(t.alice!, 'POST', `/api/tasks/${approve.id}/resolve`, {}, S)).json.status).toBe('done')
    expect((await h.callAs<Me>(t.alice!, 'GET', '/api/me', undefined, S)).json.customer).toMatchObject({ onboardingStep: 'done', status: 'active' })
    expect((await h.waitForTurn((x) => x.userId === id.sam && x.trigger.type === 'tick')).userId).toBe(id.sam)

    // Pause/resume act on Sam only.
    expect((await h.callAs<Me>(t.alice!, 'POST', '/api/agent/pause', undefined, S)).json.customer?.status).toBe('paused')
    expect((await h.deps.store.getCustomer(id.alice!))!.status).toBe('onboarding')
    expect((await h.callAs<Me>(t.alice!, 'POST', '/api/agent/resume', undefined, S)).json.customer?.status).toBe('active')
    // A phone belongs to the login, whichever profile is open: alice is told about Sam's cards on her own phone.
    expect((await h.callAs(t.alice!, 'POST', '/api/push-token', { token: 'ExponentPushToken[alice-phone]', platform: 'ios' }, S)).json).toEqual({ ok: true })
    expect(await h.deps.store.listPushTokens(id.sam)).toEqual([])
    expect((await h.deps.store.listPushTokens(id.alice!)).map((x) => x.token)).toEqual(['ExponentPushToken[alice-phone]'])

    // Bob cannot reach Sam.
    for (const [m, p] of [['GET', '/api/me'], ['GET', '/api/dashboard'], ['POST', '/api/agent/pause']] as const) expect((await h.callAs(t.bob!, m, p, undefined, S)).status).toBe(403)
  })

  it('agent turns and inbound mail route to the right profile (dependents get their own mailbox)', async () => {
    const S = as(id.sam!)
    const request = (await h.deps.store.listRequests(id.sam!)).find((r) => r.channel === 'email')!
    await h.deps.store.saveRequest(id.sam!, transition(request, { type: 'sent', at: Date.now() }).request)
    const samBox = (await h.deps.store.getCustomer(id.sam!))!.mailbox!
    await h.deps.store.addMessage(id.sam!, { ref: request.ref, direction: 'out', messageId: '<sam-letter@mail.localhost>', mail: { from: samBox, to: 'privacy@broker.example', subject: `Request [${request.ref}]`, text: 'letter' } })

    const out = (await h.callAs(t.alice!, 'POST', '/api/dev/reply', { ref: request.ref, text: 'Deleted.' }, S)).json
    expect(out).toMatchObject({ status: 'stored', userId: id.sam, ref: request.ref, authentic: true })
    expect((await h.waitForTurn((x) => x.trigger.type === 'inbound' && x.trigger.messageId === out.id)).userId).toBe(id.sam)
    const detail = (await h.callAs<RequestDetail>(t.alice!, 'GET', `/api/requests/${request.ref}`, undefined, S)).json
    expect(detail.messages.map((m) => m.direction)).toEqual(['out', 'in'])
    expect((await h.callAs(t.alice!, 'GET', `/api/requests/${request.ref}`)).status).toBe(404) // not alice's

    // Pushed mail is routed by mailbox: Sam's box → Sam; alice's box → alice.
    const aliceBox = (await h.deps.store.getCustomer(id.alice!))!.mailbox!
    const mail = (to: string, mid: string): InboundMail => ({ to, from: 'x@unknown.example', subject: 'hi', text: 'hi', messageId: mid, references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: '' })
    expect((await h.call('POST', '/api/inbound/ses', { mails: [mail(samBox, '<s1@x>'), mail(aliceBox, '<a1@x>')] })).json).toMatchObject({ stored: 2 })
    expect((await h.deps.store.listMessages(id.sam!)).some((m) => m.messageId === '<s1@x>')).toBe(true)
    expect((await h.deps.store.listMessages(id.sam!)).some((m) => m.messageId === '<a1@x>')).toBe(false)
    expect((await h.deps.store.listMessages(id.alice!)).map((m) => m.messageId)).toEqual(['<a1@x>'])
  })

  it('invites an adult: hashed token, encrypted email, link to the app; any login can accept once', async () => {
    expect((await h.callAs(t.bob!, 'POST', '/api/household/invites', { email: 'carol@example.com' })).json).toMatchObject({ error: 'no_household' })
    const hh = (await h.callAs<Household>(t.alice!, 'POST', '/api/household/invites', { email: 'Carol.Private@example.com' })).json
    const pending = hh.members.find((m) => m.status === 'invited')!
    expect(pending).toMatchObject({ inviteEmail: 'carol.private@example.com', kind: 'adult', role: 'member', name: null, totals: null })
    expect(pending.profileId).toMatch(/^inv_/)
    expect((await h.callAs(t.alice!, 'POST', '/api/household/invites', { email: 'carol.private@example.com' })).json).toMatchObject({ error: 'already_invited' })
    const token = inviteToken('carol.private@example.com')
    const [row] = await h.deps.db.$client`select invite_email, invite_token_hash, invite_expires_at from household_members where profile_id = ${pending.profileId}`
    expect(isEncrypted(row!.invite_email)).toBe(true)
    expect(row!.invite_token_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(row!.invite_token_hash).not.toContain(token)
    expect(Number(row!.invite_expires_at) - Date.now()).toBeGreaterThan(6.9 * 86_400_000)

    // Carol signs in with a different address than invited, onboards herself, then accepts.
    await onboardSelf('carol', 'Carol Diaz')
    expect((await h.callAs(t.carol!, 'POST', '/api/household/invites/accept', { token: 'x'.repeat(43) })).json).toMatchObject({ error: 'invalid_invite' })
    const joined = (await h.callAs<Household>(t.carol!, 'POST', '/api/household/invites/accept', { token })).json
    expect(joined.members.find((m) => m.isMe)).toMatchObject({ profileId: id.carol, role: 'member', kind: 'adult', status: 'active', inviteEmail: null })
    // Reuse: the token is gone after one use.
    const reuse = await h.callAs(t.eve!, 'POST', '/api/household/invites/accept', { token })
    expect(reuse.status).toBe(404)
    expect(reuse.json).toMatchObject({ error: 'invalid_invite' })
  })

  it("an invited adult's letters, replies and tasks stay private: the owner sees only totals", async () => {
    const carolReq = (await h.deps.store.listRequests(id.carol!))[0]!
    await h.deps.store.saveRequest(id.carol!, transition(carolReq, { type: 'sent', at: Date.now() }).request)
    await h.deps.store.addMessage(id.carol!, { ref: carolReq.ref, direction: 'out', messageId: '<carol-1@x>', mail: { from: 'c@x', to: 'b@x', subject: 'Carol secret', text: 'Carol secret' } })
    const carolTask = await h.deps.store.addTask(id.carol!, { ref: carolReq.ref, kind: 'question', title: 'Carol secret question', body: 'secret', options: [] })

    const hh = (await household('alice'))!
    const carol = hh.members.find((m) => m.profileId === id.carol)!
    expect(carol).toMatchObject({ name: 'Carol Diaz', kind: 'adult', canManage: false, inviteEmail: null, onboardingStep: 'approve', totals: { contacted: 1, removed: 0, waiting: 0, needsYou: 2 } }) // her question card and her "approve your first letters" card
    expect(JSON.stringify(hh)).not.toContain('secret')

    const C = as(id.carol!)
    for (const [m, p, b] of [
      ['GET', '/api/me'], ['GET', '/api/dashboard'], ['GET', `/api/requests/${carolReq.ref}`], ['POST', `/api/tasks/${carolTask}/resolve`, {}],
      ['POST', '/api/agent/pause'], ['POST', '/api/onboarding/emails', { address: 'x@y.example' }], ['POST', '/api/dev/reply', { ref: carolReq.ref, text: 'x' }],
    ] as const) expect((await h.callAs(t.alice!, m, p, b, C)).status, `${m} ${p}`).toBe(403)
    expect((await h.callAs(t.alice!, 'GET', `/api/requests/${carolReq.ref}`)).status).toBe(404)
    expect((await h.callAs(t.alice!, 'POST', `/api/tasks/${carolTask}/resolve`, {})).status).toBe(404)
    expect((await h.deps.store.getTask(id.carol!, carolTask))?.status).toBe('open')

    // Carol (member, not admin) sees no one else's progress and cannot open Sam either way round.
    const carolView = (await household('carol'))!
    expect(carolView.members.find((m) => m.profileId === id.alice)).toMatchObject({ totals: null, onboardingStep: null, canManage: false, name: null })
    expect(carolView.members.find((m) => m.profileId === id.sam)).toMatchObject({ totals: null, canManage: false, name: null })
    // Legal names are for the person, the owner and admins: a plain member sees roles, not names.
    expect(JSON.stringify(carolView)).not.toMatch(/Alice Lee|Sam Lee/)
    expect(carolView.members.find((m) => m.isMe)?.name).toBe('Carol Diaz')
    expect(carolView.removed).toBeUndefined()
    expect((await h.callAs(t.carol!, 'GET', '/api/dashboard', undefined, as(id.sam!))).status).toBe(403)
    expect((await h.callAs(t.carol!, 'GET', '/api/dashboard', undefined, as(id.alice!))).status).toBe(403)
    // ...and her own data is all hers.
    expect((await h.callAs<Dashboard>(t.carol!, 'GET', '/api/dashboard')).json.tasks.map((x) => x.id)).toContain(carolTask)
  })

  it('members cannot invite, add dependents or remove people', async () => {
    expect((await h.callAs(t.carol!, 'POST', '/api/household/invites', { email: 'z@example.com' })).json).toMatchObject({ error: 'forbidden' })
    expect((await h.callAs(t.carol!, 'POST', '/api/household/dependents', { legalName: 'Kid Diaz', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).status).toBe(403)
    expect((await h.callAs(t.carol!, 'DELETE', `/api/household/members/${id.sam}`)).status).toBe(403)
    expect((await h.callAs(t.carol!, 'DELETE', `/api/household/members/${id.alice}`)).status).toBe(403)
    expect((await h.callAs(t.alice!, 'DELETE', `/api/household/members/${id.bob}`)).json).toMatchObject({ error: 'not_found' }) // not in this household
  })

  it('invite expiry, revocation, wrong user and the seats limit', async () => {
    // Seats: alice, sam, carol = 3 of 4 on a plan for four.
    await h.deps.store.setHouseholdPlan((await h.deps.store.membershipOf(id.alice!))!.householdId, 'sepia', 4)
    await h.callAs(t.alice!, 'POST', '/api/household/invites', { email: 'eve@example.com' })
    const eveToken = inviteToken('eve@example.com')
    expect((await h.callAs(t.alice!, 'POST', '/api/household/invites', { email: 'frank@example.com' })).json).toMatchObject({ error: 'seats_full' })
    expect((await h.callAs(t.alice!, 'POST', '/api/household/dependents', { legalName: 'Kim Lee', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).status).toBe(409)

    // Expiry: an expired invite cannot be accepted and no longer holds a seat.
    await h.deps.db.$client`update household_members set invite_expires_at = ${Date.now() - 1000} where status = 'invited'`
    const expired = await h.callAs(t.eve!, 'POST', '/api/household/invites/accept', { token: eveToken })
    expect(expired.status).toBe(410)
    expect(expired.json).toMatchObject({ error: 'invite_expired' })

    // Revocation.
    let hh = (await h.callAs<Household>(t.alice!, 'POST', '/api/household/invites', { email: 'frank@example.com' })).json
    const frank = hh.members.find((m) => m.inviteEmail === 'frank@example.com')!
    const frankToken = inviteToken('frank@example.com')
    expect((await h.callAs(t.carol!, 'DELETE', `/api/household/invites/${frank.profileId}`)).status).toBe(403)
    hh = (await h.callAs<Household>(t.alice!, 'DELETE', `/api/household/invites/${frank.profileId}`)).json
    expect(hh.members.some((m) => m.profileId === frank.profileId)).toBe(false)
    expect((await h.callAs(t.eve!, 'POST', '/api/household/invites/accept', { token: frankToken })).json).toMatchObject({ error: 'invalid_invite' })

    // Wrong user: someone already in a household (dave owns his own; alice is the inviter herself) cannot accept.
    await h.callAs(t.dave!, 'POST', '/api/household', { name: 'Dave home' })
    await h.callAs(t.alice!, 'POST', '/api/household/invites', { email: 'dave@example.com' })
    const daveToken = inviteToken('dave@example.com')
    expect((await h.callAs(t.dave!, 'POST', '/api/household/invites/accept', { token: daveToken })).json).toMatchObject({ error: 'already_in_household' })
    expect((await h.callAs(t.alice!, 'POST', '/api/household/invites/accept', { token: daveToken })).json).toMatchObject({ error: 'already_in_household' })
    // Dave's household is untouched and alice's still lists the pending invite.
    expect((await household('dave'))!.members.map((m) => m.profileId)).toEqual([id.dave])
    expect((await household('alice'))!.members.filter((m) => m.status === 'invited')).toHaveLength(2) // expired eve + dave
    // Alice cannot open Dave's (or anyone's) profile across households.
    expect((await h.callAs(t.alice!, 'GET', '/api/me', undefined, as(id.dave!))).status).toBe(403)
  })

  it('rate limits invites', async () => {
    for (let i = 0; i < 10; i++) await h.deps.store.addEvent(id.dave!, { actor: 'user', kind: 'household_invite_sent', ref: null, summary: 'x' })
    expect((await h.callAs(t.dave!, 'POST', '/api/household/invites', { email: 'q@example.com' })).status).toBe(429)
  })

  it('leaving and removing: adults keep their data; a removed dependent is stopped and kept, and unreachable', async () => {
    expect((await h.callAs(t.alice!, 'POST', '/api/household/leave')).json).toMatchObject({ error: 'owner_cannot_leave' })
    expect((await h.callAs(t.alice!, 'DELETE', `/api/household/members/${id.alice}`)).status).toBe(409)

    // Carol leaves; her own profile and data are untouched.
    expect((await h.callAs(t.carol!, 'POST', '/api/household/leave')).json).toBeNull()
    expect(await household('carol')).toBeNull()
    expect((await h.callAs<Dashboard>(t.carol!, 'GET', '/api/dashboard')).json.totals.contacted).toBe(1)
    expect((await household('alice'))!.members.some((m) => m.profileId === id.carol)).toBe(false)

    // Alice removes Sam: agent paused, data kept, profile no longer reachable.
    const samRequests = (await h.deps.store.listRequests(id.sam!)).length
    const hh = (await h.callAs<Household>(t.alice!, 'DELETE', `/api/household/members/${id.sam}`)).json
    expect(hh.members.some((m) => m.profileId === id.sam)).toBe(false)
    expect((await h.deps.store.getCustomer(id.sam!))!.status).toBe('paused')
    expect((await h.deps.store.listRequests(id.sam!)).length).toBe(samRequests)
    expect((await h.callAs(t.alice!, 'GET', '/api/dashboard', undefined, as(id.sam!))).status).toBe(403)
    expect(await h.deps.store.listActiveUserIds()).not.toContain(id.sam)

    // Sam is still listed for the owner, with the day the data is deleted if nothing is done.
    expect(hh.removed).toEqual([{ profileId: id.sam, name: 'Sam Lee', removedAt: expect.any(Number), deleteAt: expect.any(Number) }])
    expect(hh.removed![0]!.deleteAt - hh.removed![0]!.removedAt).toBe(30 * 86_400_000)

    // With only pending invites left the owner still cannot leave; revoke them.
    for (const m of (await household('alice'))!.members.filter((x) => x.status === 'invited')) await h.callAs(t.alice!, 'DELETE', `/api/household/invites/${m.profileId}`)
    // Closing the household now would leave Sam's data with nobody able to delete it: refused until Sam is
    // restored or deleted.
    const blocked = await h.callAs(t.alice!, 'POST', '/api/household/leave')
    expect(blocked.status).toBe(409)
    expect(blocked.json).toMatchObject({ error: 'removed_dependents_remain' })
    expect((await h.deps.store.getCustomer(id.sam!))?.legalName).toBe('Sam Lee')

    // Restore: Sam is a member again, still paused; then removed and deleted for good.
    expect((await h.callAs(t.carol!, 'POST', `/api/household/members/${id.sam}/restore`)).status).toBe(404) // carol left: no household
    const back = (await h.callAs<Household>(t.alice!, 'POST', `/api/household/members/${id.sam}/restore`)).json
    expect(back.members.find((m) => m.profileId === id.sam)).toMatchObject({ kind: 'dependent', status: 'active', canManage: true })
    expect(back.removed).toEqual([])
    expect((await h.callAs<Me>(t.alice!, 'GET', '/api/me', undefined, as(id.sam!))).json.customer?.status).toBe('paused')
    expect((await h.callAs(t.alice!, 'POST', `/api/household/members/${id.sam}/restore`)).json).toMatchObject({ error: 'not_removed' })
    await h.callAs(t.alice!, 'DELETE', `/api/household/members/${id.sam}`)
    expect((await h.callAs<Household>(t.alice!, 'DELETE', `/api/household/members/${id.sam}?purge=1`, { confirm: 'DELETE' })).json.removed).toEqual([])
    expect(await h.deps.store.getCustomer(id.sam!)).toBeNull()

    // Alone now: leaving deletes the household.
    expect((await h.callAs(t.alice!, 'POST', '/api/household/leave')).json).toBeNull()
    expect(await household('alice')).toBeNull()
    expect((await h.callAs<Me>(t.alice!, 'GET', '/api/me')).json.customer?.legalName).toBe('Alice Lee')
  })

  it('an admin (invited as admin by the owner) manages dependents but not the owner or other admins', async () => {
    await h.callAs(t.bob!, 'POST', '/api/household', { name: 'Stones' })
    expect((await h.callAs(t.bob!, 'POST', '/api/household/invites', { email: 'eve@example.com', role: 'admin' })).status).toBe(200)
    await h.callAs(t.eve!, 'POST', '/api/household/invites/accept', { token: inviteToken('eve@example.com') })
    const hh = (await h.callAs<Household>(t.eve!, 'POST', '/api/household/dependents', { legalName: 'Grandpa Stone', relationship: 'managed_adult', attest: true, statementVersion: ATTESTATION_VERSION })).json
    const gp = hh.members.find((m) => m.kind === 'dependent')!
    expect(gp.canManage).toBe(true)
    expect((await h.callAs(t.eve!, 'GET', '/api/me', undefined, as(gp.profileId))).status).toBe(200)
    expect((await h.callAs(t.bob!, 'GET', '/api/me', undefined, as(gp.profileId))).status).toBe(200) // the owner too
    expect((await h.callAs(t.eve!, 'GET', '/api/me', undefined, as(id.bob!))).status).toBe(403)
    expect((await h.callAs(t.eve!, 'DELETE', `/api/household/members/${id.bob}`)).status).toBe(403)
    expect((await h.callAs(t.eve!, 'POST', '/api/household/invites', { email: 'x@example.com', role: 'admin' })).status).toBe(403)
    expect((await h.callAs(t.bob!, 'DELETE', `/api/household/members/${id.eve}`)).status).toBe(200)
    // Eve lost admin rights over Grandpa together with her membership.
    expect((await h.callAs(t.eve!, 'GET', '/api/me', undefined, as(gp.profileId))).status).toBe(403)
  })
})

describe('tenancy rules (pure)', () => {
  const m = (profileId: string, role: 'owner' | 'admin' | 'member', kind: 'adult' | 'dependent' = 'adult', householdId = 'h1') =>
    ({ profileId, householdId, role, kind, status: 'active', relationship: null, inviteEmail: null, inviteExpiresAt: null, invitedBy: null, removedAt: null, createdAt: 0 }) as const

  it('resolves only own profiles and managed dependents', async () => {
    const store = { canManageDependent: async (u: string, p: string) => u === 'u1' && p === 'prf_' + 'a'.repeat(32) }
    expect(await resolveProfile(store, 'u1', undefined)).toEqual({ ok: true, profileId: 'u1' })
    expect(await resolveProfile(store, 'u1', 'u1')).toEqual({ ok: true, profileId: 'u1' })
    expect(await resolveProfile(store, 'u1', 'prf_' + 'a'.repeat(32))).toEqual({ ok: true, profileId: 'prf_' + 'a'.repeat(32) })
    expect(await resolveProfile(store, 'u2', 'prf_' + 'a'.repeat(32))).toMatchObject({ ok: false, status: 403 })
    expect(await resolveProfile(store, 'u1', 'u2')).toMatchObject({ ok: false, status: 403 })
  })

  it('invite, remove and visibility permissions', () => {
    const owner = m('o', 'owner'), admin = m('a', 'admin'), member = m('x', 'member'), kid = m('k', 'member', 'dependent')
    expect([canInviteAs(owner, 'admin'), canInviteAs(owner, 'member'), canInviteAs(admin, 'member'), canInviteAs(admin, 'admin'), canInviteAs(member, 'member'), canInviteAs(owner, 'owner')]).toEqual([true, true, true, false, false, false])
    expect([canRemove(owner, admin), canRemove(owner, kid), canRemove(admin, kid), canRemove(admin, member), canRemove(admin, owner), canRemove(admin, m('a2', 'admin')), canRemove(member, kid), canRemove(owner, m('z', 'member', 'adult', 'h2'))]).toEqual([true, true, true, true, false, false, false, false])
    expect(visibility(owner, member)).toEqual({ isMe: false, canManage: false, progress: true, inviteEmail: false })
    expect(visibility(owner, kid)).toMatchObject({ canManage: true, progress: true })
    expect(visibility(member, owner)).toMatchObject({ canManage: false, progress: false })
    expect(visibility(member, kid)).toMatchObject({ canManage: false, progress: false })
  })
})
