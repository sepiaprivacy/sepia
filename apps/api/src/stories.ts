// One request from its first day to its end, as dated steps with the real thing behind each: a page of a people-search site
// (PageStory) and a company we wrote to (RequestReport). Also the list of all of them (ReportsView). Every step is a row that exists:
// a stored letter or reply, a form run, a look at the page, an event. Nothing is filled in between.

import type { CompanyPart, CompanyRow, FormOutcome, PageProofView, PageStory, ReportsView, RequestReport, RequestRow, StoryProof, StoryStep } from '@sepia/contracts'
import { COMPANY_PARTS } from '@sepia/contracts'
import { law, type LetterKind, type ReplyKind, type Request } from '@sepia/core'
import { isHidden, type AttemptRecord, type Customer, type OwnEvent, type StoredFormRun, type StoredMessage } from '@sepia/db'
import { aboutThem } from './about.ts'
import { requestAnswers } from './answers.ts'
import { mayAct } from './authorization.ts'
import { removalAccess } from './billing.ts'
import { nextFullScanAt } from './people-search.ts'
import { briefOf, hasStory, loadPages, siteName, storyPath, todayOf, type Pages } from './pages.ts'
import { searchList } from './searches.ts'
import { getSite } from './sites.ts'
import { askedRefs, STATES, STUCK_LABEL, toRow } from './views.ts'
import { companyName, join, voiceOf, type Voice } from './voice.ts'
import type { Deps } from './wiring.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR

// ───────────── a page of a site ─────────────

const FAILED: Partial<Record<FormOutcome, string>> = {
  blocked: 'It turned our browser away.',
  captcha_failed: 'It asked for a human check, and we do not get around those.',
  needs_id: 'It wanted an ID. We never send one.',
  not_found: 'We found no form there.',
}

const PAGE_EVENTS = ['ps_listing_confirmed', 'ps_listing_auto_approved', 'ps_listing_user_done', 'ps_listing_removed', 'ps_listing_reappeared', 'ps_listing_rejected', 'ps_id_refused'] as const

const lookOf = (deps: Pick<Deps, 'env'>, a: AttemptRecord): PageProofView => ({
  type: 'page',
  url: a.finalUrl ?? a.startUrl,
  at: a.finishedAt,
  outcome: a.outcome,
  answer: a.answer,
  picture: a.screenshotKey ? `${deps.env.publicUrl}/api/people-search/attempts/${a.id}/screenshot` : null,
  pictureDeleted: !a.screenshotKey && !!a.screenshotSha256,
  sha256: a.screenshotSha256,
})

/** Asked for without a question first. Said of that day where they are asked today: both are true. */
export const unasked = (p: Pick<Pages, 'report' | 'voice'>): string => (p.report.mode === 'auto' ? `We were sure it was ${p.voice.you}, and did not ask first.` : `We worked without asking first at the time, and were sure it was ${p.voice.you}.`)

