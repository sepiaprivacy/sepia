// What is held and what is left behind: the export is everything, a deletion leaves nothing (also when a job was
// still running), a removed dependent is never orphaned, and a managed adult can see what is done in their name.

import { ProfileGoneError } from '@sepia/db'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ATTESTATION_VERSION } from '@sepia/contracts'
import { PROFILE_HEADER, REMOVED_DEPENDENT_DAYS, type Household, type Me, type SharedView } from '@sepia/contracts'
import { directionKey, transition } from '@sepia/core'
import { EXPORT_COVERAGE, sweepOrphans } from '../src/account.ts'
import { allowAgainByPerson, mayAct } from '../src/authorization.ts'
import { deleteExpiredDependents } from '../src/account-tick.ts'
import { handleInbound } from '../src/inbound.ts'
import { runRetention } from '../src/retention.ts'
import { StubBrowserClient } from '../src/stubs.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const DAY = 86_400_000
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')
const as = (profileId: string) => ({ [PROFILE_HEADER]: profileId })

/** Minimal ZIP reader (central directory; stored and deflate entries). */
function unzip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  let p = buf.readUInt32LE(eocd + 16)
  for (let i = 0; i < buf.readUInt16LE(eocd + 10); i++) {
    const method = buf.readUInt16LE(p + 10)
    const size = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const data = buf.subarray(start, start + size)
    out.set(name.replace(/^sepia-export\//, ''), method === 0 ? Buffer.from(data) : inflateRawSync(data))
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

describe.skipIf(!DATABASE_URL)('what is held, and what is left behind', () => {
  let h: Harness
  let token = ''
  let alice = ''
  let maya = ''
  let rosa = ''

  async function exportZip(t = token, headers: Record<string, string> = {}) {
    const res = await h.app.request('/api/account/export', { headers: { origin: 'http://localhost:8081', authorization: `Bearer ${t}`, ...headers } })
    expect(res.status).toBe(200)
    return unzip(Buffer.from(await res.arrayBuffer()))
  }
  const household = async () => (await h.call<Household>('GET', '/api/household')).json

  beforeAll(async () => {
    h = await setup('dev', { browser: new StubBrowserClient() })
    token = await h.signIn('alice@example.com')
    alice = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Alice Lee', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
    await h.authorize('Alice Lee')
    await h.call('POST', '/api/onboarding/approve')
    await h.call('POST', '/api/household', { name: 'The Lees' })
    let hh = (await h.call<Household>('POST', '/api/household/dependents', { legalName: 'Maya Lee', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json
    maya = hh.members.find((m) => m.kind === 'dependent')!.profileId
    hh = (await h.call<Household>('POST', '/api/household/dependents', { legalName: 'Rosa Lee', relationship: 'managed_adult', attest: true, statementVersion: ATTESTATION_VERSION })).json
    rosa = hh.members.find((m) => m.kind === 'dependent' && m.profileId !== maya)!.profileId
    for (const [id, name] of [[maya, 'Maya Lee'], [rosa, 'Rosa Lee']] as const) {
      await h.call('POST', '/api/onboarding/profile', { legalName: name, jurisdiction: 'us-ca' }, as(id))
      await h.authorize('Alice Lee', undefined, as(id))
      await h.call('POST', '/api/onboarding/approve', undefined, as(id))
    }
  })
  afterAll(async () => {
    await h?.close()
  })

  it('the export covers every table that holds a person’s data', async () => {
    const rows = await h.deps.db.$client<{ t: string }[]>`
      select distinct table_name as t from information_schema.columns
      where table_schema = 'public' and column_name in ('user_id', 'profile_id') order by 1`
    const tables = rows.map((r) => r.t)
    expect(tables.length).toBeGreaterThan(15)
    // A new table about a person must be added to the export, or listed with the reason it is not.
    for (const t of tables) expect(EXPORT_COVERAGE[t], `${t} is not covered by the data export (apps/api/src/account.ts EXPORT_COVERAGE)`).toBeTruthy()
  })

  it('the export holds the case in full; retention empties its texts, and nothing of a dependent’s case is in it', async () => {
    const { store } = h.deps
    const { listing } = await store.upsertListing(alice, { siteId: 'spokeo', listingUrl: 'https://www.spokeo.com/alice-lee', verdict: 'possible', details: { name: 'Alice Lee', age: 41, locations: [], relatives: [], phones: [], reasons: [] }, screenshot: null, scanId: 'scan_case', now: Date.now() })
    const { facts } = await store.syncGivenFacts(alice, [{ kind: 'name', role: 'legal', text: 'Alice Lee' }, { kind: 'city', role: 'current', text: 'Oakland', region: 'CA' }])
    const [lead] = await store.addListingFacts(alice, listing.id, [{ kind: 'city', text: 'Fresno', region: 'CA', quote: 'Lived in Fresno, CA' }])
    await store.saveVerdict(alice, listing.id, { verdict: 'possible', score: 3, reasons: ['Same name'], facts: [{ kind: 'age', effect: 'agrees', telling: 0, ours: '1985', shown: '41' }], missing: [], uses: [{ factId: facts[0]!.id, effect: 'agrees' }], readAt: Date.now() })
    await store.syncGivenFacts(maya, [{ kind: 'name', role: 'legal', text: 'Maya Lee' }])
    const goal = await store.openGoal(alice, { kind: 'find_listings' })
    const key = directionKey.search('spokeo', facts[0]!.id, lead!.id)
    await store.addIntents(alice, [{ direction: { key, kind: 'search_site', reason: 'found_fact', siteId: 'spokeo', nameId: facts[0]!.id, cityId: lead!.id, listingId: null, needsModel: false, rank: 1 }, chosenBy: 'lead', why: 'Fresno was on a listing', parentId: goal }])
    await store.approveListing(alice, listing.id, true)
    await store.addIntents(alice, [{ direction: { key: directionKey.listing('opt_out', listing.id), kind: 'opt_out', reason: 'person_confirmed', siteId: 'spokeo', nameId: null, cityId: null, listingId: listing.id, needsModel: true, rank: 9 }, chosenBy: 'code' }])
    const job = (await store.claimIntent({ worker: 'test', leaseMs: 60_000, userId: alice, kinds: ['opt_out'] }))!
    expect((await store.beginSubmission(job.id, job.token)).ok).toBe(true)
    await store.finishIntent(job.id, job.token, { status: 'failed', outcome: 'timed_out', detail: { note: 'cut short' } })

    const read = async () => {
      const files = await exportZip()
      return { text: files.get('case.json')!.toString(), readme: files.get('README.txt')!.toString() }
    }
    const { text, readme } = await read()
    const c = JSON.parse(text)
    const url = 'https://www.spokeo.com/alice-lee'
    expect(c.facts).toContainEqual(expect.objectContaining({ what: 'city', value: 'Fresno, CA', standing: 'lead', shownOn: [expect.objectContaining({ site: 'Spokeo', listing: url, wordsOnThePage: 'Lived in Fresno, CA' })] }))
    expect(c.facts).toContainEqual(expect.objectContaining({ what: 'name', value: 'Alice Lee', standing: 'given', usedToJudge: [url] }))
    expect(c.work).toContainEqual(expect.objectContaining({ what: 'search_site', partOf: goal, searchedName: 'Alice Lee', searchedPlace: 'Fresno, CA', chosenBy: 'lead', inItsOwnWords: 'Fresno was on a listing', status: 'queued' }))
    expect(c.work).toContainEqual(expect.objectContaining({ what: 'opt_out', outcome: 'timed_out', detail: { note: 'cut short' } }))
    expect(c.sentInYourName).toMatchObject([{ what: 'opt_out', state: 'unclear', listing: url, work: job.id }])
    expect(text).not.toContain('Maya')
    expect(readme).toContain('case.json')

    expect(await runRetention(h.deps, Date.now() + 31 * DAY)).toMatchObject({ caseTexts: 2, shadowChoices: 0, leftoverFacts: 0 })
    const later = JSON.parse((await read()).text)
    expect(later.work).toContainEqual(expect.objectContaining({ what: 'opt_out', outcome: 'timed_out', detail: null }))
    expect(JSON.stringify(later)).not.toContain('Lived in Fresno')
    // Taken back, so the tests after this one start from what they expect.
    await store.setListingStatus(alice, listing.id, 'rejected')
    await store.forgetListing(alice, listing.id)
    await h.deps.db.$client`delete from people_search_listings where id = ${listing.id}`
  })

  it('the export holds the login, the signed text, every people-search screenshot and the detail of each activity entry', async () => {
    // People-search evidence: a listing with its screenshot and phones, an opt-out attempt, a results page.
    const scanId = await h.deps.store.createScan(alice, { trigger: 'audit', mode: 'approve', sitesTotal: 1 })
    await h.deps.store.addSiteResult(alice, scanId, 'searchpeoplefree', { outcome: 'found', candidates: 1, notes: 'one listing read', finalUrl: 'https://www.searchpeoplefree.com/find/alice-lee', screenshot: PNG.toString('base64') })
    const { listing } = await h.deps.store.upsertListing(alice, {
      siteId: 'searchpeoplefree',
      listingUrl: 'https://www.searchpeoplefree.com/find/alice-lee-oakland',
      verdict: 'match',
      details: { name: 'Alice Lee', age: 41, locations: ['Oakland, CA'], relatives: ['Maya Lee'], phones: ['510-555-0100'], reasons: ['Same name and city'] },
      screenshot: PNG.toString('base64'),
      scanId,
      now: Date.now(),
    })
    await h.deps.store.addOptOutRun(alice, listing.id, { kind: 'opt_out', dryRun: false, result: { outcome: 'submitted', finalUrl: 'https://www.searchpeoplefree.com/opt-out/done', screenshot: PNG.toString('base64'), notes: 'Submitted.', steps: 4, model: 'm', seconds: 20 } })
    await h.deps.store.addEvent(alice, { actor: 'agent', kind: 'ps_opted_out', ref: null, summary: 'Opt-out sent.', data: { listingId: listing.id, siteId: 'searchpeoplefree' } })
    await h.call('POST', '/api/push-token', { token: 'ExponentPushToken[alice-phone]', platform: 'ios' })

    const files = await exportZip()
    const json = (name: string) => JSON.parse(files.get(name)!.toString())

    expect(json('account.json')).toMatchObject({
      signInEmail: 'alice@example.com',
      signInMethods: ['email link'],
      signedInDevices: [expect.objectContaining({ since: expect.any(String), device: expect.any(String) })],
      notificationDevices: [{ platform: 'ios', token: 'ExponentPushToken[alice-phone]' }],
      plan: { plan: 'free', removalIncluded: true, coveredBy: 'beta' },
      notifications: { emailAboutProgress: true },
    })
    const authorization = json('authorization.json')
    expect(authorization.inForce.text).toContain('I, Alice Lee, authorize Sepia Privacy')
    expect(authorization.history).toEqual([expect.objectContaining({ what: 'signed', signedName: 'Alice Lee', text: authorization.inForce.text })])
    expect(authorization.signedName).toBe('Alice Lee') // the earlier top-level shape still reads

    const ps = json('people-search.json')
    expect(ps.listings).toEqual([expect.objectContaining({ site: 'SearchPeopleFree', phones: ['510-555-0100'], screenshot: `people-search/listings/${listing.id}.png`, youSaidItIsYou: false })])
    expect(ps.optOuts[0]).toMatchObject({ outcome: 'submitted', finalUrl: 'https://www.searchpeoplefree.com/opt-out/done', screenshot: expect.stringMatching(/^people-search\/opt-outs\/.+\.png$/) })
    expect(ps.scans).toContainEqual(expect.objectContaining({ kind: 'audit', sitesTotal: 1 }))
    const result = ps.siteResults.find((r: { notes: string }) => r.notes === 'one listing read')
    expect(result).toMatchObject({ site: 'SearchPeopleFree', outcome: 'found', screenshot: expect.stringMatching(/^people-search\/results\/.+\.png$/) })
    for (const shot of [ps.listings[0].screenshot, ps.optOuts[0].screenshot, result.screenshot]) expect(files.get(shot), shot).toEqual(PNG)

    const activity = json('activity.json')
    expect(activity.find((e: { kind: string }) => e.kind === 'ps_opted_out')).toMatchObject({ detail: { listingId: listing.id, siteId: 'searchpeoplefree' } })
    expect(files.get('README.txt')!.toString()).toContain('account.json')

    // A dependent's export has no login in it: they have none.
    const mayaFiles = await exportZip(token, as(maya))
    expect(mayaFiles.has('account.json')).toBe(false)
    expect(JSON.parse(mayaFiles.get('authorization.json')!.toString()).inForce).toMatchObject({ signedName: 'Alice Lee', signedOnBehalfOf: 'Maya Lee', relationship: 'child', text: expect.stringContaining('parent or legal guardian of Maya Lee') })
    expect([...mayaFiles.values()].map((b) => b.toString('utf8')).join('\n')).not.toContain('alice@example.com')
  })

  it('a managed adult gets a private link to what is done in their name, and can stop it', async () => {
    // Only for an adult who is managed: a child is managed by their parent.
    expect((await h.call('POST', `/api/household/members/${maya}/share`, { email: 'maya@example.com' })).json).toMatchObject({ error: 'not_a_managed_adult' })
    expect((await h.call('POST', `/api/household/members/${rosa}/share`, { email: 'not-an-email' })).status).toBe(400)
    const request = (await h.deps.store.listRequests(rosa)).find((r) => r.channel === 'email')!
    await h.deps.store.saveRequest(rosa, transition(request, { type: 'sent', at: Date.now() }).request)

    expect((await h.call('POST', `/api/household/members/${rosa}/share`, { email: 'rosa@example.com' })).json).toEqual({ ok: true })
    const mail = h.mail.lastTo('rosa@example.com')!
    expect(mail.text).toContain('Alice Lee set this up and says you agreed to it')
    const linkToken = decodeURIComponent(mail.text.match(/shared\?token=(\S+)/)![1]!)
    // Only a hash of the token is stored, and not the address it went to.
    const [row] = await h.deps.db.$client`select * from profile_view_links where user_id = ${rosa}`
    expect(JSON.stringify(row)).not.toContain(linkToken)
    expect(JSON.stringify(row)).not.toContain('rosa@example.com')

    // No sign-in: the token is the key.
    const seen = await h.callAs<SharedView>(null, 'POST', '/api/shared', { token: linkToken })
    expect(seen.status).toBe(200)
    expect(seen.json).toMatchObject({ name: 'Rosa Lee', managedBy: 'Alice Lee', status: 'active', stoppedAt: null, totals: { contacted: 1, waiting: 1 } })
    expect(seen.json.authorization).toMatchObject({ signedBy: 'Alice Lee', text: expect.stringContaining('am authorized by Rosa Lee to act for them') })
    expect(seen.json.requests).toEqual([{ broker: expect.any(String), label: 'Request sent', sentAt: expect.any(Number) }])
    // It shows what is done, not the mail or the mailbox.
    expect(JSON.stringify(seen.json)).not.toMatch(/@mail\.localhost|alice@example\.com/)
    for (const bad of ['x'.repeat(43), linkToken.slice(0, -2) + 'zz']) expect((await h.callAs(null, 'POST', '/api/shared', { token: bad })).status).toBe(404)
    expect((await h.callAs(null, 'POST', '/api/shared', {})).status).toBe(400)

    // "Stop everything": stopped at once, the authorization signed for them withdrawn and recorded as withdrawn, and
    // the people who manage them are told.
    const scanBefore = (await h.deps.store.latestScan(rosa))?.id ?? null
    const stopped = (await h.callAs<SharedView>(null, 'POST', '/api/shared/stop', { token: linkToken })).json
    expect(stopped).toMatchObject({ status: 'paused', stoppedAt: expect.any(Number), authorization: null })
    expect(await h.deps.store.getCustomer(rosa)).toMatchObject({ status: 'paused', authorization: null, authorizationRevokedAt: expect.any(Number), stoppedByPersonAt: stopped.stoppedAt })
    // The app is told that it was the person: it must not offer the one who manages them to sign again.
    expect((await h.call<Me>('GET', '/api/me', undefined, as(rosa))).json.customer).toMatchObject({ authorizationRevokedAt: expect.any(Number), stoppedByPersonAt: stopped.stoppedAt })
    expect((await h.deps.store.listAuthorizationRecords(rosa)).map((r) => r.kind)).toEqual(['signed', 'revoked'])
    expect((await h.deps.store.listEvents(rosa, {})).map((e) => e.kind)).toContain('stopped_by_person')
    expect(h.mail.lastTo('alice@example.com')!.subject).toBe('Work was stopped for someone you manage')
    expect(h.mail.lastTo('alice@example.com')!.text).toMatch(/cannot be signed again or resumed until they allow it themselves/)
    // Pressing it twice changes nothing more.
    expect((await h.callAs<SharedView>(null, 'POST', '/api/shared/stop', { token: linkToken })).json.stoppedAt).toBe(stopped.stoppedAt)
    expect((await h.deps.store.listAuthorizationRecords(rosa)).map((r) => r.kind)).toEqual(['signed', 'revoked'])

    // Counted once the stop stands: a turn that began just before it may still have been starting.
    await new Promise((r) => setTimeout(r, 300))
    const turnsBefore = h.agent.calls.filter((c) => c.userId === rosa).length
    // It is the person's stop, not a pause. The one who manages them cannot undo it: not by resuming, not by signing
    // for them again, not by a name change that carries a signature, and nothing can be started in their name.
    const refused = { status: 409, json: { error: 'stopped_by_person', message: expect.stringMatching(/Only they can allow it again/) } }
    expect(await h.call('POST', '/api/agent/resume', undefined, as(rosa))).toMatchObject(refused)
    expect(await h.authorize('Alice Lee', token, as(rosa))).toMatchObject(refused)
    const again = (await h.call<{ textHash: string }>('GET', '/api/authorization?legalName=Rosa%20Maria%20Lee', undefined, as(rosa))).json
    expect(await h.call('POST', '/api/profile/name', { legalName: 'Rosa Maria Lee', signedName: 'Alice Lee', agree: true, textHash: again.textHash }, as(rosa))).toMatchObject({ status: 409, json: { error: 'stopped_by_person' } })
    expect(await h.call('POST', '/api/people-search/scan', undefined, as(rosa))).toMatchObject(refused)
    expect(await h.call('POST', '/api/onboarding/approve', undefined, as(rosa))).toMatchObject(refused)
    expect(await h.deps.store.getCustomer(rosa)).toMatchObject({ status: 'paused', authorization: null, legalName: 'Rosa Lee', stoppedByPersonAt: stopped.stoppedAt })
    expect(mayAct(h.deps, await h.deps.store.getCustomer(rosa))).toBe(false)
    await new Promise((r) => setTimeout(r, 300))
    expect(h.agent.calls.filter((c) => c.userId === rosa).length).toBe(turnsBefore)
    expect((await h.deps.store.latestScan(rosa))?.id ?? null).toBe(scanBefore) // no new scan was queued

    // A new link replaces the old one, and the stop stays: it is kept on the profile, not on the link.
    await h.call('POST', `/api/household/members/${rosa}/share`, { email: 'rosa@example.com' })
    expect((await h.callAs(null, 'POST', '/api/shared', { token: linkToken })).status).toBe(404)
    const newToken = decodeURIComponent(h.mail.lastTo('rosa@example.com')!.text.match(/shared\?token=(\S+)/)![1]!)
    expect((await h.callAs<SharedView>(null, 'POST', '/api/shared', { token: newToken })).json).toMatchObject({ status: 'paused', stoppedAt: stopped.stoppedAt })
    expect(await h.call('POST', '/api/agent/resume', undefined, as(rosa))).toMatchObject(refused)

    // Only the person lifts it, from their own page. Nothing starts by that: someone has to sign for them again.
    const allowed = (await h.callAs<SharedView>(null, 'POST', '/api/shared/start', { token: newToken })).json
    expect(allowed).toMatchObject({ status: 'paused', stoppedAt: null, authorization: null })
    expect(h.mail.lastTo('alice@example.com')!.subject).toBe('Someone you manage allowed the work again')
    expect(await h.deps.store.getCustomer(rosa)).toMatchObject({ status: 'paused', authorization: null, stoppedByPersonAt: null })
    expect((await h.authorize('Alice Lee', token, as(rosa))).status).toBe(200)
    expect((await h.deps.store.getCustomer(rosa))!.authorization).toMatchObject({ signedName: 'Alice Lee', onBehalfOf: 'Rosa Lee' })
    // The operator can lift a stop too (when the person asks), and there is nothing to lift now.
    expect(await allowAgainByPerson(h.deps, rosa, 'operator')).toBe(false)

    // Links are limited per day.
    await h.call('POST', `/api/household/members/${rosa}/share`, { email: 'rosa@example.com' })
    expect((await h.call('POST', `/api/household/members/${rosa}/share`, { email: 'rosa@example.com' })).status).toBe(429)
  })

  it('a removed dependent: no new mail is stored, and they are deleted for good after the stated days if nobody acts', async () => {
    const mailbox = (await h.deps.store.getCustomer(maya))!.mailbox!
    await h.call('DELETE', `/api/household/members/${maya}`)
    const hh = await household()
    expect(hh.removed?.map((r) => r.profileId)).toEqual([maya])
    // Queued work for them is gone, and mail to their mailbox is dropped unstored.
    const [jobs] = await h.deps.db.$client`select count(*)::int as n from pgboss.job where data->>'userId' = ${maya} and state in ('created', 'retry')`
    expect(jobs!.n).toBe(0)
    const dropped = await handleInbound(h.deps, { to: mailbox, from: 'privacy@broker.example', subject: 'Re: your request', text: 'About Maya', messageId: '<late@broker.example>', references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: 'x' })
    expect(dropped).toEqual({ status: 'discarded' })
    expect(await h.deps.store.listMessages(maya)).toEqual([])

    // Not yet due: kept.
    expect(await deleteExpiredDependents(h.deps, Date.now() + (REMOVED_DEPENDENT_DAYS - 1) * DAY)).toBe(0)
    expect(await h.deps.store.getCustomer(maya)).not.toBeNull()
    // Due: every row gone, the owner told in their feed, the mailbox tombstoned like any deleted profile.
    expect(await deleteExpiredDependents(h.deps, Date.now() + (REMOVED_DEPENDENT_DAYS + 1) * DAY)).toBe(1)
    expect(await h.deps.store.getCustomer(maya)).toBeNull()
    expect(await h.deps.store.listRequests(maya)).toEqual([])
    expect((await household()).removed).toEqual([])
    expect((await h.deps.store.listEvents(alice, {})).some((e) => e.kind === 'dependent_deleted' && /30 days ago/.test(e.summary))).toBe(true)
    expect(await h.deps.store.isMailboxTombstoned(mailbox)).toBe(true)
    // An active dependent is never touched by it.
    expect(await h.deps.store.getCustomer(rosa)).not.toBeNull()
  })

  it('deleting an account: work that was still running leaves nothing behind once it ends', async () => {
    const t2 = await h.signIn('bob@example.com')
    const bob = (await h.callAs<Me>(t2, 'GET', '/api/me')).json.user!.id
    await h.callAs(t2, 'POST', '/api/onboarding/profile', { legalName: 'Bob Stone', jurisdiction: 'us-ca' })
    await h.authorize('Bob Stone', t2)
    const request = (await h.deps.store.listRequests(bob))[0]!
    expect((await h.callAs(t2, 'DELETE', '/api/account', { confirm: 'DELETE' })).status).toBe(200)
    expect(await h.deps.store.getCustomer(bob)).toBeNull()
    // The sweep is queued for after the longest job could have ended; it names no profile.
    const sweeps = await h.deps.db.$client<{ data: unknown }[]>`select data from pgboss.job where name = 'orphan-sweep'`
    expect(sweeps.length).toBeGreaterThanOrEqual(2)
    expect(JSON.stringify(sweeps)).not.toContain(bob)

    // The first line of defence: the store refuses to write under an id that is gone, so a form run or a scan that
    // was in flight stores nothing when it ends.
    await expect(h.deps.store.saveRequest(bob, { ...request, state: 'sent', sentAt: Date.now() })).rejects.toThrow(ProfileGoneError)
    await expect(h.deps.store.addEvent(bob, { actor: 'agent', kind: 'form_submitted', ref: request.ref, summary: 'late' })).rejects.toThrow(ProfileGoneError)
    // The second line: whatever slips past it (a write that had begun before the profile went) is swept. Made here
    // by letting the writes through while a profile row exists, then taking the row away as the deletion did.
    await h.deps.store.ensureCustomer(bob)
    await h.deps.store.saveRequest(bob, { ...request, state: 'sent', sentAt: Date.now() })
    await h.deps.store.addFormRun(bob, request.ref, { outcome: 'submitted', finalUrl: 'https://broker.example/done', screenshot: PNG.toString('base64'), notes: 'late', steps: 2, model: 'm', seconds: 5 })
    await h.deps.store.addEvent(bob, { actor: 'agent', kind: 'form_submitted', ref: request.ref, summary: 'late' })
    const scanId = await h.deps.store.createScan(bob, { trigger: 'audit', mode: 'approve', sitesTotal: 1 })
    await h.deps.store.addSiteResult(bob, scanId, 'searchpeoplefree', { outcome: 'none', candidates: 0, notes: 'late', finalUrl: null, screenshot: PNG.toString('base64') })
    await h.deps.db.$client`delete from customers where user_id = ${bob}`
    expect(existsSync(join(h.deps.env.filesDir, 'screenshots', bob))).toBe(true)

    const swept = await sweepOrphans(h.deps)
    expect(swept.rows).toBeGreaterThanOrEqual(5)
    expect(swept.files).toBeGreaterThanOrEqual(2)
    expect(existsSync(join(h.deps.env.filesDir, 'screenshots', bob))).toBe(false)
    for (const table of ['requests', 'form_runs', 'events', 'people_search_scans', 'people_search_results']) {
      const [row] = await h.deps.db.$client.unsafe<{ n: number }[]>(`select count(*)::int as n from "${table}" where user_id = $1`, [bob])
      expect(row!.n, table).toBe(0)
    }
    // People who exist keep everything.
    expect((await h.deps.store.listRequests(alice)).length).toBeGreaterThan(100)
    expect((await h.deps.store.listRequests(rosa)).length).toBeGreaterThan(100)
    expect((await h.deps.store.listEvents(alice, {})).length).toBeGreaterThan(3)
    expect(await sweepOrphans(h.deps)).toEqual({ rows: 0, files: 0 })
    h.setToken(token)
  })
})
