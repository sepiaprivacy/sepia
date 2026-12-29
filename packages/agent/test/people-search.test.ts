import { describe, expect, it } from 'vitest'
import type { FillResult } from '@sepia/contracts'
import { brokers as registry } from '@sepia/broker-data'
import { checkPick, envPeopleSearchMode, effectiveMode, identifyFacts, OPT_OUT_BACKOFF_MS, OPT_OUT_ROUNDS, optOutValues, searchFor, searchVariants, splitName } from '../src/people-search.ts'
import { getSite, peopleSearchSites } from '@sepia/broker-data/people-search'
import { newRequest } from '@sepia/core'
import { createAgentRunner } from '../src/index.ts'
import { createBrokerDirectory } from '../src/brokers.ts'
import { linksIn } from '../src/tools.ts'
import { call, inbound, type FillScript } from '../src/testing/index.ts'
import { BROKERS, DAY, setup as fixture, T0, USER } from './fixture.ts'

/**
 * These tests are about people-search. The first letters are not approved yet (opt-outs run before them too), so no
 * turn here also sends the day's letters, which go out by code once they are approved.
 */
const setup = (opts: Parameters<typeof fixture>[0] = {}) => fixture({ approved: false, ...opts })

const SPOKEO_LISTING = 'https://www.spokeo.com/Jordan-Lee/California/Oakland/p1234'

/** A site that sends no email after its form, and whose form needs nothing special. */
const NO_MAIL = peopleSearchSites.find((x) => x.active && x.confirmation === 'none' && !x.formRequires && !x.needsAccount && x.optOutUrl.startsWith('http'))!

function withListing(s: ReturnType<typeof setup>, over: Partial<Parameters<typeof s.store.addListing>[1]> = {}) {
  return s.store.addListing(USER, { siteId: 'spokeo', listingUrl: SPOKEO_LISTING, name: 'Jordan Lee', status: 'confirmed', approved: true, ...over })
}

