// AUDIT_ONLY=1: the audit for someone with no mailbox and no model. It must run start to finish, and nothing may be
// sent, submitted or handed to a model, whoever asks: the routes, the queue, or code that goes straight for the mail
// driver or the browser. The same data then carries on as a full install.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PROFILE_ROUTES, type Dashboard, type FirstLetters, type Me, type PeopleSearchReport, type SearchCandidate } from '@sepia/contracts'
import { PEOPLE_SEARCH_TURN_NOTE } from '@sepia/agent'
import { createFakeBrowser } from '@sepia/agent/testing'
import { startRuntime } from '../src/runtime.ts'
import { answerListing, runScan, scanSites, scheduleScans, startScan } from '../src/people-search.ts'
import { createDeps, ensureLocalUser, LOCAL_USER_ID } from '../src/wiring.ts'
import { StubMailDriver } from '../src/stubs.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const phoneSite = 'https://www.411.com/' // its opt-out needs a phone call
const formSite = 'https://www.spokeo.com/' // Sepia can send this one itself
const cand = (over: Partial<SearchCandidate>): SearchCandidate => ({ listingUrl: 'https://www.411.com/person-search/p1', name: 'Jordan Testperson', age: 38, locations: ['Oakland, CA'], relatives: [], phones: [], screenshot: null, ...over })

