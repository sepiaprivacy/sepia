// Removal inside the investigator's loop, on a real database and the real queues: from "that's me" to a listing that is shown to
// be gone. A scripted model as the lead, a scripted browser and mailbox, invented people. No network.

import { afterEach, describe, expect, it } from 'vitest'
import { HANDOVER_ANSWERS, LISTING_ANSWERS, LOOK_ANSWERS, type FillRequest, type FillResult, type ListingStatus, type SearchResult, type Task } from '@sepia/contracts'
import { createAgentRunner } from '@sepia/agent'
import { call, calls, createFakeBrowser, inbound, say, scriptedModel, type FakeBrowser, type ScriptedModel, type ScriptView } from '@sepia/agent/testing'
import { getSite, peopleSearchSites } from '@sepia/broker-data/people-search'
import { newRef, newRequest } from '@sepia/core'
import { adminAgent } from '../src/admin-cases.ts'
import { letterBrokerFor } from '../src/case-file.ts'
import { syncPlaybook, takesLetters } from '../src/playbook.ts'
import { letterJob } from '../src/case-removal.ts'
import { caseTick, endOpenRounds, startInvestigator, stopInvestigator } from '../src/case-work.ts'
import { handleInbound } from '../src/inbound.ts'
import { onSite } from '../src/one-visit.ts'
import { applyListingTaskAnswer, auditSites, checkGone, dropApproval, forgetOldName, onListingSeen, peopleSearchRefFor, requeueFailedListings, settleWaiting } from '../src/people-search.ts'
import { DATABASE_URL, eventsOf, setup, signed, type Harness } from './helpers.ts'

const DAY = 86_400_000
const YEAR = new Date().getUTCFullYear()
const ON = { INVESTIGATOR: 'on', PEOPLE_SEARCH_MODE: 'approve', PEOPLE_SEARCH_AI: 'on', PEOPLE_SEARCH_RETRY_DELAY_MS: '0', WEB_SEARCH_GAP_SECONDS: '0' }
/** Sites plain code reads, whose form we send, and that mail a link. */
const [A, B] = auditSites().filter((s) => s.confirmation === 'email_link' && !s.formRequires && !s.parent).map((s) => s.id) as [string, string]
const FAMILY = peopleSearchSites.filter((s) => s.optOutGroup === 'peopleconnect').map((s) => s.id)
const urlOn = (site: string, slug: string) => `https://www.${getSite(site)!.domains[0]}/${slug}`
const why = 'the evidence so far points there'
const GONE = ['This record is no longer available.']
const STILL = ['Dale Lindsey', 'Age 46', 'Lives in Reno, NV']