describe('people-search helpers', () => {
  it('hosted defaults to approve, everywhere else to dry_run; a typo never turns submitting on; auto is the operator\'s, per profile', () => {
    expect(envPeopleSearchMode({})).toBe('dry_run')
    expect(envPeopleSearchMode({ MODE: 'self' })).toBe('dry_run')
    expect(envPeopleSearchMode({ MODE: 'cloud' })).toBe('approve')
    expect(envPeopleSearchMode({ MODE: 'self', PEOPLE_SEARCH_MODE: 'approve' })).toBe('approve')
    expect(envPeopleSearchMode({ MODE: 'cloud', PEOPLE_SEARCH_MODE: 'dry_run' })).toBe('dry_run')
    expect(envPeopleSearchMode({ MODE: 'cloud', PEOPLE_SEARCH_MODE: 'aprove' })).toBe('dry_run')
    // Never a default for everyone: the environment cannot turn on removal without asking.
    expect(envPeopleSearchMode({ MODE: 'cloud', PEOPLE_SEARCH_MODE: 'AUTO' })).toBe('approve')
    expect(effectiveMode({ PEOPLE_SEARCH_MODE: 'dry_run' }, 'approve')).toBe('approve')
    expect(effectiveMode({ MODE: 'cloud' }, 'auto')).toBe('auto')
  })

  it('builds a search with only name, city and state (and age only when the site takes it)', () => {
    const site = { ...getSite('searchpeoplefree')! }
    const s = searchFor(site, { legalName: 'Jordan A Lee', city: 'Oakland', region: 'California' }, { birthYear: 1988 })
    expect(s).toEqual({ url: 'https://www.searchpeoplefree.com/find/jordan-lee/ca/oakland', inputs: { fullName: 'Jordan Lee', firstName: 'Jordan', lastName: 'Lee', city: 'Oakland', state: 'CA' } })
    expect(searchFor(getSite('nuwber')!, { legalName: 'Jordan Lee' })).toBeNull() // cannot be searched
    // A site searched through its own form: the plain page, and only what its form takes.
    expect(searchFor(getSite('truthfinder')!, { legalName: 'Jordan Lee', city: 'Oakland', region: 'CA' })).toEqual({ url: 'https://www.truthfinder.com/', inputs: { fullName: 'Jordan Lee', firstName: 'Jordan', lastName: 'Lee', state: 'CA' } })
    expect(searchFor(site, { legalName: 'Jordan' })).toBeNull()
  })

  it('opt-out values: the listing, the name, the Sepia mailbox, the place; nothing else', () => {
    expect(optOutValues({ legalName: 'Jordan Lee', replyTo: 'jordan.k7x2@mail.test', city: 'Oakland', region: 'CA' }, SPOKEO_LISTING)).toEqual({
      listingUrl: SPOKEO_LISTING, fullName: 'Jordan Lee', firstName: 'Jordan', lastName: 'Lee', email: 'jordan.k7x2@mail.test', city: 'Oakland', state: 'CA',
    })
  })

  it('opt-out values: a birth detail only for a site that requires it, only at its precision, only if given', () => {
    const p = { legalName: 'Jordan Lee', replyTo: 'jordan.k7x2@mail.test', city: 'Oakland', region: 'CA' }
    const birth = { birthYear: 1988, birthDate: '1988-03-14' }
    expect(optOutValues(p, SPOKEO_LISTING, getSite('spokeo')!, birth)).not.toHaveProperty('birthYear')
    const mylife = optOutValues(p, 'https://www.mylife.com/jordan-lee/e123', getSite('mylife')!, birth)
    expect(mylife.birthYear).toBe('1988')
    expect(Object.values(mylife)).not.toContain('03/14/1988')
    expect(optOutValues(p, 'https://www.mylife.com/jordan-lee/e123', getSite('mylife')!, {})).not.toHaveProperty('birthYear')
    expect(optOutValues(p, 'https://checkpeople.com/x', getSite('checkpeople')!, birth)).toMatchObject({ dateOfBirth: '03/14/1988', birthYear: '1988' })
  })

  it('a title or a Jr is never taken for the surname, in searches or on forms', () => {
    expect(splitName('John Smith Jr.')).toEqual({ first: 'John', last: 'Smith' })
    expect(splitName('Dr. Alan Reed')).toEqual({ first: 'Alan', last: 'Reed' })
    expect(splitName('Mary Smith-Jones')).toEqual({ first: 'Mary', last: 'Smith-Jones' })
    expect(splitName('Maria de la Cruz')).toEqual({ first: 'Maria', last: 'de la Cruz' })
    // A lone "Van" or "Le" before a Vietnamese family name is a middle name: the site is asked for the surname Nguyen.
    expect(splitName('Minh Van Nguyen')).toEqual({ first: 'Minh', last: 'Nguyen' })
    expect(splitName('Anna Le Tran')).toEqual({ first: 'Anna', last: 'Tran' })
    expect(splitName('Erik Van Dyke')).toEqual({ first: 'Erik', last: 'Van Dyke' })
    expect(optOutValues({ legalName: 'Minh Van Nguyen', replyTo: 'm@mail.test' }, SPOKEO_LISTING)).toMatchObject({ firstName: 'Minh', lastName: 'Nguyen', fullName: 'Minh Van Nguyen' })
    expect(searchFor(getSite('spokeo')!, { legalName: 'John Smith Jr.' })).toEqual({ url: 'https://www.spokeo.com/John-Smith', inputs: { fullName: 'John Smith', firstName: 'John', lastName: 'Smith' } })
    expect(optOutValues({ legalName: 'John Smith Jr.', replyTo: 'j@mail.test' }, SPOKEO_LISTING)).toMatchObject({ firstName: 'John', lastName: 'Smith', fullName: 'John Smith Jr.' })
  })

  it('searches by first and last name, never with the middle name, and keeps a surname whole', () => {
    // mylife.com has one box for the name and took "Avery Sample" for the surname, 2026-12.
    for (const id of ['mylife', 'nationalpublicdata', 'freepeopledirectory', 'spokeo', 'usphonebook']) {
      const s = searchFor(getSite(id)!, { legalName: 'Jordan Avery Sample', city: 'Canton', region: 'OH' })!
      expect(s.inputs).toMatchObject({ fullName: 'Jordan Sample', firstName: 'Jordan', lastName: 'Sample' })
      expect(JSON.stringify(s).toLowerCase()).not.toContain('avery')
    }
    const typed = (legalName: string) => searchFor(getSite('mylife')!, { legalName })!.inputs.fullName
    expect(typed('Jordan Avery Sample-Jones')).toBe('Jordan Sample-Jones')
    expect(typed('Jordan Avery de la Cruz')).toBe('Jordan de la Cruz')
    expect(typed('Garcia Lopez, Maria Elena')).toBe('Maria Garcia Lopez')
    // The same search under two spellings of one name runs once.
    expect(searchVariants(getSite('spokeo')!, { legalName: 'Jordan Avery Sample' }, { otherNames: ['Jordan Sample'] })).toHaveLength(1)
  })

  it('searches the other names and past cities too, capped, and never the same search twice', () => {
    const person = { legalName: 'Mary Jones', city: 'Austin', region: 'TX' }
    const hints = { otherNames: ['Mary Quillfeather', 'Molly Jones'], pastCities: [{ city: 'Columbus', region: 'OH' }, { city: 'Dayton', region: 'OH' }] }
    const byCity = searchVariants(getSite('searchpeoplefree')!, person, hints)
    expect(byCity.map((v) => v.label)).toEqual(['Mary Jones in Austin, TX', 'Mary Quillfeather in Austin, TX', 'Molly Jones in Austin, TX', 'Mary Jones in Columbus, OH'])
    expect(byCity[3]!.url).toBe('https://www.searchpeoplefree.com/find/mary-jones/oh/columbus')
    expect(searchVariants(getSite('searchpeoplefree')!, person, hints, 1).map((v) => v.label)).toEqual(['Mary Jones in Austin, TX', 'Mary Quillfeather in Austin, TX'])
    // Spokeo lists the whole country for a name, once, and has a page for each city. The cities of the other names come last.
    const spokeo = searchVariants(getSite('spokeo')!, person, hints, 6)
    expect(spokeo.map((v) => v.label)).toEqual(['Mary Jones', 'Mary Jones in Austin, TX', 'Mary Quillfeather', 'Molly Jones', 'Mary Jones in Columbus, OH', 'Mary Jones in Dayton, OH', 'Mary Quillfeather in Austin, TX', 'Molly Jones in Austin, TX'])
    expect(spokeo.map((v) => v.narrower ?? null)).toEqual([null, 'Mary Jones', null, null, 'Mary Jones', 'Mary Jones', 'Mary Quillfeather', 'Molly Jones'])
    // Where the first search asked for the city as well, the two are told apart.
    expect(searchVariants(getSite('nationalpublicdata')!, person, {}, 3).map((v) => [v.label, v.narrower ?? null])).toEqual([['Mary Jones in Austin, TX', null], ['Mary Jones in Austin, TX (the page for that city)', 'Mary Jones in Austin, TX']])
    expect(spokeo[1]!.url).toBe('https://www.spokeo.com/Mary-Jones/Texas/Austin')
    expect(searchVariants(getSite('spokeo')!, { legalName: 'Mary Jones' }, {}, 3).map((v) => v.url)).toEqual(['https://www.spokeo.com/Mary-Jones'])
    // MyLife takes a name only: an old city would be the same search again.
    expect(searchVariants(getSite('mylife')!, person, hints, 6).map((v) => v.label)).toEqual(['Mary Jones', 'Mary Quillfeather', 'Molly Jones'])
    expect(searchVariants(getSite('nuwber')!, person, hints)).toEqual([])
    // A surname that can be read two ways is searched both ways, the likelier one first.
    const twoWays = searchVariants(getSite('spokeo')!, { legalName: 'Minh Van Nguyen' }, {}, 3)
    expect(twoWays.map((v) => [v.label, v.url])).toEqual([['Minh Nguyen', 'https://www.spokeo.com/Minh-Nguyen'], ['Minh Van Nguyen (surname Van Nguyen)', 'https://www.spokeo.com/Minh-Van%20Nguyen']])
    expect(searchVariants(getSite('spokeo')!, { legalName: 'Minh Van Nguyen' }, {}, 0)).toHaveLength(1)
  })

  it('a double surname written with a space is searched both ways, a middle name is not', () => {
    const names = (legalName: string, extra = 3) => searchVariants(getSite('spokeo')!, { legalName }, {}, extra).map((v) => v.inputs)
    expect(names('Maria Garcia Lopez').map((i) => i.lastName)).toEqual(['Lopez', 'Garcia Lopez'])
    expect(names('Juan Garcia y Lopez').map((i) => i.lastName)).toEqual(['Lopez', 'Garcia y Lopez'])
    expect(names('Ana Maria Garcia Lopez')[1]).toMatchObject({ firstName: 'Ana', lastName: 'Garcia Lopez', fullName: 'Ana Garcia Lopez' })
    // Within the cap, and never for a name that is a usual first name or an initial.
    expect(names('Maria Garcia Lopez', 0)).toHaveLength(1)
    for (const one of ['Jordan Avery Sample', 'Jordan Thomas Sample', 'Jordan G Sample', 'Maria Garcia-Lopez', 'Maria de la Cruz', 'Maria Garcia']) expect(names(one), one).toHaveLength(1)
  })

  it('finds links in text and html', () => {
    expect(linksIn({ text: 'Click https://www.spokeo.com/c?a=1&b=2.', html: '<a href="https://www.spokeo.com/x?y=1&amp;z=2">x</a>' })).toEqual(['https://www.spokeo.com/c?a=1&b=2', 'https://www.spokeo.com/x?y=1&z=2'])
  })
})

