// The state the hosted service opens in (docs/deploy.md "Open sign-ups"): sign-ups open, plans enforced, no store, and
// every letter held. Anybody can make an account and gets the free audit, which costs no model money and few emails; a
// code gives a plan; nothing leaves for a broker, and what was to go out is queued. No network.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BrowserClient, Dashboard, FirstLetters, InboundMail, Me, PeopleSearchReport } from '@sepia/contracts'
import { createFakeBrowser } from '@sepia/agent/testing'
import { brokers } from '@sepia/broker-data'
import { MailSendError } from '@sepia/mail'
import { randomCode, revokeCode } from '../src/access-codes.ts'
import { createApp } from '../src/app.ts'
import { EMAIL_CONFIRMATIONS_PER_DAY, EMAIL_CONFIRMATIONS_PER_MONTH } from '../src/profile.ts'
import { workRefusal } from '../src/answers.ts'
import { createLimits, networkOf, whenAgain } from '../src/limits.ts'
import { createLogger } from '../src/log.ts'
import { isOurs } from '../src/mail-watch.ts'
import { FREE_NEEDS_YOU_EVERY_MS, NOTICES_PER_MONTH, noticeExport, noticeSignIn, sendUpdates } from '../src/notices.ts'
import { checkOps, releaseHeldTurns, runOpsCheck, setOutboundPaused, OutboundPausedError, type OpsProbes } from '../src/ops.ts'
import { runAgentTurn } from '../src/runtime.ts'
import { createDeps } from '../src/wiring.ts'
import { DATABASE_URL, eventsOf, setup, whenIts, type Harness } from './helpers.ts'

const DAY = 86_400_000
const HOUR = 3_600_000
const cloud = { BETTER_AUTH_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), COMPANY_POSTAL_ADDRESS: 'Example Labs LLC, 1 Example Street, Springfield, OH 45501' }
const LAUNCH = { ...cloud, WAITLIST_MODE: 'off', BILLING_MODE: 'live', OPENROUTER_API_KEY: 'x', PEOPLE_SEARCH_RETRY_DELAY_MS: '0', PEOPLE_SEARCH_CONCURRENCY: '4', OPERATOR_EMAIL: 'ops@example.net', CUSTOMER_UPDATES: 'on' }
const healthy: OpsProbes = { diskPercent: async () => 40, fetch: (async () => new Response('ok')) as typeof fetch, errors: () => ({}) }

