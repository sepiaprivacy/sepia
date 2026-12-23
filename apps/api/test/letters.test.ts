// The letters pipeline through the API: which emails go into letters, what becomes of inbound mail, card answers,
// regulator complaint packets and the operator's sender-domain approval. Needs DATABASE_URL.

import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ComplaintPacket, Dashboard, InboundMail, Me, RequestDetail, SetAsideMail, Task } from '@sepia/contracts'
import { transition, type Request } from '@sepia/core'
import { UNCLEAR_OPTIONS, VOUCH_OPTIONS } from '@sepia/agent'
import { applyTaskAnswer } from '../src/answers.ts'
import { cardText, COMPLAINT_OPTIONS, packetDocument, reasonFor, refreshComplaints, SNOOZE_DAYS } from '../src/complaints.ts'
import { handleInbound } from '../src/inbound.ts'
import { removalReport } from '../src/removals.ts'
import { decideSenderDomain, senderReport } from '../src/sender-domains.ts'
import { BROKERS } from '../src/views.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const DAY = 86_400_000
const T0 = Date.now() - 80 * DAY

/** Where the letters pipeline writes cards. People-search cards are answered, and tested, in people-search. */
const CARD_SOURCES = ['../../../packages/agent/src/effects.ts', '../../../packages/agent/src/runner.ts', '../../../packages/agent/src/tools.ts', '../src/complaints.ts']
const PEOPLE_SEARCH_ANSWERS = ['I did it']

/** Every answer a card in those files can offer: the string literals in `options: [...]` and `X_OPTIONS = [...]`. */
function offeredAnswers(): Set<string> {
  const found = new Set<string>()
  for (const file of CARD_SOURCES) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    for (const list of source.matchAll(/(?:\boptions:\s*|_OPTIONS\s*=\s*)\[([^\]]*)\]/g)) for (const literal of list[1]!.matchAll(/'([^']+)'/g)) found.add(literal[1]!)
  }
  for (const a of PEOPLE_SEARCH_ANSWERS) found.delete(a)
  return found
}

describe('the complaint packet, whoever files it', () => {
  const request: Request = { ref: 'req-00000000000000aa', brokerId: 'acme', jurisdiction: 'us-ca', channel: 'email', state: 'complaint_ready', escalation: 2, refusals: 0, sentAt: T0, answered: [], deletionChased: false }
  const entries = [{ request, broker: 'Acme Data', site: 'acme-data.example', reason: 'did not complete the request after a reminder and a final notice', events: [], messages: [] }]
  const base = { legalName: 'Sam Lee', mailbox: 'sam.ab12@mail.example', viaAgent: true, entries, now: T0 + 80 * DAY }
  // "the the X", "the your X", "the my X": an article in front of a word that already has one.
  const ARTICLE = /\bthe (the|your|my)\b/i

  it('speaks as the guardian who signed, about the dependent by name, never as the dependent', () => {
    const own = packetDocument({ ...base, jurisdiction: 'us-ca' })
    expect(own).toContain('I asked the company listed below to delete my personal information')
    expect(own).toContain('sent for me by Sepia Privacy, the authorized agent I appointed, from the address sam.ab12@mail.example.')
    expect(own).toContain('for Sam Lee by Sepia Privacy')

    for (const [relationship, standing] of [['child', 'the parent or legal guardian of Sam Lee'], ['managed_adult', 'legally authorized to act for Sam Lee']] as const) {
      const doc = packetDocument({ ...base, jurisdiction: 'us-ca', guardian: { name: 'Robin Lee', relationship } })
      expect(doc).toContain(`I am Robin Lee, ${standing}.`)
      expect(doc).toContain("I asked the company listed below to delete Sam Lee's personal information")
      expect(doc).toContain('sent for Sam Lee by Sepia Privacy, the authorized agent I appointed')
      expect(doc).toContain('for Robin Lee, on behalf of Sam Lee, by Sepia Privacy')
      const summary = doc.slice(doc.indexOf('SUMMARY'), doc.indexOf('COMPANIES'))
      expect(summary).not.toMatch(/\bmy personal information\b|\bfor me\b/)
    }
  })

  it("leaves the agent's own reading steps out of the timeline, and keeps what the company said", () => {
    const at = T0 + DAY
    const read = (summary: string, kind = 'agent.record_reply') => ({ at, kind, summary })
    const said = 'Acme Data replied: they refused ("We refuse your request").'
    const steps = [
      read('A reply seems to say that the data is deleted. Your agent reads it a second time before the request is closed.'),
      read('One reply was not clear, so your agent reads it a second time.'),
      read("Your agent's reading of a reply was turned down: its quote did not hold up. It reads the reply again."),
      read('Rejected a duplicate classification.', 'agent.rejected'),
      // Written before a repeated reading had a kind of its own.
      read('Rejected a duplicate classification.'),
    ]
    const doc = packetDocument({ ...base, jurisdiction: 'us-ca', entries: [{ ...entries[0]!, events: [...steps, read(said)] }] })
    for (const s of steps) expect(doc).not.toContain(s.summary)
    expect(doc).toContain(said)
  })

  it('names every regulator with the right article, in the packet and on the card', () => {
    for (const jurisdiction of ['us-ca', 'us-co', 'us-ut', 'eu', 'uk', 'canada'] as const) {
      expect(packetDocument({ ...base, jurisdiction }), jurisdiction).not.toMatch(ARTICLE)
      expect(cardText(jurisdiction, 2).body, jurisdiction).not.toMatch(ARTICLE)
    }
    expect(cardText('eu', 1).body).toMatch(/^For your national data protection authority\. /)
    expect(cardText('us-ca', 1).body).toMatch(/^For the California Privacy Protection Agency\. /)
    expect(packetDocument({ ...base, jurisdiction: 'eu' })).toContain('For: National data protection authority of the country where you live (the page below lists them)')
  })
})

