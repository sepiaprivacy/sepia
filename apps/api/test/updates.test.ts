// The updates from start to end, on a real database: which message comes when, never twice, nothing false, nothing
// private. A person's history is written with a clock that can be set, then the job is run at chosen moments. No network.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ATTESTATION_VERSION, PROFILE_HEADER, type Household, type InboundMail, type Me, type ProgressReport, type ProgressView, type UpdateDetail } from '@sepia/contracts'
import { newRequest, type LetterKind, type ReplyKind, type RequestState } from '@sepia/core'
import { createCipher, createStore, type AppStore } from '@sepia/db'
import { MailSendError } from '@sepia/mail'
import { brokers } from '@sepia/broker-data'
import { createApp } from '../src/app.ts'
import { createLogger } from '../src/log.ts'
import { dueNow, explain, noticeMailEvent, preview, sendUpdates, situationOf, stopToken } from '../src/notices.ts'
import { setOutboundPaused } from '../src/ops.ts'
import { PUSH_TEXT } from '../src/push.ts'
import { StubMailDriver } from '../src/stubs.ts'
import { buildDashboard, buildMe } from '../src/views.ts'
import { createDeps } from '../src/wiring.ts'
import { DATABASE_URL, eventsOf, setup, signed, type Harness } from './helpers.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** A Wednesday, 10:00 in Los Angeles: the first letters go out. */
const DAY_ONE = Date.parse('2027-02-03T18:00:00Z')
/** 8:10 in Los Angeles, `n` days after the first letters. */
const morning = (n: number) => Date.parse('2027-02-03T16:10:00Z') + n * DAY
const noon = (n: number) => morning(n) + 4 * HOUR
const list = brokers.filter((b) => b.email && !b.excluded).slice(0, 40)
const PNG = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')

/** Names, places and listing contents that must never leave in an email or an alert. */
const PRIVATE = /Robin|Vale|Fresno|Dorothy|555-01|1980|spokeo|\breq-|people-search\/find/i

