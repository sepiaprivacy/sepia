// The right person, end to end with a fake browser: a "Not me" answer takes a listing out of everything, other names
// and old cities are searched, each waiting listing gets its own confirmation email with a deadline, auto mode acts
// on a listing that becomes a sure match later, and the research agent's spend is capped and written down. No network.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { InboundMail, Me, PeopleSearchReport, SearchCandidate, Task } from '@sepia/contracts'
import { call, createFakeBrowser, scriptedModel } from '@sepia/agent/testing'
import { PEOPLE_SEARCH_TURN_NOTE } from '@sepia/agent'
import { handleInbound } from '../src/inbound.ts'
import { CONFIRMATION_DEADLINE_MS, runScan, scheduleScans, settleWaiting } from '../src/people-search.ts'
import { DATABASE_URL, eventsOf, setup, type Harness } from './helpers.ts'

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex').toString('base64')
const DAY = 86_400_000
const person = (url: string, over: Partial<SearchCandidate> = {}): SearchCandidate => ({ listingUrl: url, name: 'Carl Quillfeather', age: null, locations: [], relatives: [], phones: [], screenshot: PNG, ...over })
const age = new Date().getUTCFullYear() - 1990

describe.skipIf(!DATABASE_URL)('people-search: the right person', () => {
  let h: Harness
  let me = ''
  const browser = createFakeBrowser()

  beforeAll(async () => {
    h = await setup('dev', { browser, env: { PEOPLE_SEARCH_RETRY_DELAY_MS: '0', PEOPLE_SEARCH_AI: 'on', PEOPLE_SEARCH_MODE: 'approve' } })
    await h.signIn('carl@example.com')
    me = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Carl Quillfeather', jurisdiction: 'us-ca', city: 'Columbus', region: 'OH' })
    await h.authorize('Carl Quillfeather')
    await h.call('POST', '/api/people-search/hints', { birthYear: 1990 })
  })
  afterAll(async () => {
    await h?.close()
  })

  const report = async () => (await h.call<PeopleSearchReport>('GET', '/api/people-search')).json
  const scan = async (siteIds: string[], mode: 'approve' | 'auto' = 'approve') => runScan(h.deps, { userId: me, scanId: await h.deps.store.createScan(me, { trigger: 'scheduled', mode, sitesTotal: siteIds.length }), siteIds })
  const questions = async () => (await h.call<{ tasks: Task[] }>('GET', '/api/dashboard')).json.tasks.filter((t) => t.kind === 'confirm_listing')
  const reset = async () => {
    await h.deps.db.$client`delete from people_search_listings`
    await h.deps.db.$client`update tasks set status = 'done'`
    browser.searches.length = 0
    browser.calls.length = 0
  }

  it('"Not me" deletes what we held, is never asked again, and that listing ties nothing else to the customer', async () => {
    const F = 'https://www.spokeo.com/Carl-Quillfeather/Ohio/Columbus/p1'
    const G = 'https://www.usphonebook.com/carl-quillfeather/U1'
    // A namesake in the same city with the same age: by the facts a sure match. Only the customer knows it is a cousin.
    const cousin = person(F, { age, locations: ['Columbus, OH'], relatives: ['Zed Quillfeather'], phones: ['(614) 555-0177'] })
    browser.searchScript = (req) => (req.url.startsWith('https://www.spokeo.com/') ? { outcome: 'found', candidates: [cousin] } : { outcome: 'none' })
    await scan(['spokeo'])
    const [asked] = await questions()
    expect(asked!.title).toBe('Found you on Spokeo?')
    expect(asked!.body).toMatch(/Spokeo lists Carl Quillfeather.*Columbus, OH/)
    const listing = (await report()).sites.find((s) => s.siteId === 'spokeo')!.listings[0]!
    expect((await h.app.request(new URL(listing.screenshotUrl!).pathname, { headers: { authorization: `Bearer ${(await h.signIn('carl@example.com'))}` } })).status).toBe(200)

    expect((await h.call('POST', `/api/people-search/listings/${listing.id}/confirm`, { isMe: false })).status).toBe(200)
    const kept = (await h.deps.store.getListing(me, listing.id))!
    expect(kept).toMatchObject({ status: 'rejected', approved: false, name: '', age: null, locations: [], relatives: [], phones: [], reasons: [], screenshotKey: null })
    // Only what keeps the cousin's other listings from being taken for the customer's, and that only as digests.
    expect(kept.notMine).toEqual({ phones: [expect.stringMatching(/^[0-9a-f]{64}$/)], relatives: [expect.stringMatching(/^[0-9a-f]{64}$/)] })
    expect(JSON.stringify(kept)).not.toMatch(/555-0177|6145550177|Zed/)
    // The card that asked about the listing no longer says whom it showed, or where, or why it looked like a match.
    // (Read as the app reads them: the table itself holds ciphertext.)
    const cards = await h.deps.store.listTasks(me)
    expect(cards.length).toBeGreaterThan(0)
    expect(cards.filter((t) => /Quillfeather|Columbus|Name matches/.test(t.body))).toEqual([])
    expect((await h.call('GET', new URL(listing.screenshotUrl!).pathname)).status).toBe(404)
    expect((await report()).sites.find((s) => s.siteId === 'spokeo')!.listings).toEqual([])

    // Next scan: the cousin again, and on another site a listing that shows only the cousin's phone and the same age.
    browser.searchScript = (req) =>
      req.url.startsWith('https://www.spokeo.com/') ? { outcome: 'found', candidates: [cousin] } : req.url.startsWith('https://www.usphonebook.com/') ? { outcome: 'found', candidates: [person(G, { age, phones: ['614-555-0177'] })] } : { outcome: 'none' }
    await scan(['spokeo', 'usphonebook'])
    expect((await h.deps.store.getListing(me, listing.id))!.status).toBe('rejected')
    const r = await report()
    expect(r.sites.find((s) => s.siteId === 'spokeo')).toMatchObject({ status: 'not_found', listings: [] })
    // Without the answer the cousin's listing would be a sure match and its phone would make this one sure too.
    const other = r.sites.find((s) => s.siteId === 'usphonebook')!.listings[0]!
    expect(other.verdict).toBe('possible')
    expect(other.reasons.join(' ')).not.toMatch(/another listing of yours/)
    expect((await questions()).map((t) => t.title)).toEqual(['Is this you on US Phone Book?'])
    const done = await eventsOf(h, me, 'ps_scan_done')
    expect(done.at(-1)!.data).toMatchObject({ found: 0, possible: 1 })
  })

  it('keeps only the newest results-page screenshot per site: older ones show every namesake and are deleted', async () => {
    browser.searchScript = () => ({ outcome: 'none', screenshot: PNG })
    await scan(['spokeo'])
    const [first] = await h.deps.db.$client`select id, screenshot_key from people_search_results where user_id = ${me} and site_id = 'spokeo' and screenshot_key is not null`
    expect(await h.deps.store.readFile(first!.screenshot_key)).not.toBeNull()
    await scan(['spokeo'])
    expect(await h.deps.store.readFile(first!.screenshot_key)).toBeNull()
    const kept = await h.deps.db.$client`select id from people_search_results where user_id = ${me} and site_id = 'spokeo' and screenshot_key is not null`
    expect(kept).toHaveLength(1)
    expect(kept[0]!.id).not.toBe(first!.id)
    expect((await h.call('GET', `/api/people-search/sites/spokeo/screenshot`)).status).toBe(200)
  })

  it('taking back "Not me" never sends an opt-out on a listing whose details were deleted: the next scan reads it again', async () => {
    const [rejected] = (await h.deps.store.listListings(me)).filter((l) => l.status === 'rejected')
    expect((await h.call('POST', `/api/people-search/listings/${rejected!.id}/confirm`, { isMe: true })).status).toBe(200)
    expect(await h.deps.store.getListing(me, rejected!.id)).toMatchObject({ status: 'found', approved: false, name: '' })
    browser.searchScript = () => ({ outcome: 'found', candidates: [person(rejected!.listingUrl, { age, locations: ['Columbus, OH'] })] })
    await scan(['spokeo'])
    expect(await h.deps.store.getListing(me, rejected!.id)).toMatchObject({ status: 'found', approved: false, name: 'Carl Quillfeather', verdict: 'match' })
  })

  it('a "possibly you" listing nobody answered and no scan finds any more is deleted with its screenshots and its question', async () => {
    const before = await h.deps.store.listListings(me)
    const open = (await questions()).length
    expect(open).toBeGreaterThan(0)
    expect(await h.deps.store.expireUnanswered(Date.now() - 35 * DAY)).toBe(0) // seen recently: kept
    expect(await h.deps.store.expireUnanswered(Date.now() + 1000)).toBe(before.filter((l) => l.verdict === 'possible' && l.status === 'found' && !l.approved).length)
    const left = await h.deps.store.listListings(me)
    expect(left.some((l) => l.verdict === 'possible' && l.status === 'found')).toBe(false)
    expect(left.some((l) => l.verdict === 'match')).toBe(true) // a likely match is not thrown away
    expect((await questions()).length).toBeLessThan(open)
    // The questions that went with them no longer describe anybody.
    const closed = (await h.deps.store.listTasks(me, 'dismissed')).filter((t) => t.kind === 'confirm_listing')
    expect(closed.length).toBeGreaterThan(0)
    expect(closed.every((t) => t.body === 'This question is closed. The listing it showed is not kept here.')).toBe(true)
  })

  it('searches the other names and old cities the person listed, where the first search got an answer, and says what it searched', async () => {
    await reset()
    await h.call('POST', '/api/people-search/hints', { otherNames: ['Carl Maidenname'], pastCities: [{ city: 'Dayton', region: 'OH' }] })
    const OLD = 'https://www.usphonebook.com/carl-quillfeather/UOLD'
    browser.searchScript = (req) => {
      if (req.url.startsWith('https://www.beenverified.com/')) return { outcome: 'blocked' }
      // The old address only shows when the old city is searched.
      if (req.url.startsWith('https://www.usphonebook.com/') && req.inputs.city === 'Dayton') return { outcome: 'found', candidates: [person(OLD, { age, locations: ['Dayton, OH'] })] }
      return { outcome: 'none' }
    }
    await scan(['usphonebook', 'searchpeoplefree', 'beenverified'])
    const on = (host: string) => browser.searches.filter((s) => s.url.includes(host)).map((s) => [s.inputs.fullName, s.inputs.city])
    expect(on('usphonebook.com')).toEqual([['Carl Quillfeather', 'Columbus'], ['Carl Maidenname', 'Columbus'], ['Carl Quillfeather', 'Dayton']])
    // This is a paid scan. Only the first search of a site may fall back on the model: the extra ones are plain code.
    expect(browser.searches.filter((s) => s.url.includes('usphonebook.com')).map((s) => s.useAi)).toEqual([undefined, false, false])
    // A site only the model can read costs money per search: no extra there unless the operator turns it on.
    expect(browser.searches.filter((s) => s.url.includes('searchpeoplefree.com')).map((s) => s.url)).toEqual(['https://www.searchpeoplefree.com/find/carl-quillfeather/oh/columbus'])
    // A site that turned the first search away is not asked again under other names.
    expect(on('beenverified.com')).toEqual([['Carl Quillfeather', undefined]])
    const r = await report()
    const row = r.sites.find((s) => s.siteId === 'usphonebook')!
    expect(row.searched).toEqual(['Carl Quillfeather in Columbus, OH', 'Carl Maidenname in Columbus, OH', 'Carl Quillfeather in Dayton, OH'])
    expect(row.listings.map((l) => [l.listingUrl, l.verdict])).toEqual([[OLD, 'match']])
    await h.call('POST', '/api/people-search/hints', { otherNames: null, pastCities: null })
  })

  it('auto (the operator\'s setting) acts on a listing that only later becomes a sure match, never on one the customer rejected', async () => {
    await reset()
    const L = 'https://www.usphonebook.com/carl-quillfeather/ULATER'
    await h.call('POST', '/api/people-search/hints', { birthYear: null })
    browser.searchScript = (req) => (req.url.startsWith('https://www.usphonebook.com/') ? { outcome: 'found', candidates: [person(L, { age, locations: ['Columbus, OH'] })] } : { outcome: 'none' })
    await h.deps.store.setModeOverride(me, 'auto')
    await scan(['usphonebook'], 'auto')
    let l = (await h.deps.store.listListings(me))[0]!
    expect(l).toMatchObject({ verdict: 'possible', status: 'found', approved: false }) // no birth year: could be a relative with the name
    expect(await questions()).toHaveLength(1)
    await h.call('POST', '/api/people-search/hints', { birthYear: 1990 })
    await scan(['usphonebook'], 'auto')
    l = (await h.deps.store.getListing(me, l.id))!
    expect(l).toMatchObject({ verdict: 'match', status: 'confirmed', approved: true })
    expect(await questions()).toEqual([])
    await h.waitForTurn((c) => c.trigger.type === 'user' && c.trigger.note === PEOPLE_SEARCH_TURN_NOTE)

    await h.call('POST', `/api/people-search/listings/${l.id}/confirm`, { isMe: false })
    await scan(['usphonebook'], 'auto')
    expect((await h.deps.store.getListing(me, l.id))!).toMatchObject({ status: 'rejected', approved: false })
    await h.deps.store.setModeOverride(me, null)
  })

  it('an address Sepia knows is not trusted for ever: when it shows another person, nothing is sent again and the person is asked', async () => {
    await reset()
    const GONE = 'https://www.spokeo.com/Carl-Quillfeather/Ohio/Columbus/p7'
    const SENT = 'https://www.usphonebook.com/carl-quillfeather/U7'
    const mine = { age, locations: ['Columbus, OH'], relatives: ['Maya Quillfeather'] }
    browser.searchScript = (req) => (req.url.startsWith('https://www.spokeo.com/') ? { outcome: 'found', candidates: [person(GONE, mine)] } : req.url.startsWith('https://www.usphonebook.com/') ? { outcome: 'found', candidates: [person(SENT, mine)] } : { outcome: 'none' })
    await scan(['spokeo', 'usphonebook'])
    const [gone, sent] = await Promise.all(['spokeo', 'usphonebook'].map(async (site) => (await h.deps.store.listListings(me)).find((l) => l.siteId === site)!))
    // The person said "that's me" to both. One was removed since; the other's opt-out went out nine days ago.
    for (const l of [gone!, sent!]) await h.deps.store.approveListing(me, l.id, true)
    await h.deps.store.setListingStatus(me, gone!.id, 'removed')
    await h.deps.store.setListingStatus(me, sent!.id, 'submitted', { submittedAt: Date.now() - 9 * DAY, recordKnown: true, pickChecked: true })
    await h.deps.db.$client`update tasks set status = 'done'`

    // The same record still at the same address: the approval stands (this is what "reappeared" and "sent again" are for).
    await scan(['spokeo'])
    expect(await h.deps.store.getListing(me, gone!.id)).toMatchObject({ status: 'reappeared', approved: true })
    await h.deps.store.setListingStatus(me, gone!.id, 'removed')

    // The next scan finds the same addresses showing somebody else with that name: 73, another family. (Sites reuse
    // an address: the next namesake moves into the slot.) Neither is "back", and neither is sent again.
    const stranger = { age: 73, locations: ['Columbus, OH'], relatives: ['Bob Stranger'] }
    browser.searchScript = (req) => (req.url.startsWith('https://www.spokeo.com/') ? { outcome: 'found', candidates: [person(GONE, stranger)] } : req.url.startsWith('https://www.usphonebook.com/') ? { outcome: 'found', candidates: [person(SENT, stranger)] } : { outcome: 'none' })
    await scan(['spokeo', 'usphonebook'])
    for (const l of [gone!, sent!]) {
      const now = (await h.deps.store.getListing(me, l.id))!
      expect(now).toMatchObject({ status: 'found', approved: false, attempts: 0, verdict: 'possible', recordKnown: false, pickChecked: false })
      // What is asked about is what the address shows today.
      expect(now).toMatchObject({ age: 73, relatives: ['Bob Stranger'], reasons: ['This address showed a different person when you confirmed it.'] })
    }
    expect(await h.deps.store.listListings(me, ['confirmed', 'reappeared'])).toEqual([])
    const asked = await questions()
    expect(asked.map((t) => t.title).sort()).toEqual(['Is this you on Spokeo?', 'Is this you on US Phone Book?'])
    expect(asked[0]!.body).toMatch(/lists Carl Quillfeather, 73.*This address showed a different person when you confirmed it/)
    expect((await eventsOf(h, me, 'ps_listing_changed')).map((e) => (e.data as { was: string }).was).sort()).toEqual(['removed', 'submitted'])
    // No "removing it again" and no "sending it again". (No listing is due, so no agent turn is started for one.)
    expect((await eventsOf(h, me, 'ps_listing_reappeared')).filter((e) => (e.data as { listingId: string }).listingId === gone!.id)).toHaveLength(1)
    expect(await eventsOf(h, me, 'ps_still_listed')).toEqual([])

    // "Not me" settles it like any other listing; "that's me" would approve what is shown now, by their own word.
    const q = asked.find((t) => t.title.includes('Spokeo'))!
    expect((await h.call('POST', `/api/tasks/${q.id}/resolve`, { answer: 'Not me' })).status).toBe(200)
    expect(await h.deps.store.getListing(me, gone!.id)).toMatchObject({ status: 'rejected', approved: false, name: '' })
  })

  describe('confirmation emails', () => {
    const A = 'https://www.spokeo.com/Carl-Quillfeather/Ohio/Columbus/pA'
    const B = 'https://www.spokeo.com/Carl-Quillfeather/Ohio/Dayton/pB'
    const C = 'https://freepeopledirectory.com/person/Carl-Quillfeather/pC'
    let mailbox = ''
    const ids: Record<string, string> = {}
    const mail = (text: string, over: Partial<InboundMail> = {}): InboundMail => ({ to: mailbox, from: 'no-reply@spokeo.com', subject: 'Confirm your opt-out', text, messageId: `<${Math.random()}@spokeo.com>`, references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: '', ...over })

    beforeAll(async () => {
      await reset()
      mailbox = (await h.deps.store.getCustomer(me))!.mailbox ?? 'carl.quill@mail.localhost'
      await h.deps.store.updateCustomer(me, { mailbox })
      const scanId = await h.deps.store.createScan(me, { trigger: 'manual', mode: 'approve', sitesTotal: 2 })
      const now = Date.now()
      for (const [key, siteId, url, sent] of [['A', 'spokeo', A, now - 3000], ['B', 'spokeo', B, now - 2000], ['C', 'freepeopledirectory', C, now - 1000]] as const) {
        const { listing } = await h.deps.store.upsertListing(me, { siteId, listingUrl: url, verdict: 'match', details: { name: 'Carl Quillfeather', age, locations: ['Columbus, OH'], relatives: [], phones: [], reasons: [] }, screenshot: null, scanId, now })
        await h.deps.store.approveListing(me, listing.id, true)
        await h.deps.store.setListingStatus(me, listing.id, 'awaiting_email', { submittedAt: sent })
        ids[key] = listing.id
      }
    })

    it('each waiting listing gets its own email, also across brands that share a mail domain; a listing named in the email gets that one', async () => {
      // Three opt-outs sent back to back, three emails from one sender. The old code tied all three to one listing.
      const first = await handleInbound(h.deps, mail('Confirm: https://www.spokeo.com/optout/confirm?t=1'))
      const named = await handleInbound(h.deps, mail(`You asked us to remove ${C}. Confirm: https://www.spokeo.com/optout/confirm?t=3`))
      const second = await handleInbound(h.deps, mail('Confirm: https://www.spokeo.com/optout/confirm?t=2'))
      expect([first, named, second].map((r) => (r.status === 'stored' ? r.ref : null))).toEqual([`ps-${ids.A}`, `ps-${ids.C}`, `ps-${ids.B}`])
      for (const id of Object.values(ids)) expect((await h.deps.store.getListing(me, id))!.confirmMailAt).toBeGreaterThan(0)
      // Not from the site, or failing its sender check: never tied to a listing.
      expect(await handleInbound(h.deps, mail('x', { from: 'no-reply@spokeo.com.evil.example' }))).toMatchObject({ authentic: false })
      expect(await handleInbound(h.deps, mail('x', { dkim: 'fail' }))).toMatchObject({ authentic: false })
    })

    it('no email in two days: the opt-out is sent again once, then marked failed for the operator; a site that may send none moves on', async () => {
      const now = Date.now()
      const late = now - CONFIRMATION_DEADLINE_MS - 60_000
      await h.deps.store.setListingStatus(me, ids.A!, 'awaiting_email', { submittedAt: late, confirmMailAt: null })
      await h.deps.store.setListingStatus(me, ids.B!, 'awaiting_email', { submittedAt: now - DAY, confirmMailAt: null })
      const scanId = await h.deps.store.createScan(me, { trigger: 'manual', mode: 'approve', sitesTotal: 1 })
      const { listing: quiet } = await h.deps.store.upsertListing(me, { siteId: 'peoplefinders', listingUrl: 'https://www.peoplefinders.com/p/carl', verdict: 'match', details: { name: 'Carl Quillfeather', age, locations: [], relatives: [], phones: [], reasons: [] }, screenshot: null, scanId, now })
      await h.deps.store.setListingStatus(me, quiet.id, 'awaiting_email', { submittedAt: late })
      await h.deps.store.setListingStatus(me, ids.C!, 'opted_out')

      expect(await settleWaiting(h.deps, me, now)).toBe(2)
      expect(await h.deps.store.getListing(me, ids.A!)).toMatchObject({ status: 'confirmed', attempts: 1 }) // due again
      expect(await h.deps.store.getListing(me, ids.B!)).toMatchObject({ status: 'awaiting_email', attempts: 0 }) // a day is not late
      expect(await h.deps.store.getListing(me, quiet.id)).toMatchObject({ status: 'submitted' }) // its confirmation is "unknown": maybe none comes
      await h.waitForTurn((c) => c.trigger.type === 'user' && c.trigger.note === PEOPLE_SEARCH_TURN_NOTE)

      // Sent again, and again nothing: no third try, and it shows as failed.
      await h.deps.store.setListingStatus(me, ids.A!, 'awaiting_email', { submittedAt: late })
      expect(await settleWaiting(h.deps, me, now)).toBe(1)
      const given = (await h.deps.store.getListing(me, ids.A!))!
      expect(given).toMatchObject({ status: 'failed', attempts: 2 })
      const events = await eventsOf(h, me, 'ps_confirmation_missing')
      expect(events.map((e) => (e.data as { gaveUp: boolean }).gaveUp)).toEqual([false, true])
      // Two forms went out and the site confirmed neither by email. The person is told exactly that, and gets no card
      // that says it "kept failing" and asks them to do it: there is nothing only they could do.
      expect(events.at(-1)!.summary).toBe('Spokeo did not confirm the opt-out after two requests. Sepia stops here. The next scan shows whether your listing is gone.')
      expect((await h.deps.store.listTasks(me, 'open')).filter((t) => t.kind === 'form_blocked')).toEqual([])
      expect(given.taskId === null || (await h.deps.store.getTask(me, given.taskId))?.kind !== 'form_blocked').toBe(true)
      const health = await h.deps.store.peopleSearchHealth(0)
      expect(health.sites.find((s) => s.siteId === 'spokeo')!.listings).toMatchObject({ failed: 1, awaiting_email: 1 })
      // The daily tick does this for everyone.
      await h.deps.store.setListingStatus(me, ids.B!, 'awaiting_email', { submittedAt: late, confirmMailAt: null })
      await scheduleScans(h.deps, now)
      expect((await h.deps.store.getListing(me, ids.B!))!.status).toBe('confirmed')
    })

    const ref = (r: Awaited<ReturnType<typeof handleInbound>>) => (r.status === 'stored' ? r.ref : null)

    it('the email of an opt-out that was stopped after its form went out is not given to the next listing on that site', async () => {
      const now = Date.now()
      // A's form was sent, then the record it acted on could not be confirmed. B was sent after it and waits.
      await h.deps.store.setListingStatus(me, ids.A!, 'manual', { needs: 'pick', submittedAt: now - 3000, confirmMailAt: null })
      await h.deps.store.setListingStatus(me, ids.B!, 'awaiting_email', { submittedAt: now - 2000, confirmMailAt: null })
      // C is on a brand that shares the mail domain, sent last.
      await h.deps.store.setListingStatus(me, ids.C!, 'awaiting_email', { submittedAt: now - 1000, confirmMailAt: null })
      const got = [await handleInbound(h.deps, mail('Confirm: https://www.spokeo.com/optout/confirm?t=7')), await handleInbound(h.deps, mail('Confirm: https://www.spokeo.com/optout/confirm?t=8')), await handleInbound(h.deps, mail('Confirm: https://www.spokeo.com/optout/confirm?t=9'))]
      // One of these is A's, and none says which. Opened under B or C it would confirm A's unchecked removal. So while
      // A's email may still come, every email that names no listing is A's: closed unopened by the agent.
      expect(got.map(ref)).toEqual([`ps-${ids.A}`, `ps-${ids.A}`, `ps-${ids.A}`])
      expect(await h.deps.store.getListing(me, ids.A!)).toMatchObject({ status: 'manual', needs: 'pick' }) // it only receives; the agent closes it unopened
      for (const id of [ids.B!, ids.C!]) expect(await h.deps.store.getListing(me, id)).toMatchObject({ status: 'awaiting_email', confirmMailAt: null })
      // An email that names its listing is that listing's, whatever else waits.
      const b = (await h.deps.store.getListing(me, ids.B!))!
      expect(ref(await handleInbound(h.deps, mail(`Removal of ${b.listingUrl}. Confirm: https://www.spokeo.com/optout/confirm?t=11`)))).toBe(`ps-${ids.B}`)
      await h.deps.store.setListingStatus(me, ids.B!, 'awaiting_email', { confirmMailAt: null })
      // A week on, a stopped opt-out no longer holds a place in the queue.
      await h.deps.store.setListingStatus(me, ids.A!, 'manual', { needs: 'pick', submittedAt: now - 8 * DAY, confirmMailAt: null })
      await h.deps.store.setListingStatus(me, ids.B!, 'awaiting_email', { confirmMailAt: null })
      expect(ref(await handleInbound(h.deps, mail('Confirm: https://www.spokeo.com/optout/confirm?t=10')))).toBe(`ps-${ids.B}`)
    })

    it('the emails arrive the other way round: the stopped opt-out\'s link is never opened under the approved listing, which waits and is sent again', async () => {
      const now = Date.now()
      // B was sent first and waits, approved. A was sent after it and then stopped: its record could not be confirmed.
      await h.deps.store.setListingStatus(me, ids.B!, 'awaiting_email', { attempts: 0, submittedAt: now - 3 * DAY, confirmMailAt: null })
      await h.deps.store.setListingStatus(me, ids.A!, 'manual', { needs: 'pick', submittedAt: now - 3 * DAY + 1000, confirmMailAt: null })
      await h.deps.store.setListingStatus(me, ids.C!, 'opted_out')
      // A's email comes first. By send order it would be B's, and B's agent would open the link for A's record.
      const got = [await handleInbound(h.deps, mail('Confirm: https://www.spokeo.com/optout/confirm?t=21')), await handleInbound(h.deps, mail('Confirm: https://www.spokeo.com/optout/confirm?t=22'))]
      expect(got.map(ref)).toEqual([`ps-${ids.A}`, `ps-${ids.A}`])
      expect(await h.deps.store.getListing(me, ids.B!)).toMatchObject({ status: 'awaiting_email', confirmMailAt: null })
      // B's own email went the same way, so its absence says nothing: B is not counted as failed while the stop stands.
      expect(await settleWaiting(h.deps, me, now)).toBe(0)
      expect(await h.deps.store.getListing(me, ids.B!)).toMatchObject({ status: 'awaiting_email', attempts: 0 })
      // A week after the stop, B is sent again, and from then on an email is B's.
      await h.deps.store.setListingStatus(me, ids.A!, 'manual', { needs: 'pick', submittedAt: now - 8 * DAY })
      expect(await settleWaiting(h.deps, me, now)).toBe(1)
      expect(await h.deps.store.getListing(me, ids.B!)).toMatchObject({ status: 'confirmed', attempts: 1 })
      await h.deps.store.setListingStatus(me, ids.B!, 'awaiting_email', { submittedAt: now, confirmMailAt: null })
      expect(ref(await handleInbound(h.deps, mail('Confirm: https://www.spokeo.com/optout/confirm?t=23')))).toBe(`ps-${ids.B}`)
    })

    it('"Not me" after the form was sent: the listing is forgotten, the feed says what was already sent, and its email is not another listing\'s', async () => {
      const now = Date.now()
      await h.deps.store.approveListing(me, ids.A!, true)
      await h.deps.store.setListingStatus(me, ids.A!, 'awaiting_email', { needs: null, submittedAt: now - 3000, confirmMailAt: null })
      await h.deps.store.setListingStatus(me, ids.B!, 'awaiting_email', { submittedAt: now - 2000, confirmMailAt: null })
      await h.deps.store.setListingStatus(me, ids.C!, 'removed')
      expect((await h.call('POST', `/api/people-search/listings/${ids.A}/confirm`, { isMe: false })).status).toBe(200)
      expect(await h.deps.store.getListing(me, ids.A!)).toMatchObject({ status: 'rejected', approved: false, name: '', locations: [] })
      const event = (await eventsOf(h, me, 'ps_listing_rejected')).at(-1)
      expect(event!.summary).toMatch(/Its details and screenshot were deleted\. A removal request had already been sent to Spokeo; Sepia does not confirm it/)
      expect(event!.data).toMatchObject({ afterSending: true })
      // Its confirmation email still comes. It is A's (closed unopened by the agent, which requires the approval), not B's.
      expect(ref(await handleInbound(h.deps, mail('Confirm: https://www.spokeo.com/optout/confirm?t=11')))).toBe(`ps-${ids.A}`)
      expect((await h.deps.store.getListing(me, ids.B!))!.confirmMailAt).toBeNull()

      // A listing already proven gone keeps its record: nothing was deleted, and the feed does not say so.
      await h.call('POST', `/api/people-search/listings/${ids.C}/confirm`, { isMe: false })
      expect(await h.deps.store.getListing(me, ids.C!)).toMatchObject({ status: 'removed', approved: false, name: 'Carl Quillfeather' })
      const last = (await eventsOf(h, me, 'ps_listing_rejected')).at(-1)
      expect(last!.summary).toBe('You said a listing on FreePeopleDirectory is not you.')
    })
  })
})