export async function pageStory(deps: Deps, profileId: string, listingId: string): Promise<PageStory | null> {
  const { store } = deps
  const l = await store.getListing(profileId, listingId)
  if (!l || isHidden(l)) return null
  const [p, runs, looks, events] = await Promise.all([loadPages(deps, profileId), store.listOptOutRuns(profileId, listingId), store.attemptsOf(profileId, { listingId }), store.eventsOf(profileId, PAGE_EVENTS)])
  const own = events.filter((e) => e.data.listingId === listingId)
  const has = (kind: (typeof PAGE_EVENTS)[number]) => own.filter((e) => e.kind === kind)
  const { you, your, name } = p.voice
  const erased = l.status === 'rejected'
  // Somebody else's page that was never asked about has no story to tell.
  if (erased && !runs.some((r) => !r.dryRun)) return null
  const page = erased ? null : briefOf(deps, p, l)
  const steps: StoryStep[] = []
  const step = (id: string, at: number, what: StoryStep['what'], title: string, detail = '', proof: StoryProof | null = null) => steps.push({ id, at, what, title, detail, proof })

  if (page) {
    const seen = page.shownBy
    step(
      `found:${l.id}`, l.firstSeenAt, 'found',
      seen ? `${seen.engine} showed a page about ${you}.` : p.listings.get(l.id)?.givenByYou ? 'You gave us this page.' : `We found ${your} page.`,
      aboutThem(l.reasons.slice(0, 3).join(' '), name),
      { type: 'page', url: page.url || null, at: seen?.at ?? l.lastSeenAt, outcome: seen ? 'shown' : 'found', answer: null, picture: seen?.screenshotUrl ?? page.picture, pictureDeleted: false, sha256: seen?.screenshotSha256 ?? null },
    )
  }
  const approvals = [...has('ps_listing_confirmed'), ...has('ps_listing_auto_approved')]
  for (const e of approvals) step(e.id, e.at, 'approved', e.kind === 'ps_listing_auto_approved' ? unasked(p) : `You said it is ${you}.`)
  if (!approvals.length && l.approvedAt != null) step(`approved:${l.id}`, l.approvedAt, 'approved', `You said it is ${you}.`)

  for (const r of runs) {
    // Our own outage: nothing was opened, so there is nothing to tell about the site.
    if (r.outcome === 'unavailable') continue
    const proof: StoryProof = { type: 'form', outcome: r.outcome, given: null, startUrl: r.proof?.startUrl ?? null, finalUrl: r.finalUrl, pressedAt: r.proof?.pressedAt ?? null, answer: r.proof?.answer ?? null, picture: r.screenshotKey ? `${deps.env.publicUrl}/api/people-search/opt-outs/${r.id}/screenshot` : null }
    if (r.dryRun) step(r.id, r.at, 'form', 'This is what we would send.', 'It is test mode, so nothing was sent.', proof)
    else if (r.kind === 'verify') step(r.id, r.at, r.outcome === 'submitted' ? 'link' : 'failed', r.outcome === 'submitted' ? 'The site mailed a link to confirm. We opened it.' : 'The link the site mailed did not work.', '', proof)
    else if (r.outcome === 'submitted') step(r.id, r.at, 'form', 'We sent its removal form.', 'The site showed that it arrived.', proof)
    else if (r.outcome === 'unconfirmed') step(r.id, r.at, 'form', 'We sent its removal form.', 'The site did not say that it arrived.', proof)
    else step(r.id, r.at, 'failed', 'Its removal form did not go through.', FAILED[r.outcome] ?? '', proof)
  }
  for (const e of has('ps_listing_user_done')) step(e.id, e.at, 'form', 'You sent its removal form yourself.')
  for (const e of has('ps_id_refused')) step(e.id, e.at, 'answered', 'The site wanted an ID. We said no.', e.data.escalated === true ? 'We wrote to the company behind it instead.' : 'We never send one.')

  const gone = looks.filter((a) => a.outcome === 'gone')
  for (const a of looks) {
    if (a.outcome === 'gone') step(a.id, a.at, 'gone', 'We opened the page again.', 'It was gone.', lookOf(deps, a))
    else if (a.outcome === 'listed') step(a.id, a.at, 'look', 'We opened the page again.', `It still showed ${you}.`, lookOf(deps, a))
    else if (a.outcome === 'unreadable') step(a.id, a.at, 'look', 'We opened the page again.', 'It could not be read, so this says nothing.', lookOf(deps, a))
  }
  // The look itself is the better step. An older record has only the event.
  for (const e of has('ps_listing_removed')) if (!gone.some((a) => Math.abs(a.at - e.at) < HOUR)) step(e.id, e.at, 'gone', 'We opened the page again.', 'It was gone.')
  for (const e of has('ps_listing_reappeared')) step(e.id, e.at, 'back', `The page shows ${you} again.`)
  for (const e of has('ps_listing_rejected')) step(e.id, e.at, 'answered', `You said this is not ${you}.`, 'We erased what it showed, and we do not follow the request up.')

  const today = todayOf(p, l)
  const site = getSite(l.siteId)
  return {
    listingId,
    site: { id: l.siteId, name: siteName(l.siteId), domain: site?.domains[0] ?? '' },
    page,
    today,
    steps: steps.sort((a, b) => a.at - b.at),
    // Only what really goes on: without a plan, or while everything is paused, nothing does.
    next: !p.works ? null : { asked: 'We open the page again and tell you what it shows.', not_seen: 'We try to open the page again.', gone: 'Later searches go to the site again. If the page comes back, we tell you.', next: 'We send its removal form.', back: 'We ask for it again.', up: null, maybe: null, needs_you: null, stuck: null }[today.standing],
    notMe: !erased && l.status !== 'removed' && has('ps_listing_auto_approved').length > 0,
    file: `${deps.env.publicUrl}/api/people-search/listings/${encodeURIComponent(listingId)}/file`,
  }
}