describe('people_search_opt_out', () => {
  it('dry_run: the model is not even woken, and a direct call submits nothing', async () => {
    const s = setup({ approved: false }) // no letters to send, so only people-search could wake the model
    const id = withListing(s)
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    const quiet = await s.runner.runTurn(USER, { type: 'tick' })
    expect(quiet.toolCalls.filter((c) => c.tool === 'people_search_opt_out')).toEqual([])
    s.model.queue(call('next_steps'), call('people_search_opt_out', { listingId: id }))
    const res = await s.runner.runTurn(USER, { type: 'user', note: 'try it' })
    expect(res.toolCalls.find((c) => c.tool === 'people_search_opt_out')?.ok).toBe(false)
    expect(s.browser.calls).toEqual([])
    expect(s.model.requests.at(-2)?.lastResults.join()).toContain('dry-run')
  })

  it('auto: submits the site form with only the allowed values, then waits for the confirmation email', async () => {
    const s = setup()
    s.store.modes.set(USER, 'auto')
    const id = withListing(s)
    s.model.queue((view) => {
      expect(view.prompt).toContain(`people_search_opt_out for each): ${id} (spokeo)`)
      return call('people_search_opt_out', { listingId: id })
    })
    const res = await s.runner.runTurn(USER, { type: 'tick' })
    expect(res.toolCalls.find((c) => c.tool === 'people_search_opt_out')?.ok).toBe(true)
    expect(s.browser.calls).toHaveLength(1)
    expect(s.browser.calls[0]).toMatchObject({ url: 'https://www.spokeo.com/optout', values: { listingUrl: SPOKEO_LISTING, email: 'jordan.k7x2@mail.test' } })
    expect(Object.keys(s.browser.calls[0]!.values).sort()).toEqual(['city', 'email', 'firstName', 'fullName', 'lastName', 'listingUrl', 'state'])
    expect(s.store.listings[0]).toMatchObject({ status: 'awaiting_email' })
    expect(s.store.optOutRuns).toHaveLength(1)
    expect(s.store.siteStats).toEqual([{ siteId: 'spokeo', outcome: 'submitted', model: 'fake-browser' }])
  })

  it('refuses an unapproved listing', async () => {
    const s = setup()
    s.store.modes.set(USER, 'approve')
    const id = withListing(s, { status: 'found', approved: false })
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    const res = await s.runner.runTurn(USER, { type: 'user', note: 'go' })
    expect(res.toolCalls[0]).toMatchObject({ tool: 'people_search_opt_out', ok: false })
    expect(s.browser.calls).toEqual([])
  })

  it('a phone-confirmed site becomes a resumable blocker with one clear task, and no browser run', async () => {
    const s = setup()
    s.store.modes.set(USER, 'auto')
    const id = withListing(s, { siteId: 'whitepages', listingUrl: 'https://www.whitepages.com/name/Jordan-Lee/Oakland-CA/abc' })
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toEqual([])
    expect(s.store.listings[0]).toMatchObject({ status: 'manual', needs: 'phone', approved: true, listingUrl: 'https://www.whitepages.com/name/Jordan-Lee/Oakland-CA/abc' })
    const task = s.store.tasks.find((t) => t.kind === 'form_blocked')!
    expect(task.options).toEqual(['I did it'])
    expect(task.title).toMatch(/phone call/)
    expect(s.store.listings[0]!.taskId).toBe(task.id)
  })

  it('a site that requires a birth year the customer has not given becomes one "add it?" task, and no browser run', async () => {
    const s = setup()
    s.store.modes.set(USER, 'auto')
    const id = withListing(s, { siteId: 'mylife', listingUrl: 'https://www.mylife.com/jordan-lee/e123' })
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toEqual([])
    expect(s.store.listings[0]).toMatchObject({ status: 'manual', needs: 'birthYear', approved: true })
    const task = s.store.tasks.find((t) => t.kind === 'add_detail')!
    expect(task.title).toBe('MyLife won’t remove you without your birth year. Add it?')
    expect(task.body).toContain('only that one gets it, and only the year. The AI model that fills that form sees it too')
    expect(s.store.listings[0]!.taskId).toBe(task.id)
  })

  it('with the birth year given, that site gets the year and nothing more', async () => {
    const s = setup()
    s.store.modes.set(USER, 'auto')
    s.store.hints.set(USER, { birthYear: 1988, birthDate: '1988-03-14', pastCities: [{ city: 'Portland', region: 'OR' }] })
    const id = withListing(s, { siteId: 'mylife', listingUrl: 'https://www.mylife.com/jordan-lee/e123' })
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(1)
    const values = s.browser.calls[0]!.values
    expect(values.birthYear).toBe('1988')
    expect(Object.keys(values).sort()).toEqual(['birthYear', 'city', 'email', 'firstName', 'fullName', 'lastName', 'listingUrl', 'state'])
    expect(JSON.stringify(values)).not.toMatch(/03\/14|1988-03|Portland/)
  })

  it.each(['captcha_failed', 'blocked'] as const)('%s is the site\'s answer: no other model is sent to try it again at once', async (outcome) => {
    const s = setup({ env: { BROWSER_MODEL_STRONG: 'vendor/strong-vision' }, fill: () => ({ outcome }) })
    s.store.modes.set(USER, 'auto')
    const id = withListing(s)
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls.map((c) => c.model)).toEqual([undefined])
  })

  it.each([
    ['a human check', { outcome: 'captcha_failed' as const, reason: 'human_check' }],
    ['a refusal', { outcome: 'blocked' as const, reason: 'refused' }],
  ])('%s ends it: nobody goes back to that form, and the person gets the step', async (_, run) => {
    const s = setup({ env: { BROWSER_MODEL_STRONG: 'vendor/strong-vision' }, fill: () => run })
    s.store.modes.set(USER, 'auto')
    const id = withListing(s)
    s.model.always(() => call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.store.listings[0]).toMatchObject({ status: 'manual', needs: 'site', retryAt: null, approved: true })
    const [card, ...more] = s.store.tasks
    expect(more).toEqual([])
    expect(card).toMatchObject({ kind: 'form_blocked', title: "Send Spokeo's removal form yourself", options: ['I did it', 'It did not work'] })
    expect(s.store.listings[0]!.taskId).toBe(card!.id)
    for (const days of [1, 3, 7, 30]) {
      s.advance(days * DAY + 1)
      await s.runner.runTurn(USER, { type: 'tick' })
    }
    expect(s.browser.calls).toHaveLength(1)
    expect(s.store.tasks).toHaveLength(1)
  })

  it.each([
    ['email_link', 'spokeo', SPOKEO_LISTING],
    ['none', NO_MAIL.id, `https://www.${NO_MAIL.domains[0]}/jordan-lee`],
  ])('a human check after the button (%s): it may have gone out, so it is waited for, and then the person gets the form', async (_, siteId, listingUrl) => {
    const s = setup({ fill: () => ({ outcome: 'captcha_failed', reason: 'human_check', submitPressed: true, sameNameShown: 0 }) })
    s.store.modes.set(USER, 'auto')
    const id = withListing(s, { siteId, listingUrl })
    s.model.always(() => call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.store.listings[0]).toMatchObject({ submittedAt: expect.any(Number), retryAt: expect.any(Number), formClosedAt: expect.any(Number) })
    if (siteId === 'spokeo') expect(s.store.listings[0]!.status).toBe('awaiting_email')
    expect(s.store.tasks).toEqual([])
    for (const days of [5, 7, 30]) {
      s.advance(days * DAY + 1)
      await s.runner.runTurn(USER, { type: 'tick' })
    }
    expect(s.browser.calls).toHaveLength(1)
    expect(s.store.listings[0]).toMatchObject({ status: 'manual', needs: 'site' })
    expect(s.store.tasks).toHaveLength(1)
    expect(s.store.tasks[0]!.body).toContain('may already have gone out')
  })

  it('a form that turned us away stays closed when the record was unclear as well and the person helped with that', async () => {
    const s = setup({ fill: () => ({ outcome: 'captcha_failed', reason: 'human_check', submitPressed: true, sameNameShown: 3, typedKeys: [] }) })
    s.store.modes.set(USER, 'auto')
    const id = withListing(s)
    s.model.always(() => call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.store.listings[0]).toMatchObject({ status: 'manual', needs: 'pick', formClosedAt: expect.any(Number) })
    await s.store.setListingStatus!(USER, id, 'confirmed', { needs: null })
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(1)
    expect(s.store.listings[0]).toMatchObject({ status: 'manual', needs: 'site' })
  })

  it('a human check on the second try after an unclear one ends it the same way', async () => {
    let n = 0
    const s = setup({ fill: () => (n++ ? { outcome: 'captcha_failed', reason: 'human_check' } : { outcome: 'unconfirmed', submitPressed: true, sameNameShown: 0 }) })
    s.store.modes.set(USER, 'auto')
    const id = withListing(s)
    s.model.always(() => call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.store.listings[0]).toMatchObject({ status: 'awaiting_email' })
    for (const days of [5, 7, 30]) {
      s.advance(days * DAY + 1)
      await s.runner.runTurn(USER, { type: 'tick' })
    }
    expect(s.browser.calls).toHaveLength(2)
    expect(s.store.listings[0]).toMatchObject({ status: 'manual', needs: 'site' })
  })

  it('a form the person\'s case is sending right now is not sent a second time', async () => {
    const s = setup()
    s.store.modes.set(USER, 'auto')
    const id = withListing(s)
    let state = 'begun'
    Object.assign(s.store, { unsettledSubmissions: async () => (state === 'begun' ? [{ listingId: id, state }] : []) })
    s.model.always(() => call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toEqual([])
    state = 'not_sent'
    s.advance(3_600_000)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls.length).toBeGreaterThan(0)
  })

  it('retries after 1, 3 and 7 days on the stronger model, then goes to the operator: the customer gets no card', async () => {
    const s = setup({ env: { BROWSER_MODEL_STRONG: 'vendor/strong-vision' }, fill: () => ({ outcome: 'failed' }) })
    s.store.modes.set(USER, 'auto')
    const id = withListing(s)
    s.model.always(() => call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls.map((c) => c.model)).toEqual([undefined, 'vendor/strong-vision'])
    // The same waits as a broker's web form: a day, not an hour.
    expect([OPT_OUT_ROUNDS, OPT_OUT_BACKOFF_MS]).toEqual([4, [DAY, 3 * DAY, 7 * DAY]])
    expect(s.store.listings[0]).toMatchObject({ status: 'confirmed', attempts: 1, retryAt: T0 + DAY })
    expect(s.store.wakes.some((w) => w.at === T0 + DAY && w.trigger.type === 'user')).toBe(true)

    // Before the backoff ends nothing is due, so the model is not woken: seven hours later nothing was tried again.
    s.advance(7 * 3_600_000)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(2)

    s.advance(17 * 3_600_000 + 1)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.store.listings[0]).toMatchObject({ status: 'confirmed', attempts: 2, retryAt: s.now() + 3 * DAY })
    s.advance(3 * DAY + 1)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.store.listings[0]).toMatchObject({ status: 'confirmed', attempts: 3, retryAt: s.now() + 7 * DAY })
    expect(s.store.tasks).toEqual([])
    s.advance(7 * DAY + 1)
    const last = await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(8)
    expect(s.store.listings[0]).toMatchObject({ status: 'failed', attempts: 4, retryAt: null })
    // Not the person's job: no card, a plain line in the feed, and `failed` is what the operator's alert counts.
    expect(s.store.tasks).toEqual([])
    expect(s.store.events.find((e) => e.kind === 'ps_opt_out_failed')!.summary).toBe("Spokeo's opt-out kept failing. It is on our list to fix. You do not need to do anything.")
    expect(last.toolCalls.find((c) => c.tool === 'people_search_opt_out')!.summary).toBe("Spokeo's opt-out kept failing. It is on our list to fix.")
    // The model asking again is told plainly that nothing is due. (Nothing says "not approved": it is approved.)
    expect(last.toolCalls.at(-1)!.summary).toBe('Refused an opt-out on Spokeo: nothing is due for that listing.')
    expect(s.store.events.some((e) => e.kind === 'ps_handoff')).toBe(false)
    expect(s.store.siteStats.filter((x) => x.outcome === 'failed')).toHaveLength(8)
    // Given up: later turns try nothing more.
    s.advance(30 * DAY)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(8)
  })

  it('an ID demand is refused and escalated through the letters, never handed to the customer', async () => {
    const spokeo = registry.find((b) => b.domains.includes('spokeo.com'))!
    const s = setup({ fill: () => ({ outcome: 'needs_id' }) })
    // The same runner, with the real Spokeo registry record in its directory.
    const brokers = createBrokerDirectory([...BROKERS, spokeo])
    const runner = createAgentRunner({ store: s.store, mail: s.mail, browser: s.browser, env: s.env, harness: s.model.harness, brokers, now: s.now })
    s.store.modes.set(USER, 'auto')
    const id = withListing(s)
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    await runner.runTurn(USER, { type: 'tick' })
    expect(s.store.listings[0]).toMatchObject({ status: 'id_refused' })
    expect(s.store.tasks.filter((t) => t.kind === 'form_blocked')).toEqual([])
    const request = (await s.store.listRequests(USER)).find((r) => r.brokerId === spokeo.id)!
    expect(request).toBeDefined()
    const toSpokeo = s.mail.sent.filter((m) => m.to === spokeo.email)
    expect(toSpokeo.length).toBe(2) // the deletion request, then the refusal to send ID
    expect(request.dueAt).toBeGreaterThan(s.now())
    expect(s.store.events.some((e) => e.kind === 'ps_id_refused' && (e.data as { escalated: boolean }).escalated)).toBe(true)
  })

  it('an ID demand brings no letter while the company may have got the same request through its own form', async () => {
    const spokeo = registry.find((b) => b.domains.includes('spokeo.com'))!
    const s = setup({ fill: () => ({ outcome: 'needs_id' }) })
    const runner = createAgentRunner({ store: s.store, mail: s.mail, browser: s.browser, env: s.env, harness: s.model.harness, brokers: createBrokerDirectory([...BROKERS, spokeo]), now: s.now })
    s.store.modes.set(USER, 'auto')
    await s.store.saveRequest(USER, newRequest('req-aaaa0001', spokeo.id, 'us-ca', 'form'))
    await s.store.addFormRun(USER, 'req-aaaa0001', { outcome: 'unconfirmed', submitPressed: true, finalUrl: null, screenshot: null, notes: '', steps: 1, model: 'm', seconds: 1 }, { url: 'https://www.spokeo.com/form', jobKey: 'k' })
    s.model.queue(call('people_search_opt_out', { listingId: withListing(s) }))
    await runner.runTurn(USER, { type: 'tick' })
    expect(s.store.listings[0]).toMatchObject({ status: 'id_refused' })
    expect(s.mail.sent).toEqual([])
    expect((await s.store.listRequests(USER)).find((r) => r.brokerId === spokeo.id)).toMatchObject({ state: 'draft', channel: 'form' })
    expect(s.store.events.filter((e) => e.kind === 'ps_id_refused')).toMatchObject([{ data: { escalated: false } }])
  })

  it('an ID demand with no law to press is recorded and dropped, silently for the customer', async () => {
    const s = setup({ fill: () => ({ outcome: 'needs_id' }) })
    s.store.modes.set(USER, 'auto')
    const id = withListing(s)
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.store.listings[0]).toMatchObject({ status: 'id_refused' })
    expect(s.store.tasks).toEqual([])
    expect(s.mail.sent).toEqual([])
  })
})