describe.skipIf(!DATABASE_URL)('people-search: what the research agent may spend', () => {
  const UNCLEAR = 'https://www.spokeo.com/Jordan-Testperson/California/Fresno/p9'
  const candidate = person(UNCLEAR, { name: 'Jordan Testperson', locations: ['Fresno, CA'] })
  const script = (req: { readUrls?: string[] | undefined; url: string }) =>
    req.readUrls ? { outcome: 'found' as const, pages: req.readUrls.map((url) => ({ url, finalUrl: url, text: 'Jordan Testperson, Fresno, CA', screenshot: null })) } : req.url.startsWith('https://www.spokeo.com/') ? { outcome: 'found' as const, candidates: [candidate] } : { outcome: 'none' as const }
  const start = async (env: Record<string, string>) => {
    const browser = createFakeBrowser(undefined, script)
    const h = await setup('dev', { browser, env: { PEOPLE_SEARCH_RETRY_DELAY_MS: '0', OPENROUTER_API_KEY: 'x', ...env } })
    h.setToken(await h.signIn('jordan@example.com'))
    const me = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Testperson', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
    const model = scriptedModel()
    h.deps.harness = model.harness
    const run = async () => {
      await h.call('POST', '/api/people-search/scan')
      for (let i = 0; i < 100; i++) {
        await h.deps.jobs.drain('people-search-scan')
        if ((await h.deps.store.latestScan(me))?.status !== 'running') break
        await new Promise((r) => setTimeout(r, 100))
      }
      return (await h.deps.store.latestScan(me))!
    }
    return { h, me, model, browser, run }
  }

  it('the free audit never calls a model, even with a key set and an unclear listing to look into', async () => {
    const { h, me, model, browser, run } = await start({})
    try {
      const scan = await run()
      expect(scan).toMatchObject({ status: 'done', trigger: 'audit', costUsd: 0 })
      expect((await h.deps.store.listListings(me)).map((l) => l.verdict)).toEqual(['possible'])
      expect(model.requests).toEqual([])
      expect(browser.searches.every((s) => s.useAi === false && !s.readUrls)).toBe(true)
    } finally {
      await h.close()
    }
  })

  it('a paid scan stops the agent at the budget and writes what it spent on the scan', async () => {
    const { h, me, model, run } = await start({ PEOPLE_SEARCH_AI: 'on', LISTING_RESEARCH_MAX_COST_USD: '0.02' })
    try {
      // Every answer costs 1.5 cents: the second one passes the 2 cent budget and the run ends there.
      model.always((v) => ({ ...call('open_listings', { ids: [v.prompt.match(/^(L\d+) \|/m)![1]!] }), costUsd: 0.015 }))
      const scan = await run()
      expect(scan.status).toBe('done')
      expect(model.requests).toHaveLength(2)
      expect(scan.costUsd).toBeCloseTo(0.03, 5)
      expect(await h.deps.store.scanSpend(me, 0)).toBeCloseTo(0.03, 5)
      expect(await h.deps.store.scanSpend(me, Date.now() + 1000)).toBe(0)
      const [event] = await eventsOf(h, me, 'ps_research')
      expect(event!.data).toMatchObject({ costUsd: 0.03, budgetUsd: 0.02 })
    } finally {
      await h.close()
    }
  })
})
