// The numbers behind every update and the progress page, counted from the record of one profile (packages/db updates.ts).
// Pure: the same record and the same moment give the same numbers, so an email, the page and the report agree.
//
// What the words rest on:
// - "deleted" is the company's word (the request closed as deleted). "Gone" is ours: the listing's own page was read
//   again and no longer shows the person. "No record" and "opted out" are neither, and are never added to them.
// - Everything is counted by company or by page, not by event: a company that writes three times answered once.
// - A result carries its time ("req-1@1799…"), so the same company deleting again a year later is a new result. A second
//   letter from it in the same round is not.
// - A page is gone only with proof on file: the event that is written when its page was read and no longer showed the
//   person. A listing that was settled without that (its site was switched off) is neither up nor gone, and not counted.

import { stillInTime, wantsFirst, type PageMarks, type ProgressStanding, type Task, type UpdateLine } from '@sepia/contracts'
import { STUCK_FOR_GOOD, type ReplyKind } from '@sepia/core'
import { isHidden, type ListingRecord, type ProgressRecord, type ToldOfProfile } from '@sepia/db'
import { addDays, localTime } from './time-zone.ts'
import { STATES } from './views.ts'

export interface Facts {
  record: ProgressRecord
  /** The person's own pages: said to be theirs, or a sure match, and not ruled out. */
  pages: ListingRecord[]
  /** Pages that may be theirs and wait for a yes or no. */
  possible: ListingRecord[]
  standing: ProgressStanding
  marks: PageMarks
  /** When the first letter or form really went. null: nothing was ever sent. */
  firstAt: number | null
  /** Companies that wrote that they deleted the data: the reply is there to read. */
  inWriting: ReadonlySet<string>
  /**
   * Companies that have said they deleted the person since the start. A yearly round opens their requests again, so the
   * states alone would count backwards: every "in all" is counted from here.
   */
  everDeleted: ReadonlySet<string>
}

const token = (id: string, at: number) => `${id}@${at}`
const distinct = (xs: Iterable<string>) => new Set(xs).size
/** A reply somebody or something at the company wrote about the request, not the receipt their mail system sends. */
const isAnswer = (r: { kind: string }) => r.kind !== 'auto_reply'
/** The proof is written right after the status, so its time is the same or a moment later. */
const PROOF_SLACK_MS = 60_000

/** Was the page read, and gone, when the listing was last called removed? */
export const provenGone = (record: Pick<ProgressRecord, 'checkedGone'>, l: Pick<ListingRecord, 'id' | 'status' | 'removedAt'>): boolean =>
  l.status === 'removed' && l.removedAt != null && record.checkedGone.some((c) => c.listingId === l.id && c.at >= l.removedAt! - PROOF_SLACK_MS)

/** Did this company write anything of its own up to a moment? Silence is only claimed where it did not. */
export const hadAnswered = (record: Pick<ProgressRecord, 'replies'>, ref: string, before: number): boolean => record.replies.some((r) => r.ref === ref && isAnswer(r) && Math.min(r.at, r.receivedAt) <= before)
/** The last time a new round began for a request (the yearly renewed letter). 0: it is still in its first. */
const roundOf = (record: Pick<ProgressRecord, 'letters'>, ref: string): number => Math.max(0, ...record.letters.filter((l) => l.ref === ref && l.letter === 'rerequest').map((l) => l.at))

