// The progress page for the mock API: counted from the same made-up requests as the dashboard, in the shape of
// apps/api/src/progress.ts. The messages are written out here, since the real words live on the server.

import type { PageMarks, ProgressReport, ProgressStanding, ProgressView, ProofItem, RequestRow, UpdateDetail, UpdateKind, UpdateMessage, UpdateRow } from '@sepia/contracts'
import type { PeopleSearchReport } from '@sepia/contracts'
import { dayText, markOfRow } from '../updates/words'
import { MOCK_SCREENSHOT } from './mock-people-search'

const DAY = 86_400_000
const iso = (at: number) => new Date(at).toISOString().slice(0, 10)
const NONE: PageMarks = { open: 0, struck: 0, gone: 0, faint: 0, pagesUp: 0, pagesGone: 0 }

export interface MockWork {
  now: number
  approvedAt: number | null
  rows: RequestRow[]
  search: PeopleSearchReport
  seenAt: number | null
  own: boolean
  replyIds: Map<string, { id: string; at: number; quote: string | null }>
}

function standingOf(rows: RequestRow[], pages: { up: number; gone: number }): ProgressStanding {
  const n = (s: RequestRow['standing']) => rows.filter((r) => r.standing === s).length
  const waiting = rows.filter((r) => r.standing === 'waiting')
  const overdue = waiting.filter((r) => r.overdue).length
  return {
    list: rows.length,
    written: rows.filter((r) => r.sentAt).length,
    answered: rows.filter((r) => r.sentAt && !['sent', 'draft', 'form_needed', 'bounced'].includes(r.state)).length,
    deleted: n('deleted'),
    optedOut: n('opted_out'),
    noRecord: n('no_record'),
    waiting: waiting.length - overdue,
    overdue,
    passed: overdue,
    reminded: 0,
    noticed: 0,
    withSepia: n('with_sepia'),
    unable: n('unreachable'),
    unableForGood: 0,
    refused: n('escalated') + n('closed'),
    toWrite: n('queued'),
    pages: pages.up + pages.gone,
    pagesGone: pages.gone,
    pagesUp: pages.up,
  }
}

const pagesOf = (r: PeopleSearchReport) => {
  const mine = r.sites.flatMap((s) => s.listings.map((l) => ({ ...l, site: s.name }))).filter((l) => l.verdict === 'match' || l.status !== 'found')
  return { mine, up: mine.filter((l) => l.status !== 'removed').length, gone: mine.filter((l) => l.status === 'removed').length }
}

const say = (n: number, one: string, many: string) => (n ? [{ n, text: n === 1 ? one : many }] : [])

const split = (deleted: number, gone: number) => (deleted && gone ? `${deleted} by their word, ${gone} we checked.` : deleted ? (deleted === 1 ? 'By their own word.' : 'All by their own word.') : gone === 1 ? 'We checked it ourselves.' : 'We checked each one.')
/** The same as the server's (apps/api notice-words.ts `pageHeadline`): from today's numbers. */
const headingOf = (s: ProgressStanding): [string, string] | null =>
  s.deleted + s.pagesGone ? [`${s.deleted + s.pagesGone} down.`, split(s.deleted, s.pagesGone)] : s.written ? [`${s.written} of ${s.list} written to.`, 'Nobody has said it deleted anything yet.'] : s.list ? [`${s.list} companies.`, 'None has been written to yet.'] : s.pagesUp ? [`${s.pagesUp} ${s.pagesUp === 1 ? 'page' : 'pages'}.`, 'Nobody has been asked yet.'] : null
const resultsOf = (s: ProgressStanding) => [...(s.deleted ? [`${s.deleted} ${s.deleted === 1 ? 'says it' : 'say they'} deleted you.`] : []), ...(s.pagesGone ? [`${s.pagesGone} of ${s.pages} pages ${s.pagesGone === 1 ? 'is' : 'are'} gone.`] : [])].join(' ') || 'No deletion confirmed yet.'

