// Birth details for people-search opt-outs: a site whose opt-out requires a birth year (MyLife) waits on one "add it?"
// task until the person adds it, then resumes; details merge on save; the date of birth is encrypted, exported and
// deleted with the account. No network.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Me, PeopleSearchReport, SearchHintsInput, Task } from '@sepia/contracts'
import { PEOPLE_SEARCH_TURN_NOTE } from '@sepia/agent'
import { unzip } from '../src/zip.ts'
import { DATABASE_URL, eventsOf, setup, signed, type Harness } from './helpers.ts'

const MYLIFE = 'https://www.mylife.com/jordan-testperson/e1234'

describe.skipIf(!DATABASE_URL)('people-search details', () => {
  let h: Harness
  let token = ''
  let me = ''

  beforeAll(async () => {
    h = await setup('dev')
    token = await h.signIn('jordan@example.com')
    me = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Testperson', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
    // Removal is done in the person's name: it needs their signed authorization.
    expect((await h.authorize('Jordan Testperson')).status).toBe(200)
    await h.deps.store.setModeOverride(me, 'approve')
  })
  afterAll(async () => {
    await h?.close()
  })

  const report = async () => (await h.call<PeopleSearchReport>('GET', '/api/people-search')).json
  const tasks = async () => (await h.call<{ tasks: Task[] }>('GET', '/api/dashboard')).json.tasks

  it('a site that requires a birth year the person has not given becomes one "add it?" task, then resumes when added', async () => {
    const scanId = await h.deps.store.createScan(me, { trigger: 'manual', mode: 'approve', sitesTotal: 1 })
    const { listing } = await h.deps.store.upsertListing(me, { siteId: 'mylife', listingUrl: MYLIFE, verdict: 'match', details: { name: 'Jordan Testperson', age: 38, locations: ['Oakland, CA'], relatives: [], phones: [], reasons: ['Name matches.'] }, screenshot: null, scanId, now: Date.now() })
    await h.call('POST', `/api/people-search/listings/${listing.id}/confirm`, { isMe: true })

    const waiting = (await h.deps.store.getListing(me, listing.id))!
    expect(waiting).toMatchObject({ status: 'manual', needs: 'birthYear', approved: true })
    const task = (await tasks()).find((t) => t.kind === 'add_detail')!
    expect(task.title).toBe('MyLife won’t remove you without your birth year. Add it?')
    expect(task.body).toMatch(/only that one gets it, and only the year\. The AI model that fills that form sees it too/)
    expect((await report()).sites.find((s) => s.siteId === 'mylife')?.listings[0]?.needs).toBe('birthYear')

    // Adding something else does not resume it.
    expect((await h.call('POST', '/api/people-search/hints', { relatives: ['Riley Testperson'] })).status).toBe(200)
    expect((await h.deps.store.getListing(me, listing.id))!.status).toBe('manual')

    expect((await h.call('POST', '/api/people-search/hints', { birthYear: 1988 })).status).toBe(200)
    expect(await h.deps.store.getListing(me, listing.id)).toMatchObject({ status: 'confirmed', needs: null })
    expect((await tasks()).some((t) => t.id === task.id)).toBe(false)
    await h.waitForTurn((c) => c.trigger.type === 'user' && c.trigger.note === PEOPLE_SEARCH_TURN_NOTE)
  })

  it('details merge on save: omitted fields keep their value, null clears, a date of birth sets the year', async () => {
    const get = async () => (await h.call<SearchHintsInput>('GET', '/api/people-search/hints')).json
    expect(await get()).toEqual({ relatives: ['Riley Testperson'], birthYear: 1988 })
    await h.call('POST', '/api/people-search/hints', { birthDate: '1987-03-14' })
    expect(await get()).toEqual({ relatives: ['Riley Testperson'], birthYear: 1987, birthDate: '1987-03-14' })
    await h.call('POST', '/api/people-search/hints', { relatives: null })
    expect(await get()).toEqual({ birthYear: 1987, birthDate: '1987-03-14' })
    expect((await h.call('POST', '/api/people-search/hints', { birthDate: '1987-02-30' })).status).toBe(400)
    expect((await h.call('POST', '/api/people-search/hints', { birthDate: '03/14/1987' })).status).toBe(400)
  })

  it('an opt-out stopped because the record could not be confirmed is tried again only when a telling detail is added, and not for ever', async () => {
    const scanId = await h.deps.store.createScan(me, { trigger: 'manual', mode: 'approve', sitesTotal: 1 })
    const { listing } = await h.deps.store.upsertListing(me, { siteId: 'spokeo', listingUrl: 'https://www.spokeo.com/Jordan-Testperson/p77', verdict: 'match', details: { name: 'Jordan Testperson', age: 38, locations: ['Oakland, CA'], relatives: [], phones: [], reasons: [] }, screenshot: null, scanId, now: Date.now() })
    await h.deps.store.approveListing(me, listing.id, true)
    const stop = async (attempts: number) => {
      await h.deps.store.setListingStatus(me, listing.id, 'manual', { needs: 'pick', attempts, submittedAt: Date.now() })
      const taskId = await h.deps.store.addTask(me, { ref: null, kind: 'form_blocked', title: 'Which Spokeo record is yours?', body: 'x', options: ['I did it'] })
      await h.deps.store.setListingTask(me, listing.id, taskId)
      return taskId
    }
    const save = (body: SearchHintsInput) => h.call('POST', '/api/people-search/hints', body)
    const now = async () => (await h.deps.store.getListing(me, listing.id))!
    const taskId = await stop(0)

    // Saving something that tells no two records apart, or saving the same details again, sends nothing.
    await save({ phones: ['510-555-0100'] })
    await save({ otherNames: ['Jordan Example'] })
    await save({ birthDate: '1987-03-14' }) // already on file
    await save({})
    expect(await now()).toMatchObject({ status: 'manual', needs: 'pick', attempts: 0 })
    expect((await tasks()).some((t) => t.id === taskId)).toBe(true)

    // A relative is new: one more try, counted as a round.
    await save({ relatives: ['Riley Testperson'] })
    expect(await now()).toMatchObject({ status: 'confirmed', needs: null, attempts: 1 })
    expect((await tasks()).some((t) => t.id === taskId)).toBe(false)
    // The same relative saved again while it waits or after it stopped again changes nothing.
    await stop(1)
    await save({ relatives: ['Riley Testperson'] })
    expect(await now()).toMatchObject({ status: 'manual', needs: 'pick', attempts: 1 })
    // A past city is new: the second retry. A third detail: the third.
    await save({ pastCities: [{ city: 'Fresno', region: 'CA' }] })
    expect(await now()).toMatchObject({ status: 'confirmed', attempts: 2 })
    await stop(2)
    await save({ relatives: ['Riley Testperson', 'Sam Testperson'] })
    expect(await now()).toMatchObject({ status: 'confirmed', needs: null, attempts: 3 })
    // Then the rounds are used up. Which record is theirs is the one thing only the person can settle, so the
    // listing stays with its "Which record is yours?" card: no further try, and no "do it yourself, it kept failing".
    const last = await stop(3)
    await save({ relatives: ['Riley Testperson', 'Sam Testperson', 'Kim Testperson'] })
    expect(await now()).toMatchObject({ status: 'manual', needs: 'pick', attempts: 3 })
    expect((await tasks()).some((t) => t.id === last)).toBe(true)
    expect((await tasks()).filter((t) => /yourself/.test(t.title))).toEqual([])
    const said = (await eventsOf(h, me, 'ps_detail_added')).at(-1)!
    expect(said.summary).toMatch(/could not tell which Spokeo record is yours after several tries, so it does not try again by itself/)
    expect(said.data).toMatchObject({ gaveUp: true })
    await save({ relatives: null, pastCities: null, phones: null, otherNames: null })
    await h.deps.db.$client`delete from people_search_listings where id = ${listing.id}`
  })

  it('stores the date of birth encrypted, exports it, and deletes it with the account', async () => {
    const rows = await h.deps.db.$client`select hints from people_search_profiles where user_id = ${me}`
    expect(rows[0]!.hints).toMatch(/^enc:v1:/)
    expect(rows[0]!.hints).not.toContain('1987')

    const res = await h.app.request('/api/account/export', { headers: { origin: 'http://localhost:8081', authorization: `Bearer ${token}` } })
    expect(res.status).toBe(200)
    const files = await unzip(Buffer.from(await res.arrayBuffer()))
    const ps = [...files].find(([k]) => k.endsWith('people-search.json'))![1].toString('utf8')
    expect(JSON.parse(ps).hints).toMatchObject({ birthDate: '1987-03-14', birthYear: 1987 })

    expect((await h.call('DELETE', '/api/account', { confirm: 'DELETE' })).status).toBe(200)
    const left = await h.deps.db.$client`select count(*)::int as n from people_search_profiles where user_id = ${me}`
    expect(left[0]!.n).toBe(0)
  })
})