// ───────────── a company ─────────────

/** Which of the parts a request is in: one, always, for every request that is on the list. */
// A question about it changes nothing about its date: the company still has time to answer, and the emails count it like that.
export function partOf(r: Pick<RequestRow, 'state' | 'standing' | 'dueAt'>, escalation: number, now: number): CompanyPart | null {
  const standing = STATES[r.state]?.standing === 'waiting' ? 'waiting' : r.standing
  switch (standing) {
    case 'deleted': case 'no_record': case 'opted_out': case 'unreachable': case 'needs_you':
      return standing
    case 'waiting':
      // A reminder gives a new date. The first one passed all the same, as the emails count it (notice-facts.ts `passed`).
      return (r.dueAt != null && r.dueAt <= now) || escalation > 0 ? 'late' : 'in_time'
    case 'with_sepia':
      return 'ours'
    case 'queued':
      return 'to_write'
    case 'escalated': case 'closed':
      return 'refused'
    default:
      return null
  }
}

const one = (n: number, a: string, b: string) => (n === 1 ? a : b)
const partSaid = (part: CompanyPart, n: number, v: Voice): string =>
  ({
    deleted: one(n, `says it deleted ${v.you}`, `say they deleted ${v.you}`),
    no_record: one(n, `says it has nothing about ${v.you}`, `say they have nothing about ${v.you}`),
    opted_out: one(n, `stopped selling ${v.your} data and did not say that it deleted it`, `stopped selling ${v.your} data and did not say that they deleted it`),
    in_time: one(n, 'still has time to answer', 'still have time to answer'),
    late: one(n, 'missed its date, and is still open', 'missed their date, and are still open'),
    ours: one(n, 'waits for our next step', 'wait for our next step'),
    needs_you: one(n, 'waits for an answer from you', 'wait for an answer from you'),
    to_write: one(n, 'gets its letter next', 'get their letter next'),
    refused: one(n, 'refused, or stayed silent to the end', 'refused, or stayed silent to the end'),
    unreachable: one(n, 'could not be reached, or finished', 'could not be reached, or finished'),
  })[part]

const OPEN: ReadonlySet<CompanyPart> = new Set(['in_time', 'late', 'ours', 'needs_you', 'to_write'])

const rowSaid = (part: CompanyPart, r: Request, v: Voice): string =>
  ({
    deleted: `Says it deleted ${v.you}.`,
    no_record: `Says it has nothing about ${v.you}.`,
    opted_out: `Stopped selling ${v.your} data. It did not say that it deleted it.`,
    in_time: 'Still has time to answer.',
    late: r.escalation === 2 ? 'Missed its date. It has a final notice.' : r.escalation === 1 ? 'Missed its date. It has a reminder.' : 'Missed its date.',
    ours: 'We have the next step.',
    needs_you: 'There is a question for you.',
    to_write: 'Gets its letter next.',
    refused: r.state === 'complaint_filed' ? 'You filed a complaint.' : r.state === 'no_answer' ? 'Never answered.' : r.state === 'refused' || r.refusals > 0 ? 'Refused.' : 'Let every date pass.',
    unreachable: r.stuckReason ? `${STUCK_LABEL[r.stuckReason]}.` : 'Could not be reached.',
  })[part]

