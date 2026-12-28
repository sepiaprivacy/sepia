// Whose name may be searched and removed (apps/api/src/identity.ts): the legal name locks once signed or searched and
// changes only with a new signature; a dependent needs the stored statement of the adult who added them; one account
// cannot have many different names searched; removal needs a signature that names the profile as it is now. No network.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PROFILE_HEADER, type Household, type Me, type PeopleSearchReport } from '@sepia/contracts'
import { createFakeBrowser } from '@sepia/agent/testing'
import { transition } from '@sepia/core'
import { allowRemoval, allowSearch, ATTESTATION_TEXT, ATTESTATION_VERSION, namesPerYear } from '../src/identity.ts'
import { startScan } from '../src/people-search.ts'
import { DATABASE_URL, eventsOf, setup, type Harness } from './helpers.ts'

const as = (profileId: string) => ({ [PROFILE_HEADER]: profileId })
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex').toString('base64')
const SPOKEO = 'https://www.spokeo.com/Alex-Quillfeather/Ohio/Columbus/p1'

describe.skipIf(!DATABASE_URL)('identity: whose name may be searched and removed', () => {
  let h: Harness
  let me = ''
  const browser = createFakeBrowser(undefined, (req) =>
    req.url.startsWith('https://www.spokeo.com/') ? { outcome: 'found', candidates: [{ listingUrl: SPOKEO, name: 'Alex Quillfeather', age: null, locations: ['Columbus, OH'], relatives: [], phones: [], screenshot: PNG }] } : { outcome: 'none' },
  )
  const profile = (legalName: string, over: object = {}) => h.call('POST', '/api/onboarding/profile', { legalName, jurisdiction: 'us-ca', city: 'Columbus', region: 'OH', ...over })
  const scanNow = async (headers: Record<string, string> = {}) => {
    const res = await h.call<PeopleSearchReport>('POST', '/api/people-search/scan', undefined, headers)
    for (let i = 0; i < 100 && res.status === 200; i++) {
      await h.deps.jobs.drain('people-search-scan')
      if ((await h.call<PeopleSearchReport>('GET', '/api/people-search', undefined, headers)).json.scan?.status !== 'running') break
      await new Promise((r) => setTimeout(r, 100))
    }
    return res
  }

  beforeAll(async () => {
    h = await setup('dev', { browser, env: { PEOPLE_SEARCH_RETRY_DELAY_MS: '0', PEOPLE_SEARCH_MODE: 'approve', PEOPLE_SEARCH_NAMES_PER_YEAR: '3' } })
    await h.signIn('alex@example.com')
    me = (await h.call<Me>('GET', '/api/me')).json.user!.id
  })
  afterAll(async () => {
    await h?.close()
  })

  it('before anything is signed or searched the name can still be corrected', async () => {
    expect((await profile('Alex Quilfeather')).status).toBe(200)
    expect((await profile('Alex Quillfeather')).status).toBe(200)
    expect((await h.deps.store.getCustomer(me))!.legalName).toBe('Alex Quillfeather')
  })

  it('after the first scan the profile form keeps working: the same name with a new city is an ordinary edit', async () => {
    expect((await scanNow()).status).toBe(200)
    expect((await h.deps.store.listListings(me)).map((l) => l.siteId)).toEqual(['spokeo'])
    // The same name (spacing and case aside) with a new city is an ordinary edit, not a name change.
    expect((await profile('Alex  Quillfeather', { city: 'Dayton' })).status).toBe(200)
    expect((await h.deps.store.getCustomer(me))!).toMatchObject({ legalName: 'Alex Quillfeather', city: 'Dayton' })
    expect((await h.deps.store.listListings(me)).map((l) => l.status)).toEqual(['found'])
  })

  it('"that is me" before anything is signed is kept and waits; removal needs a signature that names the profile as it is now', async () => {
    const [listing] = await h.deps.store.listListings(me)
    const confirm = () => h.call('POST', `/api/people-search/listings/${listing!.id}/confirm`, { isMe: true })
    const turns = h.agent.calls.length
    // The audit runs before the signature: the answer is taken, and nothing is asked of the site.
    expect((await confirm()).status).toBe(200)
    expect((await h.deps.store.getListing(me, listing!.id))!).toMatchObject({ status: 'confirmed', approved: true })
    expect((await eventsOf(h, me, 'ps_listing_confirmed')).at(-1)!.summary).toMatch(/once you sign the authorization/)
    expect((await allowRemoval(h.deps, me)).ok).toBe(false)
    expect(h.agent.calls.length).toBe(turns)

    expect((await h.authorize('Alex Quillfeather')).status).toBe(200)
    expect((await allowRemoval(h.deps, me)).ok).toBe(true)
    // A signature that names somebody else (however the row came to differ) does not carry over: nothing is removed
    // on it, and a new "that is me" is refused instead of looking like consent.
    const signed = (await h.deps.store.getCustomer(me))!.authorization!
    await h.deps.store.updateCustomer(me, { authorization: { ...signed, signedName: 'Morgan Stranger' } })
    expect((await allowRemoval(h.deps, me)).ok).toBe(false)
    await h.deps.store.reopenListing(me, listing!.id, [])
    const refused = await confirm()
    expect(refused.status).toBe(403)
    expect(refused.json).toMatchObject({ error: 'authorization_required' })
    expect((await h.deps.store.getListing(me, listing!.id))!).toMatchObject({ status: 'found', approved: false })
    await h.deps.store.updateCustomer(me, { authorization: signed })
    expect((await confirm()).status).toBe(200)
    expect((await h.deps.store.getListing(me, listing!.id))!).toMatchObject({ status: 'confirmed', approved: true })
  })

  it('changing a signed name takes a new signature on the text for the new name, puts what was found under the old name back to not confirmed, and is allowed only a few times', async () => {
    const textFor = async (legalName: string) => (await h.call<{ textHash: string }>('POST', '/api/authorization/preview', { legalName })).json.textHash
    const change = async (legalName: string, signedName?: string) => h.call('POST', '/api/profile/name', { legalName, ...(signedName ? { signedName, agree: true, textHash: await textFor(legalName) } : {}) })
    // The profile form does not change a signed name, and the name route does not without a signature.
    expect((await profile('Alex Rivera')).json).toMatchObject({ error: 'name_locked' })
    expect((await change('Alex Rivera')).json).toMatchObject({ error: 'name_locked' })
    // The signature must be the new name.
    expect((await change('Alex Rivera', 'Alex Quillfeather')).status).toBe(400)
    expect((await h.deps.store.getCustomer(me))!.legalName).toBe('Alex Quillfeather')
    expect((await h.deps.store.listListings(me)).length).toBe(1)

    // An open question about a listing found under the old name, and one already answered: both still describe it.
    const [found] = await h.deps.store.listListings(me)
    const answered = (await h.deps.store.listTasks(me)).find((t) => t.kind === 'confirm_listing')!
    const open = await h.deps.store.addTask(me, { ref: null, kind: 'confirm_listing', title: 'Is this you on Spokeo?', body: 'Spokeo lists Alex Quillfeather, 41 (Columbus, OH).', options: ['Yes, that is me', 'Not me'] })
    const handOff = await h.deps.store.addTask(me, { ref: null, kind: 'form_blocked', title: 'Which Spokeo record is yours?', body: 'Open the site.', options: ['I did it'] })
    await h.deps.store.setListingTask(me, found!.id, handOff)
    // A letter already with a broker under the old name.
    const draft = (await h.deps.store.listRequests(me)).find((r) => r.state === 'draft' && r.channel === 'email')!
    await h.deps.store.saveRequest(me, transition(draft, { type: 'sent', at: Date.now() }).request)

    const before = (await h.deps.store.getCustomer(me))!.authorization!
    expect((await change('Alex Rivera', 'alex rivera')).status).toBe(200)
    // Questions and hand-offs about the old name's listings are closed, and no card still describes one.
    // (Read as the app reads them: the table itself holds ciphertext, which would pass this check whatever it hid.)
    const cards = (await h.deps.store.listTasks(me)).filter((t) => [answered.id, open, handOff].includes(t.id))
    expect(cards).toHaveLength(3)
    expect(cards.filter((t) => t.status === 'open')).toEqual([])
    expect(cards.filter((t) => t.id !== handOff).every((t) => !/Quillfeather|Columbus/.test(t.body))).toBe(true)
    const after = (await h.deps.store.getCustomer(me))!
    expect(after.legalName).toBe('Alex Rivera')
    expect(after.authorization).toMatchObject({ signedName: 'alex rivera', text: expect.stringContaining('Alex Rivera') })
    expect(after.authorization!.signedAt).toBeGreaterThanOrEqual(before.signedAt)
    expect((await allowRemoval(h.deps, me)).ok).toBe(true)
    // Nothing approved under the old name can be acted on: the listing is back to "found, not confirmed".
    expect((await h.deps.store.listListings(me)).map((l) => ({ status: l.status, approved: l.approved, verdict: l.verdict }))).toEqual([{ status: 'found', approved: false, verdict: 'possible' }])
    // The person is told what happens to letters already out.
    const told = await eventsOf(h, me, 'name_changed')
    expect(told.at(-1)!.summary).toMatch(/signed a new authorization/)
    expect(told.at(-1)!.summary).toMatch(/1 request already sent to brokers under the old name stays open/)

    // Only a few changes in 90 days (NAME_CHANGES_PER_90_DAYS, 2 by default): this profile has had its two.
    expect(told).toHaveLength(2)
    const again = await change('Alex Stone', 'Alex Stone')
    expect(again.status).toBe(429)
    expect(again.json).toMatchObject({ error: 'name_change_limit' })
    expect((await h.deps.store.getCustomer(me))!.legalName).toBe('Alex Rivera')
    // The same name again is no change.
    expect((await change('Alex Rivera')).status).toBe(200)
  })

  it('a dependent is searched only on the stored statement of the adult who added them, and the stored words are the server\'s own', async () => {
    await h.call('POST', '/api/household', { name: 'Home' })
    const hh = (await h.call<Household>('POST', '/api/household/dependents', { legalName: 'Sam Quillfeather', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json
    const sam = hh.members.find((m) => m.kind === 'dependent')!.profileId
    const stored = (await h.deps.store.getAttestation(sam))!
    expect(stored).toMatchObject({ byUserId: me, relationship: 'child', text: ATTESTATION_TEXT.child, version: ATTESTATION_VERSION })
    expect((await h.call('GET', '/api/profile/attestation', undefined, as(sam))).json).toMatchObject({ text: ATTESTATION_TEXT.child, relationship: 'child' })
    expect((await h.call('GET', '/api/profile/attestation')).status).toBe(404) // the account holder vouches for nobody but acts for themselves

    // Words a client sends are never what is kept as "what was agreed to": they are ignored, and the server's stored.
    const own = 'I have no right at all to act for this person, but here are forty characters.'
    const hh2 = (await h.call<Household>('POST', '/api/household/dependents', { legalName: 'Pat Quillfeather', relationship: 'managed_adult', attest: true, statementVersion: ATTESTATION_VERSION, statement: own })).json
    const pat = hh2.members.filter((m) => m.kind === 'dependent').map((m) => m.profileId).find((p) => p !== sam)!
    expect((await h.deps.store.getAttestation(pat))!.text).toBe(ATTESTATION_TEXT.managed_adult)
    // A client that showed another version of the statement, or says nothing about what it showed, adds nobody.
    const before = (await h.call<Household>('GET', '/api/household')).json.members.length
    expect(await h.call('POST', '/api/household/dependents', { legalName: 'Old Words', relationship: 'child', attest: true, statementVersion: '2020-01-01' })).toMatchObject({ status: 409, json: { error: 'attestation_changed' } })
    expect((await h.call('POST', '/api/household/dependents', { legalName: 'No Words', relationship: 'child', attest: true })).status).toBe(400)
    expect((await h.call<Household>('GET', '/api/household')).json.members.length).toBe(before)
    expect((await h.call('GET', '/api/household/attestation')).json.text.child).toBe(ATTESTATION_TEXT.child)

    // No statement on file (a profile from before this rule): nothing is searched and nothing is removed.
    await h.deps.db.$client`delete from dependent_attestations where profile_id = ${pat}`
    expect(await allowSearch(h.deps, pat)).toMatchObject({ ok: false, error: 'attestation_required' })
    expect(await startScan(h.deps, pat, 'scheduled')).toBeNull()
    expect((await scanNow(as(pat))).status).toBe(403)
    expect((await allowRemoval(h.deps, pat)).ok).toBe(false)
    // Removal for a dependent: the adult's signature on their behalf, and the statement.
    expect((await allowRemoval(h.deps, sam)).ok).toBe(false)
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Sam Quillfeather', jurisdiction: 'us-ca' }, as(sam))
    // The adult signs with their own legal name, as it is now.
    expect((await h.authorize((await h.deps.store.getCustomer(me))!.legalName!, undefined, as(sam))).status).toBe(200)
    expect((await allowRemoval(h.deps, sam)).ok).toBe(true)
    // Deleting the dependent deletes the statement with it.
    expect((await h.call('DELETE', `/api/household/members/${sam}?purge=1`, { confirm: 'DELETE' })).status).toBe(200)
    expect(await h.deps.store.getAttestation(sam)).toBeNull()
  })

  it('one account cannot have name after name searched: dependents count on the adult who vouched for them', async () => {
    expect(namesPerYear({})).toBe(7)
    // A bigger plan makes room for its own people. That one could be bought changes nothing for anybody else.
    expect([1, 5, 6, 10].map((people) => namesPerYear({}, people))).toEqual([7, 7, 8, 12])
    expect(namesPerYear({ PEOPLE_SEARCH_NAMES_PER_YEAR: '3' }, 10)).toBe(3)
    expect(namesPerYear({ PEOPLE_SEARCH_NAMES_PER_YEAR: 'lots' })).toBe(7)
    await h.deps.db.$client`delete from people_search_names`
    // Own name: counted once however often it is searched.
    expect((await allowSearch(h.deps, me)).ok).toBe(true)
    expect((await allowSearch(h.deps, me)).ok).toBe(true)
    const add = async (legalName: string) => {
      const hh = (await h.call<Household>('POST', '/api/household/dependents', { legalName, relationship: 'managed_adult', attest: true, statementVersion: ATTESTATION_VERSION })).json
      const id = hh.members.filter((m) => m.kind === 'dependent').map((m) => m.profileId).at(-1)!
      return id
    }
    const a = await add('Target One')
    expect((await allowSearch(h.deps, a)).ok).toBe(true)
    // Swap the person: delete the dependent, add another name. The seat is free again; the count is not.
    await h.call('DELETE', `/api/household/members/${a}?purge=1`, { confirm: 'DELETE' })
    const b = await add('Target Two')
    expect((await allowSearch(h.deps, b)).ok).toBe(true)
    await h.call('DELETE', `/api/household/members/${b}?purge=1`, { confirm: 'DELETE' })
    const c = await add('Target Three')
    const refused = await allowSearch(h.deps, c)
    expect(refused).toMatchObject({ ok: false, status: 429, error: 'name_limit' })
    expect(await startScan(h.deps, c, 'scheduled')).toBeNull()
    expect((await scanNow(as(c))).status).toBe(429)
    expect(browser.searches.some((s) => s.inputs.fullName === 'Target Three')).toBe(false)
    // Names already searched stay searchable.
    expect((await allowSearch(h.deps, me)).ok).toBe(true)
    // Only a keyed hash of each name is kept, for a year.
    const rows = await h.deps.db.$client`select name_key from people_search_names`
    expect(rows.length).toBe(3)
    expect(rows.every((r) => !/target|quill/i.test(String(r.name_key)))).toBe(true)
    expect(await h.deps.store.forgetOldNames(Date.now() - 366 * 86_400_000)).toBe(0)
    expect(await h.deps.store.forgetOldNames(Date.now() + 1000)).toBe(3)
    expect((await allowSearch(h.deps, c)).ok).toBe(true)
  })

  it('"other names" are searched like the legal name, so they must be the same person\'s and they count against the account', async () => {
    await h.deps.db.$client`delete from people_search_names`
    const legal = (await h.deps.store.getCustomer(me))!.legalName!
    const [first, last] = [legal.split(' ')[0]!, legal.split(' ').at(-1)!]
    expect((await allowSearch(h.deps, me)).ok).toBe(true) // the legal name: 1 of the 3 this account may have searched
    const save = (otherNames: string[] | null) => h.call('POST', '/api/people-search/hints', { otherNames })
    const counted = async () => (await h.deps.db.$client`select 1 from people_search_names`).length
    await save(null)

    // Somebody else's name is not an "other name": refused, nothing saved, nothing counted. Nine in a row change nothing.
    expect(await save(['Target Person'])).toMatchObject({ status: 400, json: { error: 'other_name_unrelated', message: expect.stringMatching(/shares neither the first name nor the surname/) } })
    for (const x of 'ABCDEFGHI') expect((await save([`Target Person${x}`])).status).toBe(400)
    expect((await h.deps.store.getSearchHints(me)).otherNames ?? []).toEqual([])
    expect(await counted()).toBe(1)
    // One stranger among real names refuses the lot.
    expect((await save([`${first} Marchetti`, 'Target Person'])).status).toBe(400)
    expect(await counted()).toBe(1)

    // A maiden name keeps the first name: accepted, and it is one more name this account has had searched.
    expect((await save([`${first} Marchetti`])).status).toBe(200)
    expect(await counted()).toBe(2)
    expect((await save([`${first} Marchetti`])).status).toBe(200) // saved again: not counted again
    expect(await counted()).toBe(2)
    expect((await save([`${first} Marchetti`, `Lex ${last}`])).status).toBe(200) // keeps the surname
    expect(await counted()).toBe(3)

    // The account's limit holds here too: the next new name is refused, and what was saved stays as it was.
    expect(await save([`${first} Marchetti`, `Lex ${last}`, `${first} Okafor`])).toMatchObject({ status: 429, json: { error: 'name_limit' } })
    expect((await h.deps.store.getSearchHints(me)).otherNames).toEqual([`${first} Marchetti`, `Lex ${last}`])
    expect(await counted()).toBe(3)
    // Other details are saved as before, and are not names.
    expect((await h.call('POST', '/api/people-search/hints', { relatives: ['Riley Stranger'], pastCities: [{ city: 'Reno', region: 'NV' }] })).status).toBe(200)
    expect(await counted()).toBe(3)

    // So no search ever runs for a name that did not pass.
    await h.deps.jobs.drain('people-search-scan')
    await h.deps.db.$client`update people_search_scans set status = 'done' where user_id = ${me} and status in ('queued', 'running')`
    browser.searches.length = 0
    expect((await scanNow()).status).toBe(200)
    const searched = new Set(browser.searches.map((x) => x.inputs.fullName))
    expect([...searched].filter((n) => /Target|Okafor/.test(n))).toEqual([])
    expect(searched.has(`${first} Marchetti`)).toBe(true)

    // A name this account already had searched (the legal name the profile had before a change) may be kept as an
    // other name whatever it shares: it was counted then.
    await h.deps.store.recordSearchedName(me, 'Jamie Formername')
    expect((await save([`${first} Marchetti`, 'Jamie Formername'])).status).toBe(200)
    expect(await counted()).toBe(4)
    await save(null)
    await h.call('POST', '/api/people-search/hints', { relatives: null, pastCities: null })
  })
})

describe.skipIf(!DATABASE_URL)('identity: self-hosted', () => {
  it('one person on their own machine: no lock, no signature, no limit', async () => {
    const h = await setup('self', { browser: createFakeBrowser() })
    try {
      await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Testperson', jurisdiction: 'us-ca' })
      const me = (await h.call<Me>('GET', '/api/me')).json.user!.id
      await h.deps.store.createScan(me, { trigger: 'manual', mode: 'dry_run', sitesTotal: 0 })
      expect((await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan T. Person', jurisdiction: 'us-ca' })).status).toBe(200)
      expect((await allowSearch(h.deps, me)).ok).toBe(true)
      expect((await allowRemoval(h.deps, me)).ok).toBe(true)
      // Their own machine, their own search: any other name, and none is counted.
      expect((await h.call('POST', '/api/people-search/hints', { otherNames: ['Somebody Else', 'Another Name'] })).status).toBe(200)
      expect(await h.deps.db.$client`select 1 from people_search_names`).toHaveLength(0)
      // An authorization on file (kept from a hosted account, say) is not wiped by the name-change route.
      const signed = { signedName: 'Jordan T. Person', signedAt: 1, ip: null, userAgent: null, version: 'v1' }
      await h.deps.store.updateCustomer(me, { authorization: signed })
      expect((await h.call('POST', '/api/profile/name', { legalName: 'Jordan Person' })).status).toBe(200)
      expect(await h.deps.store.getCustomer(me)).toMatchObject({ legalName: 'Jordan Person', authorization: signed })
      // And no count of changes.
      for (const legalName of ['Jordan A', 'Jordan B', 'Jordan C']) expect((await h.call('POST', '/api/profile/name', { legalName })).status).toBe(200)
    } finally {
      await h.close()
    }
  })
})