function messagesOf(w: MockWork, s: ProgressStanding, marks: PageMarks): { id: string; at: number; emailed: boolean; message: UpdateMessage }[] {
  const at = w.approvedAt
  if (!at) return []
  const all: { day: number; id: string; emailed?: boolean; message: UpdateMessage }[] = []
  const message = (kind: UpdateKind, subject: string, headline: [string, string], intro: string, rest: Partial<UpdateMessage> = {}): UpdateMessage => ({ kind, subject, headline, intro, paragraphs: [], sections: [], button: { label: 'Open your progress', path: '/progress' }, marks: null, ...rest })
  const on = (day: number) => dayText(iso(at + day * DAY))
  all.push({ day: -0.4, id: 'u-audit', message: message('audit_ready', 'Your audit is ready', ['Your audit is ready.', 'See what we found.'], 'The full report is in your account, with a picture of every page we found.', { paragraphs: ['Tell us which are yours. Nothing has been sent to anybody yet.'], sections: [{ title: 'What we found', look: 'figure', lines: [{ n: 3, text: 'pages look like you' }, { n: 1, text: 'page might be you, or somebody with the same name' }, { n: 7, text: 'sites searched' }] }], button: { label: 'Open the report', path: '/people-search' } }) })
  all.push({ day: 0.2, id: 'u-day-one', message: message('day_one', 'Your first letters are out', ['Your first letters are out.', '20 companies, one letter each.'], 'Each one asks the company to delete what it holds about you and to say so in writing.', { paragraphs: ['Accepted means delivered. It does not mean read, and nothing is deleted yet.'], sections: [{ title: 'What went out', look: 'receipt', lines: [{ n: null, label: 'Letters', text: '20' }, { n: null, label: 'Sent', text: on(0) }, { n: null, label: 'Accepted', text: '18 of 20 so far, by their mail servers' }, { n: null, label: 'Asks for', text: 'Deletion, confirmed in writing' }, { n: null, label: 'Answer by', text: on(45) }] }], button: { label: 'Read your letters', path: '/progress' }, after: ['You signed the authorization for this the day before. You can read or withdraw it in Settings.'], marks: { ...NONE, open: Math.max(0, s.list - 20), struck: Math.min(20, s.list), pagesUp: marks.pagesUp + marks.pagesGone } }) })
  all.push({ day: 3, id: 'u-first', message: message('first_deletion', 'One down', ['One down.', 'We have it in writing.'], 'A company wrote that it deleted your data.', { paragraphs: ['That is their word, not our check. We keep both letters, so you can hold them to it.'], sections: [{ title: 'Letter and reply', look: 'change', lines: [{ n: null, label: on(0), text: 'We asked them to delete you.' }, { n: null, label: on(3), text: 'They wrote that they did.' }] }], marks: { ...NONE, open: Math.max(0, s.list - 32), struck: 31, gone: 1, pagesUp: marks.pagesUp + marks.pagesGone } }) })
  all.push({ day: 21, id: 'u-quiet', message: message('week', 'Nothing moved this week', ['Nothing moved this week.', `The next answers are due ${on(45)}.`], 'No answer, no deletion, no page gone.', { sections: [{ title: 'Answers due', look: 'dates', lines: [{ n: null, label: on(45), text: '14 answers due' }] }], paragraphs: ['A company that stays silent gets a reminder and, where a privacy law binds it, a final notice after that.'], button: { label: 'See the dates', path: '/progress' } }) })
  all.push({ day: 28, id: 'u-id', emailed: false, message: message('note', 'They asked for your ID. We said no.', ['They asked for your ID.', 'We said no.'], 'Your request stands without it.', { sections: [{ title: 'Since we last wrote', lines: [{ n: 1, text: 'asked for ID, and we refused in writing' }, { n: 2, text: 'say they have your request' }] }], button: { label: 'Read what we wrote', path: '/progress' } }) })
  all.push({ day: 35, id: 'u-week', message: message('week', '4 down this week', ['4 down this week.', '3 by their word, 1 we checked.'], s.deleted && s.pagesGone ? `${s.deleted + s.pagesGone} so far: ${split(s.deleted, s.pagesGone)}` : `${s.deleted + s.pagesGone} so far.`, { sections: [{ title: 'This week', lines: [{ n: 1, text: 'page we checked again is gone' }, { n: 3, text: 'companies say they deleted you' }, { n: 7, text: 'companies answered' }] }, { title: 'Where it stands', lines: [...say(s.waiting, 'still has time to answer', 'still have time to answer'), ...say(s.unable, 'we could not reach or finish so far', 'we could not reach or finish so far')] }], button: { label: 'See which ones', path: '/progress' }, marks }) })
  return all.filter((m) => at + m.day * DAY <= w.now).map((m) => ({ id: m.id, at: at + m.day * DAY, emailed: m.emailed ?? true, message: m.message })).reverse()
}