export async function reportsView(deps: Deps, profileId: string, longer: ReportsView['longer'], now = Date.now()): Promise<ReportsView> {
  const { store } = deps
  const [p, record, requests, open, packets, unplaced, next] = await Promise.all([loadPages(deps, profileId), store.progressRecord(profileId), store.listRequests(profileId), store.listTasks(profileId, 'open'), store.listComplaints(profileId), store.setAsideMail(profileId, 200), nextFullScanAt(deps, profileId)])
  const asked = askedRefs(open)
  const answeredAt = new Map<string, number>()
  for (const r of record.replies) answeredAt.set(r.ref, Math.max(answeredAt.get(r.ref) ?? 0, r.receivedAt))
  const rows = requests.flatMap((r): CompanyRow[] => {
    const view = toRow(r, now, asked)
    const part = partOf(view, r.escalation, now)
    if (!part) return []
    const at = Math.max(r.sentAt ?? 0, r.closedAt ?? 0, answeredAt.get(r.ref) ?? 0)
    return [{ ref: r.ref, name: companyName(r.brokerId), site: view.site, part, said: view.standing === 'needs_you' ? 'There is a question for you.' : rowSaid(part, r, p.voice), at: at || null, dueAt: part === 'in_time' || part === 'late' ? (r.dueAt ?? null) : null, open: OPEN.has(part) }]
  })
  rows.sort((a, b) => Number(b.open) - Number(a.open) || (b.at ?? 0) - (a.at ?? 0) || a.name.localeCompare(b.name))
  const pages = p.records.filter(hasStory).map((l) => ({ page: briefOf(deps, p, l), today: todayOf(p, l), askedAt: l.submittedAt, to: storyPath(l.id) }))
  const settled = (x: (typeof pages)[number]) => Number(x.today.standing === 'gone')
  pages.sort((a, b) => settled(a) - settled(b) || (b.today.at ?? b.askedAt ?? 0) - (a.today.at ?? a.askedAt ?? 0))
  return {
    searches: await searchList(deps, p, record.scans, now),
    nextSearchAt: p.removal && p.customer?.status !== 'paused' && next != null && next > now ? next : null,
    pages,
    companies: {
      total: rows.length,
      written: requests.filter((r) => r.sentAt != null && partOf(toRow(r, now, asked), r.escalation, now) !== null).length,
      parts: COMPANY_PARTS.flatMap((part) => {
        const n = rows.filter((r) => r.part === part).length
        return n ? [{ part, n, said: partSaid(part, n, p.voice) }] : []
      }),
      rows,
    },
    complaints: packets.map((c) => ({ id: c.id, regulator: law(c.jurisdiction as Request['jurisdiction']).regulator.name, status: c.status, createdAt: c.createdAt, filedAt: c.filedAt })),
    unplaced: unplaced.length,
    longer,
  }
}

const SENT: Record<LetterKind, string> = {
  request: 'We wrote to it.',
  reminder: 'We reminded it.',
  final_notice: 'We sent a final notice.',
  refuse_id: 'We refused to send an ID.',
  more_info: 'We answered with what it may know.',
  refusal_response: 'It refused, and we wrote back.',
  deletion_followup: 'We asked again for a deletion.',
  authorization: 'We sent the signed authorization.',
  confirm_by_reply: 'We confirmed the request by letter, in place of its link.',
  form_fallback: 'Its web form did not work, so we wrote that the letter stands.',
  rerequest: 'We asked it again, a year later.',
}