describe.skipIf(!DATABASE_URL)('letters through the API', () => {
  let h: Harness
  let userId: string
  let mailbox: string
  let n = 0

  /** A request that was sent by email on T0, with its letter on record. */
  async function sent(skip = 0): Promise<{ request: Request; letterId: string; domain: string; email: string }> {
    const drafts = (await h.deps.store.listRequests(userId)).filter((r) => r.state === 'draft' && r.channel === 'email' && BROKERS.get(r.brokerId)!.domains.length > 0)
    const draft = drafts[skip]!
    const broker = BROKERS.get(draft.brokerId)!
    const request = transition(draft, { type: 'sent', at: T0, channel: 'email' }).request
    await h.deps.store.saveRequest(userId, request)
    const letterId = `<letter-${++n}@mail.localhost>`
    await h.deps.store.addMessage(userId, { ref: request.ref, direction: 'out', messageId: letterId, mail: { from: mailbox, to: broker.email!, subject: `CCPA deletion and opt-out request: Jordan Lee [${request.ref}]`, text: 'Please delete my data.' } })
    return { request, letterId, domain: broker.domains[0]!, email: broker.email! }
  }
  const mail = (over: Partial<InboundMail>): InboundMail => ({ to: mailbox, from: 'x@unknown.example', subject: 'hello', text: 'hi', messageId: `<in-${++n}@x.example>`, references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: '', ...over })
  const get = async (ref: string) => (await h.deps.store.getRequest(userId, ref))!
  const openTasks = async () => (await h.call<Dashboard>('GET', '/api/dashboard')).json.tasks
  const answer = (task: Task, a: string) => h.call<Task>('POST', `/api/tasks/${task.id}/resolve`, { answer: a })

  beforeAll(async () => {
    h = await setup('dev')
    await h.signIn('jordan@example.com')
    userId = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Lee', jurisdiction: 'us-ca' })
    await h.authorize('Jordan Lee')
    await h.call('POST', '/api/onboarding/approve')
    mailbox = (await h.deps.store.getCustomer(userId))!.mailbox!
  })
  afterAll(async () => {
    await h?.close()
  })

  it('keeps the sign-in email out of letters unless the person chooses it', async () => {
    expect((await h.deps.store.getProfile(userId))!.knownEmails).toEqual([])
    expect((await h.call<Me>('GET', '/api/me')).json.customer?.knownEmails).toEqual([])
    // Adding it is the person's choice. It was proven by signing in, so no confirmation link is sent.
    const mails = h.mail.outbox.length
    const on = (await h.call<Me>('POST', '/api/onboarding/emails', { address: 'jordan@example.com' })).json
    expect(h.mail.outbox.length).toBe(mails)
    expect(on.customer?.knownEmails).toEqual([{ address: 'jordan@example.com', verifiedAt: expect.any(Number), letters: true }])
    expect((await h.deps.store.getProfile(userId))!.knownEmails).toEqual(['jordan@example.com'])
    await h.call('POST', '/api/onboarding/emails/letters', { address: 'jordan@example.com', letters: false })
    expect((await h.deps.store.getProfile(userId))!.knownEmails).toEqual([])
    expect((await h.call('POST', '/api/onboarding/emails/letters', { address: 'nobody@example.com', letters: true })).status).toBe(404)
  })

  it('keeps what a request has learned: where the broker answers, its extension, a held reply, the links to open', async () => {
    const draft = (await h.deps.store.listRequests(userId)).at(-1)!
    const full: Request = { ...draft, state: 'verify_needed', sentAt: T0, dueAt: T0 + 90 * DAY, replyTo: 'case-1@tickets.example.com', replyMessageId: '<t-1@tickets.example.com>', extendedUntil: T0 + 90 * DAY, heldAt: T0 + DAY, emailDead: true, links: ['https://example.com/c?t=1'], retryFrom: T0 + DAY, verify: { until: T0 + 3 * DAY } }
    await h.deps.store.saveRequest(userId, full)
    expect(await get(draft.ref)).toEqual(full)
    await h.deps.store.saveRequest(userId, draft)
    expect(await get(draft.ref)).toEqual(draft)
  })

  it('drops junk the provider marked as spam, and sets junk aside with no card, no agent run and one feed line', async () => {
    await h.waitForTurn((t) => t.trigger.type === 'tick') // the turn that approving the first letters started
    const before = h.agent.calls.length
    expect(await handleInbound(h.deps, mail({ spam: true }))).toEqual({ status: 'discarded' })
    for (let i = 0; i < 3; i++) expect(await handleInbound(h.deps, mail({ from: `deals${i}@ads.example`, subject: 'Save 20%' }))).toMatchObject({ status: 'stored', authentic: false, ref: null })
    await h.deps.jobs.drain('agent-turn')
    expect(h.agent.calls.length).toBe(before)
    expect(await h.deps.store.unhandledInbound(userId)).toEqual([])
    expect((await openTasks()).filter((t) => t.kind !== 'approve_first_letters')).toEqual([])
    expect((await h.deps.store.eventStats(userId, 'mail_digest')).count).toBe(1)
    // They can read what was set aside. The spam is not there.
    const box = (await h.call<{ messages: SetAsideMail[] }>('GET', '/api/mailbox')).json.messages
    expect(box.map((m) => m.subject)).toEqual(['Save 20%', 'Save 20%', 'Save 20%'])
    // The operator sees it by sender domain, never by address.
    const report = removalReport(await h.deps.store.removalHealth(), new Map())
    expect(report).toContain('ads.example')
    expect(report).not.toContain('deals0')
  })

  it('keeps a real reply the provider marked as spam, always drops a virus, and shows the operator spam from a broker’s domain', async () => {
    const { request, letterId, domain } = await sent(20)
    const escaped = domain.replace(/[.]/g, '\\.')
    // On our thread, signed, from the broker's own domain: it is their reply, whatever a spam filter makes of it.
    const reply = await handleInbound(h.deps, mail({ from: `privacy@${domain}`, subject: 'Re: your request', inReplyTo: letterId, references: [letterId], text: 'We deleted it.', spam: true }))
    expect(reply).toMatchObject({ status: 'stored', authentic: true, ref: request.ref })
    expect((reply as { reason?: string }).reason).toBeUndefined()
    // It names their request but is not signed: kept under the request for them to read, spam verdict or not.
    expect(await handleInbound(h.deps, mail({ from: 'x@elsewhere.example', subject: `Re: [${request.ref}]`, spf: 'none', dkim: 'none', spam: true }))).toMatchObject({ status: 'stored', authentic: false, ref: request.ref, reason: 'auth_failed' })
    // A virus is never kept, not even on our thread.
    expect(await handleInbound(h.deps, mail({ from: `privacy@${domain}`, inReplyTo: letterId, references: [letterId], virus: true }))).toEqual({ status: 'discarded' })
    // Junk marked spam from a broker's own domain is kept set aside, so the operator's report shows the domain.
    expect(await handleInbound(h.deps, mail({ from: `news@${domain}`, subject: 'Spring offers', spam: true }))).toMatchObject({ status: 'stored', authentic: false, ref: null, reason: 'spam' })
    expect(removalReport(await h.deps.store.removalHealth(), new Map())).toMatch(new RegExp(`${escaped}\\s+spam 1`))
    for (const m of await h.deps.store.unhandledInbound(userId)) await h.deps.store.markHandled(userId, m.id)
  })

  it('takes signed mail from a broker’s own domain with no reference as a reply to its one open request, but not its marketing', async () => {
    const { request, domain } = await sent()
    const out = await handleInbound(h.deps, mail({ from: `tickets@${domain}`, subject: 'Your ticket 4411 was received' }))
    expect(out).toMatchObject({ status: 'stored', authentic: true, ref: request.ref })
    // Unsigned, it is junk like any other.
    expect(await handleInbound(h.deps, mail({ from: `tickets@${domain}`, subject: 'Your ticket', spf: 'none', dkim: 'none' }))).toMatchObject({ authentic: false, ref: null })
    // The broker holds this address now and is a marketer. Its newsletter is not a reply: set aside, and no agent turn.
    await h.deps.jobs.drain('agent-turn')
    const turns = h.agent.calls.length
    expect(await handleInbound(h.deps, mail({ from: `news@${domain}`, subject: 'Our March newsletter: new audience segments' }))).toMatchObject({ status: 'stored', authentic: false, ref: null })
    await h.deps.jobs.drain('agent-turn')
    expect(h.agent.calls.length).toBe(turns)
    // Once the request is with their web form, anything they send is the form's answer: it cannot carry our reference.
    await h.deps.store.saveRequest(userId, { ...(await get(request.ref)), state: 'form_needed' })
    expect(await handleInbound(h.deps, mail({ from: `no-reply@${domain}`, subject: 'Thank you' }))).toMatchObject({ status: 'stored', authentic: true, ref: request.ref })
    await h.deps.store.saveRequest(userId, request)
    for (const m of await h.deps.store.unhandledInbound(userId)) await h.deps.store.markHandled(userId, m.id)
  })

  it('makes "It is genuine" real, and gives every other answer an effect', async () => {
    const { request } = await sent(1)
    // A reply that names the request but is not signed: kept under the request, never read by the agent.
    const stored = await handleInbound(h.deps, mail({ from: 'privacy@elsewhere.example', subject: `Re: [${request.ref}]`, text: 'We deleted it.', spf: 'none', dkim: 'none' }))
    expect(stored).toMatchObject({ authentic: false, ref: request.ref })
    const id = (stored as { id: string }).id
    // The agent's turn asks them once (here the card the runner writes is added by hand: the test agent is a stub).
    const taskId = await h.deps.store.addTask(userId, { ref: request.ref, kind: 'unclear_reply', title: 'A message that may be from them', body: '…', options: ['It is genuine', 'Ignore it'] })
    await h.deps.store.markHandled(userId, id)
    await answer({ id: taskId } as Task, 'It is genuine')
    const inbox = await h.deps.store.unhandledInbound(userId)
    expect(inbox.find((m) => m.id === id)).toMatchObject({ authentic: true, ref: request.ref, reason: 'customer_vouched' })
    expect(inbox.find((m) => m.id === id)!.provisional).toBeUndefined()
    await h.waitForTurn((t) => t.trigger.type === 'task_resolved' && t.trigger.taskId === taskId)

    // An unclear reply: their own reading closes it, with the stale card gone.
    const unclear = await h.deps.store.addTask(userId, { ref: request.ref, kind: 'unclear_reply', title: 'A reply your agent could not sort', body: '…', options: ['They deleted my data', 'Keep asking them', 'Skip this broker'] })
    const other = await h.deps.store.addTask(userId, { ref: request.ref, kind: 'form_blocked', title: 'x', body: 'y', options: ['I submitted it myself', 'Skip this broker'] })
    await answer({ id: unclear } as Task, 'Keep asking them')
    expect((await get(request.ref)).state).toBe('sent')
    expect((await h.deps.store.listEvents(userId, { ref: request.ref })).some((e) => e.summary.endsWith('your agent keeps asking them'))).toBe(true)
    const again = await h.deps.store.addTask(userId, { ref: request.ref, kind: 'unclear_reply', title: 'A reply your agent could not sort', body: '…', options: ['They deleted my data', 'Keep asking them', 'Skip this broker'] })
    await answer({ id: again } as Task, 'They deleted my data')
    expect((await get(request.ref)).state).toBe('deleted')
    expect((await h.deps.store.getTask(userId, other))!.status).toBe('dismissed')

    // "I will handle it" hands the request to them: Sepia stops.
    const { request: mine } = await sent(2)
    const blocked = await h.deps.store.addTask(userId, { ref: mine.ref, kind: 'form_blocked', title: 'Their form demands an ID document', body: '…', options: ['Skip this broker', 'I will handle it'] })
    await answer({ id: blocked } as Task, 'I will handle it')
    expect((await get(mine.ref)).state).toBe('skipped')
  })

  it('"It is genuine" finds the card’s message under any amount of later junk, and leaves an ignored one ignored', async () => {
    const { request } = await sent(40)
    const unsigned = async (text: string) => ((await handleInbound(h.deps, mail({ from: 'privacy@elsewhere.example', subject: `Re: [${request.ref}]`, text, spf: 'none', dkim: 'none' }))) as { id: string }).id
    // What the agent's turn does with such a message (the test agent is a stub): one card, then the message is set aside.
    const setAside = async (id: string) => {
      const taskId = await h.deps.store.addTask(userId, { ref: request.ref, kind: 'unclear_reply', title: 'A message that may be from them', body: '…', options: [...VOUCH_OPTIONS] })
      await h.deps.store.markHandled(userId, id)
      return { id: taskId } as Task
    }
    const first = await unsigned('First message.')
    await answer(await setAside(first), 'Ignore it')
    await new Promise((r) => setTimeout(r, 5))
    const second = await unsigned('Second message.')
    const card = await setAside(second)
    // The address is known to hundreds of marketers: more than a hundred newer messages arrive before they answer.
    for (let i = 0; i < 101; i++) await h.deps.store.addInbound(userId, { mail: mail({ from: `deals${i}@ads.example`, subject: 'Save 20%' }), ref: null, authentic: false, reason: 'no_reference' })
    expect((await h.deps.store.setAsideMail(userId)).some((m) => m.id === second)).toBe(false)
    await answer(card, 'It is genuine')
    const inbox = (await h.deps.store.unhandledInbound(userId)).filter((m) => m.ref === request.ref)
    expect(inbox).toMatchObject([{ id: second, authentic: true, reason: 'customer_vouched' }])
    // The one they chose to ignore earlier is still not verified, and the agent still does not see it.
    const shown = (await h.call<RequestDetail>('GET', `/api/requests/${request.ref}`)).json.messages
    expect(shown.find((m) => m.id === first)).toMatchObject({ unverified: true })
    expect(shown.find((m) => m.id === second)).toMatchObject({ unverified: false })
    for (const m of await h.deps.store.unhandledInbound(userId)) await h.deps.store.markHandled(userId, m.id)
  })

  it('has an effect for every answer the code puts on a card', async () => {
    // Read out of the source, not from a list kept here: a button added to a card without an effect fails this test.
    const offered = offeredAnswers()
    // ('I will handle it' is on no card any more: a form that demands an ID is refused by letter or goes to the
    // operator's list, never to the person. Its effect is kept for cards written before that, and tested above.)
    expect([...offered].sort()).toEqual(expect.arrayContaining([...UNCLEAR_OPTIONS, ...VOUCH_OPTIONS, ...COMPLAINT_OPTIONS, 'I submitted it myself']))
    // The complaint card's two answers act on a packet: the complaint tests below give each of them by name.
    const onRequests = [...offered].filter((o) => !COMPLAINT_OPTIONS.includes(o))
    expect([...offered].filter((o) => COMPLAINT_OPTIONS.includes(o)).sort()).toEqual([...COMPLAINT_OPTIONS].sort())
    for (const [i, option] of onRequests.entries()) {
      const { request } = await sent(50 + i)
      const task = { id: `task_${i}`, ref: request.ref, kind: 'unclear_reply', title: 't', body: 'b', options: [option], status: 'done', createdAt: Date.now() } as Task
      expect(await applyTaskAnswer(h.deps, userId, task, option), option).toEqual(expect.any(String))
      expect((await h.deps.store.listEvents(userId, { ref: request.ref })).some((e) => e.actor === 'user' && e.kind === 'request_updated'), option).toBe(true)
    }
  })

  describe('complaint packets', () => {
    const ignored = async (skip: number): Promise<Request> => {
      const { request, email } = await sent(skip)
      let r = request
      const at = [T0 + 45 * DAY, T0 + 60 * DAY, T0 + 70 * DAY]
      for (const [i, t] of at.entries()) {
        r = transition(r, { type: 'deadline', at: t }).request
        if (i < 2) await h.deps.store.addMessage(userId, { ref: r.ref, direction: 'out', messageId: `<chase-${++n}@mail.localhost>`, mail: { from: mailbox, to: email, subject: `${i ? 'Final notice' : 'Reminder'}: [${r.ref}]`, text: i ? 'This is my final notice.' : 'The time to respond has passed.' } })
      }
      expect(r.state).toBe('complaint_ready')
      await h.deps.store.saveRequest(userId, r)
      await h.deps.store.addEvent(userId, { actor: 'system', kind: 'letter_delivered', ref: r.ref, summary: `Your letter was delivered to ${BROKERS.get(r.brokerId)!.name}'s mail server.` })
      return r
    }
    const cards = async () => (await openTasks()).filter((t) => t.kind === 'complaint')
    let a: Request
    let b: Request

    it('gathers every broker that did not comply into one packet and one card per regulator', async () => {
      a = await ignored(3)
      b = await ignored(4)
      await refreshComplaints(h.deps, userId)
      const [card, ...more] = await cards()
      expect(more).toEqual([])
      expect(card).toMatchObject({ ref: null, title: '2 companies did not comply: your complaint packet is ready', options: ['I filed it', 'Not now'] })
      expect(card!.body).toContain('California Privacy Protection Agency')
      expect(card!.body).toContain('https://cppa.ca.gov/webapplications/complaint')
      expect(card!.body).toContain('Sepia never files in your name')

      const { packets } = (await h.call<{ packets: ComplaintPacket[] }>('GET', '/api/complaints')).json
      expect(packets).toMatchObject([{ status: 'ready', regulator: 'California Privacy Protection Agency', filingUrl: 'https://cppa.ca.gov/webapplications/complaint' }])
      expect(packets[0]!.brokers.map((x) => x.ref).sort()).toEqual([a.ref, b.ref].sort())

      // The document is the whole record, and the card can fetch it by its own id.
      const res = await h.call<string>('GET', `/api/tasks/${card!.id}/packet`)
      expect(res.res.headers.get('content-type')).toContain('text/plain')
      expect(res.res.headers.get('content-disposition')).toContain('attachment')
      const doc = res.json
      expect(doc).toContain('COMPLAINT PACKET')
      expect(doc).toContain('File it here: https://cppa.ca.gov/webapplications/complaint')
      expect(doc).toContain('You file this yourself. Sepia Privacy does not file complaints in your name.')
      expect(doc).toContain('for Jordan Lee')
      for (const r of [a, b]) {
        const name = BROKERS.get(r.brokerId)!.name
        expect(doc).toContain(`${name} did not complete the request after a reminder and a final notice.`)
        expect(doc).toContain(`Reference: ${r.ref}`)
        expect(doc).toContain(`Your letter was delivered to ${name}'s mail server.`)
      }
      expect(doc).toContain('Please delete my data.')
      expect(doc).toContain('This is my final notice.')
      expect(doc.match(/--- .* SENT to /g)).toHaveLength(6)
      expect((await h.call<string>('GET', `/api/complaints/${packets[0]!.id}/document`)).json).toBe(doc)
      // Refreshing again changes nothing: no second card, no rewrite.
      await refreshComplaints(h.deps, userId, Date.now() + DAY)
      expect(await cards()).toHaveLength(1)
      const [same] = (await h.call<{ packets: ComplaintPacket[] }>('GET', '/api/complaints')).json.packets
      expect(same!.updatedAt).toBe(packets[0]!.updatedAt)
    })

    it('adds a reply and a delivery record that arrive after the packet was written', async () => {
      const [before] = (await h.call<{ packets: ComplaintPacket[] }>('GET', '/api/complaints')).json.packets
      // The broker acknowledges at last. That closes nothing: the request stays in the packet.
      const own = await h.deps.store.lastOutbound(userId, a.ref)
      const late = await handleInbound(h.deps, mail({ from: BROKERS.get(a.brokerId)!.email!, subject: 'Re: your request', inReplyTo: own!.messageId, references: [own!.messageId], text: 'We have now opened a file for your request.' }))
      expect(late).toMatchObject({ authentic: true, ref: a.ref })
      await h.deps.store.markHandled(userId, (late as { id: string }).id)
      await h.deps.store.addEvent(userId, { actor: 'system', kind: 'letter_delivered', ref: a.ref, summary: 'Your final notice was delivered to their mail server.' })
      expect((await get(a.ref)).state).toBe('complaint_ready')
      await refreshComplaints(h.deps, userId)
      const [after] = (await h.call<{ packets: ComplaintPacket[] }>('GET', '/api/complaints')).json.packets
      expect(after!.updatedAt).toBeGreaterThan(before!.updatedAt)
      const doc = (await h.call<string>('GET', `/api/complaints/${after!.id}/document`)).json
      expect(doc).toContain('We have now opened a file for your request.')
      expect(doc).toContain('Your final notice was delivered to their mail server.')
      // Still one card, with the same count.
      expect((await cards()).map((c) => c.title)).toEqual(['2 companies did not comply: your complaint packet is ready'])
    })

    it('rewrites the same card when another broker joins, and "Not now" hides it for a month', async () => {
      const c = await ignored(5)
      await refreshComplaints(h.deps, userId)
      const [card, ...more] = await cards()
      expect(more).toEqual([])
      expect(card!.title).toBe('3 companies did not comply: your complaint packet is ready')
      await answer(card!, 'Not now')
      await refreshComplaints(h.deps, userId)
      expect(await cards()).toEqual([])
      expect((await get(c.ref)).state).toBe('complaint_ready')
      // A month later it is offered again.
      await refreshComplaints(h.deps, userId, Date.now() + (SNOOZE_DAYS + 1) * DAY)
      expect(await cards()).toHaveLength(1)
    })

    it('drops a broker that answered after all, and "I filed it" closes the rest', async () => {
      await h.deps.store.saveRequest(userId, transition(await get(b.ref), { type: 'reply', at: Date.now(), kind: 'deleted' }).request)
      await refreshComplaints(h.deps, userId)
      const [card] = await cards()
      expect(card!.title).toBe('2 companies did not comply: your complaint packet is ready')
      expect((await h.call<string>('GET', `/api/tasks/${card!.id}/packet`)).json).not.toContain(`Reference: ${b.ref}`)
      // The route closes the card first. An agent turn ending right then applies the answer, and must not put the
      // companies just filed into a second packet.
      await h.deps.store.resolveTask(userId, card!.id, 'I filed it')
      await refreshComplaints(h.deps, userId)
      expect(await h.deps.store.listComplaints(userId)).toMatchObject([{ status: 'filed' }])
      await answer(card!, 'I filed it')
      expect((await get(a.ref)).state).toBe('complaint_filed')
      expect((await get(b.ref)).state).toBe('deleted')
      const { packets } = (await h.call<{ packets: ComplaintPacket[] }>('GET', '/api/complaints')).json
      expect(packets).toMatchObject([{ status: 'filed', filedAt: expect.any(Number) }])
      await refreshComplaints(h.deps, userId)
      expect(await cards()).toEqual([])
      // The packet is part of everything Sepia holds: it is in the export.
      expect((await h.call<string>('GET', '/api/account/export')).json).toContain('sepia-export/complaints/')
      const rows = (await h.call<Dashboard>('GET', '/api/dashboard')).json.requests
      expect(rows.find((r) => r.ref === a.ref)).toMatchObject({ group: 'closed', label: 'Complaint filed' })
    })

    it('closes the packet and its card when nothing in it is waiting any more', async () => {
      const d = await ignored(6)
      // A packet filed minutes ago: a new one for the same regulator waits a week before its card shows.
      await refreshComplaints(h.deps, userId)
      expect(await cards()).toEqual([])
      await refreshComplaints(h.deps, userId, Date.now() + 8 * DAY)
      expect(await cards()).toHaveLength(1)
      await h.deps.store.saveRequest(userId, transition(await get(d.ref), { type: 'reply', at: Date.now(), kind: 'deleted' }).request)
      await refreshComplaints(h.deps, userId, Date.now() + 8 * DAY)
      expect(await cards()).toEqual([])
      const { packets } = (await h.call<{ packets: ComplaintPacket[] }>('GET', '/api/complaints')).json
      expect(packets.map((p) => p.status).sort()).toEqual(['filed', 'resolved'])
    })

    it('"Not now" is never lost when a refresh runs between the card closing and its answer being applied', async () => {
      const later = Date.now() + 16 * DAY
      const e = await ignored(10)
      await refreshComplaints(h.deps, userId, later)
      const [card] = await cards()
      expect(card).toBeTruthy()
      // What the route does first: the card is closed with its answer. Then, before the answer is applied, an agent
      // turn ends and refreshes the packets. It must not write a second card and so lose the answer.
      await h.deps.store.resolveTask(userId, card!.id, 'Not now')
      await refreshComplaints(h.deps, userId, later)
      expect(await cards()).toEqual([])
      const [packet] = (await h.deps.store.listComplaints(userId)).filter((p) => p.status === 'ready')
      // Set aside for a month, by this refresh or by a background turn's own (which reads the real clock).
      expect(packet).toMatchObject({ taskId: null, refs: [e.ref] })
      expect(packet!.snoozedUntil).toBeGreaterThan(Date.now() + (SNOOZE_DAYS - 1) * DAY)
      // The route then applies the same answer: it finds the packet settled, and nothing happens twice.
      expect((await h.deps.store.listEvents(userId, {})).filter((x) => x.kind === 'complaint_snoozed')).toHaveLength(2) // this one, and the earlier test's
    })

    it('the request page opens the packet and takes "I filed it" itself: the card on Home may be hidden for weeks', async () => {
      // The card was set aside in the test above, so no card offers the packet now.
      expect(await cards()).toEqual([])
      const ready = (await h.deps.store.listRequests(userId)).find((r) => r.state === 'complaint_ready')!
      const detail = (await h.call<RequestDetail>('GET', `/api/requests/${ready.ref}`)).json
      expect(detail.complaint).toEqual({ id: expect.stringMatching(/^cmp_/), companies: 1 })
      const doc = await h.call<string>('GET', `/api/complaints/${detail.complaint!.id}/document`)
      expect(doc.status).toBe(200)
      expect(doc.json).toContain(`Reference: ${ready.ref}`)
      // Another profile's packet id opens nothing.
      expect((await h.call('GET', '/api/complaints/cmp_00000000-0000-0000-0000-000000000000/document')).status).toBe(404)
      const filed = await h.call<ComplaintPacket>('POST', `/api/complaints/${detail.complaint!.id}/filed`)
      expect(filed.json).toMatchObject({ status: 'filed', filedAt: expect.any(Number) })
      expect((await get(ready.ref)).state).toBe('complaint_filed')
      // A request that is in no open packet carries none.
      expect((await h.call<RequestDetail>('GET', `/api/requests/${ready.ref}`)).json.complaint).toBeNull()
    })

    it('a broker whose reply is held for the operator is not put into a packet: nobody is invited to complain about a company that answered', async () => {
      const later = Date.now() + 40 * DAY
      const f = await ignored(11)
      const g = await ignored(12)
      // F answered "we deleted it", from a domain that is not on its list: the reply is held until the operator decides.
      const own = await h.deps.store.lastOutbound(userId, f.ref)
      const reply = await handleInbound(h.deps, mail({ from: 'privacy@held-vendor.example', subject: 'Re: your request', inReplyTo: own!.messageId, references: [own!.messageId], text: 'We confirm your data has been deleted.' }))
      expect(reply).toMatchObject({ authentic: true, ref: f.ref, reason: 'new_sender' })
      await h.deps.store.holdMessage(userId, (reply as { id: string }).id, 'deleted', 'We confirm your data has been deleted.')
      expect(await h.deps.store.heldRefs(userId)).toEqual(new Set([f.ref]))

      await refreshComplaints(h.deps, userId, later)
      const [card] = await cards()
      expect(card!.title).toBe('1 company did not comply: your complaint packet is ready')
      const doc = (await h.call<string>('GET', `/api/tasks/${card!.id}/packet`)).json
      expect(doc).toContain(`Reference: ${g.ref}`)
      expect(doc).not.toContain(f.ref)
      expect((await h.call<RequestDetail>('GET', `/api/requests/${f.ref}`)).json.complaint).toBeNull()
      // The operator approves the sender: the reply is applied, the request closes as deleted, and it never was in a packet.
      await decideSenderDomain(h.deps, f.brokerId, 'held-vendor.example', 'approved')
      expect((await get(f.ref)).state).toBe('deleted')
      await refreshComplaints(h.deps, userId, later)
      expect((await cards()).map((c) => c.title)).toEqual(['1 company did not comply: your complaint packet is ready'])
      await answer(card!, 'I filed it')
    })

    it('a broker reached only through its web form: the packet says what was submitted and when, never "a reminder and a final notice"', async () => {
      // What `reasonFor` writes, by channel.
      const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
      expect(reasonFor({ refusals: 0, channel: 'email', sentAt: T0 })).toBe('did not complete the request after a reminder and a final notice')
      expect(reasonFor({ refusals: 2, channel: 'form', sentAt: T0 })).toBe('refused the request twice')
      expect(reasonFor({ refusals: 0, channel: 'form', sentAt: T0 }, [T0])).toBe(`did not complete the request submitted through its web form on ${day(T0)}`)
      const noon = Date.UTC(2026, 9, 3, 12)
      // Two confirmed visits on one day are one date; the first visit is not "again".
      expect(reasonFor({ refusals: 0, channel: 'form', sentAt: noon }, [noon, noon + 47 * DAY, noon + 47 * DAY + 60_000, noon + 63 * DAY])).toBe(
        'did not complete the request submitted through its web form on 2026-10-03; the same form was submitted again on 2026-11-19 and 2026-12-05',
      )

      // End to end: a form-only broker, its form confirmed three times, silence each time.
      const later = Date.now() + 60 * DAY
      const draft = (await h.deps.store.listRequests(userId)).find((r) => r.state === 'draft' && r.channel === 'form')!
      const name = BROKERS.get(draft.brokerId)!.name
      let r = transition(draft, { type: 'form_submitted', at: T0 }).request
      for (const at of [r.dueAt!, r.dueAt! + 16 * DAY, r.dueAt! + 27 * DAY]) {
        const t = transition(r, { type: 'deadline', at })
        r = t.request.state === 'complaint_ready' ? t.request : transition({ ...t.request, state: 'form_needed' }, { type: 'form_submitted', at: at + DAY }).request
      }
      expect(r).toMatchObject({ state: 'complaint_ready', channel: 'form', escalation: 2 })
      await h.deps.store.saveRequest(userId, r)
      const run = { outcome: 'submitted' as const, finalUrl: null, screenshot: null, notes: 'The page confirmed it.', steps: 3, model: 'm', seconds: 1 }
      await h.deps.store.addFormRun(userId, r.ref, run, { url: 'https://broker.example/form', jobKey: `${r.ref}:form:1` })
      // A visit that did not go through is not a submission.
      await h.deps.store.addFormRun(userId, r.ref, { ...run, outcome: 'captcha_failed', notes: 'A human check stopped it.' }, { url: 'https://broker.example/form', jobKey: `${r.ref}:form:2` })
      await refreshComplaints(h.deps, userId, later)
      const [card] = await cards()
      const doc = (await h.call<string>('GET', `/api/tasks/${card!.id}/packet`)).json
      const today = day((await h.deps.store.listFormRuns(userId, r.ref)).find((x) => x.outcome === 'submitted')!.at)
      const said = `${name} did not complete the request submitted through its web form on ${day(T0)}; the same form was submitted again on ${today}.`
      expect(doc).toContain(`What happened: ${said}`)
      expect(doc.split(`${name}`).length).toBeGreaterThan(2)
      expect(doc).toContain(`: did not complete the request submitted through its web form on ${day(T0)}; the same form was submitted again on ${today}. Reference ${r.ref}.`)
      const section = doc.slice(doc.indexOf(`Reference: ${r.ref}`))
      expect(section).toContain('(through their web form)')
      // Nothing in the packet claims a letter that was never written.
      expect(doc).not.toMatch(/after a reminder and a final notice/)
      const { packets } = (await h.call<{ packets: ComplaintPacket[] }>('GET', '/api/complaints')).json
      expect(packets.find((p) => p.status === 'ready')!.brokers).toEqual([{ ref: r.ref, broker: name, reason: `did not complete the request submitted through its web form on ${day(T0)}` }])
    })
  })

  describe('a reply from an address nobody has seen for that broker', () => {
    const quote = 'We have deleted all personal information associated with your request.'
    /** What the agent does with a provisional "deleted": records it, holds it, leaves the request open. */
    async function heldReply(skip: number, domain: string) {
      const { request, letterId } = await sent(skip)
      const out = await handleInbound(h.deps, mail({ from: `support@${domain}`, subject: 'Re: your request', inReplyTo: letterId, references: [letterId], text: quote }))
      expect(out).toMatchObject({ authentic: true, ref: request.ref, reason: 'new_sender' })
      const id = (out as { id: string }).id
      const t = transition(request, { type: 'reply', at: Date.now(), kind: 'deleted', provisional: true })
      expect(t.effects).toContainEqual({ type: 'hold', kind: 'deleted' })
      await h.deps.store.saveRequest(userId, t.request)
      await h.deps.store.holdMessage(userId, id, 'deleted', quote)
      return { request, id }
    }

    it('is held until the operator approves the domain, once, for everyone', async () => {
      const { request, id } = await heldReply(7, 'help.vendor-desk.example')
      expect((await get(request.ref)).state).toBe('sent')
      expect(await h.deps.store.unhandledInbound(userId)).not.toContainEqual(expect.objectContaining({ id }))
      const detail = (await h.call<RequestDetail>('GET', `/api/requests/${request.ref}`)).json
      expect(detail.messages.find((m) => m.id === id)).toMatchObject({ held: true, quote, classifiedAs: 'deleted' })
      const report = await senderReport(h.deps)
      expect(report).toContain('help.vendor-desk.example')
      expect(report).toContain('held 1 (1 customers)')
      expect(report).not.toContain('Jordan')

      const done = await decideSenderDomain(h.deps, request.brokerId, 'vendor-desk.example', 'approved')
      expect(done).toMatchObject({ status: 'approved', replies: 1, customers: 1 })
      expect((await get(request.ref)).state).toBe('deleted')
      expect((await h.deps.store.listEvents(userId, { ref: request.ref })).some((e) => e.kind === 'reply_released' && e.summary.includes(quote))).toBe(true)
      // From now on mail from that domain is the broker's own, for this broker only.
      const { request: next, letterId } = await sent(8)
      expect(next.brokerId).not.toBe(request.brokerId)
      expect(await handleInbound(h.deps, mail({ from: 'support@help.vendor-desk.example', inReplyTo: letterId, references: [letterId] }))).toMatchObject({ authentic: true, reason: 'new_sender' })
      await h.deps.store.saveRequest(userId, { ...(await get(request.ref)), state: 'sent', closedAt: undefined })
      const own = await h.deps.store.lastOutbound(userId, request.ref)
      const accepted = await handleInbound(h.deps, mail({ from: 'support@help.vendor-desk.example', inReplyTo: own!.messageId, references: [own!.messageId] }))
      expect(accepted).toMatchObject({ authentic: true })
      expect((accepted as { reason?: string }).reason).toBeUndefined()
    })

    it('says that a second refusal goes into the complaint packet, once the sender is approved', async () => {
      const { request, letterId } = await sent(31)
      const refused = 'We refuse to act on your request.'
      const out = await handleInbound(h.deps, mail({ from: 'support@desk.refusing-vendor.example', subject: 'Re: your request', inReplyTo: letterId, references: [letterId], text: refused }))
      const once = { ...request, refusals: 1 }
      await h.deps.store.saveRequest(userId, transition(once, { type: 'reply', at: Date.now(), kind: 'refused', provisional: true }).request)
      await h.deps.store.holdMessage(userId, (out as { id: string }).id, 'refused', refused)
      await decideSenderDomain(h.deps, request.brokerId, 'refusing-vendor.example', 'approved')
      expect((await get(request.ref)).state).toBe('complaint_ready')
      const released = (await h.deps.store.listEvents(userId, { ref: request.ref })).find((e) => e.kind === 'reply_released')!
      expect(released.summary).toMatch(/The reply now counts: "We refuse to act on your request\."\. Added to the complaint packet for the California Privacy Protection Agency\.$/)
      // Closed again, so the packets of the other tests stay as they are.
      await h.deps.store.saveRequest(userId, transition(await get(request.ref), { type: 'complaint_filed', at: Date.now() }).request)
    })

    it('stays on the operator’s list when the domain is approved but an answer could not be sent', async () => {
      // A held "click to confirm" with no link we may open: applying it sends the letter that confirms by email.
      const { request, letterId } = await sent(30)
      const out = await handleInbound(h.deps, mail({ from: 'support@desk.slow-vendor.example', subject: 'Re: your request', inReplyTo: letterId, references: [letterId], text: 'Please click the link in our portal to confirm your request.' }))
      const id = (out as { id: string }).id
      await h.deps.store.saveRequest(userId, transition(request, { type: 'reply', at: Date.now(), kind: 'verify_link', provisional: true }).request)
      await h.deps.store.holdMessage(userId, id, 'verify_link', 'Please click the link in our portal to confirm your request.')
      const send = h.mail.send
      h.mail.send = async () => {
        throw new Error('503 from the provider')
      }
      try {
        expect(await decideSenderDomain(h.deps, request.brokerId, 'slow-vendor.example', 'approved')).toMatchObject({ status: 'approved', replies: 0 })
      } finally {
        h.mail.send = send
      }
      // The domain is approved and no longer "waiting", yet a reply from it is still held: the report must say so.
      const report = await senderReport(h.deps)
      expect(report).toContain('1 approved domains still have held replies')
      expect(report).toMatch(/slow-vendor\.example\s+replies \d+, links \d+, held 1 \(1 customers\)/)
      expect(report).toContain('Run the same approve command again')
      // Run again with mail working: the reply is applied and the list is clear of it.
      expect(await decideSenderDomain(h.deps, request.brokerId, 'slow-vendor.example', 'approved')).toMatchObject({ replies: 1 })
      expect((await get(request.ref)).state).toBe('answered')
      expect(await senderReport(h.deps)).not.toContain('slow-vendor.example')
    })

    it('is dropped when the operator rejects the domain, and the request goes on', async () => {
      const { request, id } = await heldReply(9, 'not-them.example')
      const done = await decideSenderDomain(h.deps, request.brokerId, 'not-them.example', 'rejected')
      expect(done).toMatchObject({ status: 'rejected', replies: 1 })
      expect((await get(request.ref)).state).toBe('sent')
      expect(await h.deps.store.heldMessages(request.brokerId, 'not-them.example')).toEqual([])
      expect((await h.call<RequestDetail>('GET', `/api/requests/${request.ref}`)).json.messages.find((m) => m.id === id)).toMatchObject({ held: false })
      await expect(decideSenderDomain(h.deps, 'no-such-broker', 'x.example', 'approved')).rejects.toThrow(/No broker/)
      await expect(decideSenderDomain(h.deps, request.brokerId, 'not a domain', 'approved')).rejects.toThrow(/not a domain/)
    })
  })
})