export function factsOf(record: ProgressRecord, listings: readonly ListingRecord[], now: number): Facts {
  const known = listings.filter((l) => l.status !== 'rejected' && !isHidden(l))
  const pages = known.filter((l) => (l.verdict === 'match' || l.approved) && (l.status !== 'removed' || provenGone(record, l)))
  const gone = pages.filter((l) => l.status === 'removed').length
  const onList = record.requests.map((r) => ({ ...r, standing: STATES[r.state]?.standing ?? 'off' })).filter((r) => r.standing !== 'off')
  const n = (...s: string[]) => onList.filter((r) => s.includes(r.standing)).length
  const waiting = onList.filter((r) => r.standing === 'waiting')
  const late = waiting.filter((r) => r.dueAt != null && r.dueAt <= now).length
  const refs = new Set(onList.map((r) => r.ref))
  // How far the chase of each open request is. A reminder gives a new date, so the date alone does not say it.
  const chase = new Map<string, 1 | 2>()
  for (const l of record.letters) if (l.letter === 'reminder' || l.letter === 'final_notice') chase.set(l.ref, l.letter === 'reminder' ? 1 : 2)
    else if (l.letter === 'rerequest') chase.delete(l.ref)
  const step = (n: 1 | 2) => waiting.filter((r) => chase.get(r.ref) === n).length
  const unable = onList.filter((r) => r.standing === 'unreachable')
  const everDeleted = new Set([...record.replies.filter((r) => r.kind === 'deleted' && refs.has(r.ref)), ...onList.filter((r) => r.state === 'deleted')].map((r) => r.ref))
  const standing: ProgressStanding = {
    list: onList.length,
    written: onList.filter((r) => r.sentAt != null).length,
    answered: distinct(record.replies.filter((r) => isAnswer(r) && refs.has(r.ref)).map((r) => r.ref)),
    deleted: n('deleted'),
    optedOut: n('opted_out'),
    noRecord: n('no_record'),
    waiting: waiting.length - late,
    overdue: late,
    passed: waiting.filter((r) => chase.has(r.ref) || (r.dueAt != null && r.dueAt <= now)).length,
    reminded: step(1),
    noticed: step(2),
    withSepia: n('with_sepia'),
    unable: unable.length,
    unableForGood: unable.filter((r) => r.stuckReason != null && STUCK_FOR_GOOD.has(r.stuckReason)).length,
    refused: n('escalated', 'closed'),
    toWrite: n('queued'),
    pages: pages.length,
    pagesGone: gone,
    pagesUp: pages.length - gone,
  }
  const mark = { open: 0, struck: 0, gone: 0, faint: 0 }
  for (const r of onList) mark[markOf(r)]++
  const again = onList.filter((r) => markOf(r) === 'struck' && everDeleted.has(r.ref)).length
  const first = [record.letters[0]?.at, record.forms[0]?.at].filter((x): x is number => x != null)
  return {
    record,
    pages,
    possible: known.filter((l) => l.status === 'found' && l.verdict === 'possible' && !l.approved),
    standing,
    marks: { ...mark, ...(again ? { again } : {}), pagesUp: pages.length - gone, pagesGone: gone },
    firstAt: first.length ? Math.min(...first) : null,
    inWriting: new Set(record.replies.filter((r) => r.kind === 'deleted').map((r) => r.ref)),
    everDeleted,
  }
}

/** One company in the drawing. Only its own word that it deleted the person empties the line. */
export function markOf(r: { state: keyof typeof STATES; sentAt: number | null }): 'open' | 'struck' | 'gone' | 'faint' {
  const s = STATES[r.state]?.standing
  if (s === 'deleted') return 'gone'
  if (s === 'queued' || (s === 'with_sepia' && r.sentAt == null)) return 'open'
  return s === 'waiting' || s === 'with_sepia' ? 'struck' : 'faint'
}

/** What happened to one profile since the last message, each thing once. */
export interface News {
  gone: string[]
  deleted: string[]
  /** Of these: companies that had said so in an earlier round already. */
  deletedAgain: number
  optedOut: string[]
  noRecord: string[]
  back: string[]
  /** Of those pages, how many were asked to come down again since, and when the last one was. */
  backAsked: number
  backAskedAt: number | null
  /** Replies, by request and time, and how many companies they came from. */
  answered: string[]
  answeredCompanies: number
  /** What each company wrote last, for those whose answer has no line of its own below. */
  kinds: Partial<Record<ReplyKind, number>>
  idRefused: number
  pushedBack: number
  forms: number
  letters: number
  /** Companies written to for the first time, by letter or form. */
  firstContacts: number
  reminders: string[]
  finalNotices: string[]
  /** Of the two above: companies that had written something before we chased them. They answered, without confirming. */
  remindersAnswered: number
  noticesAnswered: number
  /** Companies in complaints the person said they filed, and when. */
  filed: { companies: number; at: number }[]
  /** When the earliest and the latest of these happened. null: nothing did. */
  oldest: number | null
  newest: number | null
}

/**
 * `told`: what earlier messages said about this profile. `floor`: nothing before it is news (the summaries sent before
 * this ledger existed told it). `to`: a moment slightly in the past, so a row being written right now is not passed over.
 */