// The form may show several people and make the browser choose. The model chooses; code checks what it chose.
describe('the record an opt-out acts on', () => {
  const NOW = Date.UTC(2027, 0, 4)
  const mine = { listingUrl: 'https://www.beenverified.com/people/john-smith/p-1', name: 'John Smith', age: 36, locations: ['Columbus, OH', 'Dayton, OH'], relatives: ['Mary Smith'], phones: ['614-555-0100'] }
  it('the browser gets what the listing showed to recognise it, without the phone', () => {
    expect(identifyFacts(mine)).toEqual({ name: 'John Smith', age: '36', places: ['Columbus, OH', 'Dayton, OH'], relatives: ['Mary Smith'] })
    expect(identifyFacts({ name: 'John Smith' })).toEqual({ name: 'John Smith' })
  })

  // `picked` and `fitting` are the model's word. `typedKeys`, `pickedOnPage` and `sameNameShown` are what the browser
  // service's own code saw. Only the second kind can make a run count.
  type Seen = Pick<FillResult, 'picked' | 'fitting' | 'typedKeys' | 'pickedOnPage' | 'sameNameShown' | 'otherRecordClicks'>
  const ownLink = { url: 'https://beenverified.com/people/john-smith/p-1/', name: 'J Smith', age: null, locations: [], relatives: [] }
  const right = { url: null, name: 'John Smith', age: 36, locations: ['Dayton, OH'], relatives: ['Mary Smith'] }
  const father = { url: null, name: 'John Smith', age: 71, locations: ['Columbus, OH'], relatives: ['Mary Smith'] }
  const noLink = ['firstName', 'lastName', 'email']
  type Case = [what: string, result: Seen, step: 'form' | 'link', ok: boolean, known?: boolean, checked?: boolean]
  const cases: Case[] = [
    ['the listing link was typed into the form', { typedKeys: [...noLink, 'listingUrl'], sameNameShown: 1 }, 'form', true],
    ["the listing's own link, on a page the run saw", { picked: ownLink, pickedOnPage: true, fitting: 1 }, 'form', true],
    ["the listing's own link, only repeated back by the model", { picked: ownLink, pickedOnPage: false, fitting: 1 }, 'form', false],
    ["the listing's own link, but two records fitted", { picked: ownLink, pickedOnPage: true, fitting: 2 }, 'form', false],
    ['the same person by age, places and a relative, on the page', { picked: right, pickedOnPage: true, fitting: 1 }, 'form', true],
    ['the same person by the facts, but on no page of the run', { picked: right, pickedOnPage: false, fitting: 1 }, 'form', false],
    ['the father: same name, city, phone and relative, another age', { picked: father, pickedOnPage: true, fitting: 1 }, 'form', false],
    ['the father reported, though the link was typed too', { picked: father, pickedOnPage: true, typedKeys: ['listingUrl'] }, 'form', false],
    ['a namesake in the same city with no age shown', { picked: { ...father, age: null, relatives: [] }, pickedOnPage: true, fitting: 1 }, 'form', false],
    ['the wife', { picked: { url: null, name: 'Mary Smith', age: 35, locations: ['Columbus, OH'], relatives: ['John Smith'] }, pickedOnPage: true, fitting: 1 }, 'form', false],
    ['two records fit, even when it chose one that looks right', { picked: right, pickedOnPage: true, fitting: 2 }, 'form', false],
    ['no link typed, a person shown, and no word on what was chosen', { typedKeys: noLink, sameNameShown: 1, picked: null, fitting: 0 }, 'form', false],
    ['no link typed, a list of namesakes shown, no word', { typedKeys: noLink, sameNameShown: 3 }, 'form', false],
    ['a form that only takes an email: no page showed anyone of that name', { typedKeys: ['email'], sameNameShown: 0 }, 'form', true],
    ['a browser service that reports nothing of what it saw', {}, 'form', false],
    ['a run where a page could not be read: unknown is not "nobody shown"', { typedKeys: ['email'], sameNameShown: null }, 'form', false],
    ['the same on a confirmation page', { typedKeys: [], sameNameShown: null }, 'link', false, true],
    ['a browser service that reports nothing, on a confirmation page', {}, 'link', false, true],
    // The page behind a confirmation link.
    ['a confirmation page that names nobody, after a form that passed the check', { typedKeys: [], sameNameShown: 0 }, 'link', true, false, true],
    ['a confirmation page that names nobody, after a form nobody checked', { typedKeys: [], sameNameShown: 0 }, 'link', false, false, false],
    ['the same, when it is not known whether the form was checked', { picked: null, typedKeys: [], sameNameShown: 0 }, 'link', false],
    ['exactly what the browser service returns for a link that simply confirms', { picked: null, fitting: 0, typedKeys: [], pickedOnPage: false, sameNameShown: 0, otherRecordClicks: 0 }, 'link', true, true, true],
    ['the link typed and a list of namesakes shown: the service refused every click in another record before it happened', { typedKeys: ['listingUrl'], sameNameShown: 5, otherRecordClicks: 2 }, 'form', true],
    ['the same from a service that says nothing about clicks: a list was shown and nothing shows what was chosen', { picked: null, typedKeys: ['listingUrl'], sameNameShown: 5 }, 'form', false],
    ['a confirmation page naming the one record the form was told about', { typedKeys: [], sameNameShown: 1 }, 'link', true, true],
    ['a page naming one person, after a form that never said which record', { typedKeys: ['email'], sameNameShown: 1 }, 'link', false, false],
    ['a confirmation page that lists two people with the name, no word', { typedKeys: [], sameNameShown: 2 }, 'link', false, true],
    ['a confirmation page where the record chosen is checked', { picked: right, pickedOnPage: true, fitting: 1, sameNameShown: 2 }, 'link', true, false],
  ]
  it.each(cases)('%s', (_what, result, step, ok, known, checked) => {
    expect(checkPick({ ...mine, ...(known === undefined ? {} : { recordKnown: known }), ...(checked === undefined ? {} : { pickChecked: checked }) }, result, step, NOW).ok).toBe(ok)
  })

  function pickSetup(fill: FillScript) {
    const s = setup({ fill })
    s.store.modes.set(USER, 'auto')
    const id = s.store.addListing(USER, { siteId: 'beenverified', status: 'confirmed', approved: true, ...mine })
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    return { s, id }
  }

  it('the facts go along as read-only data, never among the values the browser may type', async () => {
    const { s } = pickSetup(() => ({ outcome: 'submitted', picked: { url: mine.listingUrl, name: 'John Smith', age: 36, locations: [], relatives: [] }, fitting: 1 }))
    await s.runner.runTurn(USER, { type: 'tick' })
    const sent = s.browser.calls[0]!
    expect(sent.identify).toEqual({ name: 'John Smith', age: '36', places: ['Columbus, OH', 'Dayton, OH'], relatives: ['Mary Smith'] })
    expect(JSON.stringify(sent.values)).not.toMatch(/Mary Smith|Dayton|36|614/)
    expect(s.store.listings[0]).toMatchObject({ status: 'awaiting_email', submittedAt: T0 })
  })

  it('the wrong record: not counted as submitted, never retried blind, the customer is asked once', async () => {
    const { s } = pickSetup(() => ({ outcome: 'submitted', picked: { url: null, name: 'John Smith', age: 71, locations: ['Columbus, OH'], relatives: ['Mary Smith'] }, fitting: 1 }))
    const res = await s.runner.runTurn(USER, { type: 'tick' })
    expect(res.toolCalls.find((c) => c.tool === 'people_search_opt_out')?.ok).toBe(false)
    expect(s.browser.calls).toHaveLength(1) // no second try on the stronger model
    expect(s.store.listings[0]).toMatchObject({ status: 'manual', needs: 'pick', approved: true })
    const tasks = s.store.tasks.filter((t) => t.kind === 'form_blocked')
    expect(tasks).toHaveLength(1)
    expect(tasks[0]!.title).toBe('Which BeenVerified record is yours?')
    expect(s.store.events.find((e) => e.kind === 'ps_pick_unconfirmed')).toMatchObject({ data: { reason: 'mismatch', submitted: true } })
    // When the form went out is kept, so the confirmation email is recognised as this listing's and not the next one's.
    expect(s.store.listings[0]).toMatchObject({ submittedAt: T0, confirmMailAt: null })
    // Its confirmation email will not be opened: the listing does not wait for mail.
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(1)
    const mid = s.store.deliverPeopleSearch(USER, s.store.listings[0]!.id, inbound({ from: 'no-reply@beenverified.com', to: 'jordan.k7x2@mail.test', subject: 'Confirm', text: 'https://www.beenverified.com/optout/confirm?t=1' }))
    s.model.queue(call('read_inbox'), call('open_people_search_link', { messageId: mid, url: 'https://www.beenverified.com/optout/confirm?t=1' }))
    const asked = s.model.requests.length
    const after = await s.runner.runTurn(USER, { type: 'inbound', messageId: mid })
    // Closed by code, unopened, before any model is asked: nothing else is due, so none runs at all.
    expect(after.toolCalls).toEqual([])
    expect(s.model.requests.length).toBe(asked)
    expect(s.browser.calls).toHaveLength(1)
    expect(await s.store.unhandledInbound(USER)).toEqual([])
    expect(s.store.events.filter((e) => e.kind === 'ps_mail_closed')).toHaveLength(1)
    // The card says a request went out and may concern somebody else, not that Sepia stopped in time.
    expect(tasks[0]!.body).toMatch(/Sepia sent BeenVerified's removal form, and afterwards could not confirm/)
    expect(tasks[0]!.body).toMatch(/A request went to BeenVerified, and it may concern another person's record/)
    expect(tasks[0]!.body).not.toMatch(/so it stopped|It will not guess/)
  })

  it('more than one fitting record: the browser stops, nothing is sent, the customer is asked', async () => {
    const { s } = pickSetup(() => ({ outcome: 'blocked', picked: null, fitting: 2, notes: 'Two John Smiths, 36, in Columbus.' }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(1)
    expect(s.store.listings[0]).toMatchObject({ status: 'manual', needs: 'pick' })
    expect(s.store.events.find((e) => e.kind === 'ps_pick_unconfirmed')).toMatchObject({ data: { reason: 'ambiguous', submitted: false } })
    expect(s.store.events.find((e) => e.kind === 'ps_pick_unconfirmed')!.summary).toMatch(/Nothing was sent/)
  })

  it('a listing that shows no age is checked against the birth year the person gave, which is never sent along', async () => {
    const chosen = { url: null, name: 'John Smith', age: 36, locations: ['Dayton, OH'], relatives: ['Mary Smith'] }
    const run = async (birthYear?: number) => {
      const s = setup({ fill: () => ({ outcome: 'submitted', picked: chosen, fitting: 1 }) })
      s.store.modes.set(USER, 'auto')
      if (birthYear) s.store.hints.set(USER, { birthYear })
      const id = s.store.addListing(USER, { siteId: 'beenverified', status: 'confirmed', approved: true, ...mine, age: null })
      s.model.queue(call('people_search_opt_out', { listingId: id }))
      await s.runner.runTurn(USER, { type: 'tick' })
      return s
    }
    // Nothing tells the chosen record from a relative's: stop and ask.
    expect((await run()).store.listings[0]).toMatchObject({ status: 'manual', needs: 'pick' })
    // With the birth year the age of the chosen record fits. T0 is 2027: born 1991 is 36.
    const s = await run(1991)
    expect(s.store.listings[0]).toMatchObject({ status: 'awaiting_email' })
    expect(JSON.stringify(s.browser.calls[0])).not.toMatch(/1991|"age"/)
    expect((await run(1956)).store.listings[0]).toMatchObject({ status: 'manual', needs: 'pick' }) // the record is 36, the customer 71
  })

  it('a run that did not give the form the listing link and does not say what it chose does not count', async () => {
    const { s } = pickSetup(() => ({ outcome: 'submitted', typedKeys: ['firstName', 'lastName', 'email'] }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.store.listings[0]).toMatchObject({ status: 'manual', needs: 'pick' })
    expect(s.store.events.find((e) => e.kind === 'ps_pick_unconfirmed')).toMatchObject({ data: { reason: 'not_reported' } })
    expect(s.store.tasks.find((t) => t.kind === 'form_blocked')!.body).toMatch(/could not confirm/)
  })

  it('the same on a site where nobody has checked how the form works, which is most of them', async () => {
    const site = getSite('thatsthem')!
    expect(site.needsListingUrl).toBe('unknown')
    const s = setup({ fill: () => ({ outcome: 'submitted', typedKeys: ['firstName', 'lastName', 'email'] }) })
    s.store.modes.set(USER, 'approve')
    const id = s.store.addListing(USER, { siteId: site.id, status: 'confirmed', approved: true, ...mine, listingUrl: 'https://thatsthem.com/name/John-Smith/1' })
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    const res = await s.runner.runTurn(USER, { type: 'user', note: 'go' })
    expect(res.toolCalls.find((c) => c.tool === 'people_search_opt_out')?.ok).toBe(false)
    expect(s.store.listings[0]).toMatchObject({ status: 'manual', needs: 'pick' })
  })

  it('a link the model only repeats back does not count, on any site', async () => {
    const { s } = pickSetup(() => ({ outcome: 'submitted', typedKeys: [], picked: { url: mine.listingUrl, name: 'John Smith', age: 36, locations: [], relatives: [] }, pickedOnPage: false, fitting: 1 }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.store.listings[0]).toMatchObject({ status: 'manual', needs: 'pick' })
    expect(s.store.events.find((e) => e.kind === 'ps_pick_unconfirmed')).toMatchObject({ data: { reason: 'mismatch', submitted: true } })
  })

  it('what the form was told is remembered: the link typed, or only an email address', async () => {
    const typed = pickSetup(() => ({ outcome: 'submitted' })).s // the fake types every value, the link too
    await typed.runner.runTurn(USER, { type: 'tick' })
    expect(typed.store.listings[0]).toMatchObject({ status: 'awaiting_email', recordKnown: true })
    expect(typed.store.events.find((e) => e.kind === 'ps_opt_out_submitted')).toMatchObject({ data: { pick: 'typed_url' } })
    const emailOnly = pickSetup(() => ({ outcome: 'submitted', typedKeys: ['email'], sameNameShown: 0 })).s
    await emailOnly.runner.runTurn(USER, { type: 'tick' })
    expect(emailOnly.store.listings[0]).toMatchObject({ status: 'awaiting_email', recordKnown: false })
  })
})

describe('people-search confirmation email', () => {
  function awaiting() {
    const s = setup()
    s.store.modes.set(USER, 'auto')
    const id = withListing(s, { status: 'awaiting_email' })
    const good = 'https://www.spokeo.com/optout/confirm?token=abc123'
    const mail = inbound({ from: 'no-reply@spokeo.com', to: 'jordan.k7x2@mail.test', subject: 'Confirm your opt out', text: `Click to confirm: ${good}\nNot you? https://evil.example/phish\nPrivacy: http://www.spokeo.com/privacy` })
    const mid = s.store.deliverPeopleSearch(USER, id, mail)
    return { s, id, mid, good }
  }

  it('the agent opens only the site link from that email, finishes the removal with the same minimal values, and records it', async () => {
    const { s, id, mid, good } = awaiting()
    s.model.queue(
      call('read_inbox'),
      (view) => {
        const shown = view.lastResults.join()
        expect(shown).toContain(good)
        expect(shown).not.toMatch(/Links you may open:[\s\S]*evil\.example/)
        return call('record_reply', { messageId: mid, kind: 'opted_out', quote: 'Click to confirm' })
      },
      call('open_people_search_link', { messageId: mid, url: 'https://evil.example/phish' }),
      call('open_people_search_link', { messageId: mid, url: 'https://www.spokeo.com/somewhere-else' }),
      call('open_people_search_link', { messageId: mid, url: good }),
    )
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: mid })
    expect(res.toolCalls.map((c) => [c.tool, c.ok])).toEqual([
      ['read_inbox', true],
      ['record_reply', false],
      ['open_people_search_link', false],
      ['open_people_search_link', false],
      ['open_people_search_link', true],
    ])
    expect(s.browser.calls).toEqual([expect.objectContaining({ url: good, values: expect.objectContaining({ listingUrl: SPOKEO_LISTING, email: 'jordan.k7x2@mail.test' }) })])
    expect(s.store.listings.find((l) => l.id === id)).toMatchObject({ status: 'opted_out' })
    expect((await s.store.unhandledInbound(USER)).map((m) => m.id)).not.toContain(mid)
  })

  it('refuses when no opt-out is pending on that site any more', async () => {
    const { s, id, mid, good } = awaiting()
    s.model.queue(call('read_inbox'), () => {
      void s.store.setListingStatus!(USER, id, 'opted_out')
      return call('open_people_search_link', { messageId: mid, url: good })
    })
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: mid })
    expect(res.toolCalls.at(-1)).toMatchObject({ tool: 'open_people_search_link', ok: false })
    expect(s.browser.calls).toEqual([])
  })

  it('the page behind the link is checked like the opt-out: a different person there stops it', async () => {
    const { s, id, mid, good } = awaiting()
    s.browser.script = () => ({ outcome: 'submitted', picked: { url: null, name: 'Jordan Lee', age: 70, locations: ['Reno, NV'], relatives: [] }, fitting: 1 })
    s.store.listings[0]!.age = 38
    s.store.listings[0]!.locations = ['Oakland, CA']
    s.model.queue(call('read_inbox'), call('open_people_search_link', { messageId: mid, url: good }))
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: mid })
    expect(res.toolCalls.at(-1)).toMatchObject({ tool: 'open_people_search_link', ok: false })
    expect(s.browser.calls[0]!.identify).toMatchObject({ name: 'Jordan Lee', age: '38' })
    expect(s.store.listings.find((l) => l.id === id)).toMatchObject({ status: 'manual', needs: 'pick' })
  })

  it('"Not me" after the form was sent: the email is closed and its link is never opened', async () => {
    const { s, id, mid, good } = awaiting()
    s.store.listings.find((l) => l.id === id)!.approved = false
    s.model.queue(call('read_inbox'), call('open_people_search_link', { messageId: mid, url: good }))
    const res = await s.runner.runTurn(USER, { type: 'inbound', messageId: mid })
    // Closed by code before any model is asked: the link never reaches one.
    expect(res.toolCalls).toEqual([])
    expect(s.model.requests).toHaveLength(0)
    expect(s.browser.calls).toEqual([])
    expect(await s.store.unhandledInbound(USER)).toEqual([])
    expect(s.store.events.filter((e) => e.kind === 'ps_mail_closed')).toHaveLength(1)

    // Said between reading the inbox and opening the link: the link tool refuses on its own.
    const late = awaiting()
    late.s.model.queue(call('read_inbox'), () => {
      late.s.store.listings.find((l) => l.id === late.id)!.approved = false
      return call('open_people_search_link', { messageId: late.mid, url: late.good })
    })
    const refused = await late.s.runner.runTurn(USER, { type: 'inbound', messageId: late.mid })
    expect(refused.toolCalls.at(-1)).toMatchObject({ tool: 'open_people_search_link', ok: false })
    expect(late.s.browser.calls).toEqual([])
  })

  it('a link page that simply confirms counts; one that lists several people, or names one after an email-only form, does not', async () => {
    const run = async (seen: Partial<FillResult>, recordKnown: boolean, pickChecked = true) => {
      const { s, id, mid, good } = awaiting()
      Object.assign(s.store.listings[0]!, { recordKnown, pickChecked })
      s.browser.script = () => ({ outcome: 'submitted', typedKeys: [], ...seen })
      s.model.queue(call('read_inbox'), call('open_people_search_link', { messageId: mid, url: good }))
      await s.runner.runTurn(USER, { type: 'inbound', messageId: mid })
      return s.store.listings.find((l) => l.id === id)!
    }
    expect(await run({ sameNameShown: 0 }, false)).toMatchObject({ status: 'opted_out' })
    expect(await run({ sameNameShown: 1 }, true)).toMatchObject({ status: 'opted_out' })
    expect(await run({ sameNameShown: 1 }, false)).toMatchObject({ status: 'manual', needs: 'pick' })
    expect(await run({ sameNameShown: 2 }, true)).toMatchObject({ status: 'manual', needs: 'pick' })
    // A page that names nobody proves nothing about a form whose choice of record was never checked.
    expect(await run({ sameNameShown: 0 }, false, false)).toMatchObject({ status: 'manual', needs: 'pick' })
    // The shape the real service returns when code read a page that simply confirms (no agent ran, no steps).
    const service = { steps: 0, picked: null, fitting: 0, pickedOnPage: false, typedKeys: [], otherRecordClicks: 0, sameNameShown: 0 }
    expect(await run(service, true)).toMatchObject({ status: 'opted_out' })
    // And what it returned before it kept the page it read: "not known" must never pass as "nobody was named".
    expect(await run({ ...service, sameNameShown: null }, true)).toMatchObject({ status: 'manual', needs: 'pick' })
  })

  it('a form whose page did not confirm it is checked too, so its confirmation link cannot count a record nobody checked', async () => {
    // The form listed people, the run chose one and pressed the button, and the page confirmed nothing. Nothing shows
    // which record it acted on: the listing stops here, although only "unconfirmed", and waits for no email.
    const unchecked = setup({ fill: () => ({ outcome: 'unconfirmed', submitPressed: true, typedKeys: ['fullName', 'email'], sameNameShown: 3 }) })
    unchecked.store.modes.set(USER, 'auto')
    const id = withListing(unchecked)
    unchecked.model.queue(call('people_search_opt_out', { listingId: id }))
    const res = await unchecked.runner.runTurn(USER, { type: 'tick' })
    expect(res.toolCalls.at(-1)).toMatchObject({ tool: 'people_search_opt_out', ok: false })
    expect(unchecked.browser.calls).toHaveLength(1)
    expect(unchecked.store.listings[0]).toMatchObject({ status: 'manual', needs: 'pick', submittedAt: T0 })
    expect(unchecked.store.events.find((e) => e.kind === 'ps_pick_unconfirmed')).toMatchObject({ data: { reason: 'not_reported', submitted: true } })
    expect(unchecked.store.tasks.map((t) => t.title)).toEqual(['Which Spokeo record is yours?'])
    expect(unchecked.store.tasks[0]!.body).toMatch(/A request went to Spokeo, and it may concern another person's record/)
    // Its email is closed unopened.
    const link = 'https://www.spokeo.com/optout/confirm?token=zzz'
    const mid = unchecked.store.deliverPeopleSearch(USER, id, inbound({ from: 'no-reply@spokeo.com', to: 'jordan.k7x2@mail.test', subject: 'Confirm your opt out', text: `Click to confirm: ${link}` }))
    unchecked.model.queue(call('read_inbox'), call('open_people_search_link', { messageId: mid, url: link }))
    await unchecked.runner.runTurn(USER, { type: 'inbound', messageId: mid })
    expect(unchecked.browser.calls).toHaveLength(1)
    expect(unchecked.store.listings[0]).toMatchObject({ status: 'manual', needs: 'pick' })

    // The same unconfirmed form, but the listing's link was typed into it: the check passes, it waits for the email,
    // and a link page that only says "confirmed" then counts.
    const typed = setup({ fill: (req) => (req.kind === 'confirm' ? { outcome: 'submitted', typedKeys: [], sameNameShown: 0 } : { outcome: 'unconfirmed', submitPressed: true }) })
    typed.store.modes.set(USER, 'auto')
    const tid = withListing(typed)
    typed.model.queue(call('people_search_opt_out', { listingId: tid }))
    await typed.runner.runTurn(USER, { type: 'tick' })
    expect(typed.store.listings[0]).toMatchObject({ status: 'awaiting_email', recordKnown: true, pickChecked: true })
    const tmid = typed.store.deliverPeopleSearch(USER, tid, inbound({ from: 'no-reply@spokeo.com', to: 'jordan.k7x2@mail.test', subject: 'Confirm your opt out', text: `Click to confirm: ${link}` }))
    typed.model.queue(call('read_inbox'), call('open_people_search_link', { messageId: tmid, url: link }))
    await typed.runner.runTurn(USER, { type: 'inbound', messageId: tmid })
    expect(typed.store.listings[0]).toMatchObject({ status: 'opted_out' })
  })

  it('mail for a listing that no longer waits, or with no link we may open, is closed and written down, not skipped forever', async () => {
    const { s, id, mid } = awaiting()
    const noLink = s.store.deliverPeopleSearch(USER, id, inbound({ from: 'no-reply@spokeo.com', to: 'jordan.k7x2@mail.test', subject: 'We got your request', text: 'Thanks. Track it at https://tracking.example/x' }))
    s.model.queue(call('read_inbox'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: noLink })
    expect((await s.store.unhandledInbound(USER)).map((m) => m.id)).toEqual([mid]) // the one with a real link stays
    expect(s.store.events.filter((e) => e.kind === 'ps_mail_closed').map((e) => e.summary)).toEqual([expect.stringMatching(/no link on the site's own domains/)])

    await s.store.setListingStatus!(USER, id, 'opted_out')
    s.model.queue(call('read_inbox'))
    await s.runner.runTurn(USER, { type: 'user', note: 'check' })
    expect(await s.store.unhandledInbound(USER)).toEqual([])
    expect(s.store.events.filter((e) => e.kind === 'ps_mail_closed')).toHaveLength(2)
  })

  it('people-search mail is never set aside as unverified nor shown to the second-opinion pass', async () => {
    const { s } = awaiting()
    s.model.queue(call('read_inbox'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: 'x' })
    expect(s.store.tasks.filter((t) => t.kind === 'unclear_reply')).toEqual([])
    void DAY
  })
})

describe('self mode, before the first letters are approved', () => {
  // Mail can start a turn then. Nothing was signed, so an opt-out waits for the approval like the letters do.
  it.each([['self', 0], ['cloud', 1]] as const)('MODE=%s: opt-outs submitted by such a turn: %i', async (MODE, sent) => {
    const s = setup({ env: { MODE } })
    s.store.modes.set(USER, 'approve')
    const id = withListing(s)
    s.model.queue(call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'user', note: 'go' })
    expect(s.browser.calls).toHaveLength(sent)
    if (!sent) expect(s.store.listings[0]).toMatchObject({ status: 'confirmed', attempts: 0 })
  })
})
