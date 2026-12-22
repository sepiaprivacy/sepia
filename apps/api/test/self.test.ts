import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Dashboard, Me } from '@sepia/contracts'
import { loadEnv } from '../src/env.ts'
import { BROKERS } from '../src/views.ts'
import { confirmLink, DATABASE_URL, SELF_TOKEN, setup, type Harness } from './helpers.ts'

describe.skipIf(!DATABASE_URL)('self mode', () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('self')
  })
  afterAll(async () => {
    await h?.close()
  })

  it('binds to localhost unless HOST says otherwise, and has no auth routes', async () => {
    expect(h.deps.env.hostname).toBe('127.0.0.1')
    // In Docker the image sets HOST=0.0.0.0: a container's own loopback cannot be reached through a published port.
    expect(loadEnv({ MODE: 'self', HOST: '0.0.0.0', FILES_DIR: h.deps.env.filesDir }).hostname).toBe('0.0.0.0')
    expect(loadEnv({ MODE: 'self', HOST: '', FILES_DIR: h.deps.env.filesDir }).hostname).toBe('127.0.0.1')
    expect(loadEnv({ MODE: 'dev' }).hostname).toBe('0.0.0.0')
    expect(h.deps.auth).toBeNull()
    expect((await h.call('GET', '/api/health')).json).toMatchObject({ ok: true, mode: 'self', db: true })
  })

  it('treats every request as the one local user', async () => {
    const { status, json } = await h.call<Me>('GET', '/api/me')
    expect(status).toBe(200)
    expect(json.mode).toBe('self')
    expect(json.user).toEqual({ id: 'local', email: 'me@example.com', name: null })
    expect(json.customer?.onboardingStep).toBe('profile')
  })

  it('has no households, and the profile header cannot reach any other profile', async () => {
    for (const [m, p] of [['GET', '/api/household'], ['POST', '/api/household'], ['POST', '/api/household/invites'], ['POST', '/api/household/dependents'], ['POST', '/api/household/leave']] as const) {
      const r = await h.call(m, p, m === 'GET' ? undefined : { name: 'x' })
      expect(r.status, p).toBe(404)
      expect(r.json).toMatchObject({ error: 'not_available_in_self_mode' })
    }
    expect((await h.call('GET', '/api/me', undefined, { 'X-Sepia-Profile': 'prf_' + 'a'.repeat(32) })).status).toBe(403)
    expect((await h.call('GET', '/api/me', undefined, { 'X-Sepia-Profile': 'local' })).status).toBe(200)
  })

  it('validates input', async () => {
    expect((await h.call('POST', '/api/onboarding/profile', { legalName: 'J' })).status).toBe(400)
    expect((await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Lee', jurisdiction: 'mars' })).status).toBe(400)
    expect((await h.call('POST', '/api/onboarding/emails', { address: 'not-an-email' })).status).toBe(400)
  })

  it('onboards: profile → (no authorize) → mailbox → approve → done; emails are a choice, confirmed by a link', async () => {
    let me = (await h.call<Me>('POST', '/api/onboarding/profile', { legalName: 'Jordan Lee', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })).json
    // No address is required: the mailbox is ready as soon as there is a name and a place.
    expect(me.customer).toMatchObject({ legalName: 'Jordan Lee', jurisdiction: 'us-ca', onboardingStep: 'approve', knownEmails: [] })
    expect(me.customer?.mailbox).toBe('me@example.com') // SELF_MAILBOX

    me = (await h.call<Me>('POST', '/api/onboarding/emails', { address: 'jordan@example.com' })).json
    expect(me.customer?.knownEmails).toEqual([{ address: 'jordan@example.com', verifiedAt: null, letters: true }])
    // Unverified addresses never reach a letter.
    expect((await h.deps.store.getProfile('local'))?.knownEmails).toEqual([])
    // The own-mailbox driver sends as SELF_MAILBOX only, so the confirmation must come from it.
    expect(h.mail.lastTo('jordan@example.com')?.from).toBe('Sepia Privacy <me@example.com>')

    const res = await h.app.request(confirmLink(h.mail, 'jordan@example.com'))
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('http://localhost:8081/email-confirmed?status=ok')

    me = (await h.call<Me>('GET', '/api/me')).json
    expect(me.customer?.knownEmails[0]?.verifiedAt).toEqual(expect.any(Number))
    expect((await h.deps.store.getProfile('local'))?.knownEmails).toEqual(['jordan@example.com'])
    expect(me.customer?.onboardingStep).toBe('approve')
    expect(me.customer?.authorizedAt).toBeNull()
    expect((await h.call('POST', '/api/onboarding/authorize', { signedName: 'Jordan Lee', agree: true, textHash: 'a'.repeat(64) })).status).toBe(409)

    const dash = (await h.call<Dashboard>('GET', '/api/dashboard')).json
    expect(dash.totals.queued).toBeGreaterThan(500)
    expect(dash.totals.brokersKnown).toBe(BROKERS.size)
    expect(dash.tasks.map((t) => t.kind)).toEqual(['approve_first_letters'])

    me = (await h.call<Me>('POST', '/api/onboarding/approve')).json
    expect(me.customer).toMatchObject({ onboardingStep: 'done', status: 'active', firstLettersApprovedAt: expect.any(Number) })
    const turn = await h.waitForTurn((t) => t.trigger.type === 'tick')
    expect(turn.userId).toBe('local')
    expect((await h.call<Dashboard>('GET', '/api/dashboard')).json.tasks).toEqual([])
  })

  it('pauses, resumes and runs the agent on demand; dev-only routes are hidden', async () => {
    expect((await h.call<Me>('POST', '/api/agent/pause')).json.customer?.status).toBe('paused')
    expect((await h.call<Dashboard>('GET', '/api/dashboard')).json.agent.status).toBe('paused')
    expect((await h.call<Me>('POST', '/api/agent/resume')).json.customer?.status).toBe('active')
    const run = await h.call('POST', '/api/agent/run')
    expect(run.json).toMatchObject({ queued: true })
    await h.waitForTurn((t) => t.trigger.type === 'user' && t.trigger.note === 'run now')
    expect((await h.call('POST', '/api/dev/reply', { ref: 'req-00000000', text: 'hi' })).status).toBe(404)
  })
})