function marksOf(rows: RequestRow[], p: { up: number; gone: number }): PageMarks {
  const marks = { ...NONE, pagesUp: p.up, pagesGone: p.gone }
  for (const r of rows) {
    const m = markOfRow(r)
    if (m) marks[m]++
  }
  return marks
}

const rowOf = (u: ReturnType<typeof messagesOf>[number]): UpdateRow => ({ id: u.id, at: u.at, kind: u.message.kind, subject: u.message.subject, headline: u.message.headline, emailed: u.emailed })

export function mockProgress(w: MockWork): ProgressView {
  const rows = w.rows.filter((r) => r.standing && r.standing !== 'off')
  const pages = pagesOf(w.search)
  const s = standingOf(rows, pages)
  const marks = marksOf(rows, pages)
  const since = w.seenAt ?? w.now - 7 * DAY
  const updates = w.own ? messagesOf(w, s, marks) : []
  const by = new Map<string, number>()
  for (const r of rows) if (r.standing === 'waiting' && r.dueAt && r.dueAt > w.now) by.set(iso(r.dueAt), (by.get(iso(r.dueAt)) ?? 0) + 1)
  const replies = rows.flatMap((r): ProofItem[] => {
    const m = w.replyIds.get(r.ref)
    const text = ({ deleted: 'They say they deleted the data.', no_record: 'They say they found no record. That is not counted as a deletion.', opted_out: 'They say they opted the person out. That is not a deletion.', acknowledged: 'They say they have the request.', answered: 'They wrote back.' } as Record<string, string>)[r.state]
    return m && text ? [{ kind: 'reply', id: m.id, at: m.at, ref: r.ref, who: r.broker, said: 'company', text, quote: m.quote }] : []
  })
  const gone = pages.mine.filter((l) => l.status === 'removed').map((l): ProofItem => ({ kind: 'page', id: l.id, at: w.now - 2 * DAY, ref: null, who: l.site, said: 'checked', text: `We opened the page again. ${w.own ? 'You are' : 'They are'} no longer on it.`, picture: MOCK_SCREENSHOT }))
  const fresh = replies.filter((r) => r.at > since)
  const left = rows.filter((r) => r.standing === 'queued').length
  const age = w.approvedAt ? w.now - w.approvedAt : 0
  return {
    generatedAt: w.now,
    timeZone: 'America/Los_Angeles',
    headline: headingOf(s),
    standing: s,
    marks,
    companies: rows.map((r) => ({ ref: r.ref, name: r.broker, mark: markOfRow(r)!, label: r.label })),
    recent: { since, lines: [...say(gone.filter((g) => g.at > since).length, 'page we checked again is gone', 'pages we checked again are gone'), ...say(fresh.filter((r) => r.text.includes('deleted the data')).length, 'company says it deleted you', 'companies say they deleted you'), ...say(fresh.length, 'company answered', 'companies answered')] },
    proof: [...gone, ...replies].sort((a, b) => b.at - a.at).slice(0, 12),
    next: {
      dates: [...by].map(([day, count]) => ({ day, count })).sort((a, b) => (a.day < b.day ? -1 : 1)),
      lastSearch: w.search.scan?.finishedAt ? { at: w.search.scan.finishedAt, sites: w.search.scan.sitesSearched } : null,
      nextSearchAt: w.search.nextScanAt ?? null,
      letters: left && w.approvedAt ? { left, perDay: 20, lastDay: iso(w.now + Math.ceil(left / 20) * DAY) } : null,
    },
    unable: rows.filter((r) => r.standing === 'unreachable').map((r) => ({ ref: r.ref, name: r.broker, label: r.label })),
    updates: updates.map(rowOf),
    reports: age >= 330 * DAY ? ['ninety_days', 'year'] : age >= 90 * DAY ? ['ninety_days'] : [],
  }
}