export function newsOf(f: Facts, told: readonly ToldOfProfile[], floor: number, to: number): News {
  const since = Math.max(floor, ...told.map((t) => t.upTo ?? 0))
  const said = (key: 'deleted' | 'gone' | 'back' | 'optedOut' | 'noRecord' | 'answered') => new Set(told.flatMap((t) => t[key] ?? []))
  const inWindow = <T extends { at: number }>(xs: readonly T[]) => xs.filter((x) => x.at > since && x.at <= to)
  // The same company saying so twice in one round is told once. After a renewed letter it is a new result.
  const saidDeleted = (ref: string, at: number) => told.some((t) => (t.deleted ?? []).some((x) => x.slice(0, x.lastIndexOf('@')) === ref && Number(x.slice(x.lastIndexOf('@') + 1)) >= roundOf(f.record, ref) && at >= roundOf(f.record, ref)))
  const closed = (state: string, before: Set<string>) =>
    f.record.requests.flatMap((r) => (r.state === state && r.closedAt != null && r.closedAt > floor && r.closedAt <= to && !before.has(token(r.ref, r.closedAt)) ? [{ id: token(r.ref, r.closedAt), at: r.closedAt }] : []))
  const saidGone = said('gone')
  const gone = f.pages.flatMap((l) => (l.status === 'removed' && l.removedAt != null && l.removedAt > floor && l.removedAt <= to && !saidGone.has(token(l.id, l.removedAt)) ? [{ id: token(l.id, l.removedAt), at: l.removedAt }] : []))
  const saidBack = said('back')
  const mine = new Set(f.pages.map((l) => l.id))
  const back = f.record.back.filter((b) => b.at > floor && b.at <= to && mine.has(b.listingId) && f.record.checkedGone.some((c) => c.listingId === b.listingId && c.at <= b.at) && !saidBack.has(token(b.listingId, b.at)))
  const askedAgain = back.flatMap((b) => f.record.optOuts.filter((o) => o.listingId === b.listingId && o.at > b.at).slice(0, 1))
  const saidAnswer = said('answered')
  const replies = inWindow(f.record.replies).filter((r) => isAnswer(r) && !saidAnswer.has(token(r.ref, r.at)))
  const letters = inWindow(f.record.letters)
  const forms = inWindow(f.record.forms)
  const byLetter = (...kinds: string[]) => [...new Set(letters.filter((l) => kinds.includes(l.letter)).map((l) => l.ref))]
  const seenBefore = new Set([...f.record.letters, ...f.record.forms].filter((x) => x.at <= since).map((x) => x.ref))
  const filed = f.record.complaints.flatMap((c) => (c.filedAt != null && c.filedAt > since && c.filedAt <= to ? [{ companies: c.companies, at: c.filedAt }] : []))
  const chased = (kind: string, refs: string[]) => refs.filter((ref) => hadAnswered(f.record, ref, Math.min(...letters.filter((l) => l.ref === ref && l.letter === kind).map((l) => l.at)))).length
  const [reminders, finalNotices] = [byLetter('reminder'), byLetter('final_notice')]
  const lastKind = new Map(replies.map((r) => [r.ref, r.kind]))
  const kinds: News['kinds'] = {}
  for (const k of lastKind.values()) kinds[k] = (kinds[k] ?? 0) + 1
  const [deleted, optedOut, noRecord] = [closed('deleted', said('deleted')).filter((x) => !saidDeleted(x.id.slice(0, x.id.lastIndexOf('@')), x.at)), closed('opted_out', said('optedOut')), closed('no_record', said('noRecord'))]
  const times = [...gone, ...deleted, ...optedOut, ...noRecord, ...back, ...replies, ...letters, ...forms, ...filed].map((x) => x.at)
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id)
  return {
    gone: ids(gone),
    deleted: ids(deleted),
    deletedAgain: deleted.filter((x) => {
      const ref = x.id.slice(0, x.id.lastIndexOf('@'))
      return f.record.replies.some((r) => r.ref === ref && r.kind === 'deleted' && r.at < roundOf(f.record, ref))
    }).length,
    optedOut: ids(optedOut),
    noRecord: ids(noRecord),
    back: back.map((b) => token(b.listingId, b.at)),
    backAsked: askedAgain.length,
    backAskedAt: askedAgain.length ? Math.max(...askedAgain.map((o) => o.at)) : null,
    answered: replies.map((r) => token(r.ref, r.at)),
    answeredCompanies: distinct(replies.map((r) => r.ref)),
    kinds,
    idRefused: byLetter('refuse_id').length,
    pushedBack: byLetter('refusal_response').length,
    forms: distinct(forms.map((x) => x.ref)),
    letters: letters.length,
    firstContacts: distinct([...letters, ...forms].map((x) => x.ref).filter((r) => !seenBefore.has(r))),
    reminders,
    finalNotices,
    remindersAnswered: chased('reminder', reminders),
    noticesAnswered: chased('final_notice', finalNotices),
    filed,
    oldest: times.length ? Math.min(...times) : null,
    newest: times.length ? Math.max(...times) : null,
  }
}

