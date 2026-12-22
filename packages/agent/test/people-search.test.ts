import { describe, expect, it } from 'vitest'
import type { FillResult } from '@sepia/contracts'
import { brokers as registry } from '@sepia/broker-data'
import { checkPick, envPeopleSearchMode, effectiveMode, identifyFacts, optOutValues, searchFor, searchVariants, splitName } from '../src/people-search.ts'
import { getSite } from '@sepia/broker-data/people-search'
import { createAgentRunner } from '../src/index.ts'
import { createBrokerDirectory } from '../src/brokers.ts'
import { linksIn } from '../src/tools.ts'
import { call, inbound, type FillScript } from '../src/testing/index.ts'
import { BROKERS, DAY, setup, T0, USER } from './fixture.ts'

const SPOKEO_LISTING = 'https://www.spokeo.com/Jordan-Lee/California/Oakland/p1234'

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
    const s = searchFor(site, { legalName: 'Jordan A Lee', city: 'Oakland', region: 'California', phone: '510-555-0100' }, { birthYear: 1988 })
    expect(s).toEqual({ url: 'https://www.searchpeoplefree.com/find/jordan-lee/ca/oakland', inputs: { fullName: 'Jordan A Lee', firstName: 'Jordan', lastName: 'Lee', city: 'Oakland', state: 'CA' } })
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
    expect(splitName('Dick Van Dyke')).toEqual({ first: 'Dick', last: 'Van Dyke' })
    expect(optOutValues({ legalName: 'Minh Van Nguyen', replyTo: 'm@mail.test' }, SPOKEO_LISTING)).toMatchObject({ firstName: 'Minh', lastName: 'Nguyen', fullName: 'Minh Van Nguyen' })
    expect(searchFor(getSite('spokeo')!, { legalName: 'John Smith Jr.' })).toEqual({ url: 'https://www.spokeo.com/John-Smith', inputs: { fullName: 'John Smith', firstName: 'John', lastName: 'Smith' } })
    expect(optOutValues({ legalName: 'John Smith Jr.', replyTo: 'j@mail.test' }, SPOKEO_LISTING)).toMatchObject({ firstName: 'John', lastName: 'Smith', fullName: 'John Smith Jr.' })
  })

  it('searches the other names and past cities too, capped, and never the same search twice', () => {
    const person = { legalName: 'Mary Jones', city: 'Austin', region: 'TX' }
    const hints = { otherNames: ['Mary Quillfeather', 'Molly Jones'], pastCities: [{ city: 'Columbus', region: 'OH' }, { city: 'Dayton', region: 'OH' }] }
    const byCity = searchVariants(getSite('searchpeoplefree')!, person, hints)
    expect(byCity.map((v) => v.label)).toEqual(['Mary Jones in Austin, TX', 'Mary Quillfeather in Austin, TX', 'Molly Jones in Austin, TX', 'Mary Jones in Columbus, OH'])
    expect(byCity[3]!.url).toBe('https://www.searchpeoplefree.com/find/mary-jones/oh/columbus')
    expect(searchVariants(getSite('searchpeoplefree')!, person, hints, 1).map((v) => v.label)).toEqual(['Mary Jones in Austin, TX', 'Mary Quillfeather in Austin, TX'])
    // Spokeo's search takes a name only: an old city would be the same search again.
    expect(searchVariants(getSite('spokeo')!, person, hints, 6).map((v) => v.label)).toEqual(['Mary Jones', 'Mary Quillfeather', 'Molly Jones'])
    expect(searchVariants(getSite('spokeo')!, person, {}, 3)).toHaveLength(1)
    expect(searchVariants(getSite('nuwber')!, person, hints)).toEqual([])
    // A surname that can be read two ways is searched both ways, the likelier one first.
    const twoWays = searchVariants(getSite('spokeo')!, { legalName: 'Minh Van Nguyen' }, {}, 3)
    expect(twoWays.map((v) => [v.label, v.url])).toEqual([['Minh Van Nguyen', 'https://www.spokeo.com/Minh-Nguyen'], ['Minh Van Nguyen (surname Van Nguyen)', 'https://www.spokeo.com/Minh-Van%20Nguyen']])
    expect(searchVariants(getSite('spokeo')!, { legalName: 'Minh Van Nguyen' }, {}, 0)).toHaveLength(1)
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
    expect(task.body).toContain('only that site gets it, and only the year')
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

  it('retries with backoff on the stronger model, then hands off after the last round', async () => {
    const s = setup({ env: { BROWSER_MODEL_STRONG: 'vendor/strong-vision' }, fill: () => ({ outcome: 'captcha_failed' }) })
    s.store.modes.set(USER, 'auto')
    const id = withListing(s)
    s.model.always(() => call('people_search_opt_out', { listingId: id }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls.map((c) => c.model)).toEqual([undefined, 'vendor/strong-vision'])
    expect(s.store.listings[0]).toMatchObject({ status: 'confirmed', attempts: 1, retryAt: T0 + 3_600_000 })
    expect(s.store.wakes.some((w) => w.at === T0 + 3_600_000 && w.trigger.type === 'user')).toBe(true)

    // Before the backoff ends nothing is due, so the model is not woken.
    s.advance(30 * 60_000)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(2)

    s.advance(31 * 60_000)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.store.listings[0]).toMatchObject({ attempts: 2 })
    s.advance(6 * 3_600_000 + 1)
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(6)
    expect(s.store.listings[0]).toMatchObject({ status: 'failed', retryAt: null })
    const task = s.store.tasks.find((t) => t.kind === 'form_blocked')!
    expect(task.options).toEqual(['I did it'])
    expect(s.store.siteStats.filter((x) => x.outcome === 'captcha_failed')).toHaveLength(6)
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
  const pickSite = { needsListingUrl: false }
  const urlSite = { needsListingUrl: true }

  it('the browser gets what the listing showed to recognise it, without the phone', () => {
    expect(identifyFacts(mine)).toEqual({ name: 'John Smith', age: '36', places: ['Columbus, OH', 'Dayton, OH'], relatives: ['Mary Smith'] })
    expect(identifyFacts({ name: 'John Smith' })).toEqual({ name: 'John Smith' })
  })

  type Case = [what: string, result: Pick<FillResult, 'picked' | 'fitting'>, site: { needsListingUrl: boolean }, ok: boolean]
  const cases: Case[] = [
    ['the listing\'s own link', { picked: { url: 'https://beenverified.com/people/john-smith/p-1/', name: 'J Smith', age: null, locations: [], relatives: [] }, fitting: 1 }, pickSite, true],
    ['the same person by age, places and a relative', { picked: { url: null, name: 'John Smith', age: 36, locations: ['Dayton, OH'], relatives: ['Mary Smith'] }, fitting: 1 }, pickSite, true],
    ['the father: same name, city, phone and relative, another age', { picked: { url: null, name: 'John Smith', age: 71, locations: ['Columbus, OH'], relatives: ['Mary Smith'] }, fitting: 1 }, pickSite, false],
    ['a namesake in the same city with no age shown', { picked: { url: null, name: 'John Smith', age: null, locations: ['Columbus, OH'], relatives: [] }, fitting: 1 }, pickSite, false],
    ['the wife', { picked: { url: null, name: 'Mary Smith', age: 35, locations: ['Columbus, OH'], relatives: ['John Smith'] }, fitting: 1 }, pickSite, false],
    ['two records fit, even when it chose one that looks right', { picked: { url: null, name: 'John Smith', age: 36, locations: ['Dayton, OH'], relatives: ['Mary Smith'] }, fitting: 2 }, pickSite, false],
    ['a form that makes you choose, and no word on what was chosen', { picked: null, fitting: 0 }, pickSite, false],
    ['a form that takes the listing link: nothing to choose', {}, urlSite, true],
  ]
  it.each(cases)('%s', (_what, result, site, ok) => {
    expect(checkPick(mine, site, result, NOW).ok).toBe(ok)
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
    // Its confirmation email will not be opened: the listing does not wait for mail.
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.browser.calls).toHaveLength(1)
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

  it('a form that makes you choose and a run that does not say what it chose does not count', async () => {
    const { s } = pickSetup(() => ({ outcome: 'submitted' }))
    await s.runner.runTurn(USER, { type: 'tick' })
    expect(s.store.listings[0]).toMatchObject({ status: 'manual', needs: 'pick' })
    expect(s.store.events.find((e) => e.kind === 'ps_pick_unconfirmed')).toMatchObject({ data: { reason: 'not_reported' } })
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
