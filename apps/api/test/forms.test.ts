// Web forms as the API sees them: mail that answers a form is matched to its request, a stuck request shows its plain
// reason to the customer and sits on the operator's list, and the operator can put it back to work.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Dashboard, InboundMail, Me, RequestDetail } from '@sepia/contracts'
import { newRequest, transition } from '@sepia/core'
import { handleInbound } from '../src/inbound.ts'
import { removalReport, requeueStuck, stuckReport } from '../src/removals.ts'
import { BROKERS, STUCK_LABEL } from '../src/views.ts'
import { DATABASE_URL, setup, signed, type Harness } from './helpers.ts'

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')

describe.skipIf(!DATABASE_URL)('web forms', () => {
  let h: Harness
  let me = ''
  const mailbox = 'jordan.k7x2@mail.localhost'
  // Two real registry entries with a domain of their own, that share none with each other.
  const [a, b] = [...BROKERS.values()].filter((x) => x.domains.length === 1 && !x.domains[0]!.includes('onetrust')).slice(0, 2)
  const names = new Map([...BROKERS.values()].map((x) => [x.id, x.name]))
  const mail = (from: string, over: Partial<InboundMail> = {}): InboundMail => ({ to: mailbox, from, subject: 'About your request', text: 'We have deleted your personal information.', messageId: `<${Math.random()}@x>`, references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: '', ...over })

  beforeAll(async () => {
    h = await setup('dev')
    await h.signIn('jordan@example.com')
    me = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Lee', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
    // An authorization in force: without one no agent turn runs for a hosted profile.
    await h.deps.store.updateCustomer(me, { mailbox, ...signed('Form Person') })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('matches mail that answers a submitted form to its request; a stranger, a failed check or an unsent form match nothing', async () => {
    const sent = transition(newRequest('req-f0f0a001', a!.id, 'us-ca', 'form'), { type: 'form_submitted', at: Date.now() }).request
    const unsent = { ...newRequest('req-f0f0b002', b!.id, 'us-ca'), state: 'form_needed' as const }
    await h.deps.store.saveRequest(me, sent)
    await h.deps.store.saveRequest(me, unsent)

    const good = await handleInbound(h.deps, mail(`privacy@${a!.domains[0]}`))
    expect(good).toMatchObject({ status: 'stored', authentic: true, ref: sent.ref })
    // It reaches the agent as a verified reply (and wakes it), like a reply to a letter.
    const pending = await h.deps.store.unhandledInbound(me)
    expect(pending.find((p) => p.id === (good as { id: string }).id)).toMatchObject({ ref: sent.ref, authentic: true })
    await h.waitForTurn((t) => t.trigger.type === 'inbound' && t.trigger.messageId === (good as { id: string }).id)
    const detail = (await h.call<RequestDetail>('GET', `/api/requests/${sent.ref}`)).json
    expect(detail.timeline.some((e) => e.kind === 'mail_received' && e.actor === 'broker')).toBe(true)
    expect(detail.messages.map((m) => m.direction)).toEqual(['in'])

    expect(await handleInbound(h.deps, mail(`privacy@${a!.domains[0]}`, { dkim: 'fail' }))).toMatchObject({ authentic: false, ref: null })
    expect(await handleInbound(h.deps, mail('privacy@stranger.example'))).toMatchObject({ authentic: false, ref: null })
    // The other broker's form was never sent: its domain alone proves nothing.
    expect(await handleInbound(h.deps, mail(`privacy@${b!.domains[0]}`))).toMatchObject({ authentic: false, ref: null })
    // Until a submit that may have gone through is on record: then its confirmation email is what we are waiting for.
    await h.deps.store.addFormRun(me, unsent.ref, { outcome: 'unconfirmed', finalUrl: null, screenshot: null, notes: '', steps: 5, model: 'm', seconds: 30, submitPressed: true })
    expect(await handleInbound(h.deps, mail(`privacy@${b!.domains[0]}`))).toMatchObject({ authentic: true, ref: unsent.ref })
    // A privacy vendor is accepted when the mail names the request the form was given.
    expect(await handleInbound(h.deps, mail('noreply@onetrust.com', { text: `Request received. Details: "Reference ${sent.ref}."` }))).toMatchObject({ authentic: true, ref: sent.ref })
    expect(await handleInbound(h.deps, mail('noreply@onetrust.com'))).toMatchObject({ authentic: false })
  })

  it('a stuck request tells the customer the plain reason, and filling a form is never filed under "needs you"', async () => {
    const stuck = transition({ ...newRequest('req-f0f0c003', [...BROKERS.keys()][5]!, 'us-ca'), state: 'form_needed' }, { type: 'stuck', at: Date.now(), reason: 'form_needs_detail' }).request
    await h.deps.store.saveRequest(me, stuck)
    await h.deps.store.addFormRun(me, stuck.ref, { outcome: 'blocked', finalUrl: 'https://broker.example/form', screenshot: PNG.toString('base64'), notes: 'The form asked for: birth date.', steps: 6, model: 'm', seconds: 40, missing: ['birth_date'], reason: 'missing_data', costUsd: 0.08 })
    const dash = (await h.call<Dashboard>('GET', '/api/dashboard')).json
    const row = dash.requests.find((r) => r.ref === stuck.ref)!
    expect(row).toMatchObject({ state: 'stuck', group: 'stuck', label: STUCK_LABEL.form_needs_detail, overdue: false })
    expect(dash.requests.find((r) => r.ref === 'req-f0f0b002')).toMatchObject({ group: 'working', standing: 'with_sepia', label: 'Filling their web form' })
    expect(dash.totals.needsYou).toBe(0)
    expect(dash.tasks).toEqual([])
    const detail = (await h.call<RequestDetail>('GET', `/api/requests/${stuck.ref}`)).json
    expect(detail.formRuns).toMatchObject([{ outcome: 'blocked', notes: 'The form asked for: birth date.', screenshotUrl: expect.stringContaining('/screenshot') }])
  })

  it('the operator sees what is stuck, why, what it cost, and puts it back to work once fixed', async () => {
    const stuck = await h.deps.store.stuckRequests()
    expect(stuck).toMatchObject([{ ref: 'req-f0f0c003', reason: 'form_needs_detail', lastRun: { outcome: 'blocked', reason: 'missing_data', costUsd: 0.08 } }])
    const text = stuckReport(stuck, names)
    expect(text).toMatch(/^1 stuck request \(form_needs_detail 1\)/)
    expect(text).toContain('req-f0f0c003')
    expect(text).toContain('blocked (missing_data), 6 steps, $0.08, screenshot kept. The form asked for: birth date.')
    expect(text).not.toMatch(/Jordan|jordan/)
    // The screenshot of that run can be read back (the CLI writes it to a file for the operator).
    expect(await h.deps.store.readFile(stuck[0]!.lastRun!.screenshotKey!)).toEqual(PNG)

    const report = removalReport(await h.deps.store.removalHealth(), names)
    expect(report).toContain('why: form_needs_detail 1')
    expect(report).toContain('Web form runs cost $0.08 so far.')

    const woken: string[] = []
    expect(await requeueStuck(h.deps.store, async (userId) => woken.push(userId), 'no-such-broker', names)).toBe(0)
    expect(await requeueStuck(h.deps.store, async (userId) => woken.push(userId), stuck[0]!.brokerId, names)).toBe(1)
    expect(woken).toEqual([me])
    const again = (await h.deps.store.getRequest(me, 'req-f0f0c003'))!
    expect(again).toMatchObject({ state: 'form_needed', retryFrom: expect.any(Number) })
    expect(again.stuckReason).toBeUndefined()
    expect(await h.deps.store.stuckRequests()).toEqual([])
    expect(stuckReport([], names)).toBe('Nothing is stuck.')
    const events = await h.deps.store.listEvents(me, { ref: 'req-f0f0c003' })
    expect(events.some((e) => e.kind === 'request_requeued' && /web form again/.test(e.summary))).toBe(true)
  })

  it('an outage of our own browser is reported apart from what brokers\' forms do', () => {
    const b1 = { brokerId: 'x', states: { form_needed: 1 }, forms: { unavailable: 5 }, mail: {}, lastFormAt: null }
    const text = removalReport({ brokers: [b1], sites: [], unverifiedMail: [] }, new Map())
    expect(text).toContain('5 form runs did not happen because our own browser or model was not available.')
  })
})

describe.skipIf(!DATABASE_URL)('a search our own side could not run', () => {
  let h: Harness
  beforeAll(async () => {
    const browser = {
      fill: async () => {
        throw new Error('not used')
      },
      search: async () => {
        throw new Error('Browser service unreachable: fetch failed')
      },
    }
    h = await setup('dev', { browser, env: { PEOPLE_SEARCH_RETRY_DELAY_MS: '0', PEOPLE_SEARCH_AI: 'on' } })
    await h.signIn('jordan@example.com')
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Testperson', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('is kept off the sites\' record: an outage of ours must not make healthy sites look broken', async () => {
    const me = (await h.call<Me>('GET', '/api/me')).json.user!.id
    expect((await h.call('POST', '/api/people-search/scan')).status).toBe(200)
    for (let i = 0; i < 100; i++) {
      await h.deps.jobs.drain('people-search-scan')
      if ((await h.deps.store.latestScan(me))?.status !== 'running') break
      await new Promise((r) => setTimeout(r, 100))
    }
    const results = await h.deps.store.latestSiteResults(me)
    expect(results.length).toBeGreaterThan(0)
    expect(results.every((r) => r.outcome === 'failed')).toBe(true)
    const rows = await h.deps.store.db.$client`select distinct reason from people_search_results where user_id = ${me}`
    expect(rows.map((r) => r.reason)).toEqual(['unreachable'])
    // No failure was counted against any site, and none is "dead".
    expect((await h.deps.store.removalHealth()).sites).toEqual([])
    expect((await h.deps.store.deadEnds()).sites.size).toBe(0)
  })
})