describe.skipIf(!DATABASE_URL)('audit only', () => {
  let h: Harness
  const browser = createFakeBrowser(undefined, (req) => {
    if (req.url.startsWith(phoneSite)) return { outcome: 'found', steps: 0, candidates: [cand({})] }
    return { outcome: 'none', steps: 0 }
  })
  // Everything a full install would have is set: the one setting must win over all of it. No SMTP_* at all.
  const env = { AUDIT_ONLY: '1', SELF_MAILBOX: '', PEOPLE_SEARCH_MODE: 'approve', PEOPLE_SEARCH_AI: 'on', PEOPLE_SEARCH_RETRY_DELAY_MS: '0', OPENROUTER_API_KEY: 'x' }

  beforeAll(async () => {
    h = await setup('self', { browser, env })
  })
  afterAll(async () => {
    await h?.close()
  })
  const report = async () => (await h.call<PeopleSearchReport>('GET', '/api/people-search')).json
  const drain = async () => {
    for (let i = 0; i < 100; i++) {
      await h.deps.jobs.drain('people-search-scan')
      const r = await report()
      if (r.scan && r.scan.status !== 'running') return r
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('scan did not finish')
  }

  it('says so, and reports no mailbox instead of a broken one', async () => {
    const health = (await h.call('GET', '/api/health')).json
    expect(health).toMatchObject({ ok: true, mode: 'self', auditOnly: true })
    expect(health.mail).toBeUndefined()
    expect((await h.call<Me>('GET', '/api/me')).json).toMatchObject({ mode: 'self', auditOnly: true })
  })

  it('asks for a name and a place, writes no draft letters and opens no approval card', async () => {
    const me = (await h.call<Me>('POST', '/api/onboarding/profile', { legalName: 'Jordan Testperson', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })).json
    expect(me.customer).toMatchObject({ onboardingStep: 'mailbox', mailbox: null })
    const dash = (await h.call<Dashboard>('GET', '/api/dashboard')).json
    expect([dash.requests, dash.tasks]).toEqual([[], []])
  })

  it('runs the audit with plain code only, though a model key is set', async () => {
    expect((await h.call('POST', '/api/people-search/hints', { birthYear: 1988 })).status).toBe(200)
    expect((await h.call('POST', '/api/people-search/scan')).status).toBe(200)
    const r = await drain()
    expect(r.scan).toMatchObject({ status: 'done', trigger: 'audit' })
    expect(r.scan!.sitesTotal).toBeLessThan(scanSites().length)
    expect(browser.searches.length).toBeGreaterThan(0)
    expect(browser.searches.every((s) => s.useAi === false)).toBe(true)
    expect(h.deps.harness).toBeNull()
    expect(r.nextScanAt).toBeNull() // no scan is promised
    // Even a search that asks for a model is turned into one that does not.
    await h.deps.browser.search!({ url: phoneSite, domains: ['411.com'], inputs: { fullName: 'Jordan Testperson' }, maxCandidates: 1, timeoutSeconds: 30, useAi: true })
    expect(browser.searches.at(-1)!.useAi).toBe(false)
  })

  it('asks "Is this you?" and keeps the answer, with nothing sent and no chore made of it', async () => {
    const card = (await h.call<Dashboard>('GET', '/api/dashboard')).json.tasks.find((t) => t.kind === 'confirm_listing')!
    expect(card.body).toContain('once you turn on removal (scripts/dev.sh --self)')
    expect(card.outcomes!["Yes, that's me"]).toContain('Sepia keeps your answer')
    const listing = (await report()).sites.find((s) => s.siteId === '411')!.listings[0]!
    const after = (await h.call<PeopleSearchReport>('POST', `/api/people-search/listings/${listing.id}/confirm`, { isMe: true })).json
    expect(after.sites.find((s) => s.siteId === '411')!.listings[0]).toMatchObject({ status: 'confirmed', needs: null, optOut: null })
    const dash = (await h.call<Dashboard>('GET', '/api/dashboard')).json
    expect(dash.tasks).toEqual([]) // no "make a phone call" card
    expect(dash.activity.find((a) => a.kind === 'ps_listing_confirmed')!.summary).toContain('Nothing was sent')
  })

  it('refuses every route that would send something or run the agent, and says how to turn it on', async () => {
    for (const [path, body] of [['/api/onboarding/approve', undefined], ['/api/onboarding/emails', { address: 'jordan@example.com' }], ['/api/agent/run', undefined]] as const) {
      const r = await h.call('POST', path, body)
      expect(r.status, path).toBe(409)
      expect(JSON.stringify(r.json), path).toContain('scripts/dev.sh --self')
    }
  })

  it('has no way out below the routes: mail and forms are refused at the driver, and no agent turn runs', async () => {
    await expect(h.deps.mail.send({ from: 'a@example.com', to: 'b@example.com', subject: 's', text: 't' })).rejects.toThrow(/Audit only/)
    await expect(h.deps.mail.provisionMailbox('x')).rejects.toThrow(/Audit only/)
    await expect(h.deps.browser.fill({ url: 'https://example.com/optout', values: {}, goal: 'x' } as never)).rejects.toThrow(/Audit only/)
    expect(await h.agentDeps.removal(LOCAL_USER_ID)).toBe(false)
    // As if everything had been approved (an install that was a full one before): still nothing.
    await h.deps.store.updateCustomer(LOCAL_USER_ID, { firstLettersApprovedAt: Date.now(), status: 'active' })
    for (const trigger of [{ type: 'tick' }, { type: 'inbound', messageId: 'm1' }, { type: 'user', note: 'people-search opt-outs' }] as const) await h.deps.jobs.enqueueTurn(LOCAL_USER_ID, trigger as never)
    await scheduleScans(h.deps)
    await h.deps.jobs.drain('agent-turn')
    expect(h.agent.calls).toEqual([])
    expect([h.mail.outbox, browser.calls]).toEqual([[], []])
    await h.deps.store.updateCustomer(LOCAL_USER_ID, { firstLettersApprovedAt: null, status: 'onboarding' })
  })

  it('the same data goes on as a full install once the setting is gone', async () => {
    const mail = new StubMailDriver({ domain: 'mail.localhost', selfMailbox: 'me@example.com' })
    const full = createDeps({ ...h.deps.env.raw, AUDIT_ONLY: '', SELF_MAILBOX: 'me@example.com' }, { mail, browser, harness: null, log: h.deps.log })
    try {
      await startRuntime(full, { schedules: false })
      await ensureLocalUser(full)
      const { createApp } = await import('../src/app.ts')
      const res = await createApp(full).request('/api/me', { headers: { authorization: `Bearer ${h.deps.env.selfApiToken}` } })
      const me = (await res.json()) as Me
      expect(me.auditOnly).toBeUndefined()
      expect(me.user?.email).toBe('me@example.com') // the mailbox, not the stand-in the audit had
      expect(me.customer).toMatchObject({ legalName: 'Jordan Testperson', mailbox: 'me@example.com', onboardingStep: 'approve' })
      expect((await full.store.listListings(LOCAL_USER_ID)).map((l) => [l.siteId, l.status, l.approved])).toEqual([['411', 'confirmed', true]])
      // With a model for the browser, the first scan of the full install is the full one.
      await startScan(full, LOCAL_USER_ID, 'scheduled')
      expect(await full.store.latestScan(LOCAL_USER_ID)).toMatchObject({ trigger: 'scheduled', sitesTotal: scanSites().length })
    } finally {
      await full.close()
    }
  })
})

describe.skipIf(!DATABASE_URL)('from an audit to the full install', () => {
  let h: Harness
  afterAll(async () => {
    await h?.close()
  })

  it('"Yes, that\'s me" given in the audit sends no opt-out until the person approves, and then it does', async () => {
    const browser = createFakeBrowser(undefined, (req) => {
      const at = [formSite, phoneSite].find((s) => req.url.startsWith(s))
      return at ? { outcome: 'found', steps: 0, candidates: [cand({ listingUrl: `${at}jordan-testperson/p2` })] } : { outcome: 'none', steps: 0 }
    })
    h = await setup('self', { browser, env: { PEOPLE_SEARCH_MODE: 'approve', PEOPLE_SEARCH_RETRY_DELAY_MS: '0' } })
    await ensureLocalUser(h.deps)
    await h.deps.store.updateCustomer(LOCAL_USER_ID, { legalName: 'Jordan Testperson', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
    // The audit, on the same data. Its runtime is not started, so every job below is the full install's.
    const audit = createDeps({ ...h.deps.env.raw, AUDIT_ONLY: '1' }, { browser, harness: null, log: h.deps.log })
    try {
      const sites = ['spokeo', '411']
      await runScan(audit, { userId: LOCAL_USER_ID, scanId: await audit.store.createScan(LOCAL_USER_ID, { trigger: 'audit', mode: 'approve', sitesTotal: 2 }), siteIds: sites, audit: true })
      for (const l of await audit.store.listListings(LOCAL_USER_ID)) await answerListing(audit, LOCAL_USER_ID, l.id, true)
    } finally {
      await audit.close()
    }
    const confirmed = async () => (await h.deps.store.listListings(LOCAL_USER_ID, ['confirmed'])).map((l) => l.siteId).sort()
    expect(await confirmed()).toEqual(['411', 'spokeo'])

    // The full install, before anybody opened the app: the daily tick, and a turn that was already in the queue.
    const drain = async () => {
      for (let i = 0; i < 5; i++) {
        await h.deps.jobs.drain('people-search-scan')
        await h.deps.jobs.drain('agent-turn')
      }
    }
    const last = (await h.deps.store.latestScan(LOCAL_USER_ID))!
    await scheduleScans(h.deps, last.startedAt + 31 * 86_400_000)
    await h.deps.jobs.enqueueTurn(LOCAL_USER_ID, { type: 'user', note: PEOPLE_SEARCH_TURN_NOTE })
    await drain()
    expect((await h.deps.store.latestScan(LOCAL_USER_ID))!.id).not.toBe(last.id)
    expect(h.agent.calls).toEqual([])
    expect(await confirmed()).toEqual(['411', 'spokeo'])

    // The card and the approval screen say what else the approval starts. 411.com needs a phone call: not counted.
    await h.call('GET', '/api/me')
    const card = (await h.call<Dashboard>('GET', '/api/dashboard')).json.tasks.find((t) => t.kind === 'approve_first_letters')!
    expect(card.body).toContain('This also starts the opt-out for the listing you said is you.')
    expect((await h.call<FirstLetters>('GET', PROFILE_ROUTES.firstLetters.split(' ')[1]!)).json.optOuts).toBe(1)

    expect((await h.call('POST', '/api/onboarding/approve')).status).toBe(200)
    await h.waitForTurn((c) => c.trigger.type === 'user' && c.trigger.note === PEOPLE_SEARCH_TURN_NOTE)
    await drain()
    expect(h.agent.calls.filter((c) => c.trigger.type === 'user')).toHaveLength(1)
  })
})