describe.skipIf(!DATABASE_URL)('updates', { timeout: 60_000 }, () => {
  let h: Harness
  let clock = 0
  /** The same database with a clock of its own, to write a history. */
  let past: AppStore
  const pushes: { to: string; body: string; channelId: string; data?: unknown }[] = []
  let made = 0

  beforeAll(async () => {
    h = await setup('dev', {
      env: { LETTERS_PER_DAY: '20' },
      fetch: (async (_u: unknown, init?: RequestInit) => {
        pushes.push(...(JSON.parse(String(init?.body)) as typeof pushes))
        return new Response(JSON.stringify({ data: [{ status: 'ok' }] }))
      }) as typeof fetch,
    })
    past = createStore(h.deps.db, { cipher: createCipher(h.deps.env.encryptionKey), files: h.deps.files, now: () => clock })
  })
  afterAll(async () => {
    await h?.close()
  })
  beforeEach(() => {
    pushes.length = 0
  })

  interface Person {
    id: string
    email: string
    token: string
    refs: string[]
  }
  /** Somebody in California who finished setup the day before the first letters, with `n` companies on their list. */
  async function person(n = 30, over: { tz?: string } = {}): Promise<Person> {
    const email = `person${++made}@example.com`
    const token = await h.signIn(email)
    h.setToken(null)
    const id = (await h.callAs<Me>(token, 'GET', `/api/me${over.tz ? `?tz=${encodeURIComponent(over.tz)}` : ''}`)).json.user!.id
    clock = DAY_ONE - DAY
    await past.updateCustomer(id, { legalName: 'Robin Vale', jurisdiction: 'us-ca', city: 'Fresno', region: 'CA', mailbox: `box${made}@mail.localhost`, status: 'active', firstLettersApprovedAt: clock, ...signed('Robin Vale') })
    const refs = list.slice(0, n).map((_, i) => `req-${String(made).padStart(4, '0')}${String(i).padStart(12, '0')}`)
    await past.seedRequests(id, list.slice(0, n).map((b, i) => newRequest(refs[i]!, b.id, 'us-ca')))
    await h.deps.db.$client`update customers set created_at = ${DAY_ONE - 2 * DAY} where user_id = ${id}`
    return { id, email, token, refs }
  }
  async function letter(p: Pick<Person, 'id'>, ref: string, at: number, kind: LetterKind = 'request') {
    clock = at
    const r = (await past.getRequest(p.id, ref))!
    if (kind === 'request') await past.saveRequest(p.id, { ...r, state: 'sent', sentAt: at, dueAt: at + 45 * DAY })
    await past.addMessage(p.id, { ref, direction: 'out', messageId: `<${ref}-${kind}@mail.localhost>`, mail: { from: 'x@mail.localhost', to: 'privacy@broker.example', subject: `Request [${ref}]`, text: 'I am Robin Vale of Fresno.' } })
    await past.addEvent(p.id, { actor: 'agent', kind: 'letter_sent', ref, summary: 'Sent.', ...(kind === 'request' ? {} : { data: { letter: kind } }) })
  }
  async function reply(p: Pick<Person, 'id'>, ref: string, at: number, kind: ReplyKind, state?: RequestState) {
    clock = at
    const mail: InboundMail = { to: 'x@mail.localhost', from: 'privacy@broker.example', subject: 'Re', text: `About Robin Vale: ${kind}`, messageId: `<${ref}-${kind}-${at}@broker.example>`, references: [], spf: 'pass', dkim: 'pass', receivedAt: at, raw: '' }
    const { id } = await past.addInbound(p.id, { mail, ref, authentic: true })
    await past.classifyMessage(p.id, id, kind, 'We have removed Robin Vale.')
    await past.markHandled(p.id, id)
    if (state) {
      const r = (await past.getRequest(p.id, ref))!
      const { dueAt: _due, ...rest } = r
      await past.saveRequest(p.id, ['deleted', 'no_record', 'opted_out'].includes(state) ? { ...rest, state, closedAt: at } : { ...r, state })
    }
    return id
  }
  async function listing(p: Pick<Person, 'id'>, slug: string, at: number, verdict: 'match' | 'possible' = 'match') {
    clock = at
    const { listing: l } = await past.upsertListing(p.id, { siteId: 'spokeo', listingUrl: `https://www.spokeo.com/${slug}`, verdict, scanId: 's', now: at, screenshot: PNG, details: { name: 'Robin Vale', age: 47, locations: ['Fresno, CA'], relatives: ['Dorothy Vale'], phones: ['559-555-0100'], reasons: [] } })
    if (verdict === 'match') await past.setListingStatus(p.id, l.id, 'submitted', { submittedAt: at })
    return l.id
  }
  const pageGone = async (p: Pick<Person, 'id'>, id: string, at: number) => {
    clock = at
    await past.setListingStatus(p.id, id, 'removed')
    await past.addEvent(p.id, { actor: 'system', kind: 'ps_listing_removed', ref: null, summary: 'Gone.', data: { listingId: id, siteId: 'spokeo' } })
  }
  /** The first day: twenty letters. Its message is sent, so the rest of a test is about what follows. */
  async function started(n = 30, sent = 20): Promise<Person> {
    const p = await person(n)
    for (const ref of p.refs.slice(0, sent)) await letter(p, ref, DAY_ONE)
    expect(await run(p, DAY_ONE + 10 * 60_000)).toEqual(['Your first letters are out'])
    return p
  }
  /** They answered every open card. */
  const answered = (p: Pick<Person, 'id'>) => h.deps.db.$client`update tasks set status = 'done' where user_id = ${p.id}`
  const inbox = (p: { email: string }) => h.mail.outbox.filter((m) => m.to === p.email && m.stream === 'updates')
  /** The job, for one person at one moment: the subjects that went out. */
  async function run(p: Pick<Person, 'id' | 'email'>, ...times: number[]): Promise<string[]> {
    const before = inbox(p).length
    for (const at of times) await sendUpdates(h.deps, at, p.id)
    return inbox(p).slice(before).map((m) => m.subject)
  }
  /** The whole day, every half hour. */
  const day = (p: Person, n: number) => run(p, ...Array.from({ length: 48 }, (_, i) => morning(n) - 8 * HOUR + i * 1_800_000))

  // ───────────── when ─────────────

  it('day one: the search, the result, the letters, each when it is true and once', async () => {
    const p = await person()
    const t = Date.parse('2027-02-02T18:00:00Z') // the day before, 10:00
    clock = t
    const scan = await past.createScan(p.id, { trigger: 'audit', mode: 'approve', sitesTotal: 14 })
    expect(await run(p, t + 5 * 60_000)).toEqual([])
    expect(await run(p, t + 20 * 60_000, t + 30 * 60_000)).toEqual(['Your search is running'])
    expect(inbox(p).at(-1)!.text).toContain('14 sites, one search.')

    await listing(p, 'robin-vale', t + HOUR)
    await listing(p, 'r-vale-2', t + HOUR, 'possible')
    for (const [site, outcome] of [['a', 'found'], ['b', 'none'], ['c', 'blocked']] as const) await past.addSiteResult(p.id, scan, site, { outcome, candidates: 0, notes: 'n', finalUrl: null, screenshot: null })
    await past.updateScan(p.id, scan, { status: 'done', finishedAt: t + HOUR, sitesSearched: 3 })
    // A result at night waits for the morning; here it is still daytime.
    expect(await run(p, t + HOUR + 600_000, t + 2 * HOUR, morning(0))).toEqual(['Your audit is ready'])
    const audit = inbox(p).at(-1)!
    expect(audit.text).toMatch(/1 {2}page looks like you\n +1 {2}page might be you, or somebody with the same name\n +2 {2}sites searched\n\nTell us which are yours\. Nothing has been sent to anybody yet\./)
    expect(audit.text).toContain('1 site did not let us look: it refused. The report names it.')

    for (const ref of p.refs.slice(0, 20)) await letter(p, ref, DAY_ONE)
    clock = DAY_ONE + 1000
    for (const ref of p.refs.slice(0, 6)) await past.addEvent(p.id, { actor: 'system', kind: 'letter_delivered', ref, summary: 'Delivered.' })
    // Not while letters are still leaving.
    expect(await run(p, DAY_ONE + 2 * 60_000)).toEqual([])
    expect(await run(p, DAY_ONE + 10 * 60_000, DAY_ONE + HOUR)).toEqual(['Your first letters are out'])
    const first = inbox(p).at(-1)!
    expect(first.text).toContain('20 companies, one letter each.')
    expect(first.text).toContain('Accepted: 6 of 20 so far, by their mail servers')
    expect(first.text).toContain('Around February 4, every company we can email has its first letter.')
    expect(first.text).toContain('Answer by: March 20')
    // The button to the letters stands right after the receipt, before the small print.
    expect(first.text.indexOf('Read your letters')).toBeLessThan(first.text.indexOf('Around February 4'))
  })

  it('nothing between nine in the evening and eight in the morning, where they live', async () => {
    const p = await person(30, { tz: 'Pacific/Honolulu' })
    for (const ref of p.refs.slice(0, 20)) await letter(p, ref, DAY_ONE + 11 * HOUR) // 19:00 in Honolulu
    expect(await run(p, DAY_ONE + 14 * HOUR, DAY_ONE + 20 * HOUR)).toEqual([]) // 22:00 and 04:00
    expect(await run(p, DAY_ONE + 24 * HOUR + 600_000)).toEqual(['Your first letters are out']) // 8:10
  })

  it('the first weeks: a note on mornings with news, one a day, then the week', async () => {
    const p = await started()
    for (const ref of p.refs.slice(20)) await letter(p, ref, noon(1))
    expect(await day(p, 1)).toEqual([])
    // Letters alone wait for the last morning of the first week.
    for (const n of [2, 3, 4, 5]) expect(await day(p, n), String(n)).toEqual([])
    expect(await day(p, 6)).toEqual(['All 30 written to'])
    for (const n of [7, 8, 9, 10, 11, 12, 13]) expect(await day(p, n), String(n)).toEqual([])
    // Day 15: always, and in a quiet week the dates are the message.
    expect(await day(p, 14)).toEqual(['Nothing moved this week'])
    expect(inbox(p).at(-1)!.text).toMatch(/The next answers are due March 20\.|The first answers|March 20: 20 answers due/)
    expect(await day(p, 15)).toEqual([])
  })

  it('the first answer and the first deletion come the same day, once, and are not told again the next morning', async () => {
    const p = await started()
    await reply(p, p.refs[0]!, noon(1), 'auto_reply')
    expect(await run(p, noon(1) + 600_000)).toEqual([]) // a receipt is no answer
    await reply(p, p.refs[1]!, noon(1), 'wants_id', 'answered')
    await letter(p, p.refs[1]!, noon(1) + 1000, 'refuse_id')
    expect(await run(p, noon(1) + 600_000, noon(1) + HOUR)).toEqual(['The first answer is in'])
    expect(inbox(p).at(-1)!.text).toContain('We read it and answered the same day.')

    // A second first the same day waits; the next morning it brings the rest of the news with it.
    await reply(p, p.refs[2]!, noon(1) + 2 * HOUR, 'deleted', 'deleted')
    await reply(p, p.refs[3]!, noon(1) + 2 * HOUR, 'no_record', 'no_record')
    expect(await run(p, noon(1) + 3 * HOUR)).toEqual([])
    expect(await day(p, 2)).toEqual(['One down'])
    const down = inbox(p).at(-1)!
    expect(down.text).toContain('That is their word, not our check.')
    expect(down.text).toMatch(/Also since we last wrote\n\s+1 {2}says it found no record of you\n\s+1 {2}asked for ID, and we refused in writing\n/)
    expect(down.text).not.toMatch(/say they deleted|says it deleted you\n/)
    for (const n of [3, 4, 5, 6]) expect(await day(p, n), String(n)).toEqual([])
    // Later deletions are a number in the next message.
    await reply(p, p.refs[4]!, noon(6), 'deleted', 'deleted')
    expect(await day(p, 7)).toEqual(['2 down so far'])
    expect(inbox(p).at(-1)!.text).toContain('That makes 2 of 20 so far.')
  })

  it('a deletion nobody wrote to us about is not "in writing"', async () => {
    const p = await started()
    clock = noon(1)
    const r = (await past.getRequest(p.id, p.refs[0]!))!
    await past.saveRequest(p.id, { ...r, state: 'deleted', closedAt: noon(1) }) // the person recorded what they were told by phone
    expect(await run(p, noon(1) + 600_000)).toEqual([])
    expect(await day(p, 2)).toEqual(['1 down so far'])
    expect(inbox(p).at(-1)!.text).not.toMatch(/in writing/)
  })

  it('a page checked gone, the last one, and one that came back', async () => {
    const p = await started()
    const [a, b] = [await listing(p, 'one', DAY_ONE - DAY), await listing(p, 'two', DAY_ONE - DAY)]
    // An opt-out that was sent is not a page that is gone.
    clock = noon(1)
    await past.setListingStatus(p.id, a, 'opted_out')
    expect(await run(p, noon(1) + 600_000)).toEqual([])
    await pageGone(p, a, noon(1))
    expect(await run(p, noon(1) + 600_000, noon(1) + HOUR)).toEqual(['We looked again. It is gone.'])
    expect(inbox(p).at(-1)!.text).toContain('1 of 2 pages is gone. 1 is still up, and we keep at them.')
    await pageGone(p, b, noon(5))
    expect(await run(p, noon(5) + 600_000)).toEqual(['The last page is gone'])
    expect(inbox(p).at(-1)!.text).toContain('2 of 2, and we checked each one.')
    // No opt-out is on file for these pages, so none is claimed.
    expect(inbox(p).at(-1)!.text).not.toContain('We asked')

    clock = noon(8)
    await past.setListingStatus(p.id, a, 'reappeared')
    await past.addEvent(p.id, { actor: 'system', kind: 'ps_listing_reappeared', ref: null, summary: 'Back.', data: { listingId: a } })
    expect(await day(p, 9)).toEqual(['One came back'])
    expect(inbox(p).at(-1)!.text).toContain('Asking again is next.')
    expect(await day(p, 10)).toEqual([])
  })

  it('dates arrive: reminders lead once, then the final notices', async () => {
    const p = await started()
    await h.deps.store.setNoticeState(p.id, { pace: 'weekly' })
    for (const ref of p.refs.slice(0, 5)) {
      await letter(p, ref, noon(45), 'reminder')
      clock = noon(45)
      await past.saveRequest(p.id, { ...(await past.getRequest(p.id, ref))!, escalation: 1, dueAt: noon(60) })
    }
    expect(await day(p, 49)).toEqual(['Time is up for 5'])
    expect(inbox(p).at(-1)!.text).toContain('Time is up for 5.')
    await letter(p, p.refs[6]!, noon(50), 'reminder')
    expect(await day(p, 56)).toEqual(['1 reminder went out this week'])
    for (const ref of p.refs.slice(0, 5)) await letter(p, ref, noon(60), 'final_notice')
    expect(await day(p, 63)).toEqual(['Our final notices are out'])
  })

  it('ninety days, then months, and a single message when a result does not wait', async () => {
    const p = await started()
    await reply(p, p.refs[0]!, noon(70), 'deleted', 'deleted')
    expect(await run(p, noon(70) + 600_000)).toEqual(['One down'])
    expect(await day(p, 90)).toEqual(['Your first 90 days'])
    expect(inbox(p).at(-1)!.text).toContain('Written to: 0, now 20')
    expect(await day(p, 91)).toEqual([])
    await reply(p, p.refs[1]!, noon(98), 'deleted', 'deleted')
    expect(await day(p, 99)).toEqual(['2 down so far'])
  })

  it('setup that stopped is mentioned once, on a weekday morning', async () => {
    const p = await person()
    clock = DAY_ONE
    await past.updateCustomer(p.id, { status: 'onboarding', firstLettersApprovedAt: null, authorization: null })
    await h.deps.db.$client`update customers set created_at = ${DAY_ONE} where user_id = ${p.id}`
    expect(await day(p, 0)).toEqual([])
    expect(await day(p, 1)).toEqual(['You were nearly done'])
    expect(inbox(p).at(-1)!.text).toContain('Setup stopped at one step: your signature.')
    for (const n of [2, 5, 6]) expect(await day(p, n)).toEqual([])
  })

  it('letters on hold: said after two hours, and the first letters are announced only when they are out', async () => {
    const p = await person()
    await setOutboundPaused(h.deps, true)
    try {
      await h.deps.store.updateCustomer(p.id, { firstLettersApprovedAt: DAY_ONE })
      expect(await run(p, DAY_ONE + HOUR)).toEqual([])
      expect(await run(p, DAY_ONE + 3 * HOUR, DAY_ONE + 4 * HOUR, morning(1), morning(2))).toEqual(['Your letters are waiting'])
      expect(inbox(p).at(-1)!.text).toContain('30 companies to write to')
    } finally {
      await setOutboundPaused(h.deps, false)
    }
  })

  // ───────────── never twice ─────────────

  it('two runs at once, and a second process, send one', async () => {
    const p = await person()
    for (const ref of p.refs.slice(0, 20)) await letter(p, ref, DAY_ONE)
    const mail = new StubMailDriver({ domain: 'mail.localhost' })
    const other = createDeps({ ...h.deps.env.raw }, { mail, harness: null, log: createLogger({}, 'error') })
    try {
      const at = DAY_ONE + 10 * 60_000
      await Promise.all([sendUpdates(h.deps, at, p.id), sendUpdates(h.deps, at, p.id), sendUpdates(other, at, p.id), sendUpdates(other, at, p.id)])
      await sendUpdates(other, at + HOUR, p.id) // after a restart
      expect(inbox(p).length + mail.outbox.length).toBe(1)
    } finally {
      await other.close()
    }
  })

  it('a send that failed is tried again later, with everything it would have said', async () => {
    const p = await started()
    await reply(p, p.refs[0]!, noon(1), 'acknowledged', 'acknowledged')
    const send = h.mail.send.bind(h.mail)
    h.mail.send = async () => {
      throw new MailSendError('no connection', 'unavailable', 'x', { retryable: true, maybeSent: false })
    }
    try {
      expect(await sendUpdates(h.deps, noon(1) + 600_000, p.id)).toMatchObject({ sent: 0, failed: 1 })
    } finally {
      h.mail.send = send
    }
    expect(await h.deps.store.updateKeys(p.id)).toEqual(new Set(['day-one']))
    // The failure is recorded at the real time of this computer; the wait is counted from there.
    await h.deps.db.$client`update customer_updates set at = ${noon(1) + 600_000} where status = 'failed' and user_id = ${p.id}`
    expect(await run(p, noon(1) + 605_000)).toEqual([]) // not at once
    expect(await run(p, noon(1) + HOUR, noon(1) + 2 * HOUR)).toEqual(['The first answer is in'])
  })

  it('a send that may have gone out is never repeated, and what it held is in the next message', async () => {
    const p = await started()
    for (const ref of p.refs.slice(20)) await letter(p, ref, noon(0))
    const send = h.mail.send.bind(h.mail)
    h.mail.send = async (m) => {
      await send(m) // the provider took it, and then the line broke
      throw new MailSendError('timeout', 'unavailable', 'x', { retryable: true })
    }
    try {
      expect(await sendUpdates(h.deps, morning(1), p.id)).toMatchObject({ sent: 0, failed: 0, unknown: 1 })
    } finally {
      h.mail.send = send
    }
    await h.deps.db.$client`update customer_updates set at = ${morning(1)} where status = 'claimed' and user_id = ${p.id}`
    expect(await day(p, 1)).toEqual([])
    expect(inbox(p).filter((m) => m.subject === 'All 30 written to')).toHaveLength(1)
    await reply(p, p.refs[0]!, noon(1), 'acknowledged', 'acknowledged')
    await h.deps.db.$client`insert into customer_update_keys (user_id, key, update_id) values (${p.id}, 'first-answer', '')`
    expect(await day(p, 2)).toEqual(['An answer came in'])
    expect(inbox(p).at(-1)!.text).toMatch(/10 {2}letters went out/) // whether the first one arrived or not
  })

  it('a process that died while sending: never sent again, and what it held is in the next message', async () => {
    const p = await started()
    for (const ref of p.refs.slice(20)) await letter(p, ref, noon(0))
    const login = (await h.deps.store.updateLogins()).find((l) => l.userId === p.id)!
    const s = (await situationOf(h.deps, login, morning(1)))!
    const due = dueNow(s)!
    expect(due.message.subject).toBe('All 30 written to')
    const id = await h.deps.store.claimUpdate({ userId: p.id, kind: 'note', keys: due.keys, day: s.local.day, told: due.told, message: due.message, discreet: false })
    expect(id).not.toBeNull() // and then the process is gone
    await h.deps.db.$client`update customer_updates set at = ${morning(1)} where id = ${id}`
    expect(await day(p, 1)).toEqual([])
    expect(await day(p, 6)).toEqual(['All 30 written to'])
  })

  it('people from before the ledger do not get a second "first"', async () => {
    const p = await person()
    for (const ref of p.refs.slice(0, 20)) await letter(p, ref, DAY_ONE - 40 * DAY)
    await reply(p, p.refs[0]!, DAY_ONE - 20 * DAY, 'deleted', 'deleted')
    await h.deps.store.setNoticeState(p.id, { digestAt: DAY_ONE - 5 * DAY, firstDeletionAt: DAY_ONE - 20 * DAY })
    await reply(p, p.refs[1]!, DAY_ONE - HOUR, 'deleted', 'deleted')
    const got = [...(await day(p, 0)), ...(await day(p, 1)), ...(await day(p, 5)), ...(await day(p, 7))]
    expect(got).toEqual(['1 down this week'])
    expect(inbox(p).at(-1)!.text).toContain('That makes 2 of 20 so far.')
  })

  it('"this week" is the whole week, also when a note went out the day before', async () => {
    const p = await started()
    // Told one by one as they came, and the last of them in a note on the morning before the weekly message.
    for (const [i, n] of [8, 9, 10, 11, 12].entries()) {
      await reply(p, p.refs[i]!, noon(n), 'deleted', 'deleted')
      await day(p, n)
    }
    await run(p, morning(13))
    await reply(p, p.refs[5]!, noon(13), 'deleted', 'deleted')
    expect(await run(p, morning(14))).toEqual(['6 down this week'])
    expect(inbox(p).at(-1)!.text).toMatch(/6\s+companies say they deleted you|6\s+say they deleted you/)
    // The week after counts from where this one ended: nothing twice.
    expect(await run(p, morning(21))).toEqual(['Nothing moved this week'])
  })

  it('a button that promises one letter opens that letter', async () => {
    const p = await started()
    const first = await reply(p, p.refs[0]!, noon(1), 'acknowledged', 'acknowledged')
    expect(await run(p, noon(1) + 600_000)).toEqual(['The first answer is in'])
    expect(inbox(p).at(-1)!.text).toContain(`/message/${first}`)
    const deletion = await reply(p, p.refs[1]!, noon(2), 'deleted', 'deleted')
    expect(await run(p, noon(2) + 600_000)).toEqual(['One down'])
    expect(inbox(p).at(-1)!.text).toContain(`/message/${deletion}`)
    // The demand for an ID, refused in writing: the refusal itself, by the message's own id.
    await reply(p, p.refs[2]!, noon(5), 'wants_id', 'answered')
    await letter(p, p.refs[2]!, noon(5) + 1000, 'refuse_id')
    expect(await run(p, morning(6))).toEqual(['They asked for your ID. We said no.'])
    const refusal = (await past.listMessages(p.id, { ref: p.refs[2]! })).filter((m) => m.direction === 'out').sort((a, b) => b.at - a.at)[0]!
    expect(inbox(p).at(-1)!.text).toContain(`/message/${refusal.id}`)
    expect((await h.callAs(p.token, 'GET', `/api/messages/${refusal.id}`)).status).toBe(200)
  })

  it('what they have long seen in the app is not announced when updates are switched on later', async () => {
    const p = await person()
    for (const ref of p.refs.slice(0, 20)) await letter(p, ref, DAY_ONE)
    // The app was open the next day, and only then is the switch turned.
    await h.deps.db.$client`update session set updated_at = ${new Date(noon(1)).toISOString()} where user_id = ${p.id}`
    expect(await run(p, noon(1) + HOUR)).toEqual([])
    const q = await person()
    for (const ref of q.refs.slice(0, 20)) await letter(q, ref, DAY_ONE)
    expect(await run(q, noon(1) + HOUR)).toEqual(['Your first letters are out'])
  })

  // ───────────── their choice ─────────────

  it('only what needs me: nothing else is emailed, and all of it is kept in the app', async () => {
    const p = await started()
    expect((await h.callAs<Me>(p.token, 'POST', '/api/notifications', { pace: 'needs_me' })).json.notifications).toMatchObject({ email: true, pace: 'needs_me' })
    await reply(p, p.refs[0]!, noon(1), 'deleted', 'deleted')
    expect(await run(p, noon(1) + 600_000, morning(2), morning(14))).toEqual([])
    const page = (await h.callAs<ProgressView>(p.token, 'GET', '/api/progress')).json
    expect(page.updates.map((u) => [u.subject, u.emailed])).toEqual([['Nothing moved this week', false], ['One down', false], ['Your first letters are out', true]])
    clock = morning(20) - HOUR
    await past.addTask(p.id, { ref: null, kind: 'question', title: 'Robin?', body: 'b', options: [] })
    expect(await run(p, morning(20))).toEqual(['One thing needs you'])
  })

  it('a card is named once, then after three days, then a last time after ten; opening the app ends it', async () => {
    const p = await started()
    await h.deps.store.setNoticeState(p.id, { pace: 'needs_me' })
    clock = noon(1)
    await past.addTask(p.id, { ref: null, kind: 'confirm_listing', title: 'Robin Vale?', body: 'b', options: [] })
    const got: [number, string][] = []
    for (let n = 1; n < 30; n++) for (const m of await run(p, morning(n), morning(n) + HOUR)) got.push([n, m])
    expect(got).toEqual([[2, 'One thing needs you'], [5, 'One thing needs you'], [12, 'One thing needs you']])
    expect(inbox(p).at(-1)!.text).toContain('We will stop asking. One answer is still open.')
    expect(inbox(p).at(-1)!.text).toContain('We will not write about these on their own again.')

    clock = noon(30)
    await past.addTask(p.id, { ref: null, kind: 'question', title: 't', body: 'b', options: [] })
    await h.deps.db.$client`update session set updated_at = ${new Date(noon(30) + 1000).toISOString()} where user_id = ${p.id}`
    expect(await run(p, morning(31), morning(45))).toEqual([])
  })

  it('only what needs me: the question comes that morning, also when a week, a month or the audit is due', async () => {
    for (const n of [14, 119]) {
      const p = await started()
      await h.deps.store.setNoticeState(p.id, { pace: 'needs_me' })
      if (n > 90) await h.deps.db.$client`insert into customer_update_keys (user_id, key, update_id) values (${p.id}, 'ninety-days', '')`
      clock = morning(n) - HOUR
      await past.addTask(p.id, { ref: null, kind: 'question', title: 't', body: 'b', options: [] })
      expect(await run(p, morning(n), morning(n) + 600_000, morning(n) + 1_200_000), String(n)).toEqual(['One thing needs you'])
      // The day's own message is there too, in the app, and did not take the question with it.
      expect((await h.deps.store.updateLedger(p.id)).filter((r) => r.kind !== 'day_one').map((r) => [r.kind, r.status])).toEqual([[n > 90 ? 'month' : 'week', 'kept'], ['needs_you', 'sent']])
      expect(await run(p, morning(n + 1))).toEqual([])
    }
    // The audit: kept in the app, and its question is asked in an email of its own the next morning.
    const p = await person()
    await h.deps.store.setNoticeState(p.id, { pace: 'needs_me' })
    const t = Date.parse('2027-02-02T18:00:00Z')
    clock = t
    const scan = await past.createScan(p.id, { trigger: 'audit', mode: 'approve', sitesTotal: 1 })
    await past.addSiteResult(p.id, scan, 'a', { outcome: 'found', candidates: 1, notes: 'n', finalUrl: null, screenshot: null })
    await past.updateScan(p.id, scan, { status: 'done', finishedAt: t, sitesSearched: 1 })
    await past.addTask(p.id, { ref: null, kind: 'confirm_listing', title: 't', body: 'b', options: [] })
    expect(await run(p, t + HOUR, t + 2 * HOUR)).toEqual([])
    expect((await h.deps.store.updateLedger(p.id)).map((r) => [r.kind, r.status])).toEqual([['audit_ready', 'kept']])
    expect(await run(p, morning(0), morning(1))).toEqual(['One thing needs you'])
  })

  it('discreet: a question folded into the week is still called one', async () => {
    const p = await started()
    await h.deps.store.setNoticeState(p.id, { discreet: true })
    clock = morning(14) - HOUR
    await past.addTask(p.id, { ref: null, kind: 'question', title: 't', body: 'b', options: [] })
    expect(await run(p, morning(14))).toEqual(['Something needs an answer'])
    expect((await h.deps.store.updateLedger(p.id))[0]!.kind).toBe('week')
    await answered(p)
    expect(await run(p, morning(21))).toEqual(['An update is ready'])
  })

  it('something that needs them leads the morning in place of a second email', async () => {
    const p = await started()
    for (const ref of p.refs.slice(20)) await letter(p, ref, noon(0))
    clock = noon(0)
    await past.addTask(p.id, { ref: null, kind: 'question', title: 't', body: 'b', options: [] })
    expect(await day(p, 1)).toEqual(['One thing needs you'])
    expect(inbox(p).at(-1)!.text).toMatch(/1 {2}question about a request[\s\S]*10 {2}letters went out/)
    expect(await day(p, 2)).toEqual([])
  })

  it('everything as it happens: at most three a day, an hour apart', async () => {
    const p = await started(40)
    await h.deps.store.setNoticeState(p.id, { pace: 'everything' })
    for (let i = 0; i < 12; i++) await reply(p, p.refs[i]!, morning(6) + i * HOUR, i ? 'acknowledged' : 'extension', 'acknowledged')
    const got = await day(p, 6)
    expect(got).toHaveLength(3)
    expect(got[0]).toBe('The first answer is in')
  })

  it('discreet: neutral sender, subject and words, no logo, no number, and no alert', async () => {
    const p = await started()
    await h.callAs(p.token, 'POST', '/api/push-token', { token: 'ExponentPushToken[quiet]', platform: 'ios' })
    const me = (await h.callAs<Me>(p.token, 'POST', '/api/notifications', { discreet: true, push: { results: false } })).json
    expect(me.notifications).toMatchObject({ discreet: true, push: { needsYou: false, results: false } })
    await reply(p, p.refs[0]!, noon(1), 'deleted', 'deleted')
    expect(await run(p, noon(1) + 600_000)).toEqual(['An update is ready'])
    const mail = inbox(p).at(-1)!
    expect(mail.from).toMatch(/^Account updates </)
    expect(mail.html).toBeUndefined()
    expect(mail.inline).toBeUndefined()
    expect(mail.text).not.toMatch(/sepia|broker|delete|privacy|\d|http/i)
    clock = noon(1)
    await past.addTask(p.id, { ref: null, kind: 'question', title: 't', body: 'b', options: [] })
    expect(await run(p, morning(2))).toEqual(['Something needs an answer'])
    expect(await run(p, noon(2))).toEqual([])
    expect(pushes).toEqual([])
    // The app has the whole of it.
    const { updates } = (await h.callAs<ProgressView>(p.token, 'GET', '/api/progress')).json
    expect(updates.map((u) => u.subject)).toContain('One down')
    // Account email is neutral too, but for signing in.
    await h.callAs(p.token, 'GET', '/api/account/export')
    await expect.poll(() => h.mail.lastTo(p.email)!.subject).toBe('About your account')
    expect(h.mail.lastTo(p.email)!.text).not.toMatch(/sepia|download/i)
  })

  it('the stop link: opening it changes nothing, the button and the mail program’s own button do', async () => {
    const p = await started()
    const mail = inbox(p).at(-1)!
    const url = new URL(mail.unsubscribeUrl!)
    expect(mail.text).toContain(url.toString())
    const path = url.pathname + url.search
    const get = await h.app.request(path)
    expect(get.status).toBe(200)
    const html = await get.text()
    expect(html).toContain('<form method="post"')
    expect(html).not.toContain(p.email)
    expect((await h.deps.store.getNoticeState(p.id)).emailOff).toBeFalsy()
    const post = (body: string, to = path) => h.app.request(to, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body })
    expect(await (await post('List-Unsubscribe=One-Click')).json()).toEqual({ ok: true })
    expect((await h.deps.store.getNoticeState(p.id)).emailOff).toBe(true)
    expect((await eventsOf(h, p.id, 'notifications_changed'))).toHaveLength(1)
    expect((await post('')).status).toBe(200) // a second press says the same
    // It stops updates and nothing else: security email still comes, and marketing consent is not touched.
    for (const ref of p.refs.slice(20)) await letter(p, ref, noon(0))
    expect(await day(p, 1)).toEqual([])
    const before = h.mail.outbox.length
    await h.callAs(p.token, 'POST', '/api/authorization/revoke')
    expect(h.mail.outbox.slice(before).map((m) => [m.to, m.subject, m.stream])).toEqual([[p.email, 'An authorization was withdrawn', undefined]])
    expect(await h.deps.store.currentConsent(p.id)).toBeNull()
    // Made up, or for an account that is gone: refused, or the same answer.
    expect((await post('List-Unsubscribe=One-Click', '/api/updates/stop?token=v1.x.y')).status).toBe(400)
    expect((await post('', `/api/updates/stop?token=${stopToken(h.deps.env.betterAuthSecret, 'nobody')}`)).status).toBe(200)
  })

  it('choosing: every field alone, a zone from the app, and nothing that is not a choice', async () => {
    const p = await person()
    const set = (body: unknown) => h.callAs<Me>(p.token, 'POST', '/api/notifications', body)
    expect((await set({ pace: 'weekly' })).json.notifications).toMatchObject({ email: true, pace: 'weekly', discreet: false, push: { needsYou: true, results: false }, timeZone: { name: 'America/Los_Angeles', known: false } })
    expect((await set({ push: { results: true } })).json.notifications).toMatchObject({ pace: 'weekly', push: { needsYou: true, results: true } })
    expect((await set({ email: false })).json.notifications).toMatchObject({ email: false, pace: 'weekly' })
    expect((await set({ pace: 'daily' })).json.notifications).toMatchObject({ email: true, pace: 'daily' })
    for (const bad of [{}, { pace: 'hourly' }, { timeZone: 'nowhere' }]) expect((await set(bad)).status, JSON.stringify(bad)).toBe(400)
    expect((await h.callAs<Me>(p.token, 'GET', '/api/me?tz=Europe%2FLisbon')).json.notifications!.timeZone).toEqual({ name: 'Europe/Lisbon', known: true })
    expect((await h.callAs<Me>(p.token, 'GET', '/api/me?tz=%2B02%3A00')).json.notifications!.timeZone).toEqual({ name: 'Europe/Lisbon', known: true })
  })

  // ───────────── when it stops ─────────────

  it('paused: nothing is written; resumed: it goes on where it stopped', async () => {
    const p = await started()
    for (const ref of p.refs.slice(20)) await letter(p, ref, noon(0))
    await h.deps.store.updateCustomer(p.id, { status: 'paused' })
    for (const n of [1, 2, 14, 21]) expect(await day(p, n), String(n)).toEqual([])
    await h.deps.store.updateCustomer(p.id, { status: 'active' })
    // The day after the weekly would have come: it is caught up, and holds all of it.
    expect(await day(p, 22)).toEqual(['10 letters went out this week'])
    expect(await day(p, 28)).toEqual(['Nothing moved this week'])
  })

  it('a deleted account: nothing is left, nothing comes, and one goodbye', async () => {
    const p = await started()
    for (const ref of p.refs.slice(20)) await letter(p, ref, noon(0))
    expect((await h.callAs(p.token, 'DELETE', '/api/account', { confirm: 'DELETE' })).status).toBe(200)
    expect(h.mail.lastTo(p.email)!.subject).toBe('Your account is deleted')
    expect(await day(p, 1)).toEqual([])
    for (const table of ['customer_updates', 'customer_update_keys']) expect((await h.deps.db.$client.unsafe(`select 1 from ${table} where user_id = $1`, [p.id])).length, table).toBe(0)
    // A job that began before the deletion cannot write under the id any more.
    expect(await h.deps.store.claimKeys(p.id, ['x'])).toBe(false)
  })

  it('a deleted account in discreet mode: one neutral goodbye, and nothing to sign in to', async () => {
    const p = await started()
    await h.deps.store.setNoticeState(p.id, { discreet: true })
    expect((await h.callAs(p.token, 'DELETE', '/api/account', { confirm: 'DELETE' })).status).toBe(200)
    expect(h.mail.lastTo(p.email)).toMatchObject({ subject: 'About your account', text: 'Your account is closed. This is the last email.\n' })
  })

  it('a site that was switched off leaves no page "gone"', async () => {
    const p = await started()
    const id = await listing(p, 'off', DAY_ONE - DAY)
    clock = noon(1)
    await past.setListingStatus(p.id, id, 'removed') // as before this release: settled, with a time and no proof
    expect(await run(p, noon(1) + 600_000, morning(2), morning(14))).toEqual(['Nothing moved this week'])
    const v = (await h.callAs<ProgressView>(p.token, 'GET', '/api/progress')).json
    expect(v.standing).toMatchObject({ pages: 0, pagesGone: 0 })
    expect(v.proof.some((x) => x.kind === 'page')).toBe(false)
    await past.setListingStatus(p.id, id, 'removed', { unproven: true })
    expect((await past.getListing(p.id, id))!.removedAt).toBeNull()
  })

  it('a plan that ended: the rhythm stops, a late result is told, and no work is promised', async () => {
    const p = await started()
    const live = { ...h.deps, env: { ...h.deps.env, billingMode: 'live' as const } } // no plan covers them now
    const got = async (n: number) => {
      const before = inbox(p).length
      for (let i = 0; i < 13; i++) await sendUpdates(live, morning(n) + i * HOUR, p.id)
      return inbox(p).slice(before).map((m) => m.subject)
    }
    for (const n of [7, 14, 21]) expect(await got(n), String(n)).toEqual([])
    await reply(p, p.refs[0]!, noon(21), 'deleted', 'deleted')
    expect(await got(22)).toEqual(['One more answered'])
    expect(inbox(p).at(-1)!.text).toContain('Nothing new is being sent. 19 answers are still open')
    await reply(p, p.refs[1]!, noon(22), 'deleted', 'deleted')
    expect(await got(23)).toEqual([]) // at most one a week
    expect(await got(30)).toEqual(['One more answered'])
  })

  it('the end of a plan is announced once, whatever they chose', async () => {
    const p = await started()
    await h.deps.store.setNoticeState(p.id, { emailOff: true })
    clock = DAY_ONE
    const ends = morning(40)
    await past.saveEntitlement(p.id, { plan: 'sepia', people: 1, period: 'yearly', status: 'cancelled', source: 'web', productId: 'x', pendingProductId: null, expiresAt: ends, graceExpiresAt: null, willRenew: false, managementUrl: null, sandbox: false, lastEventAt: null, refreshedAt: null, stillBilled: [] } as never)
    const count = () => h.mail.outbox.filter((m) => m.to === p.email && m.subject === 'Your plan ends on March 15').length
    for (const n of [20, 25]) await day(p, n)
    expect(count()).toBe(0)
    for (const n of [27, 28, 35]) await day(p, n)
    expect(count()).toBe(1)
    expect(h.mail.lastTo(p.email)!.stream).toBeUndefined() // account email, not an update
  })

  const plan = async (p: Pick<Person, 'id'>, ends: number, willRenew = true) => {
    clock = DAY_ONE
    await past.saveEntitlement(p.id, { plan: 'sepia', people: 1, period: 'yearly', status: 'active', source: 'web', productId: 'x', pendingProductId: null, expiresAt: ends, graceExpiresAt: null, willRenew, managementUrl: null, sandbox: false, lastEventAt: null, refreshedAt: null, stillBilled: [] } as never)
  }
  it('a renewal is always announced, once: letters that began late, none at all, paused, bounced, discreet, switched off', async () => {
    const cases: [string, (p: Person) => Promise<unknown>][] = [
      ['late first letter', async (p) => letter(p, p.refs[0]!, DAY_ONE)],
      ['no letter, setup not finished', async (p) => past.updateCustomer(p.id, { status: 'onboarding', firstLettersApprovedAt: null, authorization: null })],
      ['paused', async (p) => (await letter(p, p.refs[0]!, DAY_ONE), past.updateCustomer(p.id, { status: 'paused' }))],
      ['bounced', async (p) => h.deps.store.setNoticeState(p.id, { trouble: { at: 1, why: 'bounced' } })],
      ['discreet', async (p) => h.deps.store.setNoticeState(p.id, { discreet: true })],
    ]
    for (const [name, make] of cases) {
      const p = await person()
      await make(p)
      await plan(p, morning(325))
      const before = h.mail.outbox.length
      const off = { ...h.deps, env: { ...h.deps.env, updates: { on: name === 'paused', allow: [] as string[] } } }
      for (const n of [290, 295, 296, 300, 324]) await sendUpdates(off, morning(n), p.id)
      const got = h.mail.outbox.slice(before).filter((m) => m.to === p.email && m.stream === undefined)
      expect(got.map((m) => m.subject), name).toEqual([name === 'discreet' ? 'About your account' : 'Your plan renews on December 25'])
      expect(got[0]!.text, name).toContain('Your plan renews on December 25')
      if (name === 'discreet') expect(got[0]!.text).not.toMatch(/sepia|broker|http/i)
    }
  })

  it('the year in one page comes after the plan email, never on the same day', async () => {
    const p = await started()
    await plan(p, morning(360))
    const before = h.mail.outbox.length
    for (let n = 328; n < 336; n++) await run(p, morning(n), morning(n) + 600_000)
    expect(h.mail.outbox.slice(before).filter((m) => m.to === p.email).map((m) => m.subject)).toEqual(['Your plan renews on January 29, 2028', 'Your year, in one page'])
  })

  it('an address that takes no mail: updates stop and are kept, and the app says why', async () => {
    const p = await started()
    const notify = `no-reply@${h.deps.env.notifyDomain}`
    // A bounce of a letter to a broker says nothing about the customer.
    expect(await noticeMailEvent(h.deps, { type: 'bounce', permanent: true, from: 'box@mail.localhost', recipient: p.email, at: 1 })).toBe(false)
    expect(await noticeMailEvent(h.deps, { type: 'bounce', permanent: true, from: notify, recipient: p.email, at: 1 })).toBe(true)
    for (const ref of p.refs.slice(20)) await letter(p, ref, noon(0))
    expect(await day(p, 1)).toEqual([])
    expect((await h.callAs<ProgressView>(p.token, 'GET', '/api/progress')).json.updates[0]).toMatchObject({ subject: 'All 30 written to', emailed: false })
    expect((await h.callAs<Me>(p.token, 'GET', '/api/me')).json.notifications!.trouble).toEqual({ at: 1, why: 'bounced' })
    expect((await h.callAs<Me>(p.token, 'POST', '/api/notifications', { email: true })).json.notifications!.trouble).toBeNull()
    // A spam report is also a "stop".
    await noticeMailEvent(h.deps, { type: 'complaint', permanent: false, from: notify, recipient: p.email, at: 2 })
    expect(await h.deps.store.getNoticeState(p.id)).toMatchObject({ emailOff: true, trouble: { why: 'complaint' } })
  })

  // ───────────── the household ─────────────

  it('somebody they manage is in their message, by the day they were added; another adult never is', async () => {
    const p = await started()
    h.setToken(p.token)
    await h.call('POST', '/api/household', { name: 'Vale home' })
    const hh = (await h.call<Household>('POST', '/api/household/dependents', { legalName: 'Dorothy Vale', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json
    h.setToken(null)
    const child = { id: hh.members.find((m) => m.kind === 'dependent')!.profileId }
    await h.deps.db.$client`update household_members set created_at = ${DAY_ONE} where profile_id = ${child.id}`
    clock = DAY_ONE
    await past.updateCustomer(child.id, { mailbox: 'kid@mail.localhost', status: 'active', firstLettersApprovedAt: DAY_ONE, ...signed('Robin Vale') })
    await past.seedRequests(child.id, list.slice(0, 3).map((b, i) => newRequest(`req-9999${String(made).padStart(4, '0')}0000000${i}`, b.id, 'us-ca')))
    const refs = (await past.listRequests(child.id)).map((r) => r.ref)
    for (const ref of refs) await letter(child, ref, noon(0))
    const other = await started() // an adult of their own

    expect(await day(p, 1)).toHaveLength(1)
    const mail = inbox(p).at(-1)!
    expect(mail.text).toMatch(/Someone you manage, added February 3\n\s+3 {2}letters went out/)
    expect(mail.text).not.toMatch(PRIVATE)
    expect(inbox(other).some((m) => /someone you manage/i.test(m.text))).toBe(false)
    // Deleting the child leaves no trace of the id in the guardian's messages.
    await h.deps.store.deleteProfile(child.id, { login: false, kind: 'dependent', tombstoneDays: 1 })
    expect((await h.deps.db.$client`select 1 from customer_updates where told::text like ${`%${child.id}%`}`).length).toBe(0)
  })

  it('the rhythm is the reader’s own: a child whose letters began earlier does not use up their ninety days', async () => {
    const p = await person()
    h.setToken(p.token)
    await h.call('POST', '/api/household', { name: 'Vale home' })
    const hh = (await h.call<Household>('POST', '/api/household/dependents', { legalName: 'Dorothy Vale', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json
    h.setToken(null)
    const child = { id: hh.members.find((m) => m.kind === 'dependent')!.profileId }
    clock = DAY_ONE - 60 * DAY
    await past.updateCustomer(child.id, { mailbox: `kid${made}@mail.localhost`, status: 'active', firstLettersApprovedAt: clock, ...signed('Robin Vale') })
    await past.seedRequests(child.id, [newRequest(`req-8888${String(made).padStart(4, '0')}00000000`, list[0]!.id, 'us-ca')])
    await letter(child, (await past.listRequests(child.id))[0]!.ref, DAY_ONE - 60 * DAY)
    // Until the reader has letters of their own, the child's set the rhythm. There is no ninety-day report about nobody.
    for (const ref of p.refs) await letter(p, ref, DAY_ONE)
    expect(await run(p, DAY_ONE + 10 * 60_000)).toEqual(['Your first letters are out'])
    const got: string[] = []
    for (let n = 1; n <= 91; n++) got.push(...(await run(p, morning(n))))
    expect(got.filter((s) => s === 'Your first 90 days')).toHaveLength(1)
    expect(got.at(-1)).toBe('Your first 90 days')
    expect(got.filter((s) => s === 'Nothing moved this week').length).toBeGreaterThanOrEqual(5) // weekly, not monthly
  })

  // ───────────── room for sign-in links ─────────────

  it('updates stop at four fifths of the mail plan, letters at nine tenths, and a sign-in link still goes', async () => {
    const p = await started()
    for (const ref of p.refs.slice(20)) await letter(p, ref, noon(0))
    const { n } = await h.deps.store.mailSent()
    const mail = new StubMailDriver({ domain: 'mail.localhost' })
    const plan = (size: number) => createDeps({ ...h.deps.env.raw, MAIL_PLAN_PER_MONTH: String(size) }, { mail, harness: null, log: createLogger({}, 'error') })
    const letterTo = { from: 'box@mail.localhost', to: 'privacy@broker.example', subject: 's', text: 't' }
    const tight = plan(Math.floor(n / 0.85)) // 85% used
    try {
      expect(await sendUpdates(tight, morning(1), p.id)).toMatchObject({ sent: 0, waiting: 1 })
      expect(await tight.outbound.lettersWait()).toBe(false)
      await tight.mail.send(letterTo)
    } finally {
      await tight.close()
    }
    const full = plan(Math.floor(n / 0.95)) // 95% used
    try {
      // Letters alone: this is no hold, so replies are read, and web forms and opt-outs go on (packages/agent letters-wait.test.ts).
      await expect(full.mail.send(letterTo)).rejects.toMatchObject({ lettersWait: true })
      expect([await full.outbound.paused(), await full.outbound.lettersWait()]).toEqual([false, true])
      expect((await buildDashboard(full, p.id)).agent).toMatchObject({ held: true, lettersOnly: true })
      const app = createApp(full)
      const asked = await app.request('/api/auth/sign-in/magic-link', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:8081' }, body: JSON.stringify({ email: p.email, callbackURL: 'http://localhost:8081/' }) })
      expect(asked.status).toBe(200)
      expect(mail.lastTo(p.email)!.subject).toBe('Your sign-in link')
    } finally {
      await full.close()
    }
    // Nothing was lost: it goes out when there is room.
    expect(await run(p, morning(1) + HOUR)).toEqual(['All 30 written to'])
  })

  it('a morning with more people than room stops at four fifths, and a refusal ends the run', async () => {
    const people: Person[] = []
    for (let i = 0; i < 6; i++) {
      const p = await started()
      for (const ref of p.refs.slice(20)) await letter(p, ref, noon(0))
      people.push(p)
    }
    // Everybody else in this file is left alone.
    const only = new Set(people.map((p) => p.id))
    const store = { ...h.deps.store, updateLogins: async () => (await h.deps.store.updateLogins()).filter((l) => only.has(l.userId)) }
    const mail = new StubMailDriver({ domain: 'mail.localhost' })
    const { n } = await h.deps.store.mailSent()
    const size = Math.ceil((n + 2) / 0.8) // room for two or three
    const room = Math.ceil(size * 0.8) - n
    const tight = createDeps({ ...h.deps.env.raw, MAIL_PLAN_PER_MONTH: String(size) }, { mail, harness: null, log: createLogger({}, 'error') })
    try {
      expect(await sendUpdates({ ...tight, store }, morning(1))).toMatchObject({ sent: room, waiting: 6 - room })
      expect((await h.deps.store.mailSent()).n).toBeLessThan(size * 0.8 + 1)
    } finally {
      await tight.close()
    }
    // The provider says its limit is reached: one try, and nobody else is tried in this run.
    let tries = 0
    const refusing = Object.assign(new StubMailDriver({ domain: 'mail.localhost' }), { send: async () => (tries++, Promise.reject(new MailSendError('limit', 'sending_limit', 'x', { retryable: true }))) })
    const full = createDeps({ ...h.deps.env.raw }, { mail: refusing, harness: null, log: createLogger({}, 'fatal' as never) })
    try {
      expect(await sendUpdates({ ...full, store }, morning(1) + HOUR)).toMatchObject({ sent: 0, failed: 1, waiting: 6 - room - 1 })
      expect(tries).toBe(1)
    } finally {
      await full.close()
      await h.deps.db.$client`delete from ops_state where key = 'mail_refused'`
    }
  })

  it('past the month’s number a message is kept in the app, and what they wait for still goes out', async () => {
    const p = await started()
    await h.deps.store.setNoticeState(p.id, { pace: 'daily', sentMonth: '2027-02', sentCount: 31 })
    for (const ref of p.refs.slice(20)) await letter(p, ref, noon(0))
    expect(await sendUpdates(h.deps, morning(1), p.id)).toMatchObject({ sent: 0, kept: 1 })
    clock = noon(1)
    await past.addTask(p.id, { ref: null, kind: 'question', title: 't', body: 'b', options: [] })
    expect(await run(p, morning(2))).toEqual(['One thing needs you'])
  })

  it('one daily note: every weekday of a month with news', async () => {
    const p = await started(40)
    await h.deps.store.setNoticeState(p.id, { pace: 'daily' })
    for (let n = 26; n < 56; n++) await letter(p, p.refs[0]!, noon(n), 'more_info')
    const march: string[] = []
    for (let n = 26; n < 57; n++) march.push(...(await run(p, morning(n)))) // March 1 to 31
    expect(march.length).toBeGreaterThanOrEqual(22)
  })

  it('switched off: only what needs the person is written, but for those on the list', async () => {
    const p = await started()
    for (const ref of p.refs.slice(20)) await letter(p, ref, noon(0))
    const off = { ...h.deps, env: { ...h.deps.env, updates: { on: false, allow: [] as string[] } } }
    expect(await sendUpdates(off, morning(1), p.id)).toMatchObject({ sent: 0, kept: 0 })
    clock = noon(0)
    await past.addTask(p.id, { ref: null, kind: 'question', title: 't', body: 'b', options: [] })
    expect(await sendUpdates(off, morning(1), p.id)).toMatchObject({ sent: 1 })
    expect(inbox(p).at(-1)!.subject).toBe('One thing needs you')
    // The app is told, so it offers no pace that would change nothing.
    expect((await buildMe(off, p.id)).notifications).toMatchObject({ updates: false, email: true })
    await answered(p)
    off.env.updates.allow = [p.email]
    expect((await buildMe(off, p.id)).notifications!.updates).toBe(true)
    expect(await sendUpdates(off, morning(6), p.id)).toMatchObject({ sent: 1 })
    expect(inbox(p).at(-1)!.subject).toBe('All 30 written to')
  })

  // ───────────── alerts ─────────────

  it('results alert only those who asked, once a day, in fixed words', async () => {
    const p = await started()
    await h.callAs(p.token, 'POST', '/api/push-token', { token: `ExponentPushToken[p${made}]`, platform: 'ios' })
    await reply(p, p.refs[0]!, noon(1), 'deleted', 'deleted')
    await run(p, noon(1) + 600_000)
    expect(pushes).toEqual([])
    await h.deps.store.setNoticeState(p.id, { pushResults: true })
    const page = await listing(p, 'three', DAY_ONE)
    await pageGone(p, page, noon(4))
    await run(p, noon(4) + 600_000)
    expect(pushes).toEqual([{ to: `ExponentPushToken[p${made}]`, title: 'Sepia Privacy', body: PUSH_TEXT.result, sound: 'default', channelId: 'results' }])
  })

  it('the dry run says what would go out and why, and leaves no trace', async () => {
    const p = await started()
    for (const ref of p.refs.slice(20)) await letter(p, ref, noon(0))
    const [mails, keys] = [h.mail.outbox.length, await h.deps.store.updateKeys(p.id)]
    const night = (await preview(h.deps, p.id, morning(1) - 4 * HOUR))!
    expect([night.due, explain(night).at(-1)]).toEqual([null, 'Nothing now: updates go out between 8:00 and 21:00 where they live.'])
    const now = (await preview(h.deps, p.id, morning(1)))!
    expect(now.due!.message.subject).toBe('All 30 written to')
    expect(explain(now).join('\n')).toMatch(/30 of 30 written to[\s\S]*Due now: note\. It uses up: regular:2027-02-04\./)
    expect(explain(now).join('\n')).not.toMatch(PRIVATE)
    expect(now.possible.map((x) => x.name)).toEqual(expect.arrayContaining(['day-one', 'note', 'week', 'ninety-days']))
    expect(h.mail.outbox.length).toBe(mails)
    expect(await h.deps.store.updateKeys(p.id)).toEqual(keys)
    expect(await preview(h.deps, 'nobody', morning(1))).toBeNull()
    // And then it really goes, as it said.
    expect(await run(p, morning(1))).toEqual(['All 30 written to'])
  })

  // ───────────── private ─────────────

  it('nothing that was sent in any test above holds a name, a place, a company, a request number or a listing', () => {
    const sent = h.mail.outbox.filter((m) => m.stream === 'updates')
    expect(sent.length).toBeGreaterThan(40)
    const names = new RegExp(list.map((b) => b.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'))
    // Ids and signed links are random: one can hold "1980" by chance. Only those are taken out before looking.
    const said = (t: string) => t.replace(/msg_[0-9a-f]{32}/g, 'msg_').replace(/token=[\w.-]+/g, 'token=')
    for (const m of sent) {
      expect(m.subject).not.toMatch(PRIVATE)
      expect(said(m.text)).not.toMatch(PRIVATE)
      expect(said(m.html ?? '')).not.toMatch(PRIVATE)
      expect(m.text).not.toMatch(names)
      expect(m.subject.length).toBeLessThan(60)
      expect(m.from).toContain('no-reply@')
      expect(m.unsubscribeUrl).toMatch(/\/api\/updates\/stop\?token=/)
      // What the subject and the first lines say on a locked phone: neither where they are listed nor who holds it.
      if (!m.html) continue // discreet: its words have a test of their own
      const shown = m.html.slice(m.html.indexOf('<h1'), m.html.indexOf('&#847;')).replace(/<[^>]*>/g, ' ')
      expect(shown.length).toBeGreaterThan(20)
      expect(`${m.subject} ${shown}`).not.toMatch(/listed|address|phone|people-search|relative|broker/i)
    }
  })

  // ───────────── the page ─────────────

  it('the progress page counts what the emails counted, and shows the proof', async () => {
    const p = await started()
    const replyId = await reply(p, p.refs[0]!, noon(1), 'deleted', 'deleted')
    const page = await listing(p, 'four', DAY_ONE)
    await pageGone(p, page, noon(2))
    await run(p, noon(1) + 600_000, noon(2) + 600_000)
    const v = (await h.callAs<ProgressView>(p.token, 'GET', '/api/progress')).json
    expect(v.standing).toMatchObject({ list: 30, written: 20, answered: 1, deleted: 1, toWrite: 10, pages: 1, pagesGone: 1 })
    expect(v.companies).toHaveLength(30)
    expect(v.companies.filter((c) => c.mark === 'gone').map((c) => c.ref)).toEqual([p.refs[0]])
    expect(v.marks).toMatchObject({ open: 10, struck: 19, gone: 1, faint: 0 })
    expect(v.headline).toEqual(['2 down.', '1 by their word, 1 we checked.'])
    expect(v.proof[0]).toMatchObject({ kind: 'page', id: page, said: 'checked', picture: expect.stringContaining(`/listings/${page}/screenshot`) })
    expect(v.proof[1]).toMatchObject({ kind: 'reply', id: replyId, said: 'company', text: 'They say they deleted the data.', quote: 'We have removed Robin Vale.' })
    expect(v.proof.some((x) => x.kind === 'letter')).toBe(true)
    expect(v.next.letters).toMatchObject({ left: 10, perDay: 20 })
    // A day of newer letters, and a company that only says it has the request, do not push the results down.
    await reply(p, p.refs[1]!, noon(3), 'acknowledged', 'acknowledged')
    for (const ref of p.refs.slice(20)) await letter(p, ref, noon(3) + HOUR)
    for (const ref of p.refs.slice(2, 18)) await letter(p, ref, noon(4), 'reminder')
    const later = (await h.callAs<ProgressView>(p.token, 'GET', '/api/progress')).json.proof
    expect(later.slice(0, 2).map((x) => x.id)).toEqual([page, replyId])
    expect(later.slice(2, 4)).toMatchObject([{ kind: 'reply', text: expect.stringContaining('have the request') }, { kind: 'letter' }])
    const one = (await h.callAs<UpdateDetail>(p.token, 'GET', `/api/progress/updates/${v.updates[0]!.id}`)).json
    expect(one.message.subject).toBe('We looked again. It is gone.')

    // Somebody else: neither the page nor a message by its id.
    const other = await person()
    expect((await h.callAs(other.token, 'GET', `/api/progress/updates/${v.updates[0]!.id}`)).status).toBe(404)
    expect((await h.callAs(other.token, 'GET', '/api/progress', undefined, { [PROFILE_HEADER]: p.id })).status).toBe(403)
    expect((await h.callAs(null, 'GET', '/api/progress')).status).toBe(401)
    // A first visit does not say "since last week" to somebody who signed up today.
    expect(v.recent.since).toBe((await h.deps.store.getCustomer(p.id))!.createdAt)
    // Seen: what is new is counted from now.
    expect((await h.callAs(p.token, 'POST', '/api/progress/seen')).json).toMatchObject({ ok: true })
    expect((await h.callAs<ProgressView>(p.token, 'GET', '/api/progress')).json.recent.lines).toEqual([])
  })

  it('the reports open when their day has come, from the record itself', async () => {
    const p = await person()
    expect((await h.callAs(p.token, 'GET', '/api/progress/report/ninety_days'))).toMatchObject({ status: 409, json: { error: 'too_early' } })
    const start = Date.now() - 100 * DAY
    for (const ref of p.refs.slice(0, 5)) await letter(p, ref, start)
    await reply(p, p.refs[0]!, start + 10 * DAY, 'deleted', 'deleted')
    // A second round reopens the request; the deletion of the first one still happened.
    clock = start + 95 * DAY
    await past.saveRequest(p.id, { ...(await past.getRequest(p.id, p.refs[0]!))!, state: 'sent', sentAt: clock, dueAt: clock + 45 * DAY })
    const r = (await h.callAs<ProgressReport>(p.token, 'GET', '/api/progress/report/ninety_days')).json
    expect(r.confirmations).toEqual([{ ref: p.refs[0], company: list[0]!.name, at: start + 10 * DAY, quote: 'We have removed Robin Vale.' }])
    expect(r.message.sections[0]!.lines).toContainEqual({ n: 1, was: 0, text: 'Say they deleted you' })
    expect(JSON.stringify(r.message)).not.toMatch(PRIVATE) // the copy "to show somebody" is the message alone
    expect(r.months.reduce((n, m) => n + m.letters, 0)).toBe(5)
    expect((await h.callAs(p.token, 'GET', '/api/progress/report/year')).status).toBe(409)
    expect((await h.callAs(p.token, 'GET', '/api/progress/report/other')).status).toBe(404)
  })

  it('the export has every message', async () => {
    const p = await started()
    const { exportEntries } = await import('../src/account.ts')
    const files = new Map<string, string>()
    for await (const e of exportEntries(h.deps, p.id, false)) files.set(e.name.replace('sepia-export/', ''), String(e.data))
    expect(JSON.parse(files.get('updates.json')!)).toEqual([expect.objectContaining({ kind: 'day_one', emailed: true, message: expect.objectContaining({ subject: 'Your first letters are out' }) })])
    // At rest the words are encrypted; only refs, times and counts are readable.
    const [row] = await h.deps.db.$client`select subject, content, told::text as told from customer_updates where user_id = ${p.id}`
    expect(`${row!.subject}${row!.content}`).not.toMatch(/letters|company/)
    expect(row!.told).not.toMatch(/Robin|Vale|@example/)
  })
})
