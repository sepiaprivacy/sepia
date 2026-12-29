// What's new, the questions that would help, the reports with their files, and "Your information", over HTTP on a real database: what
// they answer, what an answer changes, who may read them, and that they leave with the account.

import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ATTESTATION_VERSION, PROFILE_HEADER, type AsksView, type Household, type InfoTrail, type InformationView, type Me, type NewsPage, type PageStory, type ReportsView, type RequestReport, type SearchReport } from '@sepia/contracts'
import { newRequest, type ReplyKind } from '@sepia/core'
import { brokers } from '@sepia/broker-data'
import { createCipher, createStore, type AppStore } from '@sepia/db'
import { createHash } from 'node:crypto'
import { DATABASE_URL, setup, signed, type Harness } from './helpers.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const PNG = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
const list = brokers.filter((b) => b.email && !b.excluded).slice(0, 12)

describe.skipIf(!DATABASE_URL)('the signed-in places', { timeout: 60_000 }, () => {
  let h: Harness
  let clock = 0
  let past: AppStore
  let made = 0
  beforeAll(async () => {
    h = await setup('dev', { env: { PEOPLE_SEARCH_MODE: 'approve' } })
    past = createStore(h.deps.db, { cipher: createCipher(h.deps.env.encryptionKey), files: h.deps.files, now: () => clock })
  })
  afterAll(async () => {
    await h?.close()
  })

  interface Person {
    id: string
    token: string
    refs: string[]
    get<T>(path: string, headers?: Record<string, string>): Promise<{ status: number; json: T; res: Response }>
    post<T>(path: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; json: T; res: Response }>
  }
  const now = Date.now()
  const ago = (days: number) => (clock = Math.round(now - days * DAY))

  async function person(o: { signed?: boolean } = {}): Promise<Person> {
    const email = `nora${++made}@example.com`
    const token = await h.signIn(email)
    h.setToken(null)
    const id = (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id
    ago(60)
    await past.updateCustomer(id, { legalName: 'Nora Whitfield', jurisdiction: 'us-ca', city: 'Sacramento', region: 'CA', mailbox: `nora${made}@mail.localhost`, status: 'active', firstLettersApprovedAt: clock, ...(o.signed === false ? {} : signed('Nora Whitfield')) })
    await h.deps.db.$client`update customers set created_at = ${clock} where user_id = ${id}`
    const refs = list.map((_, i) => `req-${String(made).padStart(4, '0')}${String(i).padStart(12, '0')}`)
    await past.seedRequests(id, list.map((b, i) => newRequest(refs[i]!, b.id, 'us-ca')))
    return { id, token, refs, get: (p, hd) => h.callAs(token, 'GET', p, undefined, hd), post: (p, b, hd) => h.callAs(token, 'POST', p, b ?? {}, hd) }
  }
  async function letter(p: Pick<Person, 'id'>, ref: string, days: number, text = 'I am Nora Whitfield of Sacramento, CA.') {
    ago(days)
    await past.addMessage(p.id, { ref, direction: 'out', messageId: `<${ref}@mail.localhost>`, mail: { from: 'nora@mail.localhost', to: 'privacy@broker.example', subject: `Request [${ref}]`, text } })
    await past.addEvent(p.id, { actor: 'agent', kind: 'letter_sent', ref, summary: 'Sent.' })
    await past.saveRequest(p.id, { ...(await past.getRequest(p.id, ref))!, state: 'sent', sentAt: clock, dueAt: clock + 45 * DAY })
  }
  async function reply(p: Pick<Person, 'id'>, ref: string, days: number, kind: ReplyKind, text = 'We have deleted your data. Goodbye.') {
    ago(days)
    const { id } = await past.addInbound(p.id, { mail: { to: 'nora@mail.localhost', from: 'privacy@broker.example', subject: 'Re', text, messageId: `<${ref}-${days}@broker.example>`, references: [], spf: 'pass', dkim: 'pass', receivedAt: clock, raw: '' }, ref, authentic: true })
    await past.classifyMessage(p.id, id, kind, text.split('. ')[0]!)
    await past.markHandled(p.id, id)
    const { dueAt: _due, ...r } = (await past.getRequest(p.id, ref))!
    if (kind === 'deleted' || kind === 'no_record') await past.saveRequest(p.id, { ...r, state: kind, closedAt: clock })
    return id
  }
  async function scan(p: Pick<Person, 'id'>, days: number, sites: Record<string, string> = {}) {
    ago(days)
    const id = await past.createScan(p.id, { trigger: 'scheduled', mode: 'approve', sitesTotal: Math.max(1, Object.keys(sites).length) })
    for (const [siteId, outcome] of Object.entries(sites)) {
      const attemptId = await past.addSearchAttempt(p.id, { scanId: id, siteId, label: 'Nora Whitfield in Sacramento, CA', outcome, notes: 'operator only', screenshot: PNG, proof: { startUrl: 'https://site.example/', finalUrl: 'https://site.example/r', pageTitle: null, searchedName: 'Nora Whitfield', nameSent: true, searchedPlace: 'Sacramento, CA', startedAt: clock, finishedAt: clock + 1000, answer: outcome === 'none' ? 'No results <script>alert(1)</script>' : null, browser: 'x' } })
      await past.addSiteResult(p.id, id, siteId, { outcome, candidates: outcome === 'found' ? 1 : 0, notes: '', finalUrl: null, screenshot: null, attemptId, queries: [{ label: 'Nora Whitfield in Sacramento, CA', outcome }] })
    }
    await past.updateScan(p.id, id, { status: 'done', finishedAt: clock + 60_000 })
    return id
  }
  async function page(p: Pick<Person, 'id'>, scanId: string, slug: string, o: { siteId?: string; verdict?: 'match' | 'possible'; place?: string; age?: number; phones?: string[]; relatives?: string[] } = {}) {
    const { listing } = await past.upsertListing(p.id, { siteId: o.siteId ?? 'spokeo', listingUrl: `https://www.spokeo.com/${slug}`, verdict: o.verdict ?? 'match', scanId, now: clock, screenshot: PNG, details: { name: 'Nora Whitfield', age: o.age ?? 42, locations: [o.place ?? 'Sacramento, CA'], relatives: o.relatives ?? [], phones: o.phones ?? [], reasons: ['Name matches.'] } })
    return listing.id
  }
  const items = (n: NewsPage) => n.items.map((i) => [i.title, i.unread])
  const ask = (v: AsksView, kind: string) => v.items.find((a) => a.kind === kind)

  // ───────────── What's new ─────────────

  it('groups a day, and what comes after the marker stands apart: nothing read turns new again', async () => {
    const p = await person()
    for (const i of [0, 1, 2]) await letter(p, p.refs[i]!, 20)
    await reply(p, p.refs[0]!, 0.0009, 'deleted')
    await reply(p, p.refs[1]!, 0.0008, 'deleted')
    const first = (await p.get<NewsPage>('/api/news')).json
    expect(first.first).toBe(true)
    expect(items(first)).toEqual([['Two companies say they deleted you.', true], ['Three letters went out.', false]])
    expect(first.items[0]!.about.map((a) => a.to)).toEqual([`/request/${p.refs[1]}`, `/request/${p.refs[0]}`])
    expect(first.items[0]!.from).toBeLessThan(first.items[0]!.at)
    expect(first.items[0]!.proof).toMatchObject({ kind: 'reply', quote: 'We have deleted your data' })
    // Nothing was emailed, so nothing says it was.
    expect(first.items.every((i) => i.email === null && !i.alerted)).toBe(true)

    expect((await p.post('/api/progress/seen', { upTo: first.items[0]!.at })).json).toEqual({ ok: true, readTo: first.items[0]!.at })
    expect((await p.get<NewsPage>('/api/news')).json).toMatchObject({ unread: 0, first: false })
    await reply(p, p.refs[2]!, 0.0002, 'deleted')
    const then = (await p.get<NewsPage>('/api/news')).json
    expect(then.unread).toBe(1)
    expect(then.items.filter((i) => i.unread).map((i) => i.n)).toEqual([1])
    expect(then.items[1]).toMatchObject({ id: first.items[0]!.id, title: 'Two companies say they deleted you.', unread: false })

    // The marker never goes back, and never past now.
    await p.post('/api/progress/seen', { upTo: now - 30 * DAY })
    expect((await p.get<NewsPage>('/api/news')).json.readTo).toBe(first.items[0]!.at)
    await p.post('/api/progress/seen', { upTo: Date.now() + 9 * DAY })
    const { readTo } = (await p.get<NewsPage>('/api/news')).json
    expect(readTo).toBeLessThanOrEqual(Date.now())
    expect((await p.post('/api/progress/seen', { upTo: 'soon' })).status).toBe(400)
  })

  it('letters and answers that are new are one item each, however many days they took', async () => {
    const p = await person()
    for (const [i, days] of [5, 4, 3, 2].entries()) await letter(p, p.refs[i]!, days)
    await reply(p, p.refs[0]!, 3.5, 'deleted')
    await reply(p, p.refs[1]!, 1.5, 'deleted')
    const n = (await p.get<NewsPage>('/api/news')).json
    expect(n.items.filter((i) => i.unread).map((i) => [i.kind, i.n])).toEqual([['deleted', 2], ['letters', 4]])
    expect(n.items[0]!.at - n.items[0]!.from).toBe(2 * DAY)
  })

  it('comes in pages that leave nothing out', async () => {
    const p = await person()
    for (const [i, ref] of p.refs.slice(0, 9).entries()) await letter(p, ref, 30 - i * 2)
    const all = (await p.get<NewsPage>('/api/news')).json
    expect(all.before).toBeNull()
    const seen: string[] = []
    let before: number | null = null
    for (let i = 0; i < 9; i++) {
      const n: NewsPage = (await p.get<NewsPage>(`/api/news?limit=4${before ? `&before=${before}` : ''}`)).json
      expect(n.coming.length > 0).toBe(before === null)
      seen.push(...n.items.map((x) => x.id))
      if ((before = n.before) === null) break
    }
    expect(seen).toEqual(all.items.map((x) => x.id))
    expect((await p.get('/api/news?limit=0')).status).toBe(400)
  })

  it('says that an email told it only when one that was sent did, and all of it', async () => {
    const p = await person()
    await letter(p, p.refs[0]!, 20)
    await letter(p, p.refs[1]!, 20)
    await reply(p, p.refs[0]!, 5, 'deleted')
    const told = async (status: 'sent' | 'kept', refs: string[], days: number) => {
      ago(days)
      const closed = await Promise.all(refs.map(async (r) => `${r}@${(await past.getRequest(p.id, r))!.closedAt}`))
      const id = (await past.claimUpdate({ userId: p.id, kind: 'first_deletion', keys: [`k${days}`], day: '2027-01-01', told: { profiles: { [p.id]: { deleted: closed } } }, discreet: true, message: { kind: 'first_deletion', subject: 's', headline: ['a', 'b'], intro: 'i', sections: [], paragraphs: [], button: null, marks: null } }))!
      await past.finishUpdate(id, status)
      return id
    }
    await told('kept', [p.refs[0]!], 4.5)
    const deletion = async () => (await p.get<NewsPage>('/api/news')).json.items.find((i) => i.kind === 'deleted')!
    expect((await deletion()).email).toBeNull()
    const id = await told('sent', [p.refs[0]!], 4)
    expect((await deletion()).email).toMatchObject({ id, discreet: true })
    expect((await p.get(`/api/progress/updates/${id}`)).status).toBe(200)
  })

  it('a company closed on the person\u2019s own word says whose word it is', async () => {
    const p = await person()
    await letter(p, p.refs[0]!, 9)
    const done = await p.post<{ request: { standing: string } }>(`/api/requests/${p.refs[0]}/answer`, { answer: 'They deleted my data' })
    expect(done.json.request.standing).toBe('deleted')
    const item = (await p.get<NewsPage>('/api/news')).json.items.find((i) => i.kind === 'deleted')!
    expect(item).toMatchObject({ detail: 'You told us so.', proof: null })
    const r = (await p.get<RequestReport>(`/api/requests/${p.refs[0]}/report`)).json
    expect(r.steps.at(-1)).toMatchObject({ what: 'answered', title: 'You told us.' })
  })

  // ───────────── What would help ─────────────

  it('a yes counts for exactly the pages that were on screen, and saves the city', async () => {
    const p = await person()
    const s = await scan(p, 2, { spokeo: 'found', nuwber: 'found' })
    const [a, b] = [await page(p, s, 'a', { verdict: 'possible', place: 'RENO, NV' }), await page(p, s, 'b', { siteId: 'nuwber', verdict: 'possible', place: 'Reno, NV' })]
    const home = await page(p, s, 'c', { verdict: 'possible' })
    const v = (await p.get<AsksView>('/api/asks')).json
    const place = ask(v, 'place')!
    expect(place).toMatchObject({ title: 'Is this you in Reno?', settles: 2, marks: ['Reno'], do: { type: 'pages', place: { city: 'Reno', region: 'NV' } } })
    expect(place.key).not.toMatch(/reno/i)
    expect(ask(v, 'who')!.pages.map((x) => x.listingId)).toEqual([home])

    // One that is not part of the question, or of nobody's here.
    for (const wrong of [[a, home], ['lst_nope']]) expect((await p.post(`/api/asks/answer`, { key: place.key, answer: 'yes', pages: wrong })).json).toMatchObject({ error: 'ask_changed' })
    expect((await h.deps.store.getListing(p.id, a))!.approved).toBe(false)

    const after = await p.post<AsksView>('/api/asks/answer', { key: place.key, answer: 'yes', pages: [a] })
    expect(after.status).toBe(200)
    expect((await h.deps.store.getListing(p.id, a))!.approved).toBe(true)
    expect((await h.deps.store.getListing(p.id, b))!.approved).toBe(false)
    expect((await h.deps.store.getSearchHints(p.id)).pastCities).toEqual([{ city: 'Reno', region: 'NV' }])
    expect((await p.post('/api/asks/answer', { key: place.key, answer: 'yes', pages: [b] })).status).toBe(409)
  })

  it('"Not me" erases what was kept, also from the search it stood in', async () => {
    const p = await person()
    const s = await scan(p, 2, { spokeo: 'found' })
    const id = await page(p, s, 'x', { verdict: 'possible', place: 'Elko, NV' })
    expect((await p.get<SearchReport>(`/api/searches/${s}`)).json).toMatchObject({ maybe: 1, others: [] })
    const place = ask((await p.get<AsksView>('/api/asks')).json, 'place')!
    await p.post('/api/asks/answer', { key: place.key, answer: 'no', pages: [id] })
    const r = (await p.get<SearchReport>(`/api/searches/${s}`)).json
    expect(r).toMatchObject({ maybe: 0, possible: [], others: [{ siteId: 'spokeo' }] })
    expect(JSON.stringify(r)).not.toContain('Elko')
    expect(await h.deps.store.sightings(p.id)).toEqual([])
    expect((await p.get(`/api/people-search/listings/${id}/story`)).status).toBe(404)
  })

  it('what is put away stays away for its month, or for good, and can be taken back', async () => {
    const p = await person()
    const s = await scan(p, 2, { spokeo: 'found' })
    const id = await page(p, s, 'y', { verdict: 'possible', place: 'Reno, NV', phones: ['775-555-0163'] })
    const place = ask((await p.get<AsksView>('/api/asks')).json, 'place')!
    const unsure = (await p.post<AsksView>('/api/asks/answer', { key: place.key, answer: 'unsure', pages: [id] })).json
    expect(ask(unsure, 'place')).toBeUndefined()
    expect(unsure.away).toBe(1)
    expect((await h.deps.store.getListing(p.id, id))!.status).toBe('found')
    // Another page in the same city does not bring it back.
    clock = now
    await page(p, s, 'z', { siteId: 'nuwber', verdict: 'possible', place: 'Reno, NV' })
    expect(ask((await p.get<AsksView>('/api/asks')).json, 'place')).toBeUndefined()
    await h.deps.db.$client`update ask_dismissals set until = ${Date.now() - 1} where user_id = ${p.id}`
    expect(ask((await p.get<AsksView>('/api/asks')).json, 'place')!.settles).toBe(2)

    expect(ask((await p.post<AsksView>('/api/asks/dismiss', { key: 'phones', for: 'ever' })).json, 'phones')).toBeUndefined()
    const put = (await p.get<AsksView>('/api/asks')).json
    // Also what was put away for good can be found again, by its own words.
    expect(put.put).toEqual([{ key: 'phones', title: 'Add a phone number you have or had.', ever: true }])
    expect(put.away).toBe(1)
    const back = (await p.post<AsksView>('/api/asks/recall', { key: 'phones' })).json
    expect(ask(back, 'phones')).toBeDefined()
    expect(back.put).toEqual([])
    expect((await p.post('/api/asks/dismiss', { key: 'phones:nope', for: 'ever' })).status).toBe(404)
  })

  it('what the work cannot go on without cannot be put away', async () => {
    const p = await person()
    await p.post('/api/authorization/revoke')
    const v = (await p.get<AsksView>('/api/asks')).json
    expect(v.items[0]).toMatchObject({ kind: 'sign', putAway: [] })
    expect((await p.post('/api/asks/dismiss', { key: 'sign', for: 'month' })).json).toMatchObject({ error: 'cannot_put_away' })
    // And a yes is refused while it is so, with nothing changed.
    const s = await scan(p, 1, { spokeo: 'found' })
    const id = await page(p, s, 'q', { verdict: 'possible', place: 'Reno, NV' })
    const place = ask((await p.get<AsksView>('/api/asks')).json, 'place')!
    expect((await p.post('/api/asks/answer', { key: place.key, answer: 'yes', pages: [id] })).status).toBe(409)
    expect((await h.deps.store.getListing(p.id, id))!.approved).toBe(false)
    expect((await h.deps.store.getSearchHints(p.id)).pastCities).toBeUndefined()
  })

  it('asks for a detail only where something found speaks for it', async () => {
    const p = await person()
    expect((await p.get<AsksView>('/api/asks')).json.items).toEqual([])
    const s = await scan(p, 2, { spokeo: 'found' })
    await page(p, s, 'm', { verdict: 'possible', relatives: ['Dale Whitfield'] })
    const kinds = async () => (await p.get<AsksView>('/api/asks')).json.items.map((a) => a.kind)
    expect(await kinds()).toEqual(['who', 'birth_year', 'family', 'other_names'])
    await p.post('/api/people-search/hints', { birthYear: 1984, relatives: ['Dale Whitfield'], otherNames: [] })
    expect(await kinds()).not.toEqual(expect.arrayContaining(['birth_year']))
    expect(await kinds()).not.toEqual(expect.arrayContaining(['other_names']))
  })

  it('says which detail would narrow it down where very many people share the name', async () => {
    const p = await person()
    const s = await scan(p, 2, { spokeo: 'found' })
    for (let i = 0; i < 7; i++) await page(p, s, `many${i}`, { verdict: 'possible' })
    expect((await p.get<AsksView>('/api/asks')).json.narrow).toBeNull()
    await page(p, s, 'many7', { verdict: 'possible' })
    expect((await p.get<AsksView>('/api/asks')).json.narrow).toBe('Many people share this name: eight pages could be you. To narrow it down, your birth year rules out people of another age, and cities from before, names of relatives and phone numbers bring the pages that fit to the top.')
  })

  it('promises that nobody gets the relatives only while no search engine is asked', async () => {
    const p = await person()
    const s = await scan(p, 2, { spokeo: 'found' })
    await page(p, s, 'kin', { verdict: 'possible', relatives: ['Dale Whitfield'] })
    const effect = async () => ask((await p.get<AsksView>('/api/asks')).json, 'family')!.effect
    expect(await effect()).toContain('No company and no site gets the names.')
    const { investigator } = h.deps.env
    const { web, mode } = investigator
    const before = { ...web }
    Object.assign(web, { on: true, engines: ['google'], perRound: 3 })
    investigator.mode = 'on'
    try {
      expect(await effect()).toContain('Google can see the names in a search, unless you turn that off under Information. No company and no other site gets them.')
      await h.deps.store.saveSearchHints(p.id, { ...(await h.deps.store.getSearchHints(p.id)), webSearch: false })
      expect(await effect()).toContain('No company and no site gets the names.')
    } finally {
      investigator.mode = mode
      Object.assign(web, before)
    }
  })

  it('a page asked for unasked says so of its day, once the person is asked first', async () => {
    const p = await person()
    const s = await scan(p, 5, { spokeo: 'found' })
    const id = await page(p, s, 'auto')
    ago(4)
    await past.approveListing(p.id, id, true)
    await past.addEvent(p.id, { actor: 'system', kind: 'ps_listing_auto_approved', ref: null, summary: 'Sure.', data: { listingId: id, siteId: 'spokeo' } })
    await past.setListingStatus(p.id, id, 'submitted', { submittedAt: clock })
    const story = (await p.get<PageStory>(`/api/people-search/listings/${id}/story`)).json
    expect(story).toMatchObject({ notMe: true })
    expect(story.steps.find((x) => x.what === 'approved')!.title).toBe('We worked without asking first at the time, and were sure it was you.')
  })

  // ───────────── reports ─────────────

  it('a search keeps what it found that day; "gone" is of today', async () => {
    const p = await person()
    const first = await scan(p, 40, { spokeo: 'found', nuwber: 'none', radaris: 'captcha_failed' })
    const id = await page(p, first, 'n')
    const second = await scan(p, 10, { spokeo: 'found' })
    await page(p, second, 'n')
    ago(5)
    await past.setListingStatus(p.id, id, 'removed')
    await past.addEvent(p.id, { actor: 'system', kind: 'ps_listing_removed', ref: null, summary: 'Gone.', data: { listingId: id, siteId: 'spokeo' } })
    await scan(p, 1, { spokeo: 'none' })
    const v = (await p.get<ReportsView>('/api/reports')).json
    expect(v.searches.map((s) => [s.pages, s.newPages, s.gone])).toEqual([[0, 0, 0], [1, 0, 1], [1, 1, 1]])
    const r = (await p.get<SearchReport>(`/api/searches/${first}`)).json
    expect(r).toMatchObject({ sites: 3, answered: 2, noAnswer: 1, said: 'One page showed you. It is gone.', noAnswerBy: [{ why: 'human_check', sites: [{ siteId: 'radaris' }] }], nobody: [{ siteId: 'nuwber' }] })
    expect(JSON.stringify(r)).not.toContain('operator only')
    expect(v.companies.parts).toEqual([{ part: 'to_write', n: 12, said: 'get their letter next' }])
  })

  it('a file is one page with everything in it, and a site\u2019s words are only words there', async () => {
    const p = await person()
    const s = await scan(p, 3, { spokeo: 'none', nuwber: 'none' })
    await letter(p, p.refs[0]!, 9)
    await reply(p, p.refs[0]!, 2, 'deleted', 'We have deleted <img src=x onerror=alert(1)> you & yours. Bye.')
    const f = await p.get<string>(`/api/searches/${s}/file`)
    expect(f.res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(f.res.headers.get('content-disposition')).toMatch(/^attachment; filename="sepia-search-\d{4}-\d\d-\d\d\.html"$/)
    expect(f.res.headers.get('cache-control')).toBe('no-store')
    expect(f.json).toContain('No results &lt;script&gt;alert(1)&lt;/script&gt;')
    expect(f.json).toContain(`data:image/png;base64,${PNG}`)
    expect(f.json).toContain(createHash('sha256').update(Buffer.from(PNG, 'base64')).digest('hex'))
    const r = await p.get<string>(`/api/requests/${p.refs[0]}/file`)
    expect(r.json).toContain('<mark>We have deleted &lt;img src=x onerror=alert(1)&gt; you &amp; yours</mark>')
    expect(r.json).toContain('What a company says is its own word.')
    // Nothing in it is fetched, and nothing in it runs.
    for (const html of [f.json, r.json]) {
      expect(html).not.toMatch(/<script|<img src=x|<link|\bon\w+="/i)
      expect([...html.matchAll(/(?:src|href)="([^"]{0,20})/g)].every((m) => m[1]!.startsWith('data:image/png'))).toBe(true)
    }
  })

  // ───────────── your information ─────────────

  it('shows each thing given or missing, and removes exactly the one', async () => {
    const p = await person()
    await p.post('/api/onboarding/emails', { address: 'old@example.org' })
    await p.post('/api/people-search/hints', { otherNames: ['Nora Castellan', 'Nora Tate'], phones: ['(916) 555-0142'], birthDate: '1984-03-02' })
    const v = (await p.get<InformationView>('/api/information')).json
    const of = (x: InformationView, value: string) => x.groups.flatMap((g) => g.items.map((i) => ({ g: g.id, ...i }))).find((i) => i.value === value)
    expect(of(v, 'Nora Whitfield')).toMatchObject({ g: 'companies', actions: ['change'], removing: null })
    // Not confirmed yet, so it does not stand under what companies see.
    expect(of(v, 'old@example.org')).toMatchObject({ g: 'nobody', email: { confirmedAt: null, inLetters: false } })
    expect(of(v, 'Nora Castellan')!.g).toBe('sites')
    expect(of(v, '(916) 555-0142')!.g).toBe('nobody')
    expect(of(v, '1984')).toMatchObject({ actions: [], fixed: 'It is part of the date of birth.' })
    const ids = v.groups.flatMap((g) => g.items.map((i) => i.id))
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.join(' ')).not.toMatch(/nora|castellan|example|555|1984/i)

    const cut = async (value: string, from = v) => (await p.post<InformationView>('/api/information/remove', { id: of(from, value)!.id })).json
    expect(of(await cut('Nora Castellan'), 'Nora Tate')).toBeDefined()
    expect((await h.deps.store.getSearchHints(p.id)).otherNames).toEqual(['Nora Tate'])
    await cut('Nora Tate')
    // "None" is an answer: the question for one does not come back.
    expect((await h.deps.store.getSearchHints(p.id)).otherNames).toEqual([])
    await cut('(916) 555-0142')
    await cut('old@example.org')
    await cut('1984-03-02')
    const left = await cut('Sacramento, CA')
    expect(of(left, 'CA')).toMatchObject({ actions: ['change'] })
    expect(of(left, '1984')!.actions).toContain('remove')
    expect((await h.deps.store.getCustomer(p.id))!).toMatchObject({ city: null, region: 'CA', legalName: 'Nora Whitfield', knownEmails: [] })
    for (const value of ['Nora Whitfield', `nora${made}@example.com`]) expect((await p.post('/api/information/remove', { id: of(left, value)!.id })).json).toMatchObject({ error: 'cannot_remove' })
    expect((await p.post('/api/information/remove', { id: of(v, 'Nora Tate')!.id })).status).toBe(404)
  })

  it('the trail of an item is counted from what went out, with the letter itself', async () => {
    const p = await person()
    await letter(p, p.refs[0]!, 20)
    await letter(p, p.refs[1]!, 9, 'I am Nora Whitfield of Sacramento, CA. You may know me as old@example.org.')
    await scan(p, 5, { spokeo: 'none', nuwber: 'blocked' })
    await p.post('/api/people-search/hints', { phones: ['(916) 555-0142'] })
    const v = (await p.get<InformationView>('/api/information')).json
    const trail = async (field: string) => (await p.post<InfoTrail>('/api/information/trail', { id: v.groups.flatMap((g) => g.items).find((i) => i.field === field && i.value !== null)!.id })).json
    expect(await trail('legalName')).toMatchObject({ companies: 2, sites: ['Nuwber', 'Spokeo'], said: 'Two companies and two sites have had it so far.', letter: { sent: true, marks: ['Nora Whitfield'] } })
    expect(await trail('phones')).toMatchObject({ companies: 0, sites: [], said: 'Nobody has had it from us.', letter: null, firstAt: null })
  })

  // ───────────── who may ─────────────

  it('answers for nobody else\u2019s ids, and nobody without a session', async () => {
    const [p, other] = [await person(), await person()]
    const s = await scan(p, 2, { spokeo: 'found' })
    const id = await page(p, s, 'own')
    ago(1)
    await past.approveListing(p.id, id, true)
    await past.setListingStatus(p.id, id, 'submitted', { submittedAt: clock })
    const run = await past.addOptOutRun(p.id, id, { kind: 'opt_out', dryRun: false, result: { outcome: 'submitted', finalUrl: null, screenshot: PNG, notes: 'operator only', steps: 0, model: '', seconds: 1 } })
    await letter(p, p.refs[0]!, 3)
    const paths = [`/api/searches/${s}`, `/api/searches/${s}/file`, `/api/requests/${p.refs[0]}/report`, `/api/requests/${p.refs[0]}/file`, `/api/people-search/listings/${id}/story`, `/api/people-search/listings/${id}/file`, `/api/people-search/opt-outs/${run}/screenshot`]
    for (const path of paths) {
      expect((await p.get(path)).status, path).toBe(200)
      expect((await other.get(path)).status, path).toBe(404)
      expect((await h.callAs(null, 'GET', path)).status, path).toBe(401)
      expect((await other.get(path, { [PROFILE_HEADER]: p.id })).status, path).toBe(403)
    }
    expect(JSON.stringify((await p.get<PageStory>(`/api/people-search/listings/${id}/story`)).json)).not.toContain('operator only')
    for (const path of ['/api/news', '/api/asks', '/api/reports', '/api/information']) {
      expect((await h.callAs(null, 'GET', path)).status, path).toBe(401)
      expect((await other.get(path, { [PROFILE_HEADER]: p.id })).status, path).toBe(403)
    }
    expect(JSON.stringify((await other.get('/api/reports')).json)).not.toContain(id)
  })

  it('each login has its own marker for somebody they manage, and it goes with either of them', async () => {
    const p = await person()
    await p.post('/api/household', { name: 'Home' })
    const hh = (await p.post<Household>('/api/household/dependents', { legalName: 'June Whitfield', relationship: 'managed_adult', attest: true, statementVersion: ATTESTATION_VERSION })).json
    const june = hh.members.find((m) => m.kind === 'dependent')!
    expect(june.pages).toEqual({ up: 0, gone: 0, maybe: 0 })
    const as = { [PROFILE_HEADER]: june.profileId }
    await p.post('/api/progress/seen', {}, as)
    expect((await p.get<NewsPage>('/api/news')).json.first).toBe(true)
    expect((await p.get<NewsPage>('/api/news', as)).json.first).toBe(false)
    expect((await p.get<InformationView>('/api/information', as)).json).toMatchObject({ about: 'June' })
    // A second reader of the same person has not read anything.
    expect(await h.deps.store.newsReadTo('somebody_else', june.profileId)).toBeNull()

    await p.post('/api/asks/dismiss', { key: 'none:x', for: 'ever' }, as)
    await h.deps.store.dismissAsk(june.profileId, 'phones', null)
    const s = await scan({ id: june.profileId }, 2, { spokeo: 'found' })
    await page({ id: june.profileId }, s, 'june')
    const left = async () => (await h.deps.db.$client`select (select count(*) from news_reads where profile_id = ${june.profileId}) + (select count(*) from ask_dismissals where user_id = ${june.profileId}) + (select count(*) from people_search_sightings where user_id = ${june.profileId}) as n`)[0]!.n
    expect(Number(await left())).toBe(3)
    expect((await h.callAs(p.token, 'DELETE', `/api/household/members/${june.profileId}?purge=1`, { confirm: 'DELETE' })).status).toBe(200)
    expect(Number(await left())).toBe(0)
  })

  it('the export holds what these places keep', async () => {
    const p = await person()
    const s = await scan(p, 2, { spokeo: 'found' })
    await page(p, s, 'exp')
    await p.post('/api/progress/seen')
    await h.deps.store.dismissAsk(p.id, 'phones', null)
    const res = await h.app.request('/api/account/export', { headers: { authorization: `Bearer ${p.token}`, origin: 'http://localhost:8081' } })
    const { exportEntries } = await import('../src/account.ts')
    expect(res.status).toBe(200)
    await res.arrayBuffer()
    const files = new Map<string, string>()
    for await (const e of exportEntries(h.deps, p.id, false)) if (e.name.endsWith('.json')) files.set(e.name.replace('sepia-export/', ''), String(e.data))
    const json = (name: string) => JSON.parse(files.get(name)!)
    expect(json('account.json').newsReadUpTo).toHaveLength(1)
    expect(json('profile.json').questionsPutAway).toMatchObject([{ kind: 'phones', until: 'for good' }])
    expect(json('people-search.json').scans[0].showed).toMatchObject([{ site: 'Spokeo', judged: 'match', listing: 'https://www.spokeo.com/exp' }])
    expect((await p.get<InformationView>('/api/information')).json.export).toEqual({ left: 2, perHour: 3 })
  })

  it('the migration keeps what is known of earlier searches, and guesses nothing', async () => {
    const p = await person()
    const [a, b, c] = [await scan(p, 30), await scan(p, 20), await scan(p, 10)]
    const { db } = h.deps
    ago(29.9999)
    const id = await page(p, a, 'mig')
    clock = now - 10 * DAY
    await page(p, c, 'mig')
    await db.$client`delete from people_search_sightings where user_id = ${p.id}`
    await h.deps.store.setNoticeState(p.id, { progressSeenAt: 1_790_000_000_000 })
    const sql = readFileSync(new URL('../../../packages/db/drizzle/0026_signed_in.sql', import.meta.url), 'utf8')
    for (const s of sql.split('--> statement-breakpoint').filter((x) => /INSERT INTO/.test(x))) await db.$client.unsafe(s)
    expect((await h.deps.store.sightings(p.id)).map((x) => [x.scanId, x.listingId]).sort()).toEqual([[a, id], [c, id]].sort())
    expect(b).not.toBe(a)
    expect(await h.deps.store.newsReadTo(p.id, p.id)).toBe(1_790_000_000_000)
  })
})