const REPLIED = (kind: ReplyKind | null, v: Voice): [title: string, detail: string] => {
  switch (kind) {
    case 'deleted': return [`It wrote that ${v.name ? `${v.name} is` : 'you are'} deleted.`, '']
    case 'no_record': return [`It wrote that it has nothing about ${v.you}.`, 'We do not count that as a deletion.']
    case 'opted_out': return [`It wrote that it stopped selling ${v.your} data.`, 'It did not say that it deleted it.']
    case 'acknowledged': return ['It wrote that it has the request.', '']
    case 'extension': return ['It asked for more time.', '']
    case 'wants_form': return ['It wants its own web form used.', '']
    case 'wants_id': return ['It asked for an ID.', 'We never send one.']
    case 'wants_authorization': return ['It asked to see the authorization.', '']
    case 'wants_more_info': return ['It asked for more details.', '']
    case 'verify_link': return ['It wants the request confirmed first.', '']
    case 'refused': return ['It refused.', '']
    case 'not_a_broker': return ['It wrote that it is not a data broker.', '']
    case 'auto_reply': return ['Its mail system sent a receipt.', '']
    default: return ['It wrote something we could not read for sure.', '']
  }
}

/** Kinds of detail a form was given, in words. A key nobody named here is left out of the words, never guessed. */
const GIVEN: Record<string, string> = {
  fullName: 'Full legal name', firstName: 'First name', lastName: 'Last name', email: 'The Sepia mailbox', otherEmails: 'Email addresses', city: 'City', region: 'State', country: 'Country',
  submitterRole: 'Who asks', agentName: 'Who asks', agentEmail: 'The Sepia mailbox', reference: 'The number of the request', requestSubject: 'The request', requestText: 'The request',
}
export const givenWords = (keys: readonly string[]): string[] => [...new Set(keys.flatMap((k) => GIVEN[k] ?? []))]

const letterProof = (m: StoredMessage, marks: string[]): StoryProof => ({ type: m.direction === 'out' ? 'letter' : 'reply', messageId: m.id, from: m.from, to: m.to, subject: m.subject, text: m.text, marks, verified: m.direction === 'in' ? m.authentic === true : null, held: m.direction === 'in' && m.heldAt !== null })

const formProof = (deps: Pick<Deps, 'env'>, f: StoredFormRun): StoryProof => ({ type: 'form', outcome: f.outcome, given: f.filled.length ? givenWords(f.filled) : null, startUrl: f.startUrl, finalUrl: f.finalUrl, pressedAt: f.proof?.pressedAt ?? null, answer: f.confirmation ?? f.proof?.answer ?? null, picture: f.screenshotKey ? `${deps.env.publicUrl}/api/requests/${encodeURIComponent(f.ref)}/form-runs/${f.id}/screenshot` : null })

const said = (part: CompanyPart | null, r: Request, name: string, v: Voice, held: boolean): [string, string] => {
  switch (part) {
    case 'deleted': return [`${name} says it deleted ${v.you}.`, 'That is its word, in writing. Nobody outside can look into its files.']
    case 'no_record': return [`${name} says it has nothing about ${v.you}.`, 'We do not count that as a deletion.']
    case 'opted_out': return [`${name} stopped selling ${v.your} data.`, 'It did not say that it deleted it.']
    case 'in_time': return [`${name} still has time to answer.`, held ? 'A reply came from an address we have not seen for this company. It counts once we have checked the address.' : '']
    case 'late': return [`${name} has not given a final answer.`, r.escalation === 2 ? 'It has a final notice from us.' : r.escalation === 1 ? 'It has a reminder from us.' : 'The date we asked for has passed.']
    case 'ours': return [`The next step at ${name} is ours.`, r.state === 'verify_needed' ? 'It wants the request confirmed, and we do that.' : 'It wants its own web form used, and we fill it in.']
    case 'needs_you': return [`We have a question about ${name}.`, '']
    case 'to_write': return [`We write to ${name} next.`, 'Nothing has gone out yet.']
    case 'unreachable': return [`We could not finish at ${name}.`, r.stuckReason ? `${STUCK_LABEL[r.stuckReason]}.` : 'No address of it takes our mail, and we found no form that works.']
    case 'refused':
      if (r.state === 'complaint_filed') return [`You filed a complaint about ${name}.`, '']
      if (r.state === 'no_answer') return [`${name} never answered.`, `No law where ${v.name ? `${v.name} lives` : 'you live'} makes it answer.`]
      return [r.refusals > 0 ? `${name} refused.` : `${name} let every date pass.`, '']
    default: return r.state === 'not_a_broker' ? [`${name} says it is not a data broker.`, 'We do not write to it any more.'] : [`Nothing more goes to ${name}.`, '']
  }
}

