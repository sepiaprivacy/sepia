// The numbers behind every update and the progress page, counted from the record of one profile (packages/db updates.ts).
// Pure: the same record and the same moment give the same numbers, so an email, the page and the report agree.
//
// What the words rest on:
// - "deleted" is the company's word (the request closed as deleted). "Gone" is ours: the listing's own page was read
//   again and no longer shows the person. "No record" and "opted out" are neither, and are never added to them.
// - Everything is counted by company or by page, not by event: a company that writes three times answered once.
// - A result carries its time ("req-1@1799…"), so the same company deleting again a year later is a new result.

import type { PageMarks, ProgressStanding, Task, UpdateLine } from '@sepia/contracts'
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
}

const token = (id: string, at: number) => `${id}@${at}`
const distinct = (xs: Iterable<string>) => new Set(xs).size
/** A reply somebody or something at the company wrote about the request, not the receipt their mail system sends. */
const isAnswer = (r: { kind: string }) => r.kind !== 'auto_reply'

export function factsOf(record: ProgressRecord, listings: readonly ListingRecord[], now: number): Facts {
  const known = listings.filter((l) => l.status !== 'rejected' && !isHidden(l))
  const pages = known.filter((l) => l.verdict === 'match' || l.approved)
  const gone = pages.filter((l) => l.status === 'removed').length
  const onList = record.requests.map((r) => ({ ...r, standing: STATES[r.state]?.standing ?? 'off' })).filter((r) => r.standing !== 'off')
  const n = (...s: string[]) => onList.filter((r) => s.includes(r.standing)).length
  const waiting = onList.filter((r) => r.standing === 'waiting')
  const late = waiting.filter((r) => r.dueAt != null && r.dueAt <= now).length
  const refs = new Set(onList.map((r) => r.ref))
  const standing: ProgressStanding = {
    list: onList.length,
    written: onList.filter((r) => r.sentAt != null).length,
    answered: distinct(record.replies.filter((r) => isAnswer(r) && refs.has(r.ref)).map((r) => r.ref)),
    deleted: n('deleted'),
    optedOut: n('opted_out'),
    noRecord: n('no_record'),
    waiting: waiting.length - late,
    overdue: late,
    withSepia: n('with_sepia'),
    unable: n('unreachable'),
    refused: n('escalated', 'closed'),
    toWrite: n('queued'),
    pages: pages.length,
    pagesGone: gone,
    pagesUp: pages.length - gone,
  }
  const mark = { open: 0, struck: 0, gone: 0, faint: 0 }
  for (const r of onList) mark[markOf(r)]++
  const first = [record.letters[0]?.at, record.forms[0]?.at].filter((x): x is number => x != null)
  return {
    record,
    pages,
    possible: known.filter((l) => l.status === 'found' && l.verdict === 'possible' && !l.approved),
    standing,
    marks: { ...mark, pagesUp: pages.length - gone, pagesGone: gone },
    firstAt: first.length ? Math.min(...first) : null,
    inWriting: new Set(record.replies.filter((r) => r.kind === 'deleted').map((r) => r.ref)),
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
  optedOut: string[]
  noRecord: string[]
  back: string[]
  /** Of those pages, how many were asked to come down again since, and when the last one was. */
  backAsked: number
  backAskedAt: number | null
  /** Replies, by request and time, and how many companies they came from. */
  answered: string[]
  answeredCompanies: number
  idRefused: number
  pushedBack: number
  forms: number
  letters: number
  /** Companies written to for the first time, by letter or form. */
  firstContacts: number
  reminders: string[]
  finalNotices: string[]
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
  const closed = (state: string, before: Set<string>) =>
    f.record.requests.flatMap((r) => (r.state === state && r.closedAt != null && r.closedAt > floor && r.closedAt <= to && !before.has(token(r.ref, r.closedAt)) ? [{ id: token(r.ref, r.closedAt), at: r.closedAt }] : []))
  const saidGone = said('gone')
  const gone = f.pages.flatMap((l) => (l.status === 'removed' && l.removedAt != null && l.removedAt > floor && l.removedAt <= to && !saidGone.has(token(l.id, l.removedAt)) ? [{ id: token(l.id, l.removedAt), at: l.removedAt }] : []))
  const saidBack = said('back')
  const mine = new Set(f.pages.map((l) => l.id))
  const back = f.record.back.filter((b) => b.at > floor && b.at <= to && mine.has(b.listingId) && !saidBack.has(token(b.listingId, b.at)))
  const askedAgain = back.flatMap((b) => f.record.optOuts.filter((o) => o.listingId === b.listingId && o.at > b.at).slice(0, 1))
  const saidAnswer = said('answered')
  const replies = inWindow(f.record.replies).filter((r) => isAnswer(r) && !saidAnswer.has(token(r.ref, r.at)))
  const letters = inWindow(f.record.letters)
  const forms = inWindow(f.record.forms)
  const byLetter = (...kinds: string[]) => [...new Set(letters.filter((l) => kinds.includes(l.letter)).map((l) => l.ref))]
  const seenBefore = new Set([...f.record.letters, ...f.record.forms].filter((x) => x.at <= since).map((x) => x.ref))
  const filed = f.record.complaints.flatMap((c) => (c.filedAt != null && c.filedAt > since && c.filedAt <= to ? [{ companies: c.companies, at: c.filedAt }] : []))
  const [deleted, optedOut, noRecord] = [closed('deleted', said('deleted')), closed('opted_out', said('optedOut')), closed('no_record', said('noRecord'))]
  const times = [...gone, ...deleted, ...optedOut, ...noRecord, ...back, ...replies, ...letters, ...forms, ...filed].map((x) => x.at)
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id)
  return {
    gone: ids(gone),
    deleted: ids(deleted),
    optedOut: ids(optedOut),
    noRecord: ids(noRecord),
    back: back.map((b) => token(b.listingId, b.at)),
    backAsked: askedAgain.length,
    backAskedAt: askedAgain.length ? Math.max(...askedAgain.map((o) => o.at)) : null,
    answered: replies.map((r) => token(r.ref, r.at)),
    answeredCompanies: distinct(replies.map((r) => r.ref)),
    idRefused: byLetter('refuse_id').length,
    pushedBack: byLetter('refusal_response').length,
    forms: distinct(forms.map((x) => x.ref)),
    letters: letters.length,
    firstContacts: distinct([...letters, ...forms].map((x) => x.ref).filter((r) => !seenBefore.has(r))),
    reminders: byLetter('reminder'),
    finalNotices: byLetter('final_notice'),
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

/** The counted lines, always in this order, without the zeros. `who`: "them" for somebody the reader manages. */
export function newsLines(n: News, who: 'you' | 'them'): UpdateLine[] {
  const you = who === 'you' ? 'you' : 'them'
  return [
    ...line(n.gone.length, 'page we checked again is gone', 'pages we checked again are gone'),
    ...line(n.deleted.length, `company says it deleted ${you}`, `companies say they deleted ${you}`),
    ...line(n.optedOut.length, `says it opted ${you} out, which is not a deletion`, `say they opted ${you} out, which is not a deletion`),
    ...line(n.noRecord.length, `says it found no record of ${you}`, `say they found no record of ${you}`),
    ...line(n.back.length, 'page came back', 'pages came back'),
    ...line(n.idRefused, 'asked for ID, and we refused in writing', 'asked for ID, and we refused in writing'),
    ...line(n.pushedBack, 'refused, and we wrote back', 'refused, and we wrote back'),
    ...line(n.answeredCompanies, 'company answered in all', 'companies answered in all'),
    ...line(n.forms, 'web form went through, with a confirmation on the page', 'web forms went through, with a confirmation on the page'),
    ...line(n.letters, 'letter went out', 'letters went out'),
    ...n.filed.map((c) => ({ n: null, text: `You told us you filed a complaint about ${c.companies} ${c.companies === 1 ? 'company' : 'companies'}. We keep the record.` })),
  ]
}

export function standingLines(s: ProgressStanding, who: 'you' | 'them'): UpdateLine[] {
  const you = who === 'you' ? 'you' : 'them'
  return [
    { n: s.written, of: s.list, text: 'written to' },
    // A deletion can be on file for a company we never wrote to (the person said so): then it is no part of those.
    ...(s.deleted ? [{ n: s.deleted, ...(s.deleted <= s.written ? { of: s.written } : {}), text: s.deleted === 1 ? `says it deleted ${you}` : `say they deleted ${you}` }] : []),
    ...(s.pages && s.pagesGone ? [{ n: s.pagesGone, of: s.pages, text: s.pagesGone === 1 ? 'page we checked is gone' : 'pages we checked are gone' }] : []),
    ...line(s.waiting, 'still has time to answer', 'still have time to answer'),
    ...line(s.overdue, 'is past the date we gave', 'are past the date we gave'),
    ...line(s.unable, 'we could not finish, and that is ours to fix', 'we could not finish, and that is ours to fix'),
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
const TURNED_AWAY = new Set(['blocked', 'captcha_failed'])
/** Sites looked at in a window or in one scan. A site that turned us away was not searched, and is said apart. */
export function sitesSeen(f: Facts, which: (r: ProgressRecord['sites'][number]) => boolean): { searched: number; turnedAway: number } {
  const rows = f.record.sites.filter(which)
  const ok = new Set(rows.filter((r) => SEARCHED.has(r.outcome)).map((r) => r.siteId))
  return { searched: ok.size, turnedAway: distinct(rows.filter((r) => TURNED_AWAY.has(r.outcome) && !ok.has(r.siteId)).map((r) => r.siteId)) }
}

/** Cards the person has to answer. Approving the first letters is part of setup and is never written about. */
export function cardCounts(cards: readonly Pick<Task, 'kind'>[]): { confirm: number; packets: number; questions: number; all: number } {
  const n = (k: string) => cards.filter((c) => c.kind === k).length
  const all = cards.length - n('approve_first_letters')
  return { confirm: n('confirm_listing'), packets: n('complaint'), questions: all - n('confirm_listing') - n('complaint'), all }
}