/** An answer, a result, a form that went through or a push-back: more than letters going out. */
export const isBigNews = (n: News): boolean => n.gone.length + n.deleted.length + n.optedOut.length + n.noRecord.length + n.back.length + n.answered.length + n.idRefused + n.pushedBack + n.forms + n.filed.length > 0
export const isNews = (n: News): boolean => isBigNews(n) || n.letters > 0

/** What a message that counted all of `n` leaves behind, so the next one starts after it. */
export const toldAll = (n: News, upTo: number): ToldOfProfile => ({ upTo, deleted: n.deleted, gone: n.gone, back: n.back, optedOut: n.optedOut, noRecord: n.noRecord })

const line = (n: number, one: string, many: string): UpdateLine[] => (n > 0 ? [{ n, text: n === 1 ? one : many }] : [])

const KIND_LINES: [ReplyKind, string, string][] = [
  ['acknowledged', 'says it has your request', 'say they have your request'],
  ['extension', 'wants more time', 'want more time'],
  ['wants_form', 'wants us to use its web form', 'want us to use their web form'],
  ['verify_link', 'wants the request confirmed first', 'want the request confirmed first'],
  ['wants_more_info', 'wants to know more first', 'want to know more first'],
  ['wants_authorization', 'wants to see your authorization', 'want to see your authorization'],
  ['refused', 'refused', 'refused'],
  ['not_a_broker', 'says it is not a data broker', 'say they are not data brokers'],
]

/**
 * The counted lines, always in this order, without the zeros. `who`: "them" for somebody the reader manages. `detail`:
 * what the answers say, in place of how many there were.
 */
export function newsLines(n: News, who: 'you' | 'them', detail = false): UpdateLine[] {
  const you = who === 'you' ? 'you' : 'them'
  const k = (kind: ReplyKind, told = 0) => Math.max(0, (n.kinds[kind] ?? 0) - told)
  const said = detail
    ? [
        ...KIND_LINES.flatMap(([kind, one, many]) => line(k(kind, kind === 'refused' ? n.pushedBack : 0), one, many)),
        ...line(k('opted_out', n.optedOut.length), `says it opted ${you} out. We ask again for a deletion.`, `say they opted ${you} out. We ask again for a deletion.`),
        ...line(k('wants_id', n.idRefused), 'asked for ID, which we never send', 'asked for ID, which we never send'),
        ...line(k('unclear') + k('deleted', n.deleted.length) + k('no_record', n.noRecord.length), 'wrote something we are looking into', 'wrote something we are looking into'),
      ].map((l) => (who === 'you' ? l : { ...l, text: l.text.replace(/\byour\b/, 'the') }))
    : []
  const other = Math.max(0, n.letters - n.reminders.length - n.finalNotices.length - n.idRefused - n.pushedBack)
  return [
    ...line(n.gone.length, 'page we checked again is gone', 'pages we checked again are gone'),
    ...line(n.deleted.length, `company says it deleted ${you}`, `companies say they deleted ${you}`),
    ...line(n.optedOut.length, `says it opted ${you} out, which is not a deletion`, `say they opted ${you} out, which is not a deletion`),
    ...line(n.noRecord.length, `says it found no record of ${you}`, `say they found no record of ${you}`),
    ...line(n.back.length, 'page came back', 'pages came back'),
    ...line(n.idRefused, 'asked for ID, and we refused in writing', 'asked for ID, and we refused in writing'),
    ...line(n.pushedBack, 'refused, and we wrote back', 'refused, and we wrote back'),
    // Not when every answer has its own line already.
    ...(said.length ? said : n.answeredCompanies > n.deleted.length + n.optedOut.length + n.noRecord.length + n.idRefused + n.pushedBack ? line(n.answeredCompanies, 'company answered', 'companies answered') : []),
    ...line(n.forms, 'web form went through, with a confirmation on the page', 'web forms went through, with a confirmation on the page'),
    ...line(n.reminders.length, 'reminder went out', 'reminders went out'),
    ...line(n.finalNotices.length, 'final notice went out', 'final notices went out'),
    ...line(other, 'letter went out', 'letters went out'),
    ...n.filed.map((c) => ({ n: null, text: `You told us you filed a complaint about ${c.companies} ${c.companies === 1 ? 'company' : 'companies'}. We keep the record.` })),
  ]
}

/** Open requests whose first date has not come yet. */
export const inTime = stillInTime