export function mockUpdate(w: MockWork, id: string): UpdateDetail | null {
  const pages = pagesOf(w.search)
  const rows = w.rows.filter((r) => r.standing && r.standing !== 'off')
  const u = messagesOf(w, standingOf(rows, pages), marksOf(rows, pages)).find((x) => x.id === id)
  return u ? { ...rowOf(u), message: u.message } : null
}

export function mockReport(w: MockWork, kind: ProgressReport['kind']): ProgressReport {
  const v = mockProgress(w)
  const s = v.standing
  const from = w.approvedAt ?? w.now
  const confirmed = v.companies.filter((c) => c.mark === 'gone')
  const months = [...new Set(w.rows.flatMap((r) => (r.sentAt ? [iso(r.sentAt).slice(0, 7)] : [])))].sort()
  return {
    kind,
    from,
    to: w.now,
    message: {
      kind,
      subject: kind === 'year' ? 'Your year, in one page' : 'Your first 90 days',
      headline: kind === 'year' ? ['One year.', resultsOf(s)] : ['90 days.', resultsOf(s)],
      intro: 'Every number has the letters and replies behind it in your account.',
      paragraphs: [],
      sections: [
        { title: 'Day one and today', lines: [{ n: s.written, was: 0, text: 'Written to' }, { n: s.answered, was: 0, text: 'Answered' }, { n: s.deleted, was: 0, text: 'Say they deleted you' }, { n: s.pagesUp, was: s.pages, text: 'Pages showing you' }] },
        { title: 'Still open', lines: [...say(s.waiting, 'still has time to answer', 'still have time to answer'), ...say(s.withSepia, 'waits for a step of ours, such as its web form', 'wait for a step of ours, such as their web form'), ...say(s.toWrite, 'not written to yet', 'not written to yet')] },
        { title: 'What did not work', lines: [...say(s.passed, 'let the date pass without a final answer', 'let the date pass without a final answer'), ...say(s.noRecord, 'says it found no record of you. We do not count that as a removal.', 'say they found no record of you. We do not count that as a removal.'), ...say(s.optedOut, 'opted you out, which is not a deletion', 'opted you out, which is not a deletion'), ...say(s.refused, 'refused, or let every date pass', 'refused, or let every date pass'), ...say(s.unable, 'we could not reach or finish so far', 'we could not reach or finish so far')] },
      ].filter((x) => x.lines.length),
      button: null,
      marks: v.marks,
      before: { ...NONE, open: s.list, pagesUp: s.pages },
    },
    confirmations: confirmed.map((c) => ({ ref: c.ref, company: c.name, at: w.replyIds.get(c.ref)?.at ?? w.now, quote: w.replyIds.get(c.ref)?.quote ?? null })),
    pages: v.proof.filter((p) => p.kind === 'page').map((p) => ({ id: p.id, site: p.who, goneAt: p.at })),
    months: months.map((month) => ({ month, letters: w.rows.filter((r) => r.sentAt && iso(r.sentAt).startsWith(month)).length, answered: [...w.replyIds.values()].filter((m) => iso(m.at).startsWith(month)).length, deleted: confirmed.filter((c) => iso(w.replyIds.get(c.ref)?.at ?? 0).startsWith(month)).length, pagesGone: 0 })),
  }
}