/** Why nothing more goes out for them right now. Null: it does. */
async function standstill(deps: Deps, profileId: string, customer: Customer | null, v: Voice): Promise<string | null> {
  if (customer?.stoppedByPersonAt != null) return `Nothing more goes out. ${v.You} asked us to stop.`
  if (!mayAct(deps, customer)) return 'Nothing goes out without a signed authorization.'
  if (customer?.status === 'paused') return 'Nothing goes out while everything is paused.'
  return (await removalAccess(deps, profileId)).removal ? null : 'Nothing more goes out without a plan. We still read what comes in.'
}

const NEXT: Record<CompanyPart, (r: Request) => string | null> = {
  deleted: () => null,
  no_record: () => null,
  opted_out: () => null,
  in_time: () => 'We read its answer when it comes. If the date passes, we write again.',
  late: (r) => (r.escalation === 2 ? 'If nothing comes, we prepare a complaint that you can file, where a law allows one.' : 'We write to it again.'),
  ours: () => 'We do this by ourselves.',
  needs_you: () => 'It goes on when you have answered.',
  to_write: () => 'Its letter goes out in its turn.',
  refused: (r) => (r.state === 'complaint_ready' ? 'You can complain to the regulator. We prepared the file. You send it: we never file in your name.' : null),
  unreachable: () => null,
}