/** Companies that let the date pass, and what they have from us since. `next`: is a letter to the rest really coming? */
export function passedLine(s: ProgressStanding, next: boolean): UpdateLine[] {
  if (!s.passed) return []
  const have = [...(s.reminded ? [`${s.reminded} ${s.reminded === 1 ? 'has' : 'have'} a reminder`] : []), ...(s.noticed ? [`${s.noticed} ${s.reminded ? '' : s.noticed === 1 ? 'has ' : 'have '}a final notice`] : [])]
  const rest = s.passed - s.reminded - s.noticed
  return [{ n: s.passed, text: `let the date pass without a final answer.${have.length ? ` ${have.join(', ')}.` : ''}${rest && next ? (have.length ? ` ${rest} ${rest === 1 ? 'gets its' : 'get their'} letter next.` : ' Reminders go out next.') : ''}` }]
}

/** What we could not finish, told apart: where a fix can still come, and where it cannot under our own rules. No promise in either. */
export const unableLines = (s: ProgressStanding): UpdateLine[] => [
  ...line(s.unable - s.unableForGood, 'we could not reach or finish so far', 'we could not reach or finish so far'),
  ...line(s.unableForGood, 'wants something we do not hand over, such as your ID. That one stays open.', 'want something we do not hand over, such as your ID. Those stay open.'),
]

/** Where the open requests stand. Only what the key under the drawing does not say already. `next`: more letters are coming. */
export const standingLines = (s: ProgressStanding, next: boolean): UpdateLine[] => [...line(inTime(s), 'still has time to answer', 'still have time to answer'), ...passedLine(s, next), ...unableLines(s)]

/** Every ending that is no deletion, so that a report adds up: with these, the deletions and what is open, each company is named once. */
export function otherEndings(s: ProgressStanding, who: 'you' | 'them'): UpdateLine[] {
  const you = who === 'you' ? 'you' : 'them'
  return [
    ...line(s.noRecord, `says it found no record of ${you}. We do not count that as a removal.`, `say they found no record of ${you}. We do not count that as a removal.`),
    ...line(s.optedOut, `opted ${you} out, which is not a deletion`, `opted ${you} out, which is not a deletion`),
    ...line(s.refused, 'refused, or let every date pass', 'refused, or let every date pass'),
  ]
}

/** Days ahead on which somebody has to answer, and how many. Only requests that wait for the company. */
export function answerDates(f: Facts, now: number, tz: string): { day: string; count: number }[] {
  const by = new Map<string, number>()
  for (const r of f.record.requests) {
    if (STATES[r.state]?.standing !== 'waiting' || r.dueAt == null || r.dueAt <= now) continue
    const { day } = localTime(r.dueAt, tz)
    by.set(day, (by.get(day) ?? 0) + 1)
  }
  return [...by].map(([day, count]) => ({ day, count })).sort((a, b) => (a.day < b.day ? -1 : 1))
}

export const dueWithin = (dates: readonly { day: string; count: number }[], today: string, days: number): number => dates.filter((d) => d.day <= addDays(today, days)).reduce((n, d) => n + d.count, 0)

const SEARCHED = new Set(['found', 'none'])
/**
 * Sites looked at in a window or in one scan. One that did not let us look was not searched, and is said apart by what it did: it asked for a
 * human check, wants something first (an agreement, an email address, a card, an account), or refused. So is one that was opened and could
 * not be read (`unread`). The newest search of a site counts.
 */
export interface SitesSeen {
  searched: number
  humanCheck: number
  wantsFirst: number
  refused: number
  unread: number
}
export function sitesSeen(f: Facts, which: (r: ProgressRecord['sites'][number]) => boolean): SitesSeen {
  const rows = f.record.sites.filter(which)
  const ok = new Set(rows.filter((r) => SEARCHED.has(r.outcome)).map((r) => r.siteId))
  const shut = new Map(rows.filter((r) => (r.outcome === 'captcha_failed' || r.outcome === 'blocked') && !ok.has(r.siteId)).map((r) => [r.siteId, r.outcome === 'captcha_failed' ? 'humanCheck' : wantsFirst(r) ? 'wantsFirst' : 'refused']))
  const by = (how: string) => [...shut.values()].filter((x) => x === how).length
  return { searched: ok.size, humanCheck: by('humanCheck'), wantsFirst: by('wantsFirst'), refused: by('refused'), unread: distinct(rows.filter((r) => r.outcome === 'failed' && !ok.has(r.siteId) && !shut.has(r.siteId)).map((r) => r.siteId)) }
}

/** Cards the person has to answer. Approving the first letters is part of setup and is never written about. */
export function cardCounts(cards: readonly Pick<Task, 'kind'>[]): { confirm: number; packets: number; questions: number; all: number } {
  const n = (k: string) => cards.filter((c) => c.kind === k).length
  const all = cards.length - n('approve_first_letters')
  return { confirm: n('confirm_listing'), packets: n('complaint'), questions: all - n('confirm_listing') - n('complaint'), all }
}
