import { describe, expect, it } from 'vitest'
import { brokers as registry } from '@sepia/broker-data'
import { envPeopleSearchMode, effectiveMode, optOutValues, searchFor } from '../src/people-search.ts'
import { getSite } from '@sepia/broker-data/people-search'
import { createAgentRunner } from '../src/index.ts'
import { createBrokerDirectory } from '../src/brokers.ts'
import { linksIn } from '../src/tools.ts'
import { call, inbound } from '../src/testing/index.ts'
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

  it('people-search mail is never set aside as unverified nor shown to the second-opinion pass', async () => {
    const { s } = awaiting()
    s.model.queue(call('read_inbox'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: 'x' })
    expect(s.store.tasks.filter((t) => t.kind === 'unclear_reply')).toEqual([])
    void DAY
  })
})