export async function requestReport(deps: Deps, profileId: string, ref: string, now = Date.now()): Promise<RequestReport | null> {
  const { store } = deps
  const r = await store.getRequest(profileId, ref)
  if (!r) return null
  const [customer, messages, runs, open, packets, events, activity] = await Promise.all([
    store.getCustomer(profileId),
    store.listMessages(profileId, { ref }),
    store.listFormRuns(profileId, ref),
    store.listTasks(profileId, 'open'),
    store.listComplaints(profileId),
    store.eventsOf(profileId, ['letter_sent', 'letter_delivered', 'letter_bounced', 'complaint_filed']),
    store.listEvents(profileId, { ref, limit: 500 }),
  ])
  const v = voiceOf(profileId, customer?.legalName)
  const name = companyName(r.brokerId)
  const row = toRow(r, now, askedRefs(open))
  const part = partOf(row, r.escalation, now)
  // What the page says first: a question waits, whatever the date is.
  const told = row.standing === 'needs_you' ? 'needs_you' : part
  const l = law(r.jurisdiction)
  const own = events.filter((e) => e.ref === ref)
  const steps: StoryStep[] = []
  const step = (s: Omit<StoryStep, 'detail' | 'proof'> & { detail?: string; proof?: StoryProof | null }) => steps.push({ detail: '', proof: null, ...s })

  // The kind of a letter stands in the event written right after it was stored.
  const sent = own.filter((e) => e.kind === 'letter_sent')
  const kindOf = (m: StoredMessage, first: boolean): LetterKind | null => {
    const e: OwnEvent | undefined = sent.find((x) => x.at >= m.at && x.at - m.at < DAY && !sent.some((y) => y !== x && y.at >= m.at && y.at < x.at))
    const kind = e?.data.letter
    return typeof kind === 'string' && kind in SENT ? (kind as LetterKind) : first ? 'request' : null
  }
  const out = messages.filter((m) => m.direction === 'out')
  const emails = (customer?.knownEmails ?? []).map((e) => e.address)
  for (const m of messages) {
    if (m.direction === 'out') {
      const kind = kindOf(m, m === out[0])
      const took = own.some((e) => e.kind === 'letter_delivered' && e.at >= m.at && !out.some((o) => o.at > m.at && o.at <= e.at))
      const marks = [customer?.legalName, ...emails].filter((x): x is string => !!x && m.text.includes(x))
      step({ id: m.id, at: m.at, what: 'letter', title: kind ? SENT[kind] : 'We wrote to it again.', detail: took ? 'Its mail server took it.' : '', ...(kind ? { letter: kind } : {}), proof: letterProof(m, marks) })
      continue
    }
    const [title, detail] = m.authentic === true ? REPLIED(m.classifiedAs, v) : ['A message named this request.', '']
    const check = m.authentic !== true ? 'It did not pass the check that it came from this company, so we did not act on it.' : m.heldAt !== null ? 'We are still checking the address it came from. It counts after that.' : null
    step({ id: m.id, at: m.at, what: 'reply', title, detail: join(detail, check), ...(m.classifiedAs ? { reply: m.classifiedAs } : {}), proof: letterProof(m, m.quote && m.text.includes(m.quote) ? [m.quote] : []) })
  }
  for (const f of runs) {
    if (f.outcome === 'unavailable') continue
    const link = f.kind === 'confirm'
    const ok = f.outcome === 'submitted'
    step({
      id: f.id, at: f.at, what: ok ? (link ? 'link' : 'form') : f.outcome === 'unconfirmed' ? 'form' : 'failed',
      title: link ? (ok ? 'We opened the link it sent to confirm.' : 'The link it sent to confirm did not work.') : ok || f.outcome === 'unconfirmed' ? 'We filled in its web form.' : 'Its web form did not go through.',
      detail: ok ? (link ? '' : 'The page confirmed that it arrived.') : f.outcome === 'unconfirmed' ? 'The page did not say that it arrived.' : (FAILED[f.outcome] ?? ''),
      proof: formProof(deps, f),
    })
  }
  for (const e of own) if (e.kind === 'letter_bounced') step({ id: e.id, at: e.at, what: 'bounced', title: 'Our letter came back.', detail: 'The address did not take it.' })
  // What the person told us themselves: the words of the event name the company in front.
  for (const e of activity) if (e.actor === 'user' && e.kind === 'request_updated') step({ id: e.id, at: e.at, what: 'answered', title: 'You told us.', detail: sentence(e.summary) })
  for (const e of events) if (e.kind === 'complaint_filed' && Array.isArray(e.data.refs) && e.data.refs.includes(ref)) step({ id: e.id, at: e.at, what: 'filed', title: 'You filed the complaint.' })
  steps.sort((a, b) => a.at - b.at)

  const packet = packets.find((x) => x.status === 'ready' && x.refs.includes(ref))
  const firstOut = out[0]
  const formSent = runs.find((f) => f.outcome === 'submitted' && f.kind === 'form')
  return {
    request: row,
    said: said(told, r, name, v, messages.some((m) => m.heldAt !== null)),
    facts: [
      ...(firstOut ? [`Sent to ${firstOut.to}, by email from the mailbox we keep for ${v.you}.`] : formSent ? ['Sent through its own web form.'] : []),
      ...(r.sentAt != null ? [l.binding ? `Under the ${l.name}, as we read it.` : `No law where ${v.name ? `${v.name} lives` : 'you live'} makes it answer. We asked it to all the same.`] : []),
    ],
    steps,
    next: told && OPEN.has(told) ? ((await standstill(deps, profileId, customer, v)) ?? NEXT[told](r)) : told ? NEXT[told](r) : null,
    endedAt: r.closedAt ?? null,
    answers: requestAnswers(r),
    complaint: packet ? { id: packet.id, companies: packet.refs.length, regulator: l.regulator.name, url: l.regulator.url } : null,
    taskIds: open.filter((t) => t.ref === ref).map((t) => t.id),
    file: `${deps.env.publicUrl}/api/requests/${encodeURIComponent(ref)}/file`,
  }
}

/** "Acme Data: you read their reply as a refusal" → "You read their reply as a refusal." */
function sentence(summary: string): string {
  const text = summary.replace(/^[^:]{1,120}: /, '').trim()
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? '' : '.'}`
}
