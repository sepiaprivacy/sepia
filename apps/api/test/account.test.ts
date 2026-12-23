// "Your data": export (GET /api/account/export), account deletion (DELETE /api/account) and a guardian's permanent
// deletion of a dependent (DELETE /api/household/members/:id?purge=1). Each `it` builds on the previous ones.
//
// alice  owner of "The Lees": carol (adult member), maya (dependent child), noah (dependent, removed earlier)
// bob    unrelated, onboarded, with his own mail and files: must be untouched by everything here
// dave   owner of "Hills": erin (adult member, deletes her own account), lia (dependent, purged by dave)

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ATTESTATION_VERSION } from '@sepia/contracts'
import { PROFILE_HEADER, type AccountDeleted, type Household, type InboundMail, type Me } from '@sepia/contracts'
import { transition } from '@sepia/core'
import { unzip } from '../src/zip.ts'
import { DATABASE_URL, SELF_TOKEN, setup, type Harness } from './helpers.ts'

const as = (profileId: string) => ({ [PROFILE_HEADER]: profileId })
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

describe.skipIf(!DATABASE_URL)('your data: export and deletion', () => {
  let h: Harness
  const t: Record<string, string> = {}
  const id: Record<string, string> = {}
  const mailbox: Record<string, string> = {}
  const formRun: Record<string, string> = {}

  beforeAll(async () => {
    h = await setup('dev')
  })
  afterAll(async () => {
    await h?.close()
  })

  async function signUp(name: string) {
    t[name] = await h.signIn(`${name}@example.com`)
    h.setToken(null)
    id[name] = (await h.callAs<Me>(t[name]!, 'GET', '/api/me')).json.user!.id
  }

  /** Onboard a profile (own, or a dependent via header) and give it letters, a reply with raw mail, a form run with a
   * screenshot, a push token and a scheduled wake-up, so every table and both file folders hold something. */
  async function populate(token: string, profileId: string, legalName: string, signedName: string, headers: Record<string, string> = {}) {
    await h.callAs(token, 'POST', '/api/onboarding/profile', { legalName, jurisdiction: 'us-ca', city: 'Oakland', phone: '+1 510 555 0100' }, headers)
    if (headers[PROFILE_HEADER]) {
      await h.callAs(token, 'POST', '/api/onboarding/emails', { address: `${legalName.split(' ')[0]!.toLowerCase()}@kids.example` }, headers)
      const c = (await h.deps.store.getCustomer(profileId))!
      await h.deps.store.confirmEmailToken(c.knownEmails[0]!.token!)
    } else {
      // The sign-in email goes into letters only because the person adds it.
      await h.callAs(token, 'POST', '/api/onboarding/emails', { address: `${legalName.split(' ')[0]!.toLowerCase()}@example.com` })
    }
    const me = (await h.authorize<Me>(signedName, token, headers)).json
    expect(me.customer?.onboardingStep).toBe('approve')
    await h.callAs(token, 'POST', '/api/onboarding/approve', undefined, headers)
    const c = (await h.deps.store.getCustomer(profileId))!
    const req = (await h.deps.store.listRequests(profileId)).find((r) => r.channel === 'email')!
    await h.deps.store.saveRequest(profileId, transition(req, { type: 'sent', at: Date.now() }).request)
    await h.deps.store.addMessage(profileId, { ref: req.ref, direction: 'out', messageId: `<${profileId}-letter@x>`, mail: { from: c.mailbox!, to: 'privacy@broker.example', subject: `Deletion request for ${legalName}`, text: `Please delete ${legalName}.` } })
    await h.deps.store.addEvent(profileId, { actor: 'agent', kind: 'letter_sent', ref: req.ref, summary: `Letter sent for ${legalName}` })
    expect((await h.callAs(token, 'POST', '/api/dev/reply', { ref: req.ref, text: `We deleted ${legalName}. Ticket 4471.` }, headers)).json).toMatchObject({ status: 'stored' })
    formRun[profileId] = await h.deps.store.addFormRun(profileId, req.ref, { outcome: 'submitted', finalUrl: 'https://broker.example/done', screenshot: PNG.toString('base64'), notes: 'ok', steps: 3, model: 'm', seconds: 9 })
    await h.deps.store.addTask(profileId, { ref: req.ref, kind: 'question', title: `Question for ${legalName}`, body: 'b', options: ['Yes'] })
    // A phone belongs to the login (also when a dependent's profile is open), so the token names no profile.
    await h.callAs(token, 'POST', '/api/push-token', { token: `ExponentPushToken[phone-of-${legalName.split(' ')[0]!.toLowerCase()}]`, platform: 'ios' }, headers)
    await h.deps.store.scheduleWake(profileId, Date.now() + 86_400_000, { type: 'deadline', ref: req.ref })
    mailbox[profileId] = c.mailbox!
    return req.ref
  }

  async function exportZip(token: string, headers: Record<string, string> = {}) {
    const res = await h.app.request('/api/account/export', { headers: { origin: 'http://localhost:8081', authorization: `Bearer ${token}`, ...headers } })
    if (res.status !== 200) return { status: res.status, json: await res.json(), files: new Map<string, Buffer>() }
    expect(res.headers.get('content-type')).toBe('application/zip')
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="sepia-export-\d{4}-\d{2}-\d{2}\.zip"$/)
    const files = await unzip(Buffer.from(await res.arrayBuffer()))
    return { status: 200, json: null, files: new Map([...files].map(([k, v]) => [k.replace(/^sepia-export\//, ''), v])) }
  }
  const all = (files: Map<string, Buffer>) => [...files.values()].map((b) => b.toString('utf8')).join('\n')

  /** Every row, in every table of the app and of pg-boss, whose text mentions `needle`. */
  async function rowsMentioning(needle: string): Promise<string[]> {
    const sql = h.deps.db.$client
    const tables = await sql<{ s: string; t: string }[]>`select table_schema as s, table_name as t from information_schema.tables where table_schema in ('public', 'pgboss') and table_type = 'BASE TABLE'`
    expect(tables.length).toBeGreaterThan(10)
    const hits: string[] = []
    for (const { s, t: name } of tables) {
      const [row] = await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from "${s}"."${name}" x where position($1 in x::text) > 0`, [needle])
      if (row!.n) hits.push(`${s}.${name}: ${row!.n}`)
    }
    return hits
  }

  it('sets up two unrelated customers, a household with an adult and dependents, and their data', async () => {
    for (const n of ['alice', 'bob', 'carol', 'dave', 'erin']) await signUp(n)
    await populate(t.alice!, id.alice!, 'Alice Lee', 'Alice Lee')
    await populate(t.bob!, id.bob!, 'Bob Stone', 'Bob Stone')
    await h.callAs(t.alice!, 'POST', '/api/household', { name: 'The Lees' })
    let hh = (await h.callAs<Household>(t.alice!, 'POST', '/api/household/dependents', { legalName: 'Maya Lee', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json
    id.maya = hh.members.find((m) => m.kind === 'dependent')!.profileId
    await populate(t.alice!, id.maya!, 'Maya Lee', 'Alice Lee', as(id.maya!))
    hh = (await h.callAs<Household>(t.alice!, 'POST', '/api/household/dependents', { legalName: 'Noah Lee', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json
    id.noah = hh.members.find((m) => m.kind === 'dependent' && m.profileId !== id.maya!)!.profileId
    await h.deps.store.addEvent(id.noah!, { actor: 'user', kind: 'note', ref: null, summary: 'Noah data' })
    await h.callAs(t.alice!, 'DELETE', `/api/household/members/${id.noah!}`) // detached: data kept
    // carol joins as an adult member
    await h.callAs(t.alice!, 'POST', '/api/household/invites', { email: 'carol@example.com' })
    const link = [...h.mail.outbox].reverse().find((m) => m.to === 'carol@example.com')!.text.match(/invite\?token=(\S+)/)![1]!
    expect((await h.callAs(t.carol!, 'POST', '/api/household/invites/accept', { token: decodeURIComponent(link) })).status).toBe(200)

    for (const p of [id.alice!, id.bob!, id.maya!]) {
      expect(existsSync(join(h.deps.env.filesDir, 'raw', p))).toBe(true)
      expect(existsSync(join(h.deps.env.filesDir, 'screenshots', p))).toBe(true)
    }
  })

  it('every new route needs a session', async () => {
    expect((await h.callAs(null, 'GET', '/api/account/export')).status).toBe(401)
    expect((await h.callAs(null, 'DELETE', '/api/account', { confirm: 'DELETE' })).status).toBe(401)
    expect((await h.callAs(null, 'DELETE', `/api/household/members/${id.maya!}?purge=1`, { confirm: 'DELETE' })).status).toBe(401)
  })

  it('exports the acting profile as a ZIP: every file, decrypted, readable, and nobody else', async () => {
    const { status, files } = await exportZip(t.alice!)
    expect(status).toBe(200)
    const names = [...files.keys()]
    for (const f of ['README.txt', 'profile.json', 'emails.json', 'authorization.json', 'requests.json', 'messages/index.txt', 'messages/index.json', 'form-runs/index.json', 'tasks.json', 'activity.json', 'household.json'])
      expect(names, f).toContain(f)

    const profile = JSON.parse(files.get('profile.json')!.toString())
    expect(profile).toMatchObject({ legalName: 'Alice Lee', city: 'Oakland', sepiaMailbox: mailbox[id.alice!], kind: 'own profile' })
    // A profile holds no phone number. The one this client sent with the profile (populate) was not kept anywhere.
    expect(profile).not.toHaveProperty('phone')
    for (const [name, file] of files) expect(file.toString('latin1'), name).not.toContain('555 0100')
    // Alice put her sign-in address into her letters (populate), and the export says brokers are told it.
    expect(JSON.parse(files.get('emails.json')!.toString())).toEqual([{ address: 'alice@example.com', confirmedAt: expect.any(String), listedInLetters: true }])
    expect(JSON.parse(files.get('authorization.json')!.toString())).toMatchObject({ signedName: 'Alice Lee', version: expect.any(String) })
    expect(files.get('README.txt')!.toString()).toContain('What is in this archive')

    const emls = names.filter((n) => n.startsWith('messages/') && n.endsWith('.eml'))
    expect(emls).toHaveLength(2)
    const sent = files.get(emls.find((n) => n.includes('_sent_'))!)!.toString()
    expect(sent).toContain('Subject: Deletion request for Alice Lee')
    expect(sent).toContain('Please delete Alice Lee.')
    const received = files.get(emls.find((n) => n.includes('_received_'))!)!.toString()
    expect(received).toMatch(/^From: .+\r\nTo: /) // the raw message as received, decrypted
    expect(received).toContain('We deleted Alice Lee. Ticket 4471.')
    expect(files.get('messages/index.txt')!.toString()).toContain('Deletion request for Alice Lee')

    expect(files.get(`form-runs/${formRun[id.alice!]}.png`)).toEqual(PNG)
    const reqFiles = names.filter((n) => n.startsWith('requests/'))
    expect(reqFiles.length).toBe(1)
    const detail = JSON.parse(files.get(reqFiles[0]!)!.toString())
    expect(detail.timeline.map((e: { kind: string }) => e.kind)).toEqual(expect.arrayContaining(['letter_sent', 'mail_received']))
    expect(detail.messages).toHaveLength(2)
    expect(detail.formRuns[0].screenshot).toBe(`form-runs/${formRun[id.alice!]}.png`)
    expect(JSON.parse(files.get('tasks.json')!.toString()).map((x: { title: string }) => x.title)).toContain('Question for Alice Lee')
    expect(JSON.parse(files.get('activity.json')!.toString()).map((e: { summary: string }) => e.summary)).toContain('You exported your data.')
    expect(JSON.parse(files.get('household.json')!.toString())).toMatchObject({ name: 'The Lees', yourRole: 'owner', people: 3 })

    const text = all(files)
    for (const other of ['Bob Stone', 'Maya Lee', 'Noah', 'carol@example.com', mailbox[id.bob!]!, mailbox[id.maya!]!]) expect(text, other).not.toContain(other)
    expect((await h.deps.store.listEvents(id.alice!, {})).some((e) => e.kind === 'data_exported')).toBe(true)
  })

  it("a guardian exports a dependent's data through the header; nobody else can", async () => {
    const { status, files } = await exportZip(t.alice!, as(id.maya!))
    expect(status).toBe(200)
    expect(JSON.parse(files.get('profile.json')!.toString())).toMatchObject({ legalName: 'Maya Lee', kind: 'dependent', sepiaMailbox: mailbox[id.maya!] })
    expect(JSON.parse(files.get('authorization.json')!.toString())).toMatchObject({ signedName: 'Alice Lee', signedOnBehalfOf: 'Maya Lee', signedBy: 'guardian' })
    expect(JSON.parse(files.get('household.json')!.toString())).toMatchObject({ kind: 'dependent', relationship: 'child' })
    const text = all(files)
    expect(text).toContain('We deleted Maya Lee.')
    for (const other of ['Please delete Alice Lee', 'Bob Stone', mailbox[id.alice!]!, mailbox[id.bob!]!]) expect(text, other).not.toContain(other)

    // Another adult in the same household, an unrelated user, forged and removed profiles: 403, nothing exported.
    for (const [who, target] of [['carol', id.alice!], ['carol', id.maya!], ['bob', id.alice!], ['bob', id.maya!], ['alice', id.carol!], ['alice', id.bob!], ['alice', id.noah!]] as const) {
      const r = await exportZip(t[who]!, as(target))
      expect(r.status, `${who} -> ${target}`).toBe(403)
      expect(r.json).toMatchObject({ error: 'profile_forbidden' })
    }
    expect((await h.deps.store.listEvents(id.bob!, {})).some((e) => e.kind === 'data_exported')).toBe(false)
  })

  it('rate-limits exports to 3 an hour per profile', async () => {
    for (let i = 0; i < 3; i++) expect((await exportZip(t.bob!)).status).toBe(200)
    const r = await exportZip(t.bob!)
    expect(r.status).toBe(429)
    expect(r.json).toMatchObject({ error: 'export_rate_limited' })
  })

  it('deletion needs the typed confirmation', async () => {
    for (const body of [undefined, {}, { confirm: 'delete' }, { confirm: 'yes' }, { confirm: true }]) expect((await h.callAs(t.alice!, 'DELETE', '/api/account', body)).status).toBe(400)
  })

  it('an owner with other adults in the household must remove them first', async () => {
    const r = await h.callAs(t.alice!, 'DELETE', '/api/account', { confirm: 'DELETE', deleteDependents: true })
    expect(r.status).toBe(409)
    expect(r.json).toMatchObject({ error: 'owner_must_transfer_or_remove' })
    expect((await h.callAs(t.alice!, 'GET', '/api/me')).status).toBe(200)
    // a pending invite counts as another adult too
    await h.callAs(t.alice!, 'DELETE', `/api/household/members/${id.carol}`)
    await h.callAs(t.alice!, 'POST', '/api/household/invites', { email: 'pending@example.com' })
    expect((await h.callAs(t.alice!, 'DELETE', '/api/account', { confirm: 'DELETE', deleteDependents: true })).json).toMatchObject({ error: 'owner_must_transfer_or_remove' })
    const invite = (await h.callAs<Household>(t.alice!, 'GET', '/api/household')).json.members.find((m) => m.status === 'invited')!
    await h.callAs(t.alice!, 'DELETE', `/api/household/invites/${invite.profileId}`)
  })

  it('an owner whose household holds only dependents must confirm deleting them (removed ones included)', async () => {
    const r = await h.callAs(t.alice!, 'DELETE', '/api/account', { confirm: 'DELETE' })
    expect(r.status).toBe(409)
    expect(r.json).toMatchObject({ error: 'dependents_need_confirmation', dependents: 2 })
    expect(await h.deps.store.getCustomer(id.maya!)).not.toBeNull()
  })

  it('deletes the account and its dependents: every row, file, job and session; the mailbox is tombstoned', async () => {
    const bobBefore = { requests: (await h.deps.store.listRequests(id.bob!)).length, messages: (await h.deps.store.listMessages(id.bob!)).length, events: (await h.deps.store.listEvents(id.bob!, { limit: 10_000 })).length }
    expect(await rowsMentioning(id.alice!)).not.toEqual([])
    expect((await rowsMentioning(id.alice!)).some((x) => x.startsWith('pgboss.'))).toBe(true) // jobs name the profile

    const r = await h.callAs<AccountDeleted>(t.alice!, 'DELETE', '/api/account', { confirm: 'DELETE', deleteDependents: true })
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ deleted: true, profiles: 3, backupRetentionDays: 30 })

    // Nothing in any table (app, auth, households, pg-boss) mentions the deleted profiles, their mailboxes or the login.
    for (const needle of [id.alice!, id.maya!, id.noah!, mailbox[id.alice!]!, mailbox[id.maya!]!, 'alice@example.com']) expect(await rowsMentioning(needle), needle).toEqual([])
    for (const p of [id.alice!, id.maya!, id.noah!]) {
      expect(existsSync(join(h.deps.env.filesDir, 'raw', p))).toBe(false)
      expect(existsSync(join(h.deps.env.filesDir, 'screenshots', p))).toBe(false)
    }

    // The session is gone: every route answers 401.
    expect((await h.callAs(t.alice!, 'GET', '/api/me')).status).toBe(401)
    expect((await h.callAs(t.alice!, 'GET', '/api/account/export')).status).toBe(401)

    // Mail to the old mailboxes is dropped without being stored; the addresses are reserved, as a hash only.
    expect(await h.deps.store.isMailboxTombstoned(mailbox[id.alice!]!)).toBe(true)
    expect(await h.deps.store.isMailboxTombstoned(mailbox[id.maya!]!.toUpperCase())).toBe(true)
    const mail: InboundMail = { to: mailbox[id.alice!]!, from: 'privacy@broker.example', subject: 'Re: your request', text: 'late reply', messageId: '<late@broker.example>', references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: 'From: privacy@broker.example\r\n\r\nlate reply' }
    expect((await h.call('POST', '/api/inbound/ses', { mails: [mail] })).json).toMatchObject({ received: 1, stored: 0 })
    expect(await rowsMentioning('late reply')).toEqual([])
    const [tomb] = await h.deps.db.$client`select count(*)::int as n from mailbox_tombstones`
    expect(tomb!.n).toBe(2)

    // A count-only audit trail.
    const log = await h.deps.db.$client`select kind, counts from deletion_log order by at`
    expect(log.map((x) => x.kind).sort()).toEqual(['account', 'dependent', 'dependent'])
    expect(log.find((x) => x.kind === 'account')!.counts).toMatchObject({ customers: 1, users: 1, messages: 2, formRuns: 1, mailboxTombstoned: 1 })

    // Bob and carol are untouched.
    expect((await h.callAs<Me>(t.bob!, 'GET', '/api/me')).json.customer?.legalName).toBe('Bob Stone')
    expect((await h.deps.store.listRequests(id.bob!)).length).toBe(bobBefore.requests)
    expect((await h.deps.store.listMessages(id.bob!)).length).toBe(bobBefore.messages)
    expect((await h.deps.store.listEvents(id.bob!, { limit: 10_000 })).length).toBeGreaterThanOrEqual(bobBefore.events)
    expect(existsSync(join(h.deps.env.filesDir, 'raw', id.bob!))).toBe(true)
    expect(existsSync(join(h.deps.env.filesDir, 'screenshots', id.bob!))).toBe(true)
    expect((await h.callAs<Me>(t.carol!, 'GET', '/api/me')).status).toBe(200)

    // The same email can sign up again later as a brand-new, empty account.
    const again = await h.signIn('alice@example.com')
    h.setToken(null)
    const me = (await h.callAs<Me>(again, 'GET', '/api/me')).json
    expect(me.user!.id).not.toBe(id.alice)
    expect(me.customer).toMatchObject({ legalName: null, mailbox: null, onboardingStep: 'profile' })
  })

  it('a member deleting their account is removed from the household; the household carries on', async () => {
    await h.callAs(t.dave!, 'POST', '/api/household', { name: 'Hills' })
    const hh = (await h.callAs<Household>(t.dave!, 'POST', '/api/household/dependents', { legalName: 'Lia Hill', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json
    id.lia = hh.members.find((m) => m.kind === 'dependent')!.profileId
    await populate(t.dave!, id.dave!, 'Dave Hill', 'Dave Hill')
    await populate(t.dave!, id.lia!, 'Lia Hill', 'Dave Hill', as(id.lia!))
    await h.callAs(t.dave!, 'POST', '/api/household/invites', { email: 'erin@example.com', role: 'admin' })
    const link = [...h.mail.outbox].reverse().find((m) => m.to === 'erin@example.com')!.text.match(/invite\?token=(\S+)/)![1]!
    await h.callAs(t.erin!, 'POST', '/api/household/invites/accept', { token: decodeURIComponent(link) })
    await populate(t.erin!, id.erin!, 'Erin Park', 'Erin Park')

    // purge is for dependents only, and never for yourself
    expect((await h.callAs(t.dave!, 'DELETE', `/api/household/members/${id.erin}?purge=1`, { confirm: 'DELETE' })).json).toMatchObject({ error: 'not_a_dependent' })
    expect((await h.callAs(t.dave!, 'DELETE', `/api/household/members/${id.dave}?purge=1`, { confirm: 'DELETE' })).json).toMatchObject({ error: 'use_account_deletion' })

    // The header never changes whose account is deleted: an admin acting as a dependent still deletes only herself.
    const r = await h.callAs<AccountDeleted>(t.erin!, 'DELETE', '/api/account', { confirm: 'DELETE' }, as(id.lia!))
    expect(r.json).toMatchObject({ deleted: true, profiles: 1 })
    expect(await rowsMentioning(id.erin!)).toEqual([])
    expect(await rowsMentioning(mailbox[id.erin!]!)).toEqual([])
    const after = (await h.callAs<Household>(t.dave!, 'GET', '/api/household')).json
    expect(after.members.map((m) => m.profileId).sort()).toEqual([id.dave, id.lia!].sort())
    expect(await h.deps.store.getCustomer(id.lia!)).not.toBeNull()
  })

  it("a guardian permanently deletes a dependent's data; nobody else can", async () => {
    expect((await h.callAs(t.dave!, 'DELETE', `/api/household/members/${id.lia!}?purge=1`)).status).toBe(400) // no confirmation
    expect((await h.callAs(t.bob!, 'DELETE', `/api/household/members/${id.lia!}?purge=1`, { confirm: 'DELETE' })).json).toMatchObject({ error: 'no_household' })
    expect((await h.callAs(t.carol!, 'DELETE', `/api/household/members/${id.lia!}?purge=1`, { confirm: 'DELETE' })).json).toMatchObject({ error: 'no_household' })
    expect(await h.deps.store.getCustomer(id.lia!)).not.toBeNull()

    const hh = await h.callAs<Household>(t.dave!, 'DELETE', `/api/household/members/${id.lia!}?purge=1`, { confirm: 'DELETE' })
    expect(hh.status).toBe(200)
    expect(hh.json.members.map((m) => m.profileId)).toEqual([id.dave])
    expect(await rowsMentioning(id.lia!)).toEqual([])
    expect(await rowsMentioning(mailbox[id.lia!]!)).toEqual([])
    expect(existsSync(join(h.deps.env.filesDir, 'raw', id.lia!))).toBe(false)
    expect((await h.callAs(t.dave!, 'GET', '/api/me', undefined, as(id.lia!))).status).toBe(403)
    expect((await h.deps.store.listEvents(id.dave!, {})).map((e) => e.kind)).toContain('dependent_deleted')
    // dave keeps everything of his own
    expect((await h.callAs<Me>(t.dave!, 'GET', '/api/me')).json.customer?.legalName).toBe('Dave Hill')
    expect(existsSync(join(h.deps.env.filesDir, 'raw', id.dave!))).toBe(true)
  })

  it('a fresh mailbox never reuses a tombstoned address', async () => {
    const provision = h.deps.mail.provisionMailbox.bind(h.deps.mail)
    const dead = mailbox[id.lia!]!
    let calls = 0
    h.deps.mail.provisionMailbox = async (hint) => (++calls === 1 ? dead : provision(hint))
    try {
      await signUp('frank')
      await h.callAs(t.frank!, 'POST', '/api/onboarding/profile', { legalName: 'Frank Ode', jurisdiction: 'us-ca' })
      const me = (await h.authorize<Me>('Frank Ode', t.frank!)).json
      expect(calls).toBe(2)
      expect(me.customer?.mailbox).toBeTruthy()
      expect(me.customer?.mailbox).not.toBe(dead)
    } finally {
      h.deps.mail.provisionMailbox = provision
    }
  })
})

describe.skipIf(!DATABASE_URL)('your data in self mode', () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('self')
  })
  afterAll(async () => {
    await h?.close()
  })

  it('exports and deletes the one local profile, then starts fresh', async () => {
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Lee', jurisdiction: 'us-ca' })
    // There is no sign-in in self mode, so the whole export hangs on the local token.
    expect((await h.app.request('/api/account/export')).status).toBe(401)
    const res = await h.app.request('/api/account/export', { headers: { authorization: `Bearer ${SELF_TOKEN}` } })
    expect(res.status).toBe(200)
    const files = await unzip(Buffer.from(await res.arrayBuffer()))
    expect(JSON.parse(files.get('sepia-export/profile.json')!.toString())).toMatchObject({ legalName: 'Jordan Lee' })
    expect(JSON.parse(files.get('sepia-export/household.json')!.toString())).toBeNull()

    expect((await h.call<AccountDeleted>('DELETE', '/api/account', { confirm: 'DELETE' })).json).toMatchObject({ deleted: true, profiles: 1 })
    const [n] = await h.deps.db.$client`select (select count(*) from customers)::int + (select count(*) from events)::int + (select count(*) from requests)::int as n`
    expect(n!.n).toBe(0)
    const me = (await h.call<Me>('GET', '/api/me')).json
    expect(me.user).toMatchObject({ id: 'local' })
    expect(me.customer?.onboardingStep).toBe('profile')
    // self mode never tombstones the person's own mailbox
    const [tomb] = await h.deps.db.$client`select count(*)::int as n from mailbox_tombstones`
    expect(tomb!.n).toBe(0)
  })
})