describe.skipIf(!DATABASE_URL)('the hosted service as it opens', { timeout: 60_000 }, () => {
  let h: Harness
  /** One listing that may be the person, on every site: the audit has something to ask about. */
  const browser = createFakeBrowser(undefined, (req) => ({ outcome: 'found', steps: req.useAi === false ? 0 : 3, model: req.useAi === false ? '' : 'a-model', candidates: [{ listingUrl: `https://${req.domains[0]}/p/${encodeURIComponent(req.inputs.fullName ?? '')}`, name: req.inputs.fullName ?? '', age: null, locations: ['Oakland, CA'], relatives: [], phones: [], screenshot: null }] }))

  beforeAll(async () => {
    h = await setup('cloud', { env: LAUNCH, browser })
    await setOutboundPaused(h.deps, true, 'launch: letters have not started')
  })
  afterAll(async () => {
    await h?.close()
  })

  const signUp = async (name: string) => {
    const token = await h.signIn(`${name}@example.com`)
    h.setToken(null)
    return { token, id: (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id, email: `${name}@example.com` }
  }
  const legal = (name: string) => `${name[0]!.toUpperCase()}${name.slice(1)} Testperson`
  const audit = async (who: { token: string; id: string }, name: string) => {
    expect((await h.callAs(who.token, 'POST', '/api/onboarding/profile', { legalName: legal(name), jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })).status).toBe(200)
    expect((await h.callAs(who.token, 'POST', '/api/people-search/scan')).status).toBe(200)
    for (let i = 0; i < 200; i++) {
      await h.deps.jobs.drain('people-search-scan')
      const s = await h.deps.store.latestScan(who.id)
      if (s?.status === 'done') return
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('the audit did not finish')
  }
  const inbox = (email: string) => h.mail.outbox.filter((m) => m.to === email)
  const letters = () => h.mail.outbox.filter((m) => !m.from.includes('no-reply@'))
  const spent = async (id: string) => (await h.deps.db.$client<{ n: number }[]>`select count(*)::int as n from spend where user_id = ${id}`)[0]!.n

  it('says what a page before sign-in needs to know: open, and plans only by code', async () => {
    expect((await h.call('GET', '/api/waitlist/status')).json).toEqual({ open: true, plans: 'code' })
  })

  it('collects no more waitlist addresses', async () => {
    const r = await h.call('POST', '/api/waitlist', { email: 'late@example.com' }, { origin: 'https://sepiaprivacy.com' })
    expect(r).toMatchObject({ status: 409, json: { error: 'signups_open' } })
    const form = await h.app.request('/api/waitlist', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://sepiaprivacy.com' }, body: 'email=late%40example.com' })
    expect([form.status, form.headers.get('location')]).toEqual([303, 'https://sepiaprivacy.com'])
    expect(await h.deps.store.listWaitlist()).toEqual([])
  })

  it('anybody signs in by their own link while letters are held, and the free audit runs to the end by plain code', async () => {
    const ann = await signUp('ann')
    await audit(ann, 'ann')
    const report = (await h.callAs<PeopleSearchReport>(ann.token, 'GET', '/api/people-search')).json
    expect(report.totals.found + report.totals.possible).toBeGreaterThan(0)
    expect(browser.searches.length).toBeGreaterThan(0)
    expect(browser.searches.every((s) => s.useAi === false)).toBe(true)
    expect(browser.calls).toHaveLength(0) // no form, no opt-out
  })

  it('a free account never spends model money, whatever it does', async () => {
    const bob = await signUp('bob')
    await audit(bob, 'bob')
    // Everything the app lets a free account do about removal: sign, approve, say "that's me", ask for another scan.
    expect((await h.authorize(legal('bob'), bob.token)).status).toBe(200)
    expect((await h.callAs(bob.token, 'POST', '/api/onboarding/approve')).status).toBe(200)
    const listing = (await h.callAs<PeopleSearchReport>(bob.token, 'GET', '/api/people-search')).json.sites.flatMap((s) => s.listings)[0]!
    expect((await h.callAs(bob.token, 'POST', `/api/people-search/listings/${listing.id}/confirm`, { isMe: true })).status).toBe(200)
    await setOutboundPaused(h.deps, false) // also with nothing held
    try {
      // Mail to their Sepia address, signed by a broker's own domain and naming one of their requests.
      const customer = (await h.deps.store.getCustomer(bob.id))!
      const request = (await h.deps.store.listRequests(bob.id)).find((r) => r.channel === 'email')!
      const broker = brokers.find((b) => b.id === request.brokerId)!
      const mail: InboundMail = { to: customer.mailbox!, from: `privacy@${broker.domains[0]}`, subject: `Re: Your privacy request [${request.ref}]`, text: 'We refuse.', messageId: `<m1@${broker.domains[0]}>`, references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: 'x' }
      expect((await h.callAs(null, 'POST', '/api/inbound/ses', { mails: [mail] })).status).toBe(200)
      for (const trigger of [{ type: 'tick' }, { type: 'inbound', messageId: 'm1' }, { type: 'user', note: 'hello' }, { type: 'deadline', ref: request.ref }] as const) await runAgentTurn(h.deps, { userId: bob.id, trigger })
      await h.deps.jobs.drain('agent-turn')
    } finally {
      await setOutboundPaused(h.deps, true)
    }
    expect(h.agent.calls.filter((c) => c.userId === bob.id)).toEqual([]) // no turn, so no model
    expect(await spent(bob.id)).toBe(0)
    expect(letters()).toEqual([])
  })

  it('audits and names have a limit per account', async () => {
    const cat = await signUp('cat')
    await audit(cat, 'cat')
    expect(await h.callAs(cat.token, 'POST', '/api/people-search/scan')).toMatchObject({ status: 429, json: { error: 'scan_rate_limited' } })
    // Looking other people up under one account: two name changes, and then no more.
    const rename = (legalName: string) => h.callAs(cat.token, 'POST', '/api/onboarding/profile', { legalName, jurisdiction: 'us-ca' })
    expect((await rename('Dana Other')).status).toBe(200)
    expect((await rename('Eli Other')).status).toBe(200)
    expect(await rename('Fay Other')).toMatchObject({ status: 429, json: { error: 'name_change_limit' } })
  })

  it('one free sign-up causes three emails in its first month at most, sign-ins apart', async () => {
    const dee = await signUp('dee')
    await audit(dee, 'dee')
    expect((await h.deps.store.listTasks(dee.id, 'open')).length).toBeGreaterThan(0)
    const day = (d: number) => whenIts(8, d)
    // Thirty days of the job, with a new card on every one of them.
    for (let d = 0; d < 30; d++) {
      const id = await h.deps.store.addTask(dee.id, { ref: null, kind: 'confirm_listing', title: 't', body: 'b', options: [] })
      await h.deps.db.$client`update tasks set created_at = ${day(d) - HOUR} where id = ${id}`
      for (const hour of [0, 1, 2, 9]) await sendUpdates(h.deps, day(d) + hour * HOUR, dee.id)
    }
    // The sign-in link and the result of the audit, which asks its questions too. Nothing about removals nobody is making.
    expect(inbox(dee.email).map((m) => m.subject)).toEqual(['Your sign-in link', 'Your audit is ready'])
    // A month later its questions may be asked again: the third email, if the first month is counted generously.
    await sendUpdates(h.deps, day(FREE_NEEDS_YOU_EVERY_MS / DAY + 1), dee.id)
    expect(inbox(dee.email)).toHaveLength(3)
    expect(inbox(dee.email)[2]!.text).toContain('You get this email at most once in 30 days.')
  })

  it('and it can never cause more than the ceilings, however it is used', async () => {
    // Sign-in links to one address: five in 15 minutes and ten a day from one network, fifty a day from all together.
    let t = 0
    const limits = createLimits({ raw: {} }, () => t)
    const links = [0, 0]
    for (let m = 0; m < 24 * 60; m += 5) {
      t = m * 60_000
      if (limits.signIn('target@example.com', '203.0.113.9').ok) links[0]!++
      for (let n = 1; n <= 8; n++) if (limits.signIn('flooded@example.com', `198.51.100.${n}`).ok) links[1]!++
    }
    expect(links).toEqual([10, 50])
    // And one network, whatever addresses it types: 200 a day, or a script could use up a small email plan in a week.
    let network = 0
    for (let i = 0; i < 24 * 60; i++) {
      t = (24 * 60 + i) * 60_000
      if (limits.signIn(`victim${i}@example.com`, '203.0.113.200').ok) network++
    }
    expect(network).toBe(200)

    // Security emails to one login in a month. The operator hears once that the number was reached.
    const eve = await signUp('eve')
    const before = inbox(eve.email).length
    const said: string[] = []
    const errors = vi.spyOn(h.deps.log, 'error').mockImplementation((m) => void said.push(m))
    for (let i = 0; i < NOTICES_PER_MONTH + 15; i++) {
      if (i % 2) await noticeExport(h.deps, eve.id, false)
      else await noticeSignIn(h.deps, { id: `s${i}`, userId: eve.id, userAgent: `Browser ${i}`, ipAddress: null })
    }
    errors.mockRestore()
    expect(inbox(eve.email).length - before).toBe(NOTICES_PER_MONTH)
    expect(said.filter((m) => m === 'a login reached its monthly number of security emails')).toHaveLength(1)

    // Confirmation emails to other addresses: per day, and in 30 days.
    const fay = await signUp('fay')
    await h.callAs(fay.token, 'POST', '/api/onboarding/profile', { legalName: 'Fay Testperson', jurisdiction: 'us-ca' })
    for (let i = 0; i < EMAIL_CONFIRMATIONS_PER_MONTH; i++) await h.deps.store.addEvent(fay.id, { actor: 'system', kind: 'email_confirmation_sent', ref: null, summary: 'sent' })
    await h.deps.db.$client`update events set at = ${Date.now() - 2 * DAY} where user_id = ${fay.id} and kind = 'email_confirmation_sent'`
    const refused = await h.callAs(fay.token, 'POST', '/api/onboarding/emails', { address: 'more@example.org' })
    expect(refused).toMatchObject({ status: 429, json: { error: 'email_rate_limited' } })
    expect(EMAIL_CONFIRMATIONS_PER_DAY).toBeLessThan(EMAIL_CONFIRMATIONS_PER_MONTH)
    expect(inbox('more@example.org')).toHaveLength(0)
  })

  it('nobody can lock somebody else out of signing in: the number is per address and network', async () => {
    const ask = (from: string) => h.callAs(null, 'POST', '/api/auth/sign-in/magic-link', { email: 'victim@example.com', callbackURL: 'http://localhost:8081/' }, { 'x-forwarded-for': from })
    const tries = []
    for (let i = 0; i < 12; i++) tries.push(await ask('203.0.113.9'))
    expect(tries.map((r) => r.status)).toEqual([...Array(5).fill(200), ...Array(7).fill(429)])
    expect(tries.at(-1)!.json.message).toBe('Too many sign-in links were asked for. Try again in a few minutes.')
    expect((await ask('198.51.100.1')).status).toBe(200)

    // Also after a whole day of it, and the words say how long it lasts.
    let t = 0
    const limits = createLimits({ raw: {} }, () => t)
    let last = limits.signIn('victim@example.com', '203.0.113.9')
    for (let m = 5; m < 20 * 60; m += 5) {
      t = m * 60_000
      last = limits.signIn('victim@example.com', '203.0.113.9')
    }
    expect(last.ok ? '' : whenAgain(last)).toBe('Try again tomorrow.')
    expect(limits.signIn('victim@example.com', '198.51.100.1').ok).toBe(true)
  })

  it('one home counts as one network, also with IPv6', () => {
    expect(networkOf('2001:db8:1:2:aaaa::1')).toBe(networkOf('2001:0db8:1:2:bbbb:cccc:dddd:eeee'))
    expect(networkOf('2001:db8::1')).toBe('2001:db8:0:0::/64')
    expect(networkOf('2001:db8:1:3::1')).not.toBe(networkOf('2001:db8:1:2::1'))
    expect([networkOf('203.0.113.9'), networkOf('::ffff:203.0.113.9'), networkOf(null)]).toEqual(['203.0.113.9', '::ffff:203.0.113.9', null])
  })

  it('confirmation emails: many accounts behind one address share its number, and a new account does not start again', async () => {
    let n = 0
    const add = (token: string, from: string) => h.callAs(token, 'POST', '/api/onboarding/emails', { address: `stranger${n++}@example.org` }, { 'x-forwarded-for': from })
    const tenFrom = async (name: string, from: string) => {
      const who = await signUp(name)
      await h.callAs(who.token, 'POST', '/api/onboarding/profile', { legalName: 'Sam Testperson', jurisdiction: 'us-ca' })
      const out = []
      for (let i = 0; i < 10; i++) out.push((await add(who.token, from)).status)
      return { who, sent: out.filter((s) => s === 200).length }
    }
    // One network: thirty a day, whichever account asks.
    const shared = '203.0.113.50'
    expect((await tenFrom('net1', shared)).sent).toBe(10)
    expect((await tenFrom('net2', shared)).sent).toBe(10)
    expect((await tenFrom('net3', shared)).sent).toBe(10)
    expect((await tenFrom('net4', shared)).sent).toBe(0)
    // One person: thirty in 30 days, also when the account is deleted and made again, from another network each time.
    for (let round = 0; round < 3; round++) {
      const { who, sent } = await tenFrom('again', `198.51.100.${50 + round}`)
      expect(sent).toBe(10)
      expect((await h.callAs(who.token, 'DELETE', '/api/account', { confirm: 'DELETE' })).status).toBe(200)
    }
    const { who, sent } = await tenFrom('again', '198.51.100.60')
    expect(sent).toBe(0)
    // Asking for the link again is counted like asking for it the first time.
    await h.deps.store.addKnownEmail(who.id, 'pending@example.org')
    expect((await h.callAs(who.token, 'POST', '/api/emails/resend', { address: 'pending@example.org' }, { 'x-forwarded-for': '198.51.100.60' })).status).toBe(429)
    expect(inbox('pending@example.org')).toHaveLength(0)
  })

  it('a month full of progress email never costs somebody a security email', async () => {
    const kit = await signUp('kit')
    await h.deps.store.ensureCustomer(kit.id)
    await h.deps.store.setNoticeState(kit.id, { sentMonth: new Date(whenIts(8, 0, 'America/New_York')).toISOString().slice(0, 7), sentCount: NOTICES_PER_MONTH })
    await h.deps.store.addTask(kit.id, { ref: null, kind: 'question', title: 't', body: 'b', options: [] })
    // Nor does it cost them a question only they can answer.
    expect(await sendUpdates(h.deps, whenIts(8, 0, 'America/New_York'), kit.id)).toMatchObject({ sent: 1, kept: 0 })
    expect(await noticeExport(h.deps, kit.id, false)).toBe(true)
    expect(await noticeSignIn(h.deps, { id: 's-new', userId: kit.id, userAgent: 'Other browser', ipAddress: null })).toBe(true)
    expect(inbox(kit.email).map((m) => m.subject)).toEqual(['Your sign-in link', 'One thing needs you', 'Your data was downloaded', 'New sign-in to your account'])
  })

  it('without a plan, "that is me" promises removal with a plan, not with a signature', async () => {
    const lea = await signUp('lea')
    await audit(lea, 'lea')
    const listings = (await h.callAs<PeopleSearchReport>(lea.token, 'GET', '/api/people-search')).json.sites.flatMap((s) => s.listings)
    for (const l of listings) expect((await h.callAs(lea.token, 'POST', `/api/people-search/listings/${l.id}/confirm`, { isMe: true })).status).toBe(200)
    const said = [...(await eventsOf(h, lea.id, 'ps_listing_confirmed')), ...(await eventsOf(h, lea.id, 'ps_handoff'))].map((e) => e.summary)
    expect(said).toHaveLength(listings.length)
    // Also where the site first wants a detail. (A site that needs a phone call or an account promises nothing.)
    for (const line of said.filter((l) => !/cannot do for you yet/.test(l))) expect(line).toMatch(/(Your agent removes it|your agent finishes the removal) once you have a plan\.$/)
    expect(said.some((l) => l.includes('finishes the removal'))).toBe(true)
    const card = (await h.callAs<Dashboard>(lea.token, 'GET', '/api/dashboard')).json.tasks.find((x) => x.kind === 'add_detail')!
    expect(card.body).toContain('Add it and your agent finishes the removal once you have a plan, or remove the listing yourself')
  })

  it('after a plan has ended, mail about requests already sent is said as what it is', async () => {
    const moe = await signUp('moe')
    await h.callAs(moe.token, 'POST', '/api/onboarding/profile', { legalName: 'Moe Testperson', jurisdiction: 'us-ca' })
    const code = randomCode()
    const { id: codeId } = await h.deps.store.createAccessCode({ code, label: null, plan: 'sepia', people: 1, days: 90, maxUses: 1, redeemUntil: Date.now() + DAY })
    await h.callAs(moe.token, 'POST', '/api/billing/code', { code })
    expect((await h.authorize('Moe Testperson', moe.token)).status).toBe(200)
    expect((await h.callAs(moe.token, 'POST', '/api/onboarding/approve')).status).toBe(200)
    const last = () => inbox(moe.email).at(-1)!
    /** A new card this morning, and the job that looks for one. */
    const card = async (days: number) => {
      const id = await h.deps.store.addTask(moe.id, { ref: null, kind: 'unclear_reply', title: 't', body: 'b', options: [] })
      await h.deps.db.$client`update tasks set status = 'done' where user_id = ${moe.id} and id <> ${id}`
      await h.deps.db.$client`update tasks set created_at = ${whenIts(8, days) - HOUR} where id = ${id}`
      return sendUpdates(h.deps, whenIts(8, days), moe.id)
    }

    await h.deps.store.claimKeys(moe.id, ['not-yet'])
    // With a plan while letters are held: nothing carries on, so the email does not say so.
    expect(await card(1)).toMatchObject({ sent: 1 })
    expect(last().subject).toBe('One thing needs you')
    expect(last().text).not.toMatch(/carries on/)
    await setOutboundPaused(h.deps, false)
    try {
      const request = (await h.deps.store.listRequests(moe.id))[0]!
      await h.deps.store.saveRequest(moe.id, { ...request, state: 'sent', sentAt: Date.now(), dueAt: Date.now() + 40 * DAY })
      await h.deps.store.addEvent(moe.id, { actor: 'agent', kind: 'letter_sent', ref: request.ref, summary: 'Sent.' })
      await h.deps.store.claimKeys(moe.id, ['day-one'])
      expect(await card(2)).toMatchObject({ sent: 1 })
      expect(last().text).toMatch(/Everything else carries on while you decide/)

      // The plan ends with one request out: a broker's answer is not "a question of your free audit", and it does not
      // wait for 30 days.
      expect(await revokeCode(h.deps, codeId)).toBe(1)
      for (const day of [3, 4]) {
        expect(await card(day)).toMatchObject({ sent: 1 })
        expect(last().subject).toBe('One thing needs you')
        expect(last().text).not.toMatch(/carries on|at most once in 30 days/)
      }
    } finally {
      await setOutboundPaused(h.deps, true)
    }
  })

  it('with a code everything is set up and approved, and still nothing leaves: it is queued, said, and goes out by itself', async () => {
    const gil = await signUp('gil')
    await audit(gil, 'gil')
    const code = randomCode()
    await h.deps.store.createAccessCode({ code, label: null, plan: 'sepia', people: 1, days: 90, maxUses: 1, redeemUntil: Date.now() + DAY })
    expect((await h.callAs(gil.token, 'POST', '/api/billing/code', { code })).status).toBe(200)
    // The sites the free audit left out are part of the plan now, and the report says so.
    const notes = (await h.callAs<PeopleSearchReport>(gil.token, 'GET', '/api/people-search')).json.sites.map((s) => s.note)
    expect(notes.filter((n) => n === 'Not scanned yet. It is part of your plan, and this search is in testing.').length).toBeGreaterThan(0)
    expect(notes.join(' ')).not.toMatch(/not part of the free audit/)
    expect((await h.authorize(legal('gil'), gil.token)).status).toBe(200)
    expect((await h.callAs<FirstLetters>(gil.token, 'GET', '/api/onboarding/first-letters')).json).toMatchObject({ removal: true, held: true })
    expect((await h.callAs(gil.token, 'POST', '/api/onboarding/approve')).status).toBe(200)
    const listing = (await h.callAs<PeopleSearchReport>(gil.token, 'GET', '/api/people-search')).json.sites.flatMap((s) => s.listings)[0]!
    expect((await h.callAs(gil.token, 'POST', `/api/people-search/listings/${listing.id}/confirm`, { isMe: true })).status).toBe(200)
    await h.deps.jobs.drain('agent-turn')

    // Every way out is shut: a letter, a form, an opt-out and a confirmation link all pass one of these two.
    await expect(h.deps.mail.send({ from: (await h.deps.store.getCustomer(gil.id))!.mailbox!, to: 'privacy@broker.example', subject: 's', text: 't' })).rejects.toBeInstanceOf(OutboundPausedError)
    for (const kind of ['form', 'confirm'] as const) await expect(h.deps.browser.fill({ url: 'https://broker.example', values: {}, goal: 'g', kind, timeoutSeconds: 5 })).rejects.toMatchObject({ held: true })
    expect(h.agent.calls.filter((c) => c.userId === gil.id)).toEqual([])
    expect(letters()).toEqual([])
    expect(browser.calls).toHaveLength(0)

    // Nothing is counted as sent, the app is told, and no line claims that the agent is at work.
    const dash = (await h.callAs<Dashboard>(gil.token, 'GET', '/api/dashboard')).json
    expect(dash.agent.held).toBe(true)
    expect(dash.totals).toMatchObject({ contacted: 0, waiting: 0, removed: 0, withSepia: 0 })
    expect(dash.requests.every((r) => r.sentAt === null)).toBe(true)
    expect((await eventsOf(h, gil.id, 'plan_started'))[0]!.summary).not.toMatch(/removing your data/)
    expect((await eventsOf(h, gil.id, 'approved'))[0]!.summary).toBe('You approved the first letters.')
    expect(dash.activity.map((a) => a.summary).join('\n')).not.toMatch(/is asking them|is starting|is removing/)

    // Sign-in and account mail are not held.
    expect(await h.signIn('gil@example.com')).toBeTruthy()
    h.setToken(null)

    // Letters start: the waiting turns are queued again, with nothing for the person to do.
    await setOutboundPaused(h.deps, false)
    try {
      const turn = await vi.waitFor(async () => {
        const [row] = await h.deps.db.$client<{ n: number }[]>`select count(*)::int as n from pgboss.job where name = 'agent-turn' and data->>'userId' = ${gil.id} and state in ('created', 'active', 'completed')`
        expect(row!.n).toBeGreaterThan(0)
        return row
      })
      expect(turn).toBeTruthy()
      expect(await releaseHeldTurns(h.deps)).toBe(0) // each of them once
      expect((await h.callAs<Dashboard>(gil.token, 'GET', '/api/dashboard')).json.agent.held).toBe(false)
    } finally {
      await setOutboundPaused(h.deps, true)
    }
  })

  it('an answer that would make Sepia write is not lost while letters are held: the card stays open', async () => {
    const hal = await signUp('hal')
    await h.callAs(hal.token, 'POST', '/api/onboarding/profile', { legalName: 'Hal Testperson', jurisdiction: 'us-ca' })
    const code = randomCode()
    await h.deps.store.createAccessCode({ code, label: null, plan: 'sepia', people: 1, days: 90, maxUses: 1, redeemUntil: Date.now() + DAY })
    await h.callAs(hal.token, 'POST', '/api/billing/code', { code })
    await h.authorize('Hal Testperson', hal.token)
    await h.callAs(hal.token, 'POST', '/api/onboarding/approve')
    const request = (await h.deps.store.listRequests(hal.id)).find((r) => r.channel === 'email')!
    await h.deps.store.saveRequest(hal.id, { ...request, state: 'sent', sentAt: Date.now() - DAY, dueAt: Date.now() + 40 * DAY })
    const taskId = await h.deps.store.addTask(hal.id, { ref: request.ref, kind: 'unclear_reply', title: 'What does this reply mean?', body: 'Read it.', options: [] })
    const r = await h.callAs(hal.token, 'POST', `/api/tasks/${taskId}/resolve`, { answer: 'They refused' })
    expect(r).toMatchObject({ status: 409, json: { error: 'letters_held' } })
    expect((await h.deps.store.getTask(hal.id, taskId))!.status).toBe('open')
    // Without a plan it is the plan that is missing, held or not: it would not be sent later either.
    expect(await workRefusal(h.deps, hal.id)).toMatchObject({ error: 'letters_held' })
    const { id: granted } = (await h.deps.store.listAccessGrants(hal.id))[0]!
    await h.deps.db.$client`update access_grants set expires_at = ${Date.now() - 1000} where id = ${granted}`
    expect(await workRefusal(h.deps, hal.id)).toMatchObject({ error: 'no_plan' })
    // One that only closes is taken.
    expect((await h.callAs(hal.token, 'POST', `/api/tasks/${taskId}/resolve`, { answer: 'They deleted my data' })).status).toBe(200)
  })
})

describe.skipIf(!DATABASE_URL)('when email itself fails', () => {
  let h: Harness
  let refuse: Error | null = null
  const pushes: { to: string; body: string }[] = []

  beforeAll(async () => {
    h = await setup('cloud', {
      env: { ...LAUNCH, MAIL_PLAN_PER_MONTH: '10' },
      fetch: (async (_url: string, init: { body: string }) => {
        pushes.push(...JSON.parse(init.body))
        return Response.json({ data: [] })
      }) as unknown as typeof fetch,
    })
    const send = h.mail.send.bind(h.mail)
    h.mail.send = async (m) => {
      if (refuse) throw refuse
      return send(m)
    }
  })
  afterAll(async () => {
    await h?.close()
  })
  const ids = async (now = Date.now()) => (await checkOps(h.deps, now, healthy)).map((a) => a.id)

  it('the sending limit is told to the operator, and the person is not sent to an empty inbox', async () => {
    // The operator's own account, on a phone.
    await h.signIn('ops@example.net')
    const opsId = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.deps.store.addPushToken(opsId, 'ExponentPushToken[ops-phone]', 'ios', null)
    h.setToken(null)
    expect(await ids()).toEqual([])

    refuse = new MailSendError("mail: Postmark's sending limit is reached", 'sending_limit', 'new@example.com', { retryable: true })
    const r = await h.call('POST', '/api/auth/sign-in/magic-link', { email: 'new@example.com', callbackURL: 'http://localhost:8081/' })
    expect(r.status).toBe(503)
    expect(r.json.message).toBe('We cannot send email right now, so your sign-in link did not go out. Try again a little later.')
    // A monitor outside the server sees it, whoever's email is down.
    expect((await h.call('GET', '/api/health')).json).toMatchObject({ ok: true, email: 'refused' })
    const alert = (await checkOps(h.deps, Date.now(), healthy)).find((a) => a.id === 'mail_refused')!
    expect(alert.detail).toMatch(/the plan's sending limit is reached\. Sign-in links do not arrive/)
    expect(alert.detail).not.toContain('new@example.com')

    // The alert cannot go by email, so it goes to the operator's phone. Once, not at every check.
    const now = Date.now()
    expect(await runOpsCheck(h.deps, now, healthy)).toMatchObject({ emailed: false })
    expect(await runOpsCheck(h.deps, now + 10 * 60_000, healthy)).toMatchObject({ emailed: false })
    expect(pushes).toEqual([{ to: 'ExponentPushToken[ops-phone]', title: 'Sepia Privacy', body: 'Sepia cannot send email. Look at the server.', sound: 'default', channelId: 'default' }])

    // Email works again: the alert is emailed at the next check if it still stands, and clears with the first email.
    refuse = null
    await h.signIn('new@example.com')
    h.setToken(null)
    expect((await h.call('GET', '/api/health')).json).toMatchObject({ email: 'ok' })
    expect(await ids()).toEqual([])
  })

  it('a refusal about one message is not an alert; an account that may not send is', async () => {
    const ask = (email: string) => h.call('POST', '/api/auth/sign-in/magic-link', { email, callbackURL: 'http://localhost:8081/' })
    const sent = await ask('fine@example.com')
    const errors = vi.spyOn(h.deps.log, 'error')
    for (const [i, code] of (['recipient_inactive', 'invalid_address', 'rejected'] as const).entries()) {
      refuse = new MailSendError('mail: refused for x@example.com', code, 'x@example.com')
      const r = await ask(`dead${i}@example.com`)
      // The same answer as for a link that went out: it says nothing about the address, and "later" would not help.
      expect([r.status, r.json]).toEqual([200, sent.json])
    }
    expect(errors).not.toHaveBeenCalled() // or a few requests for a dead address would alert the operator
    errors.mockRestore()
    expect((await h.call('GET', '/api/health')).json).toMatchObject({ email: 'ok' })
    expect(await ids()).toEqual([])
    // The provider unreachable: that is about everybody, and the person is told.
    refuse = new MailSendError('mail: unreachable', 'unavailable', 'x@example.com', { retryable: true })
    expect((await ask('dead9@example.com')).status).toBe(503)
    refuse = new MailSendError('mail: pending approval', 'account_blocked', 'x@example.com')
    await h.call('POST', '/api/auth/sign-in/magic-link', { email: 'x2@example.com', callbackURL: 'http://localhost:8081/' })
    expect(await ids()).toEqual(['mail_refused'])
    // Amazon's own way of saying the daily quota is gone.
    refuse = Object.assign(new Error('Daily message quota exceeded.'), { name: 'LimitExceededException' })
    await h.call('POST', '/api/auth/sign-in/magic-link', { email: 'x3@example.com', callbackURL: 'http://localhost:8081/' })
    expect((await checkOps(h.deps, Date.now(), healthy))[0]!.detail).toMatch(/sending limit is reached/)
    refuse = null
  })

  it('an account that is not approved yet may still write to us: that clears nothing', async () => {
    // What such an account can do: mail to our own domains, and here the operator.
    const send = h.mail.send
    h.mail.send = async (m) => {
      if (!/@(example\.net|mail\.localhost|localhost)$/.test(m.to)) throw new MailSendError('mail: pending approval', 'account_blocked', m.to)
      return { messageId: '<x@mail.localhost>' }
    }
    try {
      const now = Date.now()
      expect((await h.call('POST', '/api/auth/sign-in/magic-link', { email: 'y1@example.com', callbackURL: 'http://localhost:8081/' })).status).toBe(503)
      // The alert itself arrives, and the state stays.
      expect(await runOpsCheck(h.deps, now + DAY, healthy)).toMatchObject({ emailed: true, alerts: [{ id: 'mail_refused' }] })
      await h.deps.mail.send({ from: 'Sepia Privacy <no-reply@mail.localhost>', to: 'team@mail.localhost', subject: 's', text: 't' })
      expect((await runOpsCheck(h.deps, now + DAY + 10 * 60_000, healthy)).alerts.map((a) => a.id)).toEqual(['mail_refused'])
      expect((await h.call('GET', '/api/health')).json).toMatchObject({ email: 'refused' })
    } finally {
      h.mail.send = send
    }
    // Approved: the first email to anybody else shows it.
    await h.signIn('y2@example.com')
    h.setToken(null)
    expect((await h.call('GET', '/api/health')).json).toMatchObject({ email: 'ok' })
  })

  it('knows which addresses are ours', () => {
    const env = { operatorEmail: 'Ops@Example.net', notifyDomain: 'notify.example.com', mailDomain: 'mail.example.com' }
    for (const to of ['ops@example.net', 'Ops <ops@example.net>', 'a@notify.example.com', 'a@mail.example.com', 'a@example.com']) expect(isOurs(to, env), to).toBe(true)
    for (const to of ['a@example.net', 'a@example.org', 'a@other.example.com', 'a@com']) expect(isOurs(to, env), to).toBe(false)
  })

  it('warns while email still works: four fifths of the plan', async () => {
    const { n } = await h.deps.store.mailSent()
    for (let i = n; i < 7; i++) await h.deps.mail.send({ from: 'Sepia Privacy <no-reply@mail.localhost>', to: 'a@example.com', subject: 's', text: 't' })
    expect(await ids()).toEqual([])
    await h.deps.mail.send({ from: 'Sepia Privacy <no-reply@mail.localhost>', to: 'a@example.com', subject: 's', text: 't' })
    const [alert] = await checkOps(h.deps, Date.now(), healthy)
    expect(alert).toMatchObject({ id: 'mail_plan', detail: expect.stringMatching(/^8 of 10 emails/) })
  })
})

describe.skipIf(!DATABASE_URL)('the staging redirect and sign-in links', () => {
  it('on the hosted service a sign-in link goes to the person who asked, never to MAIL_REDIRECT_TO; a letter follows it', async () => {
    const h = await setup('dev')
    const posted: { To: string; Subject: string }[] = []
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      posted.push(JSON.parse(init.body))
      return Response.json({ ErrorCode: 0, MessageID: 'x' })
    })
    const deps = createDeps(
      { ...cloud, MODE: 'cloud', DATABASE_URL: h.deps.env.databaseUrl, FILES_DIR: h.deps.env.filesDir, PUBLIC_URL: 'https://api.example.com', APP_URL: 'https://app.example.com', MAIL_DRIVER: 'mailpit', MAIL_DOMAIN: 'mail.example.com', NOTIFY_DOMAIN: 'notify.example.com', MAIL_OUTBOUND_DRIVER: 'postmark', POSTMARK_SERVER_TOKEN: 't', POSTMARK_WEBHOOK_SECRET: 's'.repeat(24), MAIL_REDIRECT_TO: 'me@example.net', WAITLIST_ALLOW: 'tester@example.com' },
      { harness: null, browser: { fill: async () => Promise.reject(new Error('no browser')) } satisfies BrowserClient, log: createLogger({}, 'error') },
    )
    try {
      const res = await createApp(deps).request('/api/auth/sign-in/magic-link', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://app.example.com' }, body: JSON.stringify({ email: 'tester@example.com', callbackURL: 'https://app.example.com/' }) })
      expect(res.status).toBe(200)
      expect(posted).toMatchObject([{ To: 'tester@example.com', Subject: 'Your sign-in link' }])
      await deps.mail.send({ from: 'm1@mail.example.com', to: 'privacy@broker.example', subject: 'Deletion request', text: 'x' })
      expect(posted[1]).toMatchObject({ To: 'me@example.net' })
    } finally {
      vi.unstubAllGlobals()
      await deps.close()
      await h.close()
    }
  })
})
