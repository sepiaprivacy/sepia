// What a customer can correct and withdraw after setup: emails, where they live, their legal name (a new signature),
// the authorization itself, and the first letters as they really go out. No network.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ATTESTATION_VERSION } from '@sepia/contracts'
import { createBrokerDirectory, letterQueue } from '@sepia/agent'
import { PROFILE_HEADER, type AuthorizationView, type FirstLetters, type Household, type Me, type PeopleSearchReport } from '@sepia/contracts'
import { transition } from '@sepia/core'
import { isEncrypted } from '@sepia/db'
import { AUTHORIZATION_VERSION, authorizationText, sha256, signAuthorization } from '../src/authorization.ts'
import { EMAIL_CONFIRMATIONS_PER_DAY } from '../src/profile.ts'
import { runAgentTurn } from '../src/runtime.ts'
import { agentMayAct } from '../src/wiring.ts'
import { StubBrowserClient } from '../src/stubs.ts'
import { confirmLink, DATABASE_URL, setup, type Harness } from './helpers.ts'

const as = (profileId: string) => ({ [PROFILE_HEADER]: profileId })

describe.skipIf(!DATABASE_URL)('your account', () => {
  let h: Harness
  let jordan = ''
  let token = ''
  const me = async (headers: Record<string, string> = {}) => (await h.callAs<Me>(token, 'GET', '/api/me', undefined, headers)).json
  const auth = async (headers: Record<string, string> = {}) => (await h.callAs<AuthorizationView>(token, 'GET', '/api/authorization', undefined, headers)).json

  beforeAll(async () => {
    h = await setup('dev', { browser: new StubBrowserClient() })
    token = await h.signIn('jordan@example.com')
    jordan = (await me()).user!.id
  })
  afterAll(async () => {
    await h?.close()
  })

  it('the sign-in email is not in letters unless the person adds it; any address can be removed or re-sent', async () => {
    let m = (await h.call<Me>('POST', '/api/onboarding/profile', { legalName: 'Jordan Lee', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA', country: 'US' })).json
    expect(m.customer?.knownEmails).toEqual([])
    expect((await h.deps.store.getProfile(jordan))?.knownEmails).toEqual([])

    // Their choice: one tap, no confirmation mail (opening the sign-in link already proved the address).
    const before = h.mail.outbox.length
    m = (await h.call<Me>('POST', '/api/onboarding/emails', { address: 'jordan@example.com' })).json
    expect(m.customer?.knownEmails).toEqual([{ address: 'jordan@example.com', verifiedAt: expect.any(Number), letters: true }])
    expect(h.mail.outbox.length).toBe(before)

    // Another address needs its link. Sending it again makes the first link useless.
    await h.call('POST', '/api/onboarding/emails', { address: 'old@example.net' })
    const first = confirmLink(h.mail, 'old@example.net')
    m = (await h.call<Me>('POST', '/api/emails/resend', { address: 'old@example.net' })).json
    const second = confirmLink(h.mail, 'old@example.net')
    expect(second).not.toBe(first)
    expect((await h.app.request(first)).headers.get('location')).toContain('status=invalid')
    expect((await h.app.request(second)).headers.get('location')).toContain('status=ok')
    expect((await h.deps.store.getProfile(jordan))?.knownEmails).toEqual(['jordan@example.com', 'old@example.net'])

    // Removing takes it out of every letter sent from now on, the sign-in email included.
    m = (await h.call<Me>('POST', '/api/emails/remove', { address: 'Jordan@Example.com' })).json
    expect(m.customer?.knownEmails.map((e) => e.address)).toEqual(['old@example.net'])
    expect((await h.deps.store.getProfile(jordan))?.knownEmails).toEqual(['old@example.net'])
    expect((await h.call('POST', '/api/emails/remove', { address: 'nobody@example.com' })).status).toBe(404)
    expect((await h.call('POST', '/api/emails/resend', { address: 'nobody@example.com' })).status).toBe(404)
    expect((await h.call('POST', '/api/emails/remove', { address: 'not-an-email' })).status).toBe(400)
  })

  it('confirmation emails are limited per day, so nobody is flooded through Sepia', async () => {
    const sentBefore = h.mail.outbox.length
    const already = await h.deps.store.countEvents(jordan, 'email_confirmation_sent', Date.now() - 86_400_000)
    for (let i = already; i < EMAIL_CONFIRMATIONS_PER_DAY; i++) await h.deps.store.addEvent(jordan, { actor: 'system', kind: 'email_confirmation_sent', ref: null, summary: 'x' })
    const r = await h.call('POST', '/api/onboarding/emails', { address: 'victim@example.org' })
    expect(r.status).toBe(429)
    expect(r.json).toMatchObject({ error: 'email_rate_limited' })
    expect((await h.call('POST', '/api/emails/resend', { address: 'old@example.net' })).status).toBe(200) // already confirmed: nothing to send
    expect(h.mail.outbox.length).toBe(sentBefore)
    expect((await me()).customer?.knownEmails.map((e) => e.address)).toEqual(['old@example.net'])
  })

  it('the authorization text comes from the server, says only what the product does, and is stored exactly as signed', async () => {
    const view = await auth()
    expect(view).toMatchObject({ required: true, version: AUTHORIZATION_VERSION, signerName: 'Jordan Lee', current: null, revokedAt: null, history: [] })
    expect(view.textHash).toBe(sha256(view.text))
    expect(view.text).toContain('I, Jordan Lee, authorize Sepia Privacy')
    expect(view.text).toContain('withdraw this authorization in Settings')
    // Sepia prepares the record; the person files. No promise of filing, no ID, no CAPTCHA claims.
    expect(view.text).toContain('Sepia Privacy does not file complaints')
    expect(view.text).not.toMatch(/for my approval|captcha/i)

    // A signature that does not say which text it was made on is refused: by the route, and by the signing code
    // itself should any other caller leave the hash out.
    expect((await h.call('POST', '/api/onboarding/authorize', { signedName: 'Jordan Lee', agree: true })).status).toBe(400)
    await expect(signAuthorization(h.deps, { userId: jordan, profileId: jordan, signedName: 'Jordan Lee', ip: null, userAgent: null })).rejects.toMatchObject({ code: 'authorization_changed' })
    expect((await me()).customer?.authorizedAt).toBeNull()
    // So is a signature on words other than the ones shown.
    const stale = await h.call('POST', '/api/onboarding/authorize', { signedName: 'Jordan Lee', agree: true, textHash: 'a'.repeat(64) })
    expect(stale.status).toBe(409)
    expect(stale.json).toMatchObject({ error: 'authorization_changed' })
    expect((await me()).customer?.authorizedAt).toBeNull()

    const signed = (await h.call<Me>('POST', '/api/onboarding/authorize', { signedName: 'Jordan Lee', agree: true, textHash: view.textHash }, { 'user-agent': 'vitest' })).json
    expect(signed.customer).toMatchObject({ authorizedAt: expect.any(Number), authorizationRevokedAt: null, onboardingStep: 'approve' })

    const after = await auth()
    expect(after.current).toMatchObject({ signedName: 'Jordan Lee', version: AUTHORIZATION_VERSION, text: view.text, onBehalfOf: null })
    expect(after.history.map((x) => x.kind)).toEqual(['signed'])
    // Encrypted at rest, in the profile and in the history.
    const [row] = await h.deps.db.$client`select "authorization" from customers where user_id = ${jordan}`
    expect(isEncrypted(row!.authorization.text) && isEncrypted(row!.authorization.userAgent) && isEncrypted(row!.authorization.signedName)).toBe(true)
    expect((await h.deps.store.getCustomer(jordan))!.authorization).toMatchObject({ userAgent: 'vitest', signedName: 'Jordan Lee' })
    expect(row!.authorization.textHash).toBe(view.textHash)
    const [record] = await h.deps.db.$client`select text, signed_name, user_agent from authorization_records where user_id = ${jordan}`
    expect(isEncrypted(record!.text) && isEncrypted(record!.signed_name) && isEncrypted(record!.user_agent)).toBe(true)
    expect((await h.deps.store.listAuthorizationRecords(jordan))[0]).toMatchObject({ kind: 'signed', text: view.text, signedName: 'Jordan Lee', userAgent: 'vitest' })
  })

  it('where no law gives a right to delete, the text asks on the person’s behalf and claims no legal status', () => {
    const none = authorizationText({ legalName: 'Pat Doe', jurisdiction: 'us-other' }, Date.UTC(2026, 11, 22))
    expect(none).toContain('I, Pat Doe, authorize Sepia Privacy to act on my behalf')
    expect(none).not.toMatch(/authorized agent under/)
    expect(none).toContain('on December 22, 2026')
    const ca = authorizationText({ legalName: 'Pat Doe', jurisdiction: 'us-ca' }, Date.UTC(2026, 11, 22))
    expect(ca).toMatch(/as my authorized agent under the .+ and other privacy laws that apply/)
  })

  it('the legal name is locked once signed: it changes only with a new signature on the text for the new name', async () => {
    // The onboarding route cannot be used to swap the name after signing.
    const swap = await h.call('POST', '/api/onboarding/profile', { legalName: 'Someone Else', jurisdiction: 'us-ca' })
    expect(swap.status).toBe(409)
    expect(swap.json).toMatchObject({ error: 'name_locked' })
    // Saving the same name again (a different city) is not a name change.
    expect((await h.call('POST', '/api/onboarding/profile', { legalName: 'jordan  lee', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA', country: 'US' })).status).toBe(200)

    expect((await h.call('POST', '/api/profile/name', { legalName: 'Jordan Rivera' })).json).toMatchObject({ error: 'name_locked' })
    const preview = (await h.call<AuthorizationView>('POST', '/api/authorization/preview', { legalName: 'Jordan Rivera' })).json
    expect(preview.text).toContain('I, Jordan Rivera, authorize')
    expect(preview.signerName).toBe('Jordan Rivera')
    // Signing with the old name, or for a text that names another person, is refused; nothing changes.
    expect((await h.call('POST', '/api/profile/name', { legalName: 'Jordan Rivera', signedName: 'Jordan Lee', agree: true, textHash: preview.textHash })).status).toBe(400)
    expect((await h.call('POST', '/api/profile/name', { legalName: 'Jordan Rivera', signedName: 'Jordan Rivera', agree: true })).json).toMatchObject({ error: 'invalid_input' })
    expect((await h.call('POST', '/api/profile/name', { legalName: 'Jordan Rivera', signedName: 'Jordan Rivera', agree: true, textHash: (await auth()).textHash })).json).toMatchObject({ error: 'authorization_changed' })
    expect((await me()).customer?.legalName).toBe('Jordan Lee')

    const changed = (await h.call<Me>('POST', '/api/profile/name', { legalName: 'Jordan Rivera', signedName: 'Jordan Rivera', agree: true, textHash: preview.textHash })).json
    expect(changed.customer?.legalName).toBe('Jordan Rivera')
    const now = await auth()
    expect(now.current).toMatchObject({ signedName: 'Jordan Rivera', text: preview.text })
    expect(now.history.map((x) => x.kind)).toEqual(['signed', 'superseded', 'signed'])
    expect((await h.deps.store.getProfile(jordan))?.legalName).toBe('Jordan Rivera')
    expect(h.mail.lastTo('jordan@example.com')!.subject).toMatch(/legal name .* was changed/)
    expect(h.mail.lastTo('jordan@example.com')!.text).not.toMatch(/Rivera/)
    // The feed says what happened without printing either name.
    const events = await h.deps.store.listEvents(jordan, {})
    expect(events.find((e) => e.kind === 'name_changed')?.summary).not.toMatch(/Jordan|Rivera|Lee/)

    // A second change is allowed (a typo fixed twice); after that the account is not a tool for trying names.
    const back = (await h.call<AuthorizationView>('POST', '/api/authorization/preview', { legalName: 'Jordan Lee' })).json
    expect((await h.call('POST', '/api/profile/name', { legalName: 'Jordan Lee', signedName: 'Jordan Lee', agree: true, textHash: back.textHash })).status).toBe(200)
    const third = (await h.call<AuthorizationView>('POST', '/api/authorization/preview', { legalName: 'Third Name' })).json
    const refused = await h.call('POST', '/api/profile/name', { legalName: 'Third Name', signedName: 'Third Name', agree: true, textHash: third.textHash })
    expect(refused.status).toBe(429)
    expect(refused.json).toMatchObject({ error: 'name_change_limit' })
    expect((await me()).customer?.legalName).toBe('Jordan Lee')
  })

  it('the first letters shown for approval are the ones sent, in the order they are sent', async () => {
    const first = (await h.call<FirstLetters>('GET', '/api/onboarding/first-letters')).json
    expect(first.perDay).toBe(20)
    expect(first.first).toHaveLength(20)
    expect(first.total).toBe(first.byEmail + first.byForm)
    expect(first.emails).toEqual(['old@example.net'])
    expect(first.removal).toBe(true)
    // The same order the agent sends in (packages/agent brokers.ts): most-requested first, not by id.
    const requests = await h.deps.store.listRequests(jordan)
    const drafts = requests.filter((r) => r.state === 'draft' && r.channel === 'email')
    const order = letterQueue(createBrokerDirectory(), requests, 'us-ca').map((q) => q.broker.id)
    expect(first.first.map((b) => b.brokerId)).toEqual(order.slice(0, 20))
    expect(first.first.map((b) => b.brokerId)).not.toEqual(drafts.slice(0, 20).map((r) => r.brokerId))
    expect(first.first.every((b) => b.name && b.name !== b.brokerId)).toBe(true)
  })

  it('after a move, letters not sent yet go under the new place’s law; sent ones stay as sent', async () => {
    await h.call('POST', '/api/onboarding/approve')
    const requests = await h.deps.store.listRequests(jordan)
    const queuedInCa = requests.map((r) => r.brokerId).sort()
    const sent = requests.find((r) => r.channel === 'email')!
    await h.deps.store.saveRequest(jordan, transition(sent, { type: 'sent', at: Date.now() }).request)

    expect((await h.call('POST', '/api/profile', { jurisdiction: 'mars' })).status).toBe(400)
    const moved = (await h.call<Me>('POST', '/api/profile', { jurisdiction: 'us-tx', city: 'Austin', region: 'TX', country: 'US' })).json
    expect(moved.customer).toMatchObject({ jurisdiction: 'us-tx', city: 'Austin', region: 'TX', legalName: 'Jordan Lee' })
    const after = await h.deps.store.listRequests(jordan)
    expect(after.find((r) => r.ref === sent.ref)).toMatchObject({ jurisdiction: 'us-ca', state: 'sent' })
    const drafts = after.filter((r) => r.state === 'draft')
    expect(drafts.length).toBeGreaterThan(100)
    expect(drafts.every((r) => r.jurisdiction === 'us-tx')).toBe(true)
    expect((await h.deps.store.listEvents(jordan, {})).some((e) => e.kind === 'requests_repointed')).toBe(true)
    // Clearing the city is possible too.
    expect((await h.call<Me>('POST', '/api/profile', { jurisdiction: 'us-tx', city: null })).json.customer?.city).toBeNull()

    // Brokers that only hold data on Californians are off the queue, not closed as if the person had skipped them.
    const gone = queuedInCa.filter((id) => !after.some((r) => r.brokerId === id))
    expect(gone.length).toBeGreaterThan(0)
    expect(after.filter((r) => r.state === 'skipped')).toEqual([])
    // Moving back queues them again: the same companies as before the first move, under California's law.
    await h.call('POST', '/api/profile', { jurisdiction: 'us-ca', city: 'Oakland', region: 'CA', country: 'US' })
    const back = await h.deps.store.listRequests(jordan)
    expect(back.map((r) => r.brokerId).sort()).toEqual(queuedInCa)
    expect(back.filter((r) => r.state === 'draft').every((r) => r.jurisdiction === 'us-ca')).toBe(true)
    expect(back.filter((r) => r.state === 'skipped')).toEqual([])
    expect(back.find((r) => r.ref === sent.ref)).toMatchObject({ jurisdiction: 'us-ca', state: 'sent' })
  })

  it('withdrawing the authorization stops all new work, is recorded, and a new signature starts it again', async () => {
    await h.deps.store.scheduleWake(jordan, Date.now() + 86_400_000, { type: 'deadline', ref: 'req-x' })
    const revoked = (await h.call<Me>('POST', '/api/authorization/revoke')).json
    // Setup is not undone: the person stays on their dashboard, with the withdrawal shown.
    expect(revoked.customer).toMatchObject({ authorizedAt: null, authorizationRevokedAt: expect.any(Number), status: 'paused', onboardingStep: 'done' })
    const view = await auth()
    expect(view.current).toBeNull()
    expect(view.revokedAt).toEqual(expect.any(Number))
    expect(view.history.at(-1)).toMatchObject({ kind: 'revoked' })
    expect((await h.deps.store.listEvents(jordan, {})).some((e) => e.kind === 'authorization_revoked')).toBe(true)
    // The account is told by email, whoever was holding the device.
    expect(h.mail.lastTo('jordan@example.com')!.subject).toMatch(/authorization .* was withdrawn/)
    // Queued and scheduled work is gone.
    const [jobs] = await h.deps.db.$client`select count(*)::int as n from pgboss.job where data->>'userId' = ${jordan} and state in ('created', 'retry')`
    expect(jobs!.n).toBe(0)

    // Nothing that starts work is accepted, and a turn that slips through does nothing.
    for (const path of ['/api/agent/resume', '/api/agent/run', '/api/onboarding/approve', '/api/people-search/scan']) {
      const r = await h.call('POST', path)
      expect(r.status, path).toBe(409)
      expect(r.json, path).toMatchObject({ error: 'authorization_required' })
    }
    // Counted from here: a turn that began before the withdrawal may still have been starting when it came.
    const before = h.agent.calls.length
    await h.deps.store.updateCustomer(jordan, { status: 'active' })
    await runAgentTurn(h.deps, { userId: jordan, trigger: { type: 'tick' } })
    expect(h.agent.calls.length).toBe(before)
    await h.deps.store.updateCustomer(jordan, { status: 'paused' })
    // A turn that was already running is told too, before its next sending tool (packages/agent removalTool).
    const mayAct = agentMayAct(h.deps)
    expect(await mayAct(jordan)).toBe(false)
    expect(await mayAct('nobody-with-this-id')).toBe(false) // a deleted profile
    // Reading is still possible: the dashboard, the letters, the export.
    expect((await h.call('GET', '/api/dashboard')).status).toBe(200)
    // Withdrawing twice changes nothing.
    expect((await h.call<Me>('POST', '/api/authorization/revoke')).json.customer?.authorizationRevokedAt).toBe(revoked.customer?.authorizationRevokedAt)
    expect((await auth()).history.filter((x) => x.kind === 'revoked')).toHaveLength(1)

    // Signing again restarts the agent.
    const fresh = await auth()
    const again = (await h.call<Me>('POST', '/api/onboarding/authorize', { signedName: 'Jordan Lee', agree: true, textHash: fresh.textHash })).json
    expect(again.customer).toMatchObject({ authorizedAt: expect.any(Number), authorizationRevokedAt: null, status: 'active', onboardingStep: 'done' })
    await h.waitForTurn((t) => t.userId === jordan && t.trigger.type === 'user' && t.trigger.note === 'resumed')
    expect(await mayAct(jordan)).toBe(true)
    expect((await h.call('POST', '/api/agent/pause')).status).toBe(200)
    expect(await mayAct(jordan)).toBe(false)
    expect((await h.call<Me>('POST', '/api/agent/resume')).json.customer?.status).toBe('active')
  })

  it('a child with no email address is set up end to end, and the text the guardian signs says how they are related', async () => {
    const hh = (await h.call<Household>('POST', '/api/household', { name: 'Home' })).json
    expect(hh.members).toHaveLength(1)
    let house = (await h.call<Household>('POST', '/api/household/dependents', { legalName: 'Maya Lee', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json
    const maya = house.members.find((m) => m.kind === 'dependent')!.profileId
    const M = as(maya)
    let m = (await h.call<Me>('POST', '/api/onboarding/profile', { legalName: 'Maya Lee', jurisdiction: 'us-ca' }, M)).json
    expect(m.customer).toMatchObject({ knownEmails: [], onboardingStep: 'authorize' })
    const text = await auth(M)
    expect(text.signerName).toBe('Jordan Lee')
    expect(text.text).toContain('I, Jordan Lee, am the parent or legal guardian of Maya Lee')
    m = (await h.call<Me>('POST', '/api/onboarding/authorize', { signedName: 'Jordan Lee', agree: true, textHash: text.textHash }, M)).json
    // No address, and still: a mailbox, queued requests, ready to approve.
    expect(m.customer).toMatchObject({ onboardingStep: 'approve', knownEmails: [], mailbox: expect.stringContaining('@') })
    m = (await h.call<Me>('POST', '/api/onboarding/approve', undefined, M)).json
    expect(m.customer).toMatchObject({ onboardingStep: 'done', status: 'active' })
    expect((await h.deps.store.getProfile(maya))?.knownEmails).toEqual([])
    expect((await auth(M)).current).toMatchObject({ onBehalfOf: 'Maya Lee', relationship: 'child', signedName: 'Jordan Lee' })

    // An adult in their care: the page does not call the carer a parent.
    house = (await h.call<Household>('POST', '/api/household/dependents', { legalName: 'Rosa Lee', relationship: 'managed_adult', attest: true, statementVersion: ATTESTATION_VERSION })).json
    const rosa = house.members.find((x) => x.kind === 'dependent' && x.profileId !== maya)!.profileId
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Rosa Lee', jurisdiction: 'us-ca' }, as(rosa))
    const rosaText = (await auth(as(rosa))).text
    expect(rosaText).toContain('I, Jordan Lee, am authorized by Rosa Lee to act for them')
    expect(rosaText).not.toMatch(/parent or legal guardian/)
  })

  it('a name can still be corrected before anything is signed, a few times; the scan is run again for the new name', async () => {
    const t2 = await h.signIn('sam@example.com')
    const sam = (await h.callAs<Me>(t2, 'GET', '/api/me')).json.user!.id
    await h.callAs(t2, 'POST', '/api/onboarding/profile', { legalName: 'Sam Smiht', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
    expect((await h.callAs<PeopleSearchReport>(t2, 'POST', '/api/people-search/scan')).status).toBe(200)
    const firstScan = (await h.deps.store.latestScan(sam))!
    await h.deps.store.updateScan(sam, firstScan.id, { status: 'done', finishedAt: Date.now() })
    // Back one screen, typo fixed.
    expect((await h.callAs<Me>(t2, 'POST', '/api/onboarding/profile', { legalName: 'Sam Smith', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })).json.customer?.legalName).toBe('Sam Smith')
    expect((await h.deps.store.latestScan(sam))!.id).not.toBe(firstScan.id)
    expect((await h.callAs(t2, 'POST', '/api/onboarding/profile', { legalName: 'Sam Smyth', jurisdiction: 'us-ca' })).status).toBe(200)
    const third = await h.callAs(t2, 'POST', '/api/onboarding/profile', { legalName: 'Target Person', jurisdiction: 'us-ca' })
    expect(third.status).toBe(429)
    expect(third.json).toMatchObject({ error: 'name_change_limit' })
    expect((await h.callAs<Me>(t2, 'GET', '/api/me')).json.customer?.legalName).toBe('Sam Smyth')
    h.setToken(token)
  })
})