describe.skipIf(!DATABASE_URL)('removal in the case', { timeout: 40_000 }, () => {
  let h: Harness
  let browser: FakeBrowser
  let model: ScriptedModel
  let me = 'local'
  afterEach(async () => {
    await h?.close()
  })

  async function start(o: { env?: Record<string, string>; lead?: boolean; fill?: (req: FillRequest, n: number) => Partial<FillResult> & { outcome: FillResult['outcome'] }; mode?: 'self' | 'dev' } = {}) {
    model = scriptedModel()
    browser = createFakeBrowser(o.fill, () => ({ outcome: 'none', steps: 0 }))
    browser.pageScript = () => STILL
    h = await setup(o.mode ?? 'self', { browser, env: { ...ON, ...o.env } })
    if (o.lead) h.deps.harness = model.harness
    me = 'local'
    if (o.mode === 'dev') {
      await h.signIn('dale@example.com')
      me = (await h.call('GET', '/api/me')).json.user.id
    }
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Dale Lindsey', jurisdiction: 'us-ca', city: 'Reno', region: 'NV', country: 'US' })
    await h.deps.store.saveSearchHints(me, { birthYear: YEAR - 46 })
    await h.deps.store.updateCustomer(me, { status: 'active', firstLettersApprovedAt: Date.now(), ...(o.mode === 'dev' ? { ...signed('Dale Lindsey'), mailbox: 'dale.lindsey@mail.localhost' } : {}) })
    // A search is behind us: what it found is put there by `found`.
    const scan = await h.deps.store.createScan(me, { trigger: 'scheduled', mode: 'approve', sitesTotal: 1 })
    await h.deps.store.updateScan(me, scan, { status: 'done', finishedAt: Date.now() })
  }
  async function found(site: string, slug = 'dale'): Promise<string> {
    const scan = (await h.deps.store.latestScan(me))!
    const { listing } = await h.deps.store.upsertListing(me, { siteId: site, listingUrl: urlOn(site, slug), verdict: 'match', details: { name: 'Dale Lindsey', age: 46, locations: ['Reno, NV'], relatives: [], phones: [], reasons: [], facts: [], missing: [] }, screenshot: null, scanId: scan.id, now: Date.now() })
    return listing.id
  }
  const yes = async (id: string) => expect((await h.call('POST', `/api/people-search/listings/${id}/confirm`, { isMe: true })).status).toBe(200)
  const listing = async (id: string) => (await h.deps.store.getListing(me, id))!
  const jobs = async () => (await h.deps.store.listIntents(me)).filter((j) => !j.goal)
  const did = async () => (await jobs()).filter((j) => j.status !== 'refused').map((j) => `${j.kind} ${j.status}: ${j.outcome}`)
  const tasks = () => h.deps.store.listTasks(me, 'open')
  /** Everything that is due now, until nothing moves any more. */
  async function settle() {
    let last = ''
    for (let i = 0, still = 0; i < 200 && still < 6; i++) {
      for (const q of ['case-lead', 'case-work']) await h.deps.jobs.drain(q)
      await new Promise((r) => setTimeout(r, 25))
      const now = JSON.stringify([(await jobs()).map((j) => [j.id, j.status, j.attempts]), browser.calls.length, browser.pages.length])
      still = now === last ? still + 1 : 0
      last = now
    }
  }
  /** So many days go by for everything the case remembers. */
  async function pass(days: number) {
    const ms = Math.round(days * DAY)
    const sql = h.deps.db.$client
    await sql`update people_search_listings set submitted_at = submitted_at - ${ms}, approved_at = approved_at - ${ms}, confirm_mail_at = confirm_mail_at - ${ms}, retry_at = retry_at - ${ms}, last_seen_at = last_seen_at - ${ms} where user_id = ${me}`
    await sql`update people_search_attempts set at = at - ${ms} where user_id = ${me}`
    await sql`update case_submissions set begun_at = begun_at - ${ms}, settled_at = settled_at - ${ms} where user_id = ${me}`
    await sql`update requests set sent_at = sent_at - ${ms} where user_id = ${me}`
    await sql`update case_intents set run_after = run_after - ${ms}, deadline_at = deadline_at - ${ms}, created_at = created_at - ${ms}, updated_at = updated_at - ${ms}, finished_at = finished_at - ${ms} where user_id = ${me}`
    await h.deps.jobs.enqueueLead(me)
    // The tick nudges a worker every minute.
    await h.deps.jobs.nudgeCaseWork()
    await settle()
  }
  async function siteMails(id: string, text?: string) {
    const l = await listing(id)
    const domain = getSite(l.siteId)!.domains[0]!
    const customer = (await h.deps.store.getCustomer(me))!
    await handleInbound(h.deps, inbound({ from: `no-reply@${domain}`, to: customer.mailbox!, subject: 'Confirm your removal', text: text ?? `Please confirm: https://www.${domain}/optout/confirm?t=abc` }))
    await settle()
  }
  const card = async (match: (t: Task) => boolean): Promise<Task> => (await h.call<Task>('GET', `/api/tasks/${(await tasks()).find(match)!.id}`)).json
  const report = async (id: string) => (await h.call('GET', '/api/people-search')).json.sites.flatMap((s: any) => s.listings).find((l: any) => l.id === id)
  const status = async (id: string): Promise<ListingStatus> => (await listing(id)).status
  const idIn = (v: ScriptView, re: RegExp) => re.exec([v.prompt, ...v.lastResults].join('\n'))?.[1] ?? 'X0'

  it('goes from the yes to a listing that is shown to be gone, step by step, without a turn of the agent', async () => {
    await start()
    const id = await found(A)
    await yes(id)
    await settle()
    expect(browser.calls).toHaveLength(1)
    expect(browser.calls[0]).toMatchObject({ jobKey: expect.stringMatching(/^sub_/), values: { listingUrl: urlOn(A, 'dale') } })
    expect(await status(id)).toBe('awaiting_email')
    expect(h.agent.calls.filter((t) => t.trigger.type === 'user')).toEqual([])

    await siteMails(id)
    expect(browser.calls).toHaveLength(2)
    expect(browser.calls[1]).toMatchObject({ kind: 'confirm', url: expect.stringContaining('/optout/confirm?t=abc') })
    expect(await status(id)).toBe('opted_out')

    // Nobody looks before a few days have gone by. Then it is still up, and it is not sent again for that.
    await pass(1)
    expect(browser.pages).toHaveLength(0)
    await pass(2.5)
    expect(browser.pages).toHaveLength(1)
    expect(await status(id)).toBe('opted_out')
    expect((await report(id)).gone).toBeNull()

    browser.pageScript = () => GONE
    await pass(7)
    expect(await status(id)).toBe('removed')
    // Both levels: that page says so, and the site's own search, asked afresh, shows nobody.
    expect(browser.searches).toHaveLength(1)
    expect((await report(id)).gone).toBe('site')
    expect(browser.calls).toHaveLength(2)
    const goals = (await h.deps.store.listIntents(me)).filter((j) => j.goal)
    expect(goals.map((g) => [g.kind, g.status, g.outcome]).sort()).toEqual([['prove_gone', 'done', 'not_found_again'], ['remove_listing', 'done', 'not_found_again']])
    expect(goals.every((g) => g.evidence?.kind === 'attempt')).toBe(true)
    expect(await did()).toEqual(['opt_out done: sent', 'confirm_link done: confirmed', 'recheck done: still_there', 'recheck done: not_found_again'])
    expect((await h.deps.store.unsettledSubmissions(me))).toEqual([])
  })

  it('a page that is away while the search shows another listing is only "that page is gone", and the find is kept', async () => {
    await start()
    const id = await found(A)
    await yes(id)
    await settle()
    browser.pageScript = (req) => (req.url.endsWith('/dale') ? GONE : STILL)
    browser.searchScript = () => ({ outcome: 'found', steps: 0, candidates: [{ listingUrl: urlOn(A, 'dale-2'), name: 'Dale Lindsey', age: 46, locations: ['Reno, NV'], relatives: [], phones: [], screenshot: null }] })
    await pass(4)
    expect(await status(id)).toBe('removed')
    expect((await report(id)).gone).toBe('page')
    const other = (await h.deps.store.listListings(me)).find((l) => l.id !== id)!
    expect(other).toMatchObject({ status: 'found', listingUrl: urlOn(A, 'dale-2') })
    // Another address is another listing: the person is asked before anything is sent for it.
    expect((await tasks()).some((t) => t.id === other.taskId)).toBe(true)
    expect(browser.calls).toHaveLength(1)
  })

  it('an unclear submission is looked at before anything is sent again, whatever the lead asks for', async () => {
    let n = 0
    await start({ lead: true, fill: () => (++n === 1 ? { outcome: 'unconfirmed', submitPressed: true } : { outcome: 'submitted' }) })
    const id = await found(A)
    const said: string[] = []
    model.always((v) => {
      said.push(...v.lastResults)
      return v.lastResults.length ? say('Waiting.') : call('opt_out', { listing: 'L1', why })
    })
    await yes(id)
    await settle()
    expect(browser.calls).toHaveLength(1)
    expect(await h.deps.store.unsettledSubmissions(me)).toMatchObject([{ state: 'unclear', listingId: id }])
    // Asked again the same day, code says why not.
    await h.deps.jobs.enqueueLead(me)
    await settle()
    expect(browser.calls).toHaveLength(1)

    await pass(1.1)
    // The look came first and showed it still there. Only then it went out again, with a key of its own.
    expect(browser.pages).toHaveLength(1)
    expect(browser.calls).toHaveLength(2)
    expect(new Set(browser.calls.map((c) => c.jobKey)).size).toBe(2)
    expect(await status(id)).toBe('awaiting_email')
    expect((await listing(id)).attempts).toBe(1)
    expect((await h.deps.store.listSubmissions(me)).map((s) => [s.state, s.evidence?.kind])).toEqual([['not_sent', 'attempt'], ['sent', 'opt_out']])
    expect(said.join('\n')).toContain('Nothing is sent again before a recheck has looked')
  })

  it('between rounds the lead is told that nothing new is searched for', async () => {
    await start({ lead: true, env: { WEB_SEARCH: 'on' } })
    const id = await found(A)
    const said: string[] = []
    model.always((v) => {
      said.push(...v.lastResults)
      return v.lastResults.length ? say('Waiting.') : calls(['web_search', { name: 'F1', all: ['F2'], why }], ['search_site', { site: B, name: 'F1', city: 'F2', why }], ['opt_out', { listing: 'L1', why }])
    })
    await yes(id)
    await settle()
    expect(said.filter((x) => x.includes('No search is under way now')).length).toBeGreaterThanOrEqual(2)
    expect(browser.webSearches).toEqual([])
    expect(browser.searches).toEqual([])
    expect(browser.calls).toHaveLength(1)
  })

  it('a worker that died with the key out leaves a listing to be looked at, never a second form', async () => {
    await start()
    const id = await found(A)
    await yes(id)
    await h.deps.jobs.drain('case-lead')
    const job = (await h.deps.store.claimIntent({ worker: 'dead', leaseMs: 60_000 }))!
    expect((await h.deps.store.beginSubmission(job.id, job.token)).ok).toBe(true)
    await h.deps.db.$client`update case_intents set lease_until = 1 where id = ${job.id}`
    await caseTick(h.deps)
    await settle()
    expect(await status(id)).toBe('awaiting_email')
    expect(browser.calls).toHaveLength(0)
    // Its email came after all: so the form had arrived, and the link is opened.
    await siteMails(id)
    expect(browser.calls.map((c) => c.kind)).toEqual(['confirm'])
    expect(await status(id)).toBe('opted_out')
    expect((await h.deps.store.listSubmissions(me)).map((s) => [s.kind, s.state])).toEqual([['opt_out', 'sent'], ['confirm_link', 'sent']])
  })

  it('withdrawing the authorization stops what waits, and what runs before it goes out', async () => {
    await start({ mode: 'dev' })
    const [one, two] = [await found(A), await found(B)]
    await yes(one)
    await yes(two)
    await h.deps.jobs.drain('case-lead')
    expect((await jobs()).filter((j) => j.status === 'queued').length).toBeGreaterThan(0)
    await h.deps.store.updateCustomer(me, { authorizationRevokedAt: Date.now() } as never)
    await settle()
    expect(browser.calls).toEqual([])
    expect((await jobs()).map((j) => [j.status, j.outcome])).toEqual([['stopped', 'consent_withdrawn'], ['stopped', 'consent_withdrawn']])

    // Taken back after the form: its confirmation link is not opened.
    await h.deps.store.updateCustomer(me, { authorizationRevokedAt: null } as never)
    await h.deps.jobs.enqueueLead(me)
    await settle()
    expect(browser.calls).toHaveLength(2)
    await h.deps.store.updateCustomer(me, { authorizationRevokedAt: Date.now() } as never)
    await siteMails(one)
    expect(browser.calls).toHaveLength(2)
  })

  it('"not me" after the form was sent ends it: no link, no look, no second form', async () => {
    await start()
    const id = await found(A)
    await yes(id)
    await settle()
    expect((await h.call('POST', `/api/people-search/listings/${id}/confirm`, { isMe: false })).status).toBe(200)
    await siteMails(id)
    await pass(4)
    expect(browser.calls).toHaveLength(1)
    expect(browser.pages).toEqual([])
    expect((await h.deps.store.listIntents(me)).filter((j) => ['open', 'queued', 'running'].includes(j.status))).toEqual([])
  })

  it('a listing that comes back is removed again, and an address that shows somebody else is asked about', async () => {
    await start()
    const id = await found(A)
    await yes(id)
    await settle()
    browser.pageScript = () => GONE
    await pass(4)
    expect(await status(id)).toBe('removed')

    browser.searchScript = (req) => (req.domains.includes(getSite(A)!.domains[0]!) ? { outcome: 'found', steps: 0, candidates: [{ listingUrl: urlOn(A, 'dale'), name: 'Dale Lindsey', age: 46, locations: ['Reno, NV'], relatives: [], phones: [], screenshot: null }] } : { outcome: 'none', steps: 0 })
    expect((await h.call('POST', '/api/people-search/scan')).status).toBe(200)
    await h.deps.jobs.drain('people-search-scan')
    for (let i = 0; i < 200 && (await h.deps.store.latestScan(me))!.status === 'running'; i++) await settle()
    await settle()
    expect((await listing(id)).returnedAt).not.toBeNull()
    expect(browser.calls).toHaveLength(2)
    expect(await status(id)).toBe('awaiting_email')

    // Later its address shows a namesake of another age: the old yes was not for them.
    browser.pageScript = () => ['Dale Lindsey', 'Age 71', 'Lives in Tulsa, OK']
    await pass(4)
    expect(await listing(id)).toMatchObject({ approved: false, status: 'found' })
    expect(browser.calls).toHaveLength(2)
  })

  it('one request covers the sister sites whose owner says so, and no others', async () => {
    await start()
    const [one, two] = [await found(FAMILY[0]!), await found(FAMILY[1]!)]
    const apart = await found(A)
    for (const id of [one, two, apart]) await yes(id)
    await settle()
    // Two forms for three listings.
    expect(browser.calls.map((c) => c.url).sort()).toEqual([getSite(A)!.optOutUrl, getSite(FAMILY[0]!)!.optOutUrl].sort())
    expect((await did()).filter((x) => x.includes('covered'))).toEqual(['opt_out done: covered'])
    const both = [await listing(one), await listing(two)]
    expect(both.map((l) => l.status).sort()).toEqual(['awaiting_email', 'submitted'])
    expect(both[0]!.submittedAt).toBe(both[1]!.submittedAt)
  })

  it('a form that asks for a human check is left alone, and the person gets the page, what to type and a button', async () => {
    await start({ fill: () => ({ outcome: 'captcha_failed', reason: 'human_check' }) })
    const id = await found(A)
    await yes(id)
    await settle()
    expect(browser.calls).toHaveLength(1)
    expect(await listing(id)).toMatchObject({ status: 'manual', needs: 'site' })
    const t = await card((x) => x.kind === 'form_blocked')
    expect(t.link).toEqual({ label: expect.any(String), url: getSite(A)!.optOutUrl })
    expect(t.options).toEqual([LISTING_ANSWERS.done, HANDOVER_ANSWERS.couldNot])
    expect(Object.keys(t.outcomes!)).toEqual(t.options)
    const values = Object.fromEntries(t.handover!.values.map((v) => [v.label, v.value]))
    expect(values).toMatchObject({ Name: 'Dale Lindsey', 'Address of your listing': urlOn(A, 'dale'), 'Your Sepia email address': (await h.deps.store.getCustomer(me))!.mailbox })
    // What is stored on the card itself says nothing about them.
    const stored = (await tasks()).find((x) => x.id === t.id)!
    expect(stored.title + stored.body).not.toMatch(/Dale|Lindsey|Reno/)

    expect((await h.call('POST', `/api/tasks/${t.id}/resolve`, { answer: LISTING_ANSWERS.done })).status).toBe(200)
    await settle()
    expect(await status(id)).toBe('submitted')
    // The site's mail to their Sepia address is taken care of by us.
    browser.script = () => ({ outcome: 'submitted' })
    await siteMails(id)
    expect(await status(id)).toBe('opted_out')
    browser.pageScript = () => ({ outcome: 'blocked' })
    await pass(4)
    // The site does not let us look: said as such, never "gone".
    expect(await status(id)).toBe('opted_out')
    expect((await report(id)).gone).toBe('not_seen')
  })

  it('when it did not work for the person either, the company gets a letter, once, by the same rules as every letter', async () => {
    const written = peopleSearchSites.find((s) => s.active && !s.formRequires && s.confirmation !== 'phone' && s.needsAccount !== true && letterBrokerFor(s, 'us-ca'))!
    await start({ fill: () => ({ outcome: 'blocked', reason: 'refused' }) })
    const id = await found(written.id)
    await yes(id)
    await settle()
    const broker = letterBrokerFor(written, 'us-ca')!
    const letters = () => h.mail.outbox.filter((m) => m.to === broker.email)
    expect(letters()).toHaveLength(1)
    const [request] = (await h.deps.store.listRequests(me)).filter((r) => r.brokerId === broker.id)
    expect(request).toMatchObject({ state: 'sent' })
    expect((await jobs()).find((j) => j.kind === 'send_letter')).toMatchObject({ status: 'done', outcome: 'letter_sent', evidence: { kind: 'message' } })
    const t = await card((x) => x.kind === 'form_blocked')
    await h.call('POST', `/api/tasks/${t.id}/resolve`, { answer: HANDOVER_ANSWERS.couldNot })
    await settle()
    await pass(2)
    expect(letters()).toHaveLength(1)
    // Not asked for the same step again.
    expect((await tasks()).filter((x) => x.kind === 'form_blocked')).toEqual([])
    expect(await status(id)).toBe('failed')
    // The letter may have worked: the page is looked at, and what it says is what counts.
    await pass(1.5)
    expect(browser.pages).toHaveLength(1)
    expect(await status(id)).toBe('failed')
    browser.pageScript = () => GONE
    await pass(7.5)
    expect(await status(id)).toBe('removed')
    expect((await report(id)).gone).toBe('site')
    expect(browser.calls).toHaveLength(1)
  })

  describe('with what the playbook knows', () => {
    const written = peopleSearchSites.find((s) => s.active && !s.formRequires && !s.optOutGroup && s.confirmation !== 'phone' && s.needsAccount !== true && letterBrokerFor(s, 'us-ca'))!
    const broker = letterBrokerFor(written, 'us-ca')!
    const staff = { who: 'owner@example.com' }
    const refused = () => ({ outcome: 'blocked' as const, reason: 'refused' })

    it('the card sends the person to the form that works, not to one that is known to be dead', async () => {
      await start({ fill: () => ({ outcome: 'captcha_failed', reason: 'human_check' }) })
      const site = getSite(A)!
      const now = `https://www.${site.domains[0]}/privacy/new-form`
      for (const [kind, value] of [['dead_address', { address: site.optOutUrl }], ['form_address', { url: now }]] as const) expect((await h.deps.playbook.add({ subject: `ps:${A}`, kind, value }, staff)).ok).toBe(true)
      await yes(await found(A))
      await settle()
      expect(browser.calls.map((c) => c.url)).toEqual([now])
      expect((await card((x) => x.kind === 'form_blocked')).link!.url).toBe(now)
      // "Ask them yourself" beside the listing leads there too.
      expect((await h.call('GET', '/api/people-search')).json.sites.find((s: any) => s.siteId === A).optOutUrl).toBe(now)
    })

    it('so does the card that asks which record is theirs', async () => {
      await start({ fill: () => ({ outcome: 'submitted', fitting: 2 }) })
      const site = getSite(A)!
      const now = `https://www.${site.domains[0]}/privacy/new-form`
      for (const [kind, value] of [['dead_address', { address: site.optOutUrl }], ['form_address', { url: now }]] as const) await h.deps.playbook.add({ subject: `ps:${A}`, kind, value }, staff)
      const id = await found(A)
      await yes(id)
      await settle()
      expect(await listing(id)).toMatchObject({ status: 'manual', needs: 'pick' })
      const shown = await card((x) => x.kind === 'form_blocked')
      expect(shown.link!.url).toBe(now)
      expect(shown.body).toContain(now)
      expect(shown.body).not.toContain(site.optOutUrl)
    })

    it('a letter goes to the mailbox that takes mail, and is not offered where none does', async () => {
      await start({ fill: refused })
      const better = `privacy.requests@${broker.domains[0]}`
      await h.deps.playbook.add({ subject: `broker:${broker.id}`, kind: 'contact_email', value: { email: better } }, staff)
      await yes(await found(written.id))
      await settle()
      const letters = () => h.mail.outbox.filter((m) => m.to === better || m.to === broker.email).map((m) => m.to)
      expect(letters()).toEqual([better])
      await h.close()
      await start({ fill: refused })
      await syncPlaybook(h.deps)
      await h.deps.playbook.add({ subject: `broker:${broker.id}`, kind: 'dead_address', value: { address: broker.email! } }, staff)
      expect(letterBrokerFor(written, 'us-ca', await takesLetters(h.deps))).toBeUndefined()
      const id = await found(written.id)
      await yes(id)
      await settle()
      expect([letters(), (await jobs()).filter((j) => j.kind === 'send_letter')]).toEqual([[], []])
      expect(await status(id)).toBe('manual')
    })

    it('no letter goes for a listing while the company may have got the same request through its form', async () => {
      await start({ fill: refused })
      const [draft] = (await h.deps.store.listRequests(me)).filter((r) => r.brokerId === broker.id)
      const request = { ...(draft ?? newRequest(newRef(), broker.id, 'us-ca')), channel: 'form' as const }
      await h.deps.store.saveRequest(me, request)
      await h.deps.store.addFormRun(me, request.ref, { outcome: 'unconfirmed', submitPressed: true, finalUrl: null, screenshot: null, notes: '', steps: 1, model: 'm', seconds: 1 }, { url: broker.privacyUrl ?? `https://${broker.domains[0]}/` })
      const id = await found(written.id)
      await yes(id)
      await settle()
      expect(h.mail.outbox.filter((m) => m.to === broker.email)).toEqual([])
      // The person still has the form of the site itself.
      expect(await status(id)).toBe('manual')
    })
  })

  describe('a letter goes out only while the yes to its listing stands', () => {
    const written = peopleSearchSites.find((s) => s.active && !s.formRequires && s.confirmation !== 'phone' && s.needsAccount !== true && letterBrokerFor(s, 'us-ca'))!
    const letters = () => h.mail.outbox.filter((m) => m.to === letterBrokerFor(written, 'us-ca')!.email)
    /** A confirmed listing whose letter waits its turn. */
    async function waiting(status: ListingStatus = 'failed') {
      await start()
      const id = await found(written.id)
      await h.deps.store.approveListing(me, id, true)
      await h.deps.store.setListingStatus(me, id, status, status === 'failed' ? { attempts: 4 } : { submittedAt: Date.now() })
      const [added] = await h.deps.store.addIntents(me, [{ direction: { key: `send_letter|${id}|0`, kind: 'send_letter', reason: 'removal_keeps_failing', siteId: written.id, nameId: null, cityId: null, listingId: id, needsModel: false, rank: 2000 }, chosenBy: 'code' }])
      expect(added!.result).toBe('added')
      return id
    }
    const letter = async () => (await jobs()).find((j) => j.kind === 'send_letter')

    it('an address that shows somebody else calls it off', async () => {
      const id = await waiting()
      await dropApproval(h.deps, me, id, written)
      expect(await letter()).toMatchObject({ status: 'stopped', outcome: 'yes_taken_back' })
      await settle()
      expect(letters()).toEqual([])
    })
    it.each(['failed', 'submitted'] as const)('so does a new legal name, for a listing that is %s', async (status) => {
      await waiting(status)
      await forgetOldName(h.deps, me)
      expect(await letter()).toMatchObject({ status: 'stopped', outcome: 'yes_taken_back' })
      await settle()
      expect(letters()).toEqual([])
    })
    it('one that runs already reads the yes again before it writes', async () => {
      const id = await waiting()
      const job = (await h.deps.store.claimIntent({ worker: 'w', leaseMs: 60_000, kinds: ['send_letter'] }))!
      // Gone without a word to the job, as in the moment before it is told.
      await h.deps.db.$client`update people_search_listings set approved_at = null where id = ${id}`
      expect(await letterJob(h.deps, job)).toMatchObject({ status: 'failed', outcome: 'answered_meanwhile' })
      expect(await h.deps.store.beginSubmission(job.id, job.token)).toMatchObject({ ok: false })
      expect(letters()).toEqual([])
    })
    it('and with the key in its hand once more', async () => {
      const id = await waiting()
      const job = (await h.deps.store.claimIntent({ worker: 'w', leaseMs: 60_000, kinds: ['send_letter'] }))!
      const begin = h.deps.store.beginSubmission
      h.deps.store.beginSubmission = async (...a) => {
        const key = await begin(...a)
        await dropApproval(h.deps, me, id, written)
        return key
      }
      expect(await letterJob(h.deps, job)).toMatchObject({ submission: 'not_sent' })
      expect(letters()).toEqual([])
    })
    it('while it stands the letter goes', async () => {
      await waiting()
      await h.deps.jobs.nudgeCaseWork()
      await settle()
      expect(letters()).toHaveLength(1)
    })
  })

  describe('the form went out, and no look could read the page', () => {
    const written = peopleSearchSites.find((s) => s.active && !s.formRequires && !s.optOutGroup && s.confirmation !== 'phone' && s.needsAccount !== true && letterBrokerFor(s, 'us-ca'))!
    async function blind(site = A) {
      await start()
      const id = await found(site)
      await yes(id)
      await settle()
      if (getSite(site)!.confirmation === 'email_link') await siteMails(id)
      browser.pageScript = () => ['Please wait']
      for (const days of [3.5, 7, 20.5]) await pass(days)
      expect(browser.pages).toHaveLength(3)
      return id
    }
    const look = async () => card((t) => t.options.includes(LOOK_ANSWERS.up))
    const answer = async (id: string, a: string) => {
      expect((await h.call('POST', `/api/tasks/${id}/resolve`, { answer: a })).status).toBe(200)
      await settle()
    }

    it('the person is asked to look, once, and nothing says that the request failed', async () => {
      const id = await blind()
      const before = await status(id)
      expect(['submitted', 'opted_out']).toContain(before)
      const sent = browser.calls.length
      const t = await look()
      expect(t).toMatchObject({ kind: 'question', options: Object.values(LOOK_ANSWERS), link: { url: urlOn(A, 'dale') } })
      expect(Object.keys(t.outcomes!)).toEqual(t.options)
      expect(`${t.title} ${t.body}`).not.toMatch(/Dale|Lindsey|Reno|did not work|failed/i)
      expect((await h.call('GET', '/api/people-search')).json.case.cards).toMatchObject([{ taskId: t.id, kind: 'look', listingId: id }])
      await answer(t.id, LOOK_ANSWERS.unsure)
      await pass(8)
      expect((await tasks()).filter((x) => x.options.includes(LOOK_ANSWERS.up))).toEqual([])
      expect([await status(id), browser.calls.length]).toEqual([before, sent])
    })
    it('"it is gone" is noted as their word, never as our proof', async () => {
      const id = await blind()
      await answer((await look()).id, LOOK_ANSWERS.gone)
      expect(await status(id)).not.toBe('removed')
      expect((await report(id)).gone).toBe('not_seen')
      expect((await eventsOf(h, me, 'ps_looked_yourself')).map((e) => e.data!.gone)).toEqual([true])
    })
    it('"it is still there" opens the removal again', async () => {
      const id = await blind()
      const sent = browser.calls.length
      await answer((await look()).id, LOOK_ANSWERS.up)
      expect(browser.calls.length).toBe(sent + 1)
      expect((await listing(id)).attempts).toBe(1)
    })
    it('where the company takes letters it gets one', async () => {
      await blind(written.id)
      expect(h.mail.outbox.filter((m) => m.to === letterBrokerFor(written, 'us-ca')!.email)).toHaveLength(1)
      expect((await look()).options).toEqual(Object.values(LOOK_ANSWERS))
    })

    describe('the question is over as soon as something else settles the listing', () => {
      const none = async () => {
        expect((await tasks()).filter((t) => t.options.includes(LOOK_ANSWERS.up))).toEqual([])
        expect((await h.call('GET', '/api/people-search')).json.case.cards.filter((c: any) => c.kind === 'look')).toEqual([])
      }
      it('a scan sees that it is gone', async () => {
        const id = await blind()
        await look()
        const l = await listing(id)
        browser.searchScript = (req) => ({ outcome: 'none', steps: 0, pages: (req.readUrls ?? []).map((url) => ({ url, finalUrl: url, text: GONE[0]!, screenshot: null })) }) as never
        expect(await checkGone(h.deps, { userId: me, scanId: (await h.deps.store.latestScan(me))!.id, names: ['Dale Lindsey'], site: getSite(A)!, listed: new Set(), inputs: { fullName: 'Dale Lindsey' } as never })).toBe(1)
        expect(l.taskId).toBeTruthy()
        expect(await status(id)).toBe('removed')
        await none()
      })
      it('a scan sees that it is still up; an answer that comes late says nothing about the new form', async () => {
        const id = await blind()
        const t = await look()
        const l = await listing(id)
        await onListingSeen(h.deps, me, getSite(A)!, l, false, l.status, 'approve', Date.now())
        await none()
        await h.deps.jobs.enqueueLead(me)
        await settle()
        const after = await listing(id)
        expect(after.status).toBe('awaiting_email')
        // The answer was on its way when the card closed.
        await applyListingTaskAnswer(h.deps, me, t.id, LOOK_ANSWERS.up)
        expect(await listing(id)).toMatchObject({ status: 'awaiting_email', attempts: after.attempts, submittedAt: after.submittedAt })
        expect(await eventsOf(h, me, 'ps_looked_yourself')).toEqual([])
      })
      it('the legal name changes', async () => {
        const id = await blind()
        await look()
        await forgetOldName(h.deps, me)
        expect((await listing(id)).approved).toBe(false)
        await none()
      })
    })
  })

  describe('a form that turned our browser away', () => {
    /** One turn of the older flow, with the real tools: its model asks for the form whenever it can. */
    const turn = async (id: string) => {
      const m = scriptedModel()
      let asked = 0
      m.always(() => (asked++ ? say('ok') : call('people_search_opt_out', { listingId: id })))
      await createAgentRunner({ store: h.deps.store, mail: h.mail, browser, env: { MODE: 'self', PEOPLE_SEARCH_MODE: 'approve', OPENROUTER_API_KEY: 'x' }, harness: m.harness }).runTurn(me, { type: 'tick' })
    }
    const cards = async () => (await tasks()).filter((t) => t.kind === 'form_blocked')
    const away = (over: Partial<FillResult> = {}) => () => ({ outcome: 'captcha_failed' as const, reason: 'human_check', ...over })

    it.each([['a human check', away()], ['a refusal', away({ outcome: 'blocked', reason: 'refused' })]] as const)('%s in the case, then the stop: the older flow hands it over and does not open it', async (_, fill) => {
      await start({ fill })
      const id = await found(A)
      await yes(id)
      // The form is answered, and the stop comes before any card.
      await h.deps.jobs.drain('case-lead')
      await h.deps.jobs.drain('case-work')
      expect(browser.calls).toHaveLength(1)
      await stopInvestigator(h.deps, 'why')
      expect(await cards()).toEqual([])
      expect((await listing(id)).status).toBe('confirmed')
      await turn(id)
      await turn(id)
      expect(browser.calls).toHaveLength(1)
      expect(await listing(id)).toMatchObject({ status: 'manual', needs: 'site' })
      expect(await cards()).toHaveLength(1)
      // Let go again: the case knows that the person has it.
      await startInvestigator(h.deps)
      await settle()
      expect(browser.calls).toHaveLength(1)
      expect(await cards()).toHaveLength(1)
    })

    it('the person sent it, and it is still up: it goes to the operator, not back to our browser and not to them again', async () => {
      await start({ fill: away(), env: { INVESTIGATOR: 'off' } })
      const id = await found(A)
      await yes(id)
      await turn(id)
      const [t] = await cards()
      expect((await h.call('POST', `/api/tasks/${t!.id}/resolve`, { answer: LISTING_ANSWERS.done })).status).toBe(200)
      expect(await status(id)).toBe('submitted')
      await h.deps.db.$client`update people_search_listings set submitted_at = submitted_at - ${40 * DAY} where id = ${id}`
      const l = await listing(id)
      expect(await onListingSeen(h.deps, me, getSite(A)!, l, false, l.status, 'approve', Date.now())).toBe('still_listed')
      expect(await listing(id)).toMatchObject({ status: 'failed', attempts: 1 })
      expect((await h.deps.store.waitingOnOperator()).failedListings.n).toBe(1)
      await turn(id)
      expect(browser.calls).toHaveLength(1)
      expect(await cards()).toEqual([])
      // The operator puts it back to work: one more card, and still not our browser.
      expect(await requeueFailedListings(h.deps, A)).toBe(1)
      await turn(id)
      expect(browser.calls).toHaveLength(1)
      expect(await cards()).toHaveLength(1)
      // Gone and back a year later: the person is asked anew.
      await h.deps.store.setListingStatus(me, id, 'removed')
      await onListingSeen(h.deps, me, getSite(A)!, await listing(id), false, 'removed', 'approve', Date.now())
      await turn(id)
      expect(browser.calls).toHaveLength(1)
      expect(await listing(id)).toMatchObject({ status: 'manual', needs: 'site' })
    })

    it('nor does the case go back there for another listing, when it was the older flow that was turned away', async () => {
      await start({ fill: away() })
      await stopInvestigator(h.deps, 'why')
      const one = await found(A)
      await yes(one)
      await turn(one)
      expect(browser.calls).toHaveLength(1)
      await startInvestigator(h.deps)
      const two = await found(A, 'dale-2')
      await yes(two)
      await settle()
      expect(browser.calls).toHaveLength(1)
      expect(await listing(two)).toMatchObject({ status: 'manual', needs: 'site' })
    })

    it('another listing on that site gets its card without a visit', async () => {
      await start({ fill: away(), env: { INVESTIGATOR: 'off' } })
      const [one, two] = [await found(A), await found(A, 'dale-2')]
      await yes(one)
      await yes(two)
      await turn(one)
      await turn(two)
      expect(browser.calls).toHaveLength(1)
      expect((await listing(two)).status).toBe('manual')
    })

    it('after the button was pressed: the site\'s email is still taken for it', async () => {
      await start({ fill: away({ submitPressed: true, sameNameShown: 0 }), env: { INVESTIGATOR: 'off' } })
      const id = await found(A)
      await yes(id)
      await turn(id)
      expect(await listing(id)).toMatchObject({ status: 'awaiting_email', submittedAt: expect.any(Number) })
      expect(await cards()).toEqual([])
      const domain = getSite(A)!.domains[0]!
      expect(await peopleSearchRefFor(h.deps, me, inbound({ from: `no-reply@${domain}`, to: 'x@mail.localhost', subject: 'Confirm', text: 'Confirm' }))).toBe(`ps-${id}`)
    })
    it('and when none comes the person gets the form once, told that a request may have gone out', async () => {
      await start({ fill: away({ submitPressed: true, sameNameShown: 0 }), env: { INVESTIGATOR: 'off' } })
      const id = await found(A)
      await yes(id)
      await turn(id)
      await h.deps.db.$client`update people_search_listings set submitted_at = submitted_at - ${3 * DAY} where id = ${id}`
      expect(await settleWaiting(h.deps, me)).toBe(1)
      await turn(id)
      expect(browser.calls).toHaveLength(1)
      const [t, ...more] = await cards()
      expect(more).toEqual([])
      expect(t!.body).toContain('may already have gone out')
    })
  })

  describe('a look at a listing they approved, when its page tells less clearly whose details are whose', () => {
    const look = async (...lines: string[]) => {
      await start()
      const id = await found(A)
      await yes(id)
      await settle()
      await siteMails(id)
      browser.pageScript = () => lines
      await pass(3.5)
      expect(browser.pages).toHaveLength(1)
      return (await jobs()).find((j) => j.kind === 'recheck')!.outcome
    }
    it.each([
      ['their city stands after the relatives', ['Dale Lindsey', 'Lives in Tulsa, OK', 'Relatives: Orla Lindsey (70), Lee Lindsey (22)', 'Previous addresses', 'Reno, NV']],
      ['their city stands above the name', ['Reno, NV', 'Dale Lindsey', 'Lives in Tulsa, OK']],
      ['their age does', ['46 years old', 'Dale Lindsey', 'Lives in Tulsa, OK']],
    ])('it is still theirs: %s', async (_, lines) => {
      expect(await look(...lines)).toBe('still_there')
      expect((await h.deps.store.listListings(me))[0]).toMatchObject({ approved: true, status: 'opted_out' })
      expect((await tasks()).filter((t) => t.kind === 'confirm_listing')).toEqual([])
    })
    it.each([
      ['nothing known is on the page', ['Dale Lindsey', 'Lives in Tulsa, OK', 'Relatives: Orla Lindsey (70)']],
      ['an age that is clearly theirs does not fit', ['Dale Lindsey', 'Age 71', 'Lives in Tulsa, OK', 'Relatives: Orla Lindsey (70)', 'Reno, NV']],
    ])('it is somebody else: %s', async (_, lines) => {
      expect(await look(...lines)).toBe('other_person')
      expect((await h.deps.store.listListings(me))[0]).toMatchObject({ approved: false, status: 'found' })
    })
  })

  describe('a page that is away by its status alone', () => {
    const answers = (status: number, ...lines: string[]) => (req: { url: string }) => ({ outcome: 'read', lines: lines.map((text) => ({ text, kind: 'main' as const })), proof: { startUrl: req.url, finalUrl: req.url, pageTitle: null, startedAt: 1, finishedAt: 2, answer: null, httpStatus: status, browser: 'local' } }) as never
    async function look(status: number, ...lines: string[]) {
      await start()
      const id = await found(A)
      await yes(id)
      await settle()
      browser.pageScript = answers(status, ...lines)
      await pass(3.5)
      expect(browser.pages).toHaveLength(1)
      return id
    }
    it.each([404, 410])('%i on a page that names nobody is gone', async (code) => {
      expect(await status(await look(code, 'Nothing here'))).toBe('removed')
      expect((await jobs()).find((j) => j.kind === 'recheck')).toMatchObject({ status: 'done', evidence: { kind: 'attempt' } })
    })
    it.each([
      ['the page names the person', 404, STILL],
      ['the page names somebody of that surname', 404, ['Nothing here', 'More people: Orla Lindsey']],
      ['it is a wall', 404, ['Access denied']],
      ['it is no such status', 200, ['Nothing here']],
      ['it is an error', 503, ['Nothing here']],
    ])('not when %s', async (_, code, lines) => {
      expect(await status(await look(code, ...lines))).not.toBe('removed')
    })
  })

  it('a form that fails is tried again days later by the stronger model, not at once and not for ever', async () => {
    await start({ env: { BROWSER_MODEL_STRONG: 'strong' }, fill: () => ({ outcome: 'failed' }) })
    const id = await found(A)
    await yes(id)
    await settle()
    expect(browser.calls).toHaveLength(1)
    for (const days of [1.1, 3.1, 7.1]) await pass(days)
    expect(browser.calls.map((c) => c.model)).toEqual([undefined, 'strong', 'strong', 'strong'])
    // Four rounds: then the person's own browser.
    await pass(1)
    expect(browser.calls).toHaveLength(4)
    expect(await listing(id)).toMatchObject({ status: 'manual', needs: 'site' })
  })

  it('our own outage is no failure of the site, and is not run in a circle', async () => {
    await start({ fill: () => ({ outcome: 'unavailable', reason: 'unreachable', submitPressed: false }) })
    const id = await found(A)
    await yes(id)
    await settle()
    expect(browser.calls).toHaveLength(1)
    await h.deps.db.$client`update case_intents set run_after = 0 where status = 'queued'`
    await h.deps.jobs.nudgeCaseWork()
    await settle()
    await h.deps.db.$client`update case_intents set run_after = 0 where status = 'queued'`
    await h.deps.jobs.nudgeCaseWork()
    await settle()
    for (let i = 0; i < 3; i++) (await h.deps.jobs.enqueueLead(me), await settle())
    expect(browser.calls).toHaveLength(3)
    expect(await listing(id)).toMatchObject({ status: 'confirmed', attempts: 0 })
  })

  describe('a site that lets our browser do nothing', () => {
    /** The round found the door shut. */
    async function shut(site: string) {
      await h.deps.store.syncGivenFacts(me, [{ kind: 'name', role: 'legal', text: 'Dale Lindsey' }, { kind: 'city', role: 'current', text: 'Reno', region: 'NV' }, { kind: 'birth_year', text: String(YEAR - 46) }])
      browser.searchScript = (req) => (req.domains.includes(getSite(site)!.domains[0]!) ? { outcome: 'captcha_failed', steps: 0 } : { outcome: 'none', steps: 0 })
      expect((await h.call('POST', '/api/people-search/scan')).status).toBe(200)
      await h.deps.jobs.drain('people-search-scan')
      for (let i = 0; i < 200 && (await h.deps.store.latestScan(me))!.status === 'running'; i++) await settle()
      await settle()
    }

    it('gives the person a ready search, takes the address they found, and asks before it sends anything', async () => {
      await start()
      await shut(A)
      const cards = (await tasks()).filter((t) => t.options.includes(HANDOVER_ANSWERS.nothing))
      expect(cards).toHaveLength(1)
      const t = await card((x) => x.id === cards[0]!.id)
      const engine = [t.link!, ...t.handover!.links].find((l) => l.url.startsWith('https://www.google.com/search?q='))!
      expect(decodeURIComponent(engine.url)).toContain(`"Dale Lindsey" "Reno, NV" site:${getSite(A)!.domains[0]}`)
      expect(t.handover!.paste).toEqual({ site: getSite(A)!.name, domain: getSite(A)!.domains[0] })
      expect(cards[0]!.title + cards[0]!.body).not.toMatch(/Dale|Lindsey|Reno/)
      expect((await adminAgent(h.deps, Date.now()))!.handedOver).toEqual({ n: 1, oldestAt: expect.any(Number) })
      // Nothing was asked of an engine by us.
      expect(browser.webSearches).toEqual([])

      const paste = (url: string) => h.call('POST', `/api/tasks/${t.id}/listing`, { url })
      for (const bad of ['https://evil.example/dale', `http://${getSite(A)!.domains[0]}/dale`, `https://${getSite(A)!.domains[0]}/`, `https://${getSite(A)!.domains[0]}/optout`]) expect((await paste(bad)).status, bad).toBe(400)
      expect((await paste(urlOn(A, 'dale-7'))).status).toBe(200)
      expect((await paste(urlOn(A, 'dale-7'))).status).toBe(404)
      await settle()
      const l = (await h.deps.store.listListings(me)).find((x) => x.siteId === A)!
      expect(l).toMatchObject({ verdict: 'possible', approved: false, listingUrl: urlOn(A, 'dale-7') })
      expect(browser.calls).toEqual([])
      expect((await tasks()).find((x) => x.id === l.taskId)!.body).toMatch(/^You gave us a page on /)
      await yes(l.id)
      await settle()
      expect(browser.calls).toHaveLength(1)
    })

    it('"I found nothing" is noted, proves nothing, and is not asked again', async () => {
      await start()
      await shut(A)
      const t = await card((x) => x.options.includes(HANDOVER_ANSWERS.nothing))
      expect((await h.call('POST', `/api/tasks/${t.id}/resolve`, { answer: HANDOVER_ANSWERS.nothing })).status).toBe(200)
      await settle()
      await pass(5)
      expect((await tasks()).filter((x) => x.options.includes(HANDOVER_ANSWERS.nothing))).toEqual([])
      expect((await eventsOf(h, me, 'ps_searched_yourself'))).toHaveLength(1)
      expect((await h.call('GET', '/api/people-search')).json.sites.find((s: any) => s.siteId === A).status).toBe('error')
    })
  })

  it('the lead decides: it reads where each removal stands, chooses the way, waits with a reason, and is told what it may not do', async () => {
    await start({ lead: true, fill: () => ({ outcome: 'failed' }) })
    const [mine, unasked] = [await found(A), await found(B)]
    const views: string[] = []
    const said: string[] = []
    model.always((v) => {
      // The checker reads the page of the other listing before the person is asked about it.
      if (v.tools.includes('report')) return say('ok')
      views.push(v.prompt)
      said.push(...v.lastResults)
      if (v.lastResults.length) return say('Enough for now.')
      if (/the form failed 1x/.test(v.prompt)) {
        const d = idIn(v, /(D\d+) opt_out/)
        return d === 'X0' ? calls(['opt_out', { listing: 'L1', why }], ['hand_over_removal', { listing: 'L1', why: 'The form failed once and the person can do it faster' }]) : call('wait', { direction: d, days: 3, why })
      }
      const d = idIn(v, /(D\d+) opt_out/)
      return calls(['wait', { direction: d, days: 5, why }], ['drop', { direction: d, why }], ['opt_out', { listing: 'L2', why }], ['hand_over_removal', { listing: 'L1', why }], ['opt_out', { listing: 'L1', why: 'They said yes and nothing was sent yet' }])
    })
    await yes(mine)
    await settle()
    const refused = (await jobs()).filter((j) => j.status === 'refused').map((j) => j.outcome)
    expect(refused).toEqual(expect.arrayContaining(['must_go_now', 'must_be_done', 'not_theirs_yet', 'form_first', 'resting']))
    const chosen = (await jobs()).filter((j) => j.chosenBy === 'lead' && j.status === 'done' || (j.kind === 'opt_out' && j.status === 'failed'))
    expect(chosen.map((j) => [j.kind, j.why])).toEqual([['opt_out', 'They said yes and nothing was sent yet'], ['hand_over_removal', 'The form failed once and the person can do it faster']])
    expect(await status(mine)).toBe('manual')
    expect((await listing(unasked)).approved).toBe(false)
    expect(browser.calls).toHaveLength(1)
    const all = [...views, ...said].join('\n')
    for (const secret of ['Dale', 'Lindsey', 'Reno', String(YEAR - 46), 'https://', '@']) expect(all, secret).not.toContain(secret)
    expect(all).toContain('Removal in the person\'s name: yes')
  })

  it('a step the lead puts off is done on its day, and staff see counts and money only', async () => {
    await start({ lead: true, fill: () => ({ outcome: 'failed', costUsd: 0.04 }) })
    const id = await found(A)
    model.always((v) => {
      if (v.lastResults.length) return { ...say('ok'), costUsd: 0.01 }
      const d = idIn(v, /(D\d+) opt_out/)
      return /the form failed 1x/.test(v.prompt) && d !== 'X0' ? call('wait', { direction: d, days: 3, why: 'The site was down, it needs some days' }) : call('hand_over_search', { site: A, why })
    })
    await yes(id)
    await settle()
    await pass(1.1)
    expect(browser.calls).toHaveLength(1)
    expect((await jobs()).filter((j) => j.status === 'queued').map((j) => [j.kind, j.chosenBy, j.why])).toEqual([['opt_out', 'lead', 'The site was down, it needs some days']])
    await pass(3)
    expect(browser.calls).toHaveLength(2)

    const seen = (await adminAgent(h.deps, Date.now()))!
    const lead = (await h.deps.store.caseHealth(0)).cost.leadUsd
    expect(seen).toMatchObject({ cases: 1, running: 0, stuck: 0, handedOver: { n: 0, oldestAt: null }, unsettled: 0 })
    expect(seen.steps).toBeGreaterThanOrEqual(2)
    expect(seen.refused.map((r) => r.why)).toContain('not_closed')
    expect(seen.usd).toBeCloseTo(lead + 0.08)
    expect(JSON.stringify(seen)).not.toMatch(/Dale|Lindsey|Reno|local|lst_|int_|some days/)
  })

  it('a lead that is asked and does nothing does not hold up what the person asked for', async () => {
    await start({ lead: true })
    model.always(() => say('Hm.'))
    const id = await found(A)
    await yes(id)
    await settle()
    expect(browser.calls).toHaveLength(1)
    expect((await jobs())[0]).toMatchObject({ kind: 'opt_out', chosenBy: 'code' })
    // With nothing due nobody is asked: the tick costs no model.
    const asked = (await h.deps.store.leadRuns(me, `case-${new Date().toISOString().slice(0, 7)}`)).length
    for (let i = 0; i < 3; i++) (await h.deps.jobs.enqueueLead(me), await settle())
    expect((await h.deps.store.leadRuns(me, `case-${new Date().toISOString().slice(0, 7)}`)).length).toBeLessThanOrEqual(asked + 1)
  })

  it('an opt-out goes out while a search is still under way, and the round does not wait for it', async () => {
    await start()
    const id = await found(A)
    let asked = 0
    const real = browser.search.bind(browser)
    browser.search = async (req) => {
      // The person says yes in the middle of the round.
      if (++asked === 3) await yes(id)
      return real(req)
    }
    expect((await h.call('POST', '/api/people-search/scan')).status).toBe(200)
    await h.deps.jobs.drain('people-search-scan')
    for (let i = 0; i < 200 && (await h.deps.store.latestScan(me))!.status === 'running'; i++) await settle()
    const all = await jobs()
    const form = all.find((j) => j.kind === 'opt_out')!
    expect(form).toMatchObject({ status: 'done', outcome: 'sent' })
    expect(all.filter((j) => j.kind === 'search_site' && j.finishedAt! > form.finishedAt!).length).toBeGreaterThan(3)
    expect((await h.deps.store.latestScan(me))!.round).toMatchObject({ ended: 'nothing_left' })
  })

  describe('"no longer found on the site" needs every search that would show them', () => {
    // A site that is asked for a name and a place.
    const site = auditSites().find((s) => s.searchInputs.includes('city') && s.confirmation === 'email_link' && !s.formRequires && !s.parent)!.id
    /** Found under a former name in a past city, sent, and then its page is away. */
    async function away(search: (last: string | undefined, city: string | undefined) => Partial<SearchResult> & { outcome: SearchResult['outcome'] }) {
      await start()
      await h.deps.store.saveSearchHints(me, { birthYear: YEAR - 46, otherNames: ['Dale Holt'], pastCities: [{ city: 'Boise', region: 'ID' }] })
      const scan = (await h.deps.store.latestScan(me))!
      const { listing } = await h.deps.store.upsertListing(me, { siteId: site, listingUrl: urlOn(site, 'holt'), verdict: 'match', details: { name: 'Dale Holt', age: 46, locations: ['Boise, ID'], relatives: [], phones: [], reasons: [], facts: [], missing: [], foundAs: [{ name: 'Dale Holt', place: 'Boise, ID' }] }, screenshot: null, scanId: scan.id, now: Date.now() })
      await yes(listing.id)
      await settle()
      browser.pageScript = (req) => (req.url.endsWith('/holt') ? GONE : ['Dale Holt', 'Age 46', 'Lives in Boise, ID'])
      browser.searchScript = (req) => search(req.inputs.lastName, req.inputs.city)
      await pass(4)
      expect(await status(listing.id)).toBe('removed')
      return { id: listing.id, asked: browser.searches.map((q) => `${q.inputs.lastName} ${q.inputs.city}`).sort(), said: (await eventsOf(h, me, 'ps_listing_removed'))[0]! }
    }

    it('asks as it was found and as they are called now, and only then says so', async () => {
      const r = await away(() => ({ outcome: 'none', steps: 0 }))
      expect(r.asked).toEqual(['Holt Boise', 'Lindsey Reno'])
      expect((await report(r.id)).gone).toBe('site')
      expect(r.said.summary).toContain('did not show you either')
    })

    it('a listing back under the former name is found, and the claim is not made', async () => {
      const r = await away((last) => (last === 'Holt' ? { outcome: 'found', steps: 0, candidates: [{ listingUrl: urlOn(site, 'holt-2'), name: 'Dale Holt', age: 46, locations: ['Boise, ID'], relatives: [], phones: [], screenshot: null }] } : { outcome: 'none', steps: 0 }))
      expect((await report(r.id)).gone).toBe('page')
      expect(r.said.summary).toContain('another listing that may be you')
      expect((await h.deps.store.listListings(me)).some((l) => l.listingUrl.endsWith('/holt-2'))).toBe(true)
    })

    it('one of the two is not answered: only that page is gone', async () => {
      const r = await away((last) => ({ outcome: last === 'Lindsey' ? 'captcha_failed' : 'none', steps: 0 }))
      expect((await report(r.id)).gone).toBe('page')
      expect(r.said.summary).not.toContain('new search')
    })
  })

  describe('what is asked right before a form goes out', () => {
    /** The form waits for its site, which somebody else is on. Meanwhile something changes. */
    async function whileItWaits(change: (id: string) => Promise<unknown>, o: Parameters<typeof start>[0] = { mode: 'dev' }) {
      await start(o)
      const id = await found(A)
      let free = () => {}
      const held = new Promise<void>((r) => (free = r))
      let on = () => {}
      const there = new Promise<void>((r) => (on = r))
      const other = onSite(h.deps, urlOn(A, ''), async () => (on(), held))
      await there
      await yes(id)
      await h.deps.jobs.drain('case-lead')
      const work = h.deps.jobs.drain('case-work')
      // The key is out, and no form has gone yet.
      for (let i = 0; i < 200 && !(await h.deps.store.listSubmissions(me)).length; i++) await new Promise((r) => setTimeout(r, 25))
      expect(await h.deps.store.listSubmissions(me)).toMatchObject([{ state: 'begun' }])
      await change(id)
      free()
      await Promise.all([other, work])
      await settle()
      expect(browser.calls).toEqual([])
      expect((await h.deps.store.listSubmissions(me)).map((s) => s.state)).toEqual(['not_sent'])
      return id
    }

    it('withdrawn: the form does not go', async () => {
      const id = await whileItWaits(() => h.deps.store.updateCustomer(me, { authorization: null, authorizationRevokedAt: Date.now() } as never))
      expect((await jobs()).map((j) => [j.kind, j.status, j.outcome])).toEqual([['opt_out', 'stopped', 'consent_withdrawn']])
      expect(await status(id)).toBe('confirmed')
    })
    it('"not me": the form does not go', async () => {
      await whileItWaits(async (id) => expect((await h.call('POST', `/api/people-search/listings/${id}/confirm`, { isMe: false })).status).toBe(200))
    })
    it('paused: the form does not go, and it goes once the pause is over', async () => {
      await whileItWaits(() => h.deps.store.updateCustomer(me, { status: 'paused' }))
      await h.deps.store.updateCustomer(me, { status: 'active' })
      await pass(0.1)
      expect(browser.calls).toHaveLength(1)
    })
    it("the operator's hold: the form does not go", async () => {
      await whileItWaits(async () => {
        await h.deps.store.setOpsState('outbound_paused', { on: true, reason: '', at: Date.now() })
        h.deps.outbound.forget()
      })
    })
  })

  it('a page that asked for a human check is not gone back to, whatever the lead wants and whatever day it is', async () => {
    await start({ lead: true })
    const id = await found(A)
    model.always(() => say('ok'))
    await yes(id)
    await settle()
    browser.pageScript = () => ({ outcome: 'captcha_failed' })
    await pass(3.5)
    expect(browser.pages).toHaveLength(1)
    const said: string[] = []
    model.always((v) => {
      said.push(...v.lastResults)
      return v.lastResults.length ? say('ok') : call('recheck', { listing: 'L1', why })
    })
    for (let i = 0; i < 3; i++) {
      await pass(1.1)
      await h.deps.jobs.enqueueLead(me)
      await settle()
    }
    // The regular day comes too.
    await pass(5)
    expect(browser.pages).toHaveLength(1)
    const refused = (await jobs()).filter((j) => j.status === 'refused')
    expect(refused.map((j) => [j.kind, j.outcome])).toEqual([['recheck', 'look_turned_away']])
    expect(said.join()).toContain('Nobody goes back there for some weeks')
    expect(await status(id)).not.toBe('removed')
  })

  it('a removal that went out is not handed to the person because the site does not let us look, by whomever it was sent', async () => {
    for (const by of ['us', 'them'] as const) {
      await start({ lead: true, fill: () => (by === 'us' ? { outcome: 'submitted' } : { outcome: 'captcha_failed', reason: 'human_check' }) })
      const id = await found(A)
      model.always(() => say('ok'))
      await yes(id)
      await settle()
      if (by === 'us') await siteMails(id)
      else {
        // Its form is closed to us too: the lead gives them a card, and they send it.
        model.always((v) => (v.lastResults.length ? say('ok') : call('hand_over_removal', { listing: 'L1', why })))
        await h.deps.jobs.enqueueLead(me)
        await settle()
        await h.call('POST', `/api/tasks/${(await card((x) => x.kind === 'form_blocked')).id}/resolve`, { answer: LISTING_ANSWERS.done })
        await settle()
      }
      const sent = by === 'us' ? 'opted_out' : 'submitted'
      expect(await status(id)).toBe(sent)
      browser.pageScript = () => ({ outcome: 'captcha_failed' })
      await pass(3.5)
      const prompts: string[] = []
      model.always((v) => (prompts.push(v.prompt), v.lastResults.length ? say('ok') : call('hand_over_removal', { listing: 'L1', why })))
      for (const days of [8, 21]) await pass(days)
      expect((await tasks()).filter((x) => x.kind === 'form_blocked')).toEqual([])
      expect(await status(id)).toBe(sent)
      if (prompts.length) expect((await jobs()).filter((j) => j.status === 'refused' && j.kind === 'hand_over_removal').map((j) => j.outcome)).toContain(by === 'us' ? 'went_out' : 'handed_already')
      expect(prompts.every((x) => x.includes('the site does not let us look'))).toBe(true)
      if (by === 'us') await h.close()
    }
  })

  it('a look the lead put off is not made when the site turned us away since, nor twice on one day', async () => {
    await start({ lead: true })
    const id = await found(A)
    model.always(() => say('ok'))
    await yes(id)
    await settle()
    await siteMails(id)
    model.always((v) => (v.lastResults.length || !/(D\d+) recheck/.test(v.prompt) ? say('ok') : call('wait', { direction: idIn(v, /(D\d+) recheck/), days: 5, why })))
    await pass(3.5)
    expect((await jobs()).find((j) => j.kind === 'recheck')).toMatchObject({ status: 'queued', chosenBy: 'lead' })
    // Meanwhile a search of the site met its door shut.
    const scan = (await h.deps.store.latestScan(me))!
    const proof = { startUrl: urlOn(A, 'dale'), finalUrl: null, pageTitle: null, searchedName: 'Dale Lindsey', searchedPlace: null, startedAt: 1, finishedAt: 2, answer: null, browser: null }
    await h.deps.store.addSearchAttempt(me, { scanId: scan.id, siteId: A, listingId: id, label: 'Dale Lindsey', outcome: 'blocked', notes: '', screenshot: null, proof })
    model.always(() => say('ok'))
    await pass(5.5)
    expect(browser.pages).toEqual([])
    expect((await jobs()).find((j) => j.kind === 'recheck')).toMatchObject({ status: 'failed', outcome: 'look_rests' })
  })

  it('a day that has come is noticed by the tick', async () => {
    await start()
    const id = await found(A)
    await yes(id)
    await settle()
    const ms = 4 * DAY
    await h.deps.db.$client`update people_search_listings set submitted_at = submitted_at - ${ms}, confirm_mail_at = ${Date.now()} where id = ${id}`
    await h.deps.db.$client`update people_search_listings set status = 'submitted' where id = ${id}`
    browser.pageScript = () => GONE
    await caseTick(h.deps, Date.now() + 1)
    await settle()
    expect(await status(id)).toBe('removed')
  })

  it('switched off, today\'s flow takes the open removals over and nothing is sent twice', async () => {
    await start()
    const [one, two] = [await found(A), await found(B)]
    await yes(one)
    await yes(two)
    await h.deps.jobs.drain('case-lead')
    // One is in the middle of its form, the other waits.
    const job = (await h.deps.store.claimIntent({ worker: 'w', leaseMs: 60_000 }))!
    await h.deps.store.beginSubmission(job.id, job.token)
    h.deps.env.investigator.mode = 'off'
    await endOpenRounds(h.deps)
    expect((await h.deps.store.listIntents(me)).filter((j) => ['open', 'queued', 'running'].includes(j.status))).toEqual([])
    const [sent, other] = job.listingId === one ? [one, two] : [two, one]
    expect(await status(sent)).toBe('awaiting_email')
    expect((await listing(sent)).retryAt).toBeGreaterThan(Date.now() + 4 * DAY)
    expect(await status(other)).toBe('confirmed')
    expect(browser.calls).toEqual([])
  })

  describe('stopped by the operator while a form is on its way', () => {
    it('the form in the browser ends as it ends, nothing else goes out, and a turn takes over what is left', async () => {
      await start()
      const [one, two] = [await found(A), await found(B)]
      let leave = () => {}
      const inside = new Promise<void>((r) => (leave = r))
      let came = () => {}
      const there = new Promise<void>((r) => (came = r))
      const fill = browser.fill.bind(browser)
      browser.fill = async (req) => {
        const r = await fill(req)
        came()
        await inside
        return r
      }
      await yes(one)
      await h.deps.jobs.drain('case-lead')
      const work = h.deps.jobs.drain('case-work')
      await there
      await yes(two)
      const r = await stopInvestigator(h.deps, 'wrong form')
      expect(r).toMatchObject({ running: 1, rounds: 0 })
      // Its key is out: whoever takes over sees that and keeps off.
      expect(await h.deps.store.unsettledSubmissions(me)).toMatchObject([{ listingId: one, state: 'begun' }])
      expect(await status(two)).toBe('confirmed')
      await h.waitForTurn((t) => t.trigger.type === 'user')
      leave()
      await work
      await settle()
      expect(browser.calls).toHaveLength(1)
      expect(await status(one)).toBe('awaiting_email')
      expect((await h.deps.store.listSubmissions(me)).map((s) => s.state)).toEqual(['sent'])

      // Let go while a turn of the older flow still runs: the case waits for it.
      const { withLock } = await import('../src/runtime.ts')
      let end = () => {}
      const turn = new Promise<void>((r) => (end = r))
      const held = withLock(h.deps, `sepia-turn:${me}`, () => turn)
      await new Promise((r) => setTimeout(r, 100))
      expect(await startInvestigator(h.deps)).toBe(1)
      await settle()
      expect(browser.calls).toHaveLength(1)
      end()
      await held
      await pass(0.01)
      expect(browser.calls).toHaveLength(2)
    })
  })

  it('nothing of it runs without a yes to act: a test run, a plan that ended, a hold', async () => {
    await start({ env: { PEOPLE_SEARCH_MODE: 'dry_run' } })
    const id = await found(A)
    await yes(id)
    await settle()
    expect(browser.calls).toEqual([])
    expect(await jobs()).toEqual([])
    await h.close()

    await start({ env: { OUTBOUND_PAUSED: '1' } })
    await yes(await found(A))
    await settle()
    expect(browser.calls).toEqual([])
  })
})
