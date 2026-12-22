// Whose name may be searched and removed (apps/api/src/identity.ts): the legal name locks once signed or searched and
// changes only with a new signature; a dependent needs the stored statement of the adult who added them; one account
// cannot have many different names searched; removal needs a signature that names the profile as it is now. No network.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PROFILE_HEADER, type Household, type Me, type PeopleSearchReport } from '@sepia/contracts'
import { createFakeBrowser } from '@sepia/agent/testing'
import { transition } from '@sepia/core'
import { allowRemoval, allowSearch, ATTESTATION_TEXT, NAME_CHANGE_INTERVAL_MS, namesPerYear } from '../src/identity.ts'
import { startScan } from '../src/people-search.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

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

  it('the first scan locks the name: the profile form keeps working for everything else, but not for another name', async () => {
    expect((await scanNow()).status).toBe(200)
    expect((await h.deps.store.listListings(me)).map((l) => l.siteId)).toEqual(['spokeo'])
    const refused = await profile('Morgan Stranger')
    expect(refused.status).toBe(409)
    expect(refused.json).toMatchObject({ error: 'name_locked' })
    expect((await h.deps.store.getCustomer(me))!.legalName).toBe('Alex Quillfeather')
    // The same name (spacing and case aside) with a new city is an ordinary edit.
    expect((await profile('alex  quillfeather', { city: 'Dayton' })).status).toBe(200)
    expect((await h.deps.store.getCustomer(me))!.city).toBe('Dayton')
  })

  it('removal needs a signature, and the signature has to name the profile as it is now', async () => {
    const [listing] = await h.deps.store.listListings(me)
    const early = await h.call('POST', `/api/people-search/listings/${listing!.id}/confirm`, { isMe: true })
    expect(early.status).toBe(403)
    expect(early.json).toMatchObject({ error: 'authorization_required' })
    expect((await h.deps.store.getListing(me, listing!.id))!).toMatchObject({ status: 'found', approved: false })
    expect((await allowRemoval(h.deps, me)).ok).toBe(false)

    expect((await h.call('POST', '/api/onboarding/authorize', { signedName: 'Alex Quillfeather', agree: true })).status).toBe(200)
    expect((await allowRemoval(h.deps, me)).ok).toBe(true)
    expect((await h.call('POST', `/api/people-search/listings/${listing!.id}/confirm`, { isMe: true })).status).toBe(200)
    expect((await h.deps.store.getListing(me, listing!.id))!).toMatchObject({ status: 'confirmed', approved: true })
    // A signature that names somebody else (however the row came to differ) does not carry over.
    const signed = (await h.deps.store.getCustomer(me))!.authorization!
    await h.deps.store.updateCustomer(me, { authorization: { ...signed, signedName: 'Morgan Stranger' } })
    expect((await allowRemoval(h.deps, me)).ok).toBe(false)
    await h.deps.store.updateCustomer(me, { authorization: signed })
  })

  it('changing a locked name takes a new signature, deletes what was found under the old name, and is allowed once in 90 days', async () => {
    const change = (body: object) => h.call('POST', '/api/profile/legal-name', body)
    expect((await change({ legalName: 'Alex Rivera', signedName: 'Alex Rivera' })).status).toBe(400) // agree missing
    const wrong = await change({ legalName: 'Alex Rivera', signedName: 'Alex Quillfeather', agree: true })
    expect(wrong.status).toBe(400) // the signature must be the new name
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
    const ok = await change({ legalName: 'Alex Rivera', signedName: 'alex rivera', agree: true })
    expect(ok.json).toMatchObject({ ok: true, changed: true, openRequests: 1, message: expect.stringMatching(/1 request already sent to brokers under the old name stays open/) })
    // Questions and hand-offs about the old name's listings are closed, and no card still describes one.
    // (Read as the app reads them: the table itself holds ciphertext, which would pass this check whatever it hid.)
    const cards = (await h.deps.store.listTasks(me)).filter((t) => [answered.id, open, handOff].includes(t.id))
    expect(cards).toHaveLength(3)
    expect(cards.filter((t) => t.status === 'open')).toEqual([])
    expect(cards.filter((t) => t.id !== handOff).every((t) => !/Quillfeather|Columbus/.test(t.body))).toBe(true)
    const after = (await h.deps.store.getCustomer(me))!
    expect(after.legalName).toBe('Alex Rivera')
    expect(after.authorization).toMatchObject({ signedName: 'alex rivera' })
    expect(after.authorization!.signedAt).toBeGreaterThanOrEqual(before.signedAt)
    expect((await allowRemoval(h.deps, me)).ok).toBe(true)
    // The other name's listings, scans and screenshots are gone: nothing approved under the old name can be acted on.
    expect(await h.deps.store.listListings(me)).toEqual([])
    expect(await h.deps.store.latestScan(me)).toBeNull()
    expect((await h.deps.db.$client`select kind from events where user_id = ${me} and kind = 'legal_name_changed'`).length).toBe(1)

    const again = await change({ legalName: 'Alex Stone', signedName: 'Alex Stone', agree: true })
    expect(again.status).toBe(429)
    expect(again.json).toMatchObject({ error: 'name_change_limit' })
    expect((await h.deps.store.getCustomer(me))!.legalName).toBe('Alex Rivera')
    // Ninety days on it is allowed again.
    await h.deps.store.setNameChangedAt(me, Date.now() - NAME_CHANGE_INTERVAL_MS - 1000)
    expect((await change({ legalName: 'Alex Quillfeather', signedName: 'Alex Quillfeather', agree: true })).json).toMatchObject({ ok: true, changed: true })
    expect((await change({ legalName: 'Alex Quillfeather', signedName: 'Alex Quillfeather', agree: true })).json).toEqual({ ok: true, changed: false })
  })

  it('a dependent is searched only on the stored statement of the adult who added them, kept exactly as shown', async () => {
    await h.call('POST', '/api/household', { name: 'Home' })
    const shown = "I am Sam's parent or legal guardian, and I have the legal right to ask companies to delete Sam's personal information on their behalf. I understand Sepia will act in Sam's name based on this statement, and that making it falsely may be unlawful."
    const hh = (await h.call<Household>('POST', '/api/household/dependents', { legalName: 'Sam Quillfeather', relationship: 'child', attest: true, statement: shown })).json
    const sam = hh.members.find((m) => m.kind === 'dependent')!.profileId
    const stored = (await h.deps.store.getAttestation(sam))!
    expect(stored).toMatchObject({ byUserId: me, relationship: 'child', text: shown })
    expect((await h.call('GET', '/api/profile/attestation', undefined, as(sam))).json).toMatchObject({ text: shown, relationship: 'child' })
    expect((await h.call('GET', '/api/profile/attestation')).status).toBe(404) // the account holder vouches for nobody but acts for themselves

    // A client that does not send the words gets the server's own, which it can fetch to show.
    const hh2 = (await h.call<Household>('POST', '/api/household/dependents', { legalName: 'Pat Quillfeather', relationship: 'managed_adult', attest: true })).json
    const pat = hh2.members.filter((m) => m.kind === 'dependent').map((m) => m.profileId).find((p) => p !== sam)!
    expect((await h.deps.store.getAttestation(pat))!.text).toBe(ATTESTATION_TEXT.managed_adult)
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
    expect((await h.call('POST', '/api/onboarding/authorize', { signedName: 'Alex Quillfeather', agree: true }, as(sam))).status).toBe(200)
    expect((await allowRemoval(h.deps, sam)).ok).toBe(true)
    // Deleting the dependent deletes the statement with it.
    expect((await h.call('DELETE', `/api/household/members/${sam}?purge=1`, { confirm: 'DELETE' })).status).toBe(200)
    expect(await h.deps.store.getAttestation(sam)).toBeNull()
  })

  it('one account cannot have name after name searched: dependents count on the adult who vouched for them', async () => {
    expect(namesPerYear({})).toBe(6)
    expect(namesPerYear({ PEOPLE_SEARCH_NAMES_PER_YEAR: 'lots' })).toBe(6)
    await h.deps.db.$client`delete from people_search_names`
    // Own name: counted once however often it is searched.
    expect((await allowSearch(h.deps, me)).ok).toBe(true)
    expect((await allowSearch(h.deps, me)).ok).toBe(true)
    const add = async (legalName: string) => {
      const hh = (await h.call<Household>('POST', '/api/household/dependents', { legalName, relationship: 'managed_adult', attest: true })).json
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
      // An authorization on file (kept from a hosted account, say) is not wiped by the name-change route.
      const signed = { signedName: 'Jordan T. Person', signedAt: 1, ip: null, userAgent: null, version: 'v1' }
      await h.deps.store.updateCustomer(me, { authorization: signed })
      expect((await h.call('POST', '/api/profile/legal-name', { legalName: 'Jordan Person', signedName: 'Jordan Person', agree: true })).json).toMatchObject({ ok: true, changed: true })
      expect(await h.deps.store.getCustomer(me)).toMatchObject({ legalName: 'Jordan Person', authorization: signed })
    } finally {
      await h.close()
    }
  })
})
