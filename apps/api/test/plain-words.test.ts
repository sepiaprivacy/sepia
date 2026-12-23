// What a person reads on cards, in the people-search report and in the feed is true for them and says it plainly:
// a parent is asked about the child and not about themselves, the free audit promises no removal, a listing that is
// gone is not counted as found, and nobody is asked again for a detail they already gave. No network.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ATTESTATION_VERSION, LISTING_ANSWERS, PROFILE_HEADER, type Dashboard, type Household, type Me, type PeopleSearchReport, type RequestDetail, type SearchCandidate, type Task } from '@sepia/contracts'
import { handoffTask } from '@sepia/agent'
import { createFakeBrowser } from '@sepia/agent/testing'
import { aboutThem } from '../src/about.ts'
import { BROKERS } from '../src/views.ts'
import { DATABASE_URL, eventsOf, setup, type Harness } from './helpers.ts'

const found = (name: string): SearchCandidate[] => [{ listingUrl: `https://www.spokeo.com/${name.replace(/ /g, '-')}/p1`, name, age: 40, locations: ['Oakland, CA'], relatives: [], phones: [], screenshot: null }]

describe('aboutThem', () => {
  it('leaves a person\'s own cards alone and names a dependent on theirs', () => {
    expect(aboutThem('Is this you on Spokeo?', null)).toBe('Is this you on Spokeo?')
    expect(aboutThem('Is this you on Spokeo?', 'Maya')).toBe('Is this Maya on Spokeo?')
    expect(aboutThem('Lists your state (OR) but not your city. If it is you, we ask Spokeo to remove it.', 'Maya')).toBe("Lists Maya's state (OR) but not the city. If it is Maya, we ask Spokeo to remove it.")
    // A name is text, never a pattern.
    expect(aboutThem('Is this you on Spokeo?', '$& Kim')).toBe('Is this $& Kim on Spokeo?')
  })
  it("a follow-up card for a child never sends the parent to the parent's own record or birth date", () => {
    // PeopleFinders and CheckPeople are named in the texts about the birth year and the birth date.
    const site = { name: 'Spokeo', domains: ['spokeo.com'], optOutUrl: 'https://www.spokeo.com/optout' }
    const cards = [...(['phone', 'account', 'birthYear', 'birthDate', 'pick'] as const).map((r) => handoffTask(r, site)), handoffTask('pick', site, { sent: true })]
    for (const c of cards) for (const text of [c.title, c.body]) expect(aboutThem(text, 'Maya')).not.toMatch(/\byour (own |full )?(record|listing|age|birth year|date of birth)\b/i)
    const [, , year, date, pick] = cards.map((c) => aboutThem(c.body, 'Maya'))
    expect(year).toMatch(/gets? Maya's age, not the year/)
    expect(date).toContain("without Maya's full date of birth")
    expect(pick).toContain("acting on Maya's record and not on a relative's")
    expect(pick).toContain("Or remove Maya's own record at")
  })
})

describe.skipIf(!DATABASE_URL)('plain and true words', () => {
  let h: Harness
  let gone = false
  const browser = createFakeBrowser(undefined, (req) => {
    if (req.url.startsWith('https://nationalpublicdata.com')) return { outcome: 'captcha_failed' }
    if (!req.url.startsWith('https://www.spokeo.com/')) return { outcome: 'none' }
    if (req.readUrls) return { outcome: 'none', pages: req.readUrls.map((url) => ({ url, finalUrl: url, text: 'Error 404. This page was not found.', screenshot: null })) }
    return gone ? { outcome: 'none' } : { outcome: 'found', candidates: found(req.inputs.fullName) }
  })
  const report = async (headers: Record<string, string> = {}) => (await h.call<PeopleSearchReport>('GET', '/api/people-search', undefined, headers)).json
  const dash = async (headers: Record<string, string> = {}) => (await h.call<Dashboard>('GET', '/api/dashboard', undefined, headers)).json
  const listingCard = async (headers: Record<string, string> = {}) => (await dash(headers)).tasks.find((t) => t.kind === 'confirm_listing')!
  async function scan(headers: Record<string, string> = {}) {
    await h.call('POST', '/api/people-search/scan', undefined, headers)
    for (let i = 0; i < 100; i++) {
      await h.deps.jobs.drain('people-search-scan')
      const r = await report(headers)
      if (r.scan && r.scan.status !== 'running') return r
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('scan did not finish')
  }

  beforeAll(async () => {
    h = await setup('dev', { browser, env: { PEOPLE_SEARCH_RETRY_DELAY_MS: '0', PEOPLE_SEARCH_MODE: 'approve' } })
    await h.signIn('jordan@example.com')
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Testperson', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('before anything is signed, "yes" is kept and the card says the opt-out waits for the signature', async () => {
    const r = await scan()
    expect(r.sites.find((s) => s.siteId === 'spokeo')).toMatchObject({ status: 'possible' })
    // Why a site could not be read, in words and not in an outcome code.
    expect(r.sites.find((s) => s.siteId === 'nationalpublicdata')).toMatchObject({ status: 'error', note: 'A human check stopped the search. Sepia does not get around those.' })
    const card = await listingCard()
    expect(card.title).toBe('Is this you on Spokeo?')
    expect(card.body).toMatch(/If it is you, we ask Spokeo to remove it once you sign the authorization\.$/)
    expect(card.outcomes?.[LISTING_ANSWERS.yes]).toBe('Sepia keeps your answer. It asks Spokeo to remove this listing once you sign the authorization.')
  })

  it('on the free audit the card promises no removal without a plan', async () => {
    const env = h.deps.env as { billingMode: string }
    env.billingMode = 'live'
    try {
      const card = await listingCard()
      expect(card.body).toMatch(/we ask Spokeo to remove it once you choose a paid plan\.$/)
      expect(card.outcomes?.[LISTING_ANSWERS.yes]).toContain('once you choose a paid plan')
    } finally {
      env.billingMode = 'beta'
    }
  })

  it('a birth year that was added is not asked for again', async () => {
    expect((await listingCard()).body).toContain('Your birth year would settle it.')
    await h.call('POST', '/api/people-search/hints', { birthYear: new Date().getUTCFullYear() - 40 }) // the age the listing shows
    expect((await listingCard()).body).not.toContain('birth year would settle')
    expect((await report()).sites.find((s) => s.siteId === 'spokeo')!.listings[0]!.reasons.join(' ')).not.toContain('birth year would settle')
    await h.call('POST', '/api/people-search/hints', { birthYear: null })
  })

  it('a listing proven gone is counted as gone, and its site neither as found nor as not found', async () => {
    await h.authorize('Jordan Testperson')
    // Withdrawn: "yes" is refused, and the card does not pretend it would be kept.
    await h.call('POST', '/api/authorization/revoke')
    expect((await listingCard()).outcomes?.[LISTING_ANSWERS.yes]).toBe('This answer cannot be taken now. Sepia asks Spokeo to remove a listing only once a new authorization is signed.')
    await h.authorize('Jordan Testperson')
    const card = await listingCard()
    expect(card.body).toMatch(/we ask Spokeo to remove it\.$/)
    await h.call('POST', `/api/tasks/${card.id}/resolve`, { answer: LISTING_ANSWERS.yes })
    const listing = (await report()).sites.find((s) => s.siteId === 'spokeo')!.listings[0]!
    const me = (await h.call<Me>('GET', '/api/me')).json.user!.id
    expect((await report()).totals).toMatchObject({ found: 1, removed: 0 })
    await h.deps.store.setListingStatus(me, listing.id, 'opted_out', { submittedAt: Date.now() })
    gone = true
    const r = await scan()
    const site = r.sites.find((s) => s.siteId === 'spokeo')!
    expect(site.listings.map((l) => l.status)).toEqual(['removed'])
    expect(site.status).toBe('not_found')
    expect(r.totals).toMatchObject({ found: 0, possible: 0, removed: 1, notFound: r.sites.filter((s) => s.status === 'not_found').length - 1 })
    gone = false
  })

  it('after "Not me" the card offers no listing to open: what it showed was deleted', async () => {
    const me = (await h.call<Me>('GET', '/api/me')).json.user!.id
    const up = await h.deps.store.upsertListing(me, { siteId: 'spokeo', listingUrl: 'https://www.spokeo.com/Jordan-Testperson/p2', verdict: 'possible', details: { name: 'Jordan Testperson', age: 71, locations: ['Bend, OR'], relatives: [], phones: [], reasons: ['Name matches.'] }, screenshot: null, scanId: 'scan_x', now: Date.now() })
    const id = await h.deps.store.addTask(me, { ref: null, kind: 'confirm_listing', title: 'Is this you on Spokeo?', body: 'x', options: [LISTING_ANSWERS.yes, LISTING_ANSWERS.no] })
    await h.deps.store.setListingTask(me, up.listing.id, id)
    expect((await h.call<Task>('GET', `/api/tasks/${id}`)).json.link?.url).toContain('spokeo.com')
    await h.call('POST', `/api/tasks/${id}/resolve`, { answer: LISTING_ANSWERS.no })
    expect((await h.call<Task>('GET', `/api/tasks/${id}`)).json).toMatchObject({ status: 'done', link: null })
  })

  it("a parent is asked whether it is the child, in the card and in the report's reasons", async () => {
    const hh = (await h.call<Household>('POST', '/api/household', { name: 'The Testpersons' })).json
    expect(hh.name).toBe('The Testpersons')
    // The parent's own setup comes first: they sign for the child with their saved name.
    await h.call('POST', '/api/onboarding/approve')
    const added = (await h.call<Household>('POST', '/api/household/dependents', { legalName: 'Maya Testperson', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json
    const maya = { [PROFILE_HEADER]: added.members.find((m) => m.kind === 'dependent')!.profileId }
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Maya Testperson', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' }, maya)
    const r = await scan(maya)
    const card = await listingCard(maya)
    expect(card.title).toBe('Is this Maya on Spokeo?')
    expect(card.body).toContain("Lists Maya's city (Oakland, CA).")
    expect(card.body).toContain('If it is Maya, we ask Spokeo')
    expect(`${card.title} ${card.body}`).not.toMatch(/is you\b|your (city|state|birth)/i)
    expect(r.sites.find((s) => s.siteId === 'spokeo')!.listings[0]!.reasons.join(' ')).not.toMatch(/\byour (city|state|birth)/i)
  })

  it('a card uses the name people know a company by, and the feed ends a sentence once', async () => {
    const me = (await h.call<Me>('GET', '/api/me')).json.user!.id
    const requests = await h.deps.store.listRequests(me)
    const long = requests.find((r) => / and its subsidiaries/.test(BROKERS.get(r.brokerId)!.name))!
    const legal = BROKERS.get(long.brokerId)!.name
    await h.deps.store.addTask(me, { ref: long.ref, kind: 'question', title: `${legal} asks something`, body: 'x', options: [] })
    const detail = (await h.call<RequestDetail>('GET', `/api/requests/${long.ref}`)).json
    expect(detail.tasks!.map((t) => t.title)).toEqual([`${legal.split(',')[0]} asks something`])
    // The request page keeps the register's name.
    expect(detail.request.broker).toBe(legal)

    await h.deps.store.addEvent(me, { actor: 'agent', kind: 'letter_sent', ref: null, summary: 'Sent a deletion request to NumLookup LLC..' })
    expect((await eventsOf(h, me, 'letter_sent')).at(-1)!.summary).toBe('Sent a deletion request to NumLookup LLC.')
  })
})
