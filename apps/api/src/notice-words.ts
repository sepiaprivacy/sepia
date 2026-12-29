// What the updates say. Pure functions from counted facts to a message (contracts UpdateMessage): the email, the page in
// the app and the reports all come from here, so they cannot disagree. docs/customer-updates.md has the whole plan.
//
// Rules every sentence keeps:
// - Only what the data shows. "Sent" is not "gone"; "they say they deleted you" is not "we checked"; "no record" is not
//   a removal. A line whose number is zero is left out, bad news never is.
// - The subject, the headline and the first sentence are what a locked phone shows somebody else. They hold no name, no
//   company, no place and nothing about where the person is listed.
// - No company or site is named in an email. The names are in the app, after sign-in.
// - Silence is claimed only of a company that wrote nothing at all. One that answered and did not confirm a deletion "let
//   the date pass without a final answer".
// - One fact, who says so, and one thing to open. The first sentence is a fact too, never "this is your page".
// - Nothing is sold here, no work is invented, no effort is shown in place of a result.

import { PROGRESS_PATH, type PageMarks, type ProgressStanding, type UpdateKind, type UpdateLine, type UpdateMessage, type UpdateSection } from '@sepia/contracts'
import { dueWithin, inTime, newsLines, otherEndings, passedLine, sitesSeen, standingLines, unableLines, type Facts, type News, type SitesSeen } from './notice-facts.ts'
import { addDays, dayName, localTime } from './time-zone.ts'

export interface Dates {
  now: number
  /** YYYY-MM-DD where the person lives. */
  today: string
  tz: string
}

/** Somebody the reader manages: their numbers go under the reader's own, by the day they were added. */
export interface Other {
  profileId: string
  /** "added February 3", or "the second added February 3" when two were added that day. */
  added: string
  facts: Facts
  news: News
  dates: { day: string; count: number }[]
}

export interface Scene extends Dates {
  facts: Facts
  news: News
  /** Days with answers due, soonest first. */
  dates: { day: string; count: number }[]
  others: readonly Other[]
  /** Open cards by kind, when this message names them. */
  cards: { confirm: number; packets: number; questions: number; all: number } | null
  /** Letters are held for everybody right now. */
  held: boolean
  /** A plan covers the work. */
  removal: boolean
  /** The next search, when one is planned. */
  nextSearchAt: number | null
  /** An earlier message about the work exists. */
  before: boolean
  /** On our side, something explained earlier runs again. */
  resumed?: string | null
  /** Milestones that had their message: each is announced once, whatever the numbers do later. */
  milestones?: ReadonlySet<number>
}

type SpanWord = '' | ' this week' | ' this month'
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const companies = (n: number) => plural(n, 'company', 'companies')
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine']
const word = (n: number) => WORDS[n] ?? String(n)
const say = (text: string): UpdateLine => ({ n: null, text })
const dayOf = (at: number, d: Dates) => dayName(localTime(at, d.tz).day, d.today)
const section = (title: string, lines: UpdateLine[], look?: UpdateSection['look']): UpdateSection[] => (lines.length ? [{ title, lines, ...(look ? { look } : {}) }] : [])
const labeled = (label: string, text: string): UpdateLine => ({ n: null, label, text })
export const downOf = (n: Pick<News, 'gone' | 'deleted'>) => n.gone.length + n.deleted.length

function message(kind: UpdateKind, subject: string, headline: [string, string], intro: string, rest: Partial<Omit<UpdateMessage, 'kind' | 'subject' | 'headline' | 'intro'>> = {}): UpdateMessage {
  return {
    kind, subject, headline, intro,
    sections: rest.sections ?? [],
    paragraphs: rest.paragraphs ?? [],
    button: rest.button === undefined ? { label: 'Open your progress', path: PROGRESS_PATH } : rest.button,
    ...(rest.after?.length ? { after: rest.after } : {}),
    ...(rest.asks ? { asks: true as const } : {}),
    marks: rest.marks ?? null,
    ...(rest.before ? { before: rest.before } : {}),
  }
}

// ───────────── pieces ─────────────

/** Whose word a number rests on: the company's, or ours. The two are never added up without saying so. */
const split = (deleted: number, gone: number): string =>
  deleted && gone ? `${deleted} by their word, ${gone} we checked.` : deleted ? (deleted === 1 ? 'By their own word.' : 'All by their own word.') : gone === 1 ? 'We checked it ourselves.' : 'We checked each one.'

/** The result so far in one line, for the reports. */
const results = (deleted: number, gone: number, pages: number): string =>
  [...(deleted ? [`${deleted} ${deleted === 1 ? 'says it' : 'say they'} deleted you.`] : []), ...(gone ? [`${gone} of ${plural(pages, 'page')} ${gone === 1 ? 'is' : 'are'} gone.`] : [])].join(' ')

/** The heading of the progress page: from today's numbers, so without "this week" and without what a message once said. */
export function pageHeadline(f: Pick<Facts, 'standing' | 'everDeleted'>): [string, string] | null {
  const s = f.standing
  const deleted = f.everDeleted.size
  if (deleted + s.pagesGone) return [`${deleted + s.pagesGone} down.`, split(deleted, s.pagesGone)]
  if (s.written) return [`${s.written} of ${s.list} written to.`, 'Nobody has said it deleted anything yet.']
  if (s.list) return [`${s.list} companies.`, 'None has been written to yet.']
  return s.pagesUp ? [`${plural(s.pagesUp, 'page')}.`, 'Nobody has been asked yet.'] : null
}

/** The next day somebody has to answer by. Always the last thing in a message about the work. */
function nextDate(s: Scene): UpdateSection[] {
  const d = s.dates[0]
  return d ? section('The next date', [labeled(dayName(d.day, s.today), `${companies(d.count)} should have answered by then.`)], 'dates') : []
}

/** The same in one sentence. Nothing when nobody has to answer. */
function dueSentence(s: Scene): string | null {
  const d = s.dates[0]
  if (!d) return null
  const first = !s.facts.standing.answered && !s.facts.standing.passed
  return `The ${first ? 'first' : 'next'} answers are due ${dayName(d.day, s.today)}.`
}

/** "March 20 to 26", or the one day. */
function range(from: string, to: string, today: string): string {
  if (from === to) return dayName(from, today)
  const end = dayName(to, today)
  return `${dayName(from, today)} to ${from.slice(0, 7) === to.slice(0, 7) ? end.replace(/^\w+ /, '') : end}`
}

function othersSections(others: readonly Other[], d: Dates): UpdateSection[] {
  return others.flatMap((o) => {
    const lines = newsLines(o.news, 'them')
    const next = o.dates[0]
    if (!lines.length && !next) return []
    return [{ title: `Someone you manage, ${o.added}`, lines: [...lines, ...(next ? [labeled('Next date', dayName(next.day, d.today))] : [])] }]
  })
}

function cardLines(c: NonNullable<Scene['cards']>): UpdateLine[] {
  return [
    ...(c.confirm ? [{ n: c.confirm, text: c.confirm === 1 ? 'page might be about you. It is a yes or a no.' : 'pages might be about you. Each one is a yes or a no.' }] : []),
    ...(c.questions ? [{ n: c.questions, text: c.questions === 1 ? 'question about a request' : 'questions about requests' }] : []),
    ...(c.packets ? [{ n: c.packets, text: c.packets === 1 ? 'complaint is ready to look at' : 'complaints are ready to look at' }] : []),
  ]
}
export const WAITING_FOR_YOU = 'Waiting for you'
const cardsSection = (s: Scene): UpdateSection[] => (s.cards?.all ? section(WAITING_FOR_YOU, cardLines(s.cards)) : [])

const resumed = (s: Scene): string[] => (s.resumed ? [s.resumed] : [])
const heldNote = 'Sending is on hold for everybody at the moment, and that is on our side. What is queued goes out by itself.'

/** Pages that came back, and what was done about it. In one sentence, or as the first sentence of a message about them. */
function backSentence(s: Scene): string {
  const n = s.news
  if (!s.removal) return 'Your plan has ended, so nothing new is sent. This is only to let you know.'
  if (n.backAsked >= n.back.length && n.backAskedAt != null) return `We asked for ${n.back.length === 1 ? 'it' : 'them'} to come down on ${dayOf(n.backAskedAt, s)}.`
  return 'Asking again is next.'
}
const backParagraphs = (s: Scene, about?: Lead['about']): string[] => (!s.news.back.length || about === 'back' ? [] : [`Pages do come back, and that is why we keep looking. ${backSentence(s)}`])

interface Lead {
  /** What it is about, which decides the first sentence, the button and whether a line would only repeat the headline. */
  about: 'down' | 'back' | 'id' | 'pushed' | 'answers' | 'forms' | 'chase' | 'letters' | 'closed' | 'filed'
  subject: string
  headline: [string, string]
  milestone?: number
}

const MILESTONES = [10, 50]
/** 10, 50, 100 and each further 100: the largest one this message reaches. */
export function milestone(before: number, after: number): number | null {
  const hundred = Math.floor(after / 100) * 100
  if (hundred > 0 && before < hundred) return hundred
  return [...MILESTONES].reverse().find((m) => before < m && after >= m) ?? null
}

/** The milestone a message led by its total was about, so that it is announced once: 10, 50, 100, 200 … */
export function milestoneOf(s: Scene, m: UpdateMessage): number | null {
  const lead = leadOf(s.news, s.facts, m.kind === 'week' ? ' this week' : m.kind === 'month' ? ' this month' : '', s.milestones)
  return lead?.milestone && lead.subject === m.subject ? lead.milestone : null
}

/** The strongest fact gives the subject and the headline: gone, deleted, back, push-back, answers, forms, letters. */
function leadOf(n: News, f: Facts, span: SpanWord = '', announced?: ReadonlySet<number>): Lead | null {
  const s = f.standing
  const down = downOf(n)
  const deleted = f.everDeleted.size
  const total = deleted + s.pagesGone
  const one = (subject: string, second: string, about: Lead['about']): Lead => ({ about, subject, headline: [`${subject}.`, second] })
  if (down) {
    // A renewed request that was confirmed again is no further company.
    if (down === n.deletedAgain) return one(`${down} confirmed again${span}`, `${deleted} ${deleted === 1 ? 'has' : 'have'} said so in all.`, 'down')
    const reached = milestone(total - down + n.deletedAgain, total)
    if (reached && !announced?.has(reached)) return { about: 'down', subject: `${total} down`, headline: [`${total} down.`, split(deleted, s.pagesGone)], milestone: reached }
    if (!span && n.gone.length && !n.deleted.length) return { about: 'down', subject: n.gone.length === 1 ? 'We looked again. It is gone.' : `We looked again. ${n.gone.length} are gone.`, headline: ['We looked again.', n.gone.length === 1 ? 'It is gone.' : `${n.gone.length} are gone.`] }
    // The subject is the running total, so that two mornings in a row never bring the same one.
    return span ? one(`${down} down${span}`, split(n.deleted.length, n.gone.length), 'down') : { about: 'down', subject: `${total} down so far`, headline: [`${down}${total > down ? ' more' : ''} down.`, split(n.deleted.length, n.gone.length)] }
  }
  if (n.back.length) return one(n.back.length === 1 ? 'One came back' : `${n.back.length} came back`, 'That is why we keep looking.', 'back')
  if (!span && n.idRefused) return { about: 'id', subject: n.idRefused === 1 ? 'They asked for your ID. We said no.' : `${n.idRefused} asked for your ID. We said no.`, headline: [n.idRefused === 1 ? 'They asked for your ID.' : `${n.idRefused} asked for your ID.`, 'We said no.'] }
  if (!span && n.pushedBack) return { about: 'pushed', subject: 'They refused. We wrote back.', headline: [n.pushedBack === 1 ? 'They refused.' : `${n.pushedBack} refused.`, 'We wrote back.'] }
  if (n.answeredCompanies) {
    const a = n.answeredCompanies
    const none = n.kinds.deleted ? 'We read every word.' : a === 1 ? 'It is not a deletion yet.' : 'None is a deletion yet.'
    return one(span ? `${plural(a, 'answer')}${span}` : a === 1 ? 'An answer came in' : `${a} answers came in`, none, 'answers')
  }
  if (n.forms) return one(`${plural(n.forms, 'web form')} went through${span}`, `${s.written} of ${s.list} asked.`, 'forms')
  if (n.firstContacts) {
    if (span) return one(`${plural(n.firstContacts, 'letter')} went out${span}`, `${s.written} of ${s.list} written to.`, 'letters')
    // The running total: another number every time, and never "20 more" three mornings in a row.
    return s.written >= s.list ? one(`All ${s.list} written to`, 'Now they have to answer.', 'letters') : { about: 'letters', subject: `${s.written} of ${s.list} written to`, headline: [`${s.written} of ${s.list}.`, 'Written to so far.'] }
  }
  if (n.reminders.length || n.finalNotices.length) {
    const [r, f2] = [n.reminders.length, n.finalNotices.length]
    return r ? one(`${plural(r, 'reminder')} went out${span}`, f2 ? `And ${plural(f2, 'final notice')}.` : r === 1 ? 'The date had passed.' : 'Their date had passed.', 'chase') : one(`${plural(f2, 'final notice')} went out${span}`, f2 === 1 ? 'The second date had passed too.' : 'Their second date had passed too.', 'chase')
  }
  if (n.letters) return one(`${plural(n.letters, 'letter')} went out${span}`, 'Each one to a company we wrote to before.', 'letters')
  const closed = n.noRecord.length + n.optedOut.length
  if (closed) return one(`${closed} closed${span}`, closed === 1 ? 'It is not a deletion.' : 'None of them is a deletion.', 'closed')
  if (n.filed.length) return one('Your complaint is on record', 'You filed it, and we keep what is behind it.', 'filed')
  return null
}

/** The first sentence: a fact the headline does not have. */
function introOf(s: Scene, l: Lead, since?: string): string {
  const st = s.facts.standing
  const deleted = s.facts.everDeleted.size
  const total = deleted + st.pagesGone
  const answered = `${st.answered} of ${st.written} ${st.answered === 1 ? 'has' : 'have'} answered so far.`
  if (l.about === 'back') return backSentence(s)
  if (l.about === 'id') return 'Your request stands without it.'
  if (l.about === 'pushed') return 'Your request stands, and they have that in writing.'
  if (l.about === 'down' && !l.milestone && total > downOf(s.news)) return deleted && st.pagesGone ? `${total} ${since ? `since ${since}` : 'so far'}: ${split(deleted, st.pagesGone)}` : `That makes ${total} of ${deleted ? st.written : plural(st.pages, 'page')}${since ? ` since ${since}` : ' so far'}.`
  if ((l.about === 'letters' || l.about === 'forms') && dueSentence(s)) return dueSentence(s)!
  if (st.answered && st.written) return answered
  return dueSentence(s) ?? 'The letters and replies are in your account.'
}

const BUTTON: Record<Lead['about'], [one: string, many: string]> = {
  down: ['See which one', 'See which ones'], back: ['See which one', 'See which ones'], id: ['Read what we wrote', 'Read what we wrote'], pushed: ['Read what we wrote', 'Read what we wrote'],
  answers: ['Read the answer', 'Read the answers'], forms: ['See which one', 'See which ones'], chase: ['Read the letter', 'Read the letters'], letters: ['Read the newest letter', 'Read the newest letters'], closed: ['See which one', 'See which ones'], filed: ['See your record', 'See your record'],
}
const buttonOf = (s: Scene, l: Lead) => {
  const n = s.news
  const count = { down: downOf(n), back: n.back.length, id: n.idRefused, pushed: n.pushedBack, answers: n.answeredCompanies, forms: n.forms, chase: n.reminders.length + n.finalNotices.length, letters: n.letters, closed: n.noRecord.length + n.optedOut.length, filed: 1 }[l.about]
  return { label: BUTTON[l.about][count === 1 ? 0 : 1], path: opens(s, l.about, count) }
}

/** Where a reply is read: the letter itself, not a page on which it has to be found. */
function replyPath(s: Scene, ref: string | undefined, which: (r: Facts['record']['replies'][number]) => boolean): string {
  const reply = ref ? s.facts.record.replies.find((r) => r.ref === ref && which(r)) : undefined
  return reply ? `/message/${reply.id}` : PROGRESS_PATH
}

/** Every letter and every reply, newest first. */
const MAILBOX_PATH = '/mailbox'
/** The newest letter of that kind, by the message's own id: a request number never stands in an email. */
const letterPath = (s: Scene, kind: Facts['record']['letters'][number]['letter']): string => {
  const id = [...s.facts.record.letters].reverse().find((l) => l.letter === kind)?.id
  return id ? `/message/${id}` : MAILBOX_PATH
}
/** What a button that promises one thing to read opens: that thing. Several letters: the mailbox. Anything else: the progress page. */
function opens(s: Scene, about: Lead['about'], count: number): string {
  const { replies } = s.facts.record
  if (about === 'id' || about === 'pushed') return letterPath(s, about === 'id' ? 'refuse_id' : 'refusal_response')
  if (about === 'answers' && count === 1) {
    const [ref, at] = (s.news.answered.at(-1) ?? '').split('@')
    const reply = replies.find((r) => r.ref === ref && r.at === Number(at))
    return reply ? `/message/${reply.id}` : PROGRESS_PATH
  }
  if (about === 'chase' && count === 1) return letterPath(s, s.news.reminders.length ? 'reminder' : 'final_notice')
  return about === 'chase' || about === 'letters' ? MAILBOX_PATH : PROGRESS_PATH
}

/** What happened, without a section whose only line is the headline once more. */
function newsSection(title: string, lines: UpdateLine[], l: Lead | null): UpdateSection[] {
  return lines.length === 1 && lines[0]!.n !== null && l && l.about !== 'answers' && l.about !== 'closed' && !l.milestone ? [] : section(title, lines)
}

/** Nothing new of their own: the message is led by somebody they manage. */
function aboutOther(s: Scene, m: (lead: Lead, intro: string) => UpdateMessage, span: SpanWord = ''): UpdateMessage | null {
  const other = s.others.map((o) => leadOf(o.news, o.facts, span)).find((x) => x)
  if (!other) return null
  return { ...m({ about: other.about, subject: 'An update for someone you manage', headline: [other.headline[0].replace('your ID', 'an ID'), 'For someone you manage.'] }, s.facts.firstAt != null ? 'There is nothing new on your own list.' : 'What it was is below.'), button: { label: 'Open your account', path: PROGRESS_PATH } }
}

// ───────────── the messages ─────────────

export const welcome = (sites: number): UpdateMessage =>
  message('welcome', 'Your search is running', ['Your search is running.', `${plural(sites, 'site')}, one search.`], 'Nothing is sent to anybody before you say so.', {
    paragraphs: ['We are looking for pages that look like you. When it is done you get one email with the result, and we ask you which pages are really yours.', 'You can close the app. We will write.'],
    button: { label: 'Watch it run', path: '/people-search' },
  })

export type SetupStep = 'profile' | 'authorize' | 'mailbox' | 'approve'
export const halfWay = (step: SetupStep): UpdateMessage =>
  message('half_way', 'You were nearly done', ['You were nearly done.', 'We kept your place.'], `Setup stopped at one step: ${{ profile: 'your name and state', authorize: 'your signature', mailbox: 'your private mailbox', approve: 'your approval of the first letter' }[step]}.`, {
    paragraphs: ['Until it is finished, nothing is sent in your name.', 'If you changed your mind, you can delete the account in Settings, and we will not write about this again.'],
    button: { label: 'Finish setup', path: '/onboarding' },
  })

/** Sites that did not let us look, by what each did: whether it was a check, a condition or a refusal is not the same for the reader. */
const shutLines = (a: Partial<SitesSeen>): UpdateLine[] => [
  ...(a.humanCheck ? [{ n: a.humanCheck, text: 'asked for a human check' }] : []),
  ...(a.wantsFirst ? [{ n: a.wantsFirst, text: `${a.wantsFirst === 1 ? 'wants' : 'want'} something first, such as an agreement, an email address or a card` }] : []),
  ...(a.refused ? [{ n: a.refused, text: 'refused' }] : []),
]
/** The same as a sentence. Null: every site let us look. */
function shutSaid(a: Partial<SitesSeen>): string | null {
  const lines = shutLines(a)
  if (!lines.length) return null
  const all = lines.reduce((n, l) => n + (l.n ?? 0), 0)
  return lines.length === 1 ? `${plural(all, 'site')} did not let us look: ${all === 1 ? 'it' : 'they'} ${lines[0]!.text}.` : `${plural(all, 'site')} did not let us look: ${lines.map((l) => `${l.n} ${l.text}`).join('; ')}.`
}

/** `again`: the day a new search is planned, when one is. */
export function auditReady(a: Pick<SitesSeen, 'searched'> & Partial<SitesSeen> & { pages: number; possible: number; pictures: boolean; nothingSent: boolean; again?: string | null }): UpdateMessage {
  const button = { label: 'Open the report', path: '/people-search' }
  if (!a.searched) {
    // "All" only when it was all of them, for the same reason: some may have been opened and not been readable.
    const lines = shutLines(a)
    const [only] = !a.unread && lines.length === 1 ? lines : []
    const what = shutSaid(a)
    return message('audit_ready', 'Your audit could not finish', ['We could not search today.', !only ? 'No site gave an answer.' : a.wantsFirst ? (only.n === 1 ? 'The one site wants something first.' : `All ${only.n} sites want something first.`) : only.n === 1 ? `The one site ${only.text}.` : `All ${only.n} sites ${only.text}.`], 'This says nothing about whether you are on them.', {
      paragraphs: [...(what && (!only || a.wantsFirst) ? [what] : []), a.again ? `We try again around ${a.again}. You do not need to do anything.` : 'You can start a new search from the report, once a day.'],
      button,
    })
  }
  const found: UpdateLine[] = [
    ...(a.pages ? [{ n: a.pages, text: a.pages === 1 ? 'page looks like you' : 'pages look like you' }] : []),
    ...(a.possible ? [{ n: a.possible, text: `${a.possible === 1 ? 'page' : 'pages'} might be you, or somebody with the same name` }] : []),
  ]
  const shut = shutSaid(a)
  const turned = shut ? [`${shut} The report names ${shutLines(a).reduce((n, l) => n + (l.n ?? 0), 0) === 1 ? 'it' : 'them'}.`] : []
  if (a.unread) turned.push(`${plural(a.unread, 'site')} could not be read. That says nothing about whether ${a.unread === 1 ? 'it lists' : 'they list'} you.`)
  if (!found.length)
    return message('audit_ready', 'Your audit is ready', ['Your audit is ready.', 'No page that looks like you.'], `We searched ${plural(a.searched, 'site')}.`, {
      paragraphs: [`That is good news about ${a.searched === 1 ? 'that site' : 'those sites'} only. Data brokers do not show the public what they hold, so this does not mean they hold nothing.`, ...turned],
      button,
    })
  return message('audit_ready', 'Your audit is ready', ['Your audit is ready.', 'See what we found.'], `The full report is in your account${a.pictures ? ', with a picture of every page we found' : ''}.`, {
    paragraphs: [`Tell us which are yours.${a.nothingSent ? ' Nothing has been sent to anybody yet.' : ''}`, ...turned],
    sections: section('What we found', [...found, { n: a.searched, text: `${a.searched === 1 ? 'site' : 'sites'} searched` }], 'figure'),
    button,
  })
}

export function dayOne(s: Scene, o: { sent: number; accepted: number; perDay: number; byLetter: number; signedAt: number | null }): UpdateMessage {
  const last = o.byLetter && o.perDay ? addDays(s.today, Math.ceil(o.byLetter / o.perDay)) : null
  const sentAt = s.facts.record.letters.at(-1)?.at ?? null
  return message('day_one', 'Your first letters are out', ['Your first letters are out.', o.sent === 1 ? 'One company, one letter.' : `${o.sent} companies, one letter each.`], 'Each one asks the company to delete what it holds about you and to say so in writing.', {
    paragraphs: [o.accepted ? 'Accepted means delivered. It does not mean read, and nothing is deleted yet.' : 'Nothing is deleted yet. Now they have to answer.'],
    sections: section('What went out', [
      labeled('Letters', `${o.sent}`),
      ...(sentAt != null ? [labeled('Sent', dayOf(sentAt, s))] : []),
      ...(o.accepted ? [labeled('Accepted', `${o.accepted} of ${o.sent} so far, by their mail servers`)] : []),
      labeled('Asks for', 'Deletion, confirmed in writing'),
      ...(s.dates[0] ? [labeled('Answer by', dayName(s.dates[0].day, s.today))] : []),
    ], 'receipt'),
    button: { label: o.sent === 1 ? 'Read your letter' : 'Read your letters', path: PROGRESS_PATH },
    after: [
      ...(last ? [`About ${o.perDay} more go out each day. Around ${dayName(last, s.today)}, every company we can email has its first letter.`] : []),
      ...(o.signedAt != null ? [`You signed the authorization for this on ${dayOf(o.signedAt, s)}. You can read or withdraw it in Settings.`] : []),
    ],
    marks: s.facts.marks,
  })
}

export const notYet = (queued: number): UpdateMessage =>
  message('not_yet', 'Your letters are waiting', ['Your letters are ready.', 'They have not gone out yet.'], 'This is on our side. You do not need to do anything.', {
    paragraphs: [`Sending has stopped for everybody at the moment, and yours are queued: ${companies(queued)} to write to.`, 'We will write when the first ones have really gone out, not before.'],
    button: { label: 'See what is queued', path: PROGRESS_PATH },
  })

/** The morning note: what happened since the last message. Null when nothing did. */
export function note(s: Scene): UpdateMessage | null {
  const lead = leadOf(s.news, s.facts, '', s.milestones)
  const st = s.facts.standing
  const title = s.before ? 'Since we last wrote' : 'So far'
  const taken = new Set(s.facts.record.delivered.map((d) => d.ref))
  const accepted = s.facts.record.requests.filter((r) => r.sentAt != null && taken.has(r.ref)).length
  const build = (l: Lead, intro: string, own: boolean) =>
    message('note', l.subject, l.headline, intro, {
      sections: [
        ...(own && l.about === 'letters' && s.news.firstContacts
          ? section(title, [...newsLines(s.news, 'you', true), ...(accepted && accepted <= st.written ? [{ n: accepted, of: st.written, text: 'accepted by their mail servers' }] : []), ...(st.toWrite ? [{ n: st.toWrite, text: 'still to write to' }] : [])])
          : newsSection(title, newsLines(s.news, 'you', true), own ? l : null)),
        ...cardsSection(s),
        ...nextDate(s),
        ...othersSections(s.others, s),
      ],
      paragraphs: [...(l.about === 'back' && s.removal ? [`We will tell you when ${s.news.back.length === 1 ? 'it is' : 'they are'} gone.`] : backParagraphs(s, l.about)), ...(s.held && st.toWrite ? [heldNote] : []), ...resumed(s)],
      button: buttonOf(s, l),
      marks: s.facts.firstAt != null ? s.facts.marks : null,
    })
  return lead ? build(lead, introOf(s, lead), true) : aboutOther(s, (l, intro) => build(l, intro, false))
}

/** The four things that do not wait for the morning. `s.news` holds the rest of the day when it is folded in. */
export function firstAnswer(s: Scene, did: string, ref?: string): UpdateMessage {
  const st = s.facts.standing
  const when = ref ? asked(s, ref, (r) => r.kind !== 'auto_reply') : null
  // Whoever just answered may still be waited for (a receipt, more time): it is not one of the others.
  const self = s.facts.record.requests.find((r) => r.ref === ref)
  const others = inTime(st) - (self && ['sent', 'acknowledged', 'answered'].includes(self.state) && self.dueAt != null && self.dueAt > s.now ? 1 : 0)
  return message('first_answer', 'The first answer is in', ['The first answer is in.', 'You can read it.'], 'A company on your list has written back to your private mailbox.', {
    paragraphs: [`We read it and ${did}.`, ...(others > 0 ? [`${plural(others, 'other')} still ${others === 1 ? 'has' : 'have'} time.${s.dates[0] ? ` Their answers are due from ${dayName(s.dates[0].day, s.today)}.` : ''}`] : [])],
    sections: [...(when ? section('Letter and answer', [labeled(when.letter, 'Our letter went out.'), labeled(when.reply, 'They wrote back.')], 'change') : []), ...section('Also since we last wrote', newsLines(s.news, 'you')), ...othersSections(s.others, s)],
    button: { label: 'Read the answer', path: replyPath(s, ref, (r) => r.kind !== 'auto_reply') },
    marks: s.facts.marks,
  })
}

/** When the letter to one company went, and when its first reply of that kind came. null: one of the two is not on file. */
function asked(s: Scene, ref: string, which: (r: Facts['record']['replies'][number]) => boolean): { letter: string; reply: string } | null {
  const letter = s.facts.record.letters.find((l) => l.ref === ref)?.at
  const reply = s.facts.record.replies.find((r) => r.ref === ref && which(r))?.receivedAt
  return letter != null && reply != null && letter <= reply ? { letter: dayOf(letter, s), reply: dayOf(reply, s) } : null
}

export function firstDeletion(s: Scene, ref?: string): UpdateMessage {
  const left = inTime(s.facts.standing)
  const when = ref ? asked(s, ref, (r) => r.kind === 'deleted') : null
  return message('first_deletion', 'One down', ['One down.', 'We have it in writing.'], 'A company wrote that it deleted your data.', {
    paragraphs: ['That is their word, not our check. We keep both letters, so you can hold them to it.', ...(left ? [`${plural(left, 'other')} still ${left === 1 ? 'has' : 'have'} time to answer.`] : [])],
    sections: [
      ...(when ? section('Letter and reply', [labeled(when.letter, 'We asked them to delete you.'), labeled(when.reply, 'They wrote that they did.')], 'change') : []),
      ...section('Also since we last wrote', newsLines(s.news, 'you')),
      ...othersSections(s.others, s),
    ],
    button: { label: 'Read their reply', path: replyPath(s, ref, (r) => r.kind === 'deleted') },
    marks: s.facts.marks,
  })
}

/** `asked`: an opt-out for that page really went out before it was read again. */
export function pageGone(s: Scene, o: { checkedAt: number; last: boolean; picture: boolean; seenAt?: number; asked: boolean }): UpdateMessage {
  const st = s.facts.standing
  const checked = `${o.asked ? 'We asked for it to come down, and on' : 'On'} ${dayOf(o.checkedAt, s)} we opened that page again. You are no longer on it.`
  const sections = [
    ...(o.seenAt != null && o.seenAt < o.checkedAt ? section('Before and after', [labeled(dayOf(o.seenAt, s), 'The page showed you.'), labeled(dayOf(o.checkedAt, s), 'You are not on it.')], 'change') : []),
    ...section('Also since we last wrote', newsLines(s.news, 'you')),
    ...othersSections(s.others, s),
  ]
  const button = { label: o.picture ? 'See the page we found' : 'See which one', path: PROGRESS_PATH }
  if (o.last)
    return message('last_gone', 'The last page is gone', ['The last page is gone.', `${st.pagesGone} of ${st.pages}, and we checked each one.`], "You do not have to take anybody's word for it.", {
      paragraphs: [checked, ...(s.removal ? ['Pages do come back, so we keep looking.'] : [])],
      sections,
      button,
      marks: s.facts.marks,
    })
  return message('first_gone', 'We looked again. It is gone.', ['We looked again.', 'It is gone.'], "This is one we checked ourselves, so you do not have to take anybody's word for it.", {
    paragraphs: [`A people-search site was showing a page about you. ${checked}`, `${st.pagesGone} of ${plural(st.pages, 'page')} ${st.pagesGone === 1 ? 'is' : 'are'} gone. ${st.pagesUp} ${st.pagesUp === 1 ? 'is' : 'are'} still up${s.removal ? ', and we keep at them' : ''}.`],
    sections,
    button,
    marks: s.facts.marks,
  })
}

/** Questions only the person can answer. `stage`: 0 the first time, 1 after three days, 2 the last time. */
export function needsYou(s: Scene, stage: number, o: { running: boolean; auditOnly: boolean; whose: 'own' | 'other' | 'both' }): UpdateMessage {
  const c = s.cards!
  const one = c.all === 1
  const last = stage >= 2
  const packetsOnly = c.packets === c.all
  const subject = packetsOnly ? (one ? 'Your complaint is ready' : 'Your complaints are ready') : o.whose === 'other' ? 'Something needs an answer' : one ? 'One thing needs you' : `${c.all} things need you`
  const headline: [string, string] = last
    ? ['We will stop asking.', packetsOnly ? `${one ? 'Your complaint' : 'Your complaints'} can still be filed.` : one ? 'One answer is still open.' : `${c.all} answers are still open.`]
    : packetsOnly
      ? [one ? 'Your complaint is ready.' : 'Your complaints are ready.', 'Filing is up to you.']
      : c.packets
        ? [`${c.all} things need you.`, `${word(c.packets)} ${c.packets === 1 ? 'is a complaint' : 'are complaints'} to look at.`]
        : [one ? 'One quick answer.' : `${c.all} quick answers.`, c.confirm === c.all ? (one ? 'It is a yes or a no.' : 'Each one is a yes or a no.') : c.confirm ? `${word(c.confirm)} ${c.confirm === 1 ? 'is' : 'are'} a yes or a no.` : one ? 'Only you can give it.' : 'Only you can give them.']
  return message('needs_you', subject, headline, o.whose === 'other' ? 'It is about someone you manage.' : o.running ? 'Everything else carries on while you decide.' : one ? 'It is in your account.' : 'They are in your account.', {
    asks: true,
    sections: section(WAITING_FOR_YOU, cardLines(c)),
    paragraphs: [
      ...(c.confirm && !o.auditOnly ? ['Until you answer, we do not ask for a page to come down, because it could be about somebody else.'] : []),
      ...(c.packets ? ['We put the record together: every letter, every date, every reply. We do not file it. The regulator wants to hear from you, and the page says where it goes and what to attach.'] : []),
      ...(last ? ['We will not write about these on their own again. They stay in your account.', ...(c.confirm ? ['Pages we are unsure about are cleared 35 days after we last saw them.'] : [])] : []),
      ...(o.auditOnly ? ['You get this email at most once in 30 days.'] : []),
    ],
    button: { label: packetsOnly ? (one ? 'Look at the complaint' : 'Look at the complaints') : one ? 'Answer it' : 'Answer them', path: '/home' },
  })
}

export type WeekForm = 'news' | 'quiet' | 'dates' | 'notices'
/** What a company that stays silent gets from us: said wherever a date is named. */
const IF_SILENT = 'A company that stays silent gets a reminder and, where a privacy law binds it, a final notice after that.'

/** Once a week. Null when there is nothing to say: no change, no date ahead and no search planned. */
export function week(s: Scene, form: WeekForm): UpdateMessage | null {
  const st = s.facts.standing
  const due = dueWithin(s.dates, s.today, 7)
  // Somebody who only manages others has no work of their own to stand anywhere.
  const own = s.facts.firstAt != null
  const next = s.removal && !s.held
  const stands = own ? section('Where it stands', standingLines(st, next)) : []
  const ahead = due ? section('Next week', [say(`${plural(due, 'answer is', 'answers are')} due.${next ? ` ${IF_SILENT}` : ''}`)]) : []
  const paragraphs = [...backParagraphs(s), ...(s.held ? [heldNote] : []), ...resumed(s)]
  const answered = st.answered ? [`${st.answered} of ${st.written} have answered so far.`] : []

  if (form === 'dates' && s.news.reminders.length) {
    const n = s.news.reminders.length
    const wrote = s.news.remindersAnswered
    const lines = newsLines({ ...s.news, reminders: [], letters: s.news.letters - n }, 'you')
    const intro = !wrote ? (n === 1 ? 'It did not answer by the date we gave it.' : 'They did not answer by the date we gave them.') : wrote === n ? (n === 1 ? 'It wrote back, but confirmed no deletion by the date.' : 'They wrote back, but confirmed no deletion by the date.') : `${n - wrote} did not answer by the date. ${wrote} did, but confirmed no deletion.`
    return message('week', `Time is up for ${n}`, [`Time is up for ${n}.`, 'We have written again.'], intro, {
      paragraphs: [`Each reminder gives a new date.${st.passed > st.reminded + st.noticed && next ? ` ${st.passed - st.reminded - st.noticed} more let the date pass and get theirs next.` : ''}`, ...answered, ...paragraphs],
      sections: [...section('Reminders', [{ n, text: n === 1 ? 'reminder sent' : 'reminders sent' }], 'figure'), ...nextDate(s), ...section('This week', lines), ...cardsSection(s), ...section('What did not work', unableLines(st)), ...othersSections(s.others, s)],
      button: { label: n === 1 ? 'Read the reminder' : 'Read the reminders', path: n === 1 ? letterPath(s, 'reminder') : MAILBOX_PATH },
    })
  }
  if (form === 'notices' && s.news.finalNotices.length) {
    const n = s.news.finalNotices.length
    const wrote = s.news.noticesAnswered
    const lines = newsLines({ ...s.news, finalNotices: [], letters: s.news.letters - n }, 'you')
    const intro = !wrote ? 'A letter, a reminder, and no word back.' : wrote === n ? (n === 1 ? 'It wrote back, but confirmed no deletion.' : 'They wrote back, but confirmed no deletion.') : `${n - wrote} never wrote back. ${wrote} did, but confirmed no deletion.`
    return message('week', n === 1 ? 'Our final notice is out' : 'Our final notices are out', [wrote ? `${n} had two chances.` : `${n} ignored us twice.`, n === 1 ? 'It has our final notice.' : 'They have our final notice.'], intro, {
      paragraphs: ['Where a privacy law covers them and they still do not act, we prepare a complaint for you to file.', ...answered, ...paragraphs],
      sections: [...section('Final notices', [{ n, text: n === 1 ? 'final notice sent' : 'final notices sent' }], 'figure'), ...section('This week', lines), ...cardsSection(s), ...nextDate(s), ...section('What did not work', unableLines(st)), ...othersSections(s.others, s)],
      button: { label: n === 1 ? 'Read the notice' : 'Read the notices', path: n === 1 ? letterPath(s, 'final_notice') : MAILBOX_PATH },
    })
  }

  const lead = leadOf(s.news, s.facts, ' this week', s.milestones)
  const news = (l: Lead, intro: string, mine: boolean) =>
    message('week', l.subject, l.headline, intro, {
      marks: own ? s.facts.marks : null,
      button: buttonOf(s, l),
      sections: [...newsSection('This week', newsLines(s.news, 'you'), mine ? l : null), ...cardsSection(s), ...stands, ...ahead, ...othersSections(s.others, s)],
      paragraphs: [...(l.about === 'back' && s.removal ? [`We will tell you when ${s.news.back.length === 1 ? 'it is' : 'they are'} gone.`] : backParagraphs(s, l.about)), ...(s.held ? [heldNote] : []), ...resumed(s)],
    })
  if (lead) return news(lead, introOf(s, lead), true)
  const other = aboutOther(s, (l, intro) => news(l, intro, false), ' this week')
  if (other) return other

  const first = s.dates[0]
  const search = s.nextSearchAt != null && s.nextSearchAt > s.now ? s.nextSearchAt : null
  if (!first && search == null && !(s.held && st.toWrite)) return null
  const lastScan = [...s.facts.record.scans].reverse().find((x) => x.status === 'done' && x.finishedAt != null)
  const seen = lastScan ? sitesSeen(s.facts, (r) => r.scanId === lastScan.id).searched : 0
  const lastDue = s.dates.filter((d) => d.day <= addDays(s.today, 7)).at(-1)
  const count = due || (first?.count ?? 0)
  return message('week', 'Nothing moved this week', ['Nothing moved this week.', due ? `${plural(due, 'answer is', 'answers are')} due next week.` : first ? `The next answers are due ${dayName(first.day, s.today)}.` : search != null ? 'The next search is planned.' : 'Your letters are waiting.'], 'No answer, no deletion, no page gone.', {
    sections: [
      ...section('Answers due', first ? [labeled(due && lastDue ? range(first.day, lastDue.day, s.today) : dayName(first.day, s.today), `${plural(count, 'answer')} due`)] : [], 'dates'),
      ...(first ? [] : section('Next', [...(lastScan && seen ? [say(`The last search was on ${dayOf(lastScan.finishedAt!, s)}, across ${plural(seen, 'site')}.`)] : []), ...(search != null ? [say(`The next one is planned around ${dayOf(search, s)}.`)] : [])])),
      ...cardsSection(s),
      ...othersSections(s.others, s),
    ],
    paragraphs: [...(first && next ? [IF_SILENT] : []), ...paragraphs],
    button: { label: first ? 'See the dates' : 'Open your progress', path: PROGRESS_PATH },
  })
}

/** Once a month. `since`: the end of the last message, for what was looked at in between. */
export function month(s: Scene, since: number, startedAt: number): UpdateMessage | null {
  const st = s.facts.standing
  const sites = sitesSeen(s.facts, (r) => r.at > since)
  const looked = s.facts.record.scans.some((x) => x.status === 'done' && (x.finishedAt ?? 0) > since) && sites.searched > 0
  const lead = leadOf(s.news, s.facts, ' this month', s.milestones)
  const next = s.dates[0]
  const more = s.removal && !s.held
  const open: UpdateLine[] = [
    ...(inTime(st) ? [{ n: inTime(st), text: `${inTime(st) === 1 ? 'answer' : 'answers'} due${next ? `, the next on ${dayName(next.day, s.today)}` : ''}` }] : []),
    ...passedLine(st, more),
    ...unableLines(st),
  ]
  const search: UpdateLine[] = [
    ...(sites.searched ? [{ n: sites.searched, text: `people-search ${sites.searched === 1 ? 'site' : 'sites'} searched again` }] : []),
    ...shutLines(sites),
  ]
  const build = (x: Lead | { subject: string; headline: [string, string] }, intro: string, done: UpdateLine[], mine = true) =>
    message('month', x.subject, x.headline, intro, {
      sections: [...('about' in x && mine ? newsSection('This month', done, x) : section('This month', done)), ...cardsSection(s), ...section('Still open', open), ...othersSections(s.others, s)],
      paragraphs: [...(!next && s.removal && s.nextSearchAt != null && s.nextSearchAt > s.now ? [`The next search of people-search sites is planned around ${dayOf(s.nextSearchAt, s)}.`] : []), ...('about' in x && x.about === 'back' && s.removal ? [`We will tell you when ${s.news.back.length === 1 ? 'it is' : 'they are'} gone.`] : backParagraphs(s, 'about' in x ? x.about : undefined)), ...(s.held ? [heldNote] : []), ...resumed(s)],
      button: 'about' in x ? buttonOf(s, x) : { label: 'See the month', path: PROGRESS_PATH },
      marks: s.facts.firstAt != null ? s.facts.marks : null,
    })
  const all = [...newsLines(s.news, 'you'), ...search]
  if (lead) return build(lead, introOf(s, lead, new Date(startedAt).toLocaleDateString('en-US', { month: 'long', timeZone: s.tz, ...(s.now - startedAt > 330 * 86_400_000 ? { year: 'numeric' } : {}) })), all)
  const other = aboutOther(s, (x, intro) => build(x, intro, all, false), ' this month')
  if (other) return other
  // Only what was searched, and only when a search finished: a quiet month without one says what is due instead.
  if (looked) return build({ subject: 'A quiet month. We looked.', headline: ['A quiet month.', 'No page about you came back.'] }, `We searched ${plural(sites.searched, 'site')} again.${shutSaid(sites) ? ` ${shutSaid(sites)}` : ''}`, [])
  if (!open.length && !(s.nextSearchAt != null && s.nextSearchAt > s.now)) return null
  return build({ subject: 'A quiet month', headline: ['A quiet month.', open.length ? 'Here is what is still open.' : 'Here is what is next.'] }, open.length ? 'No answer, no deletion, no page gone.' : `The next search is planned around ${dayOf(s.nextSearchAt!, s)}.`, search)
}

/** Everything over a stretch of time, from the record itself: a yearly round reopens requests, so states alone undercount. */
export interface Span {
  letters: number
  forms: number
  answered: number
  /** Companies that wrote that they deleted the data, or that the person recorded as having said so. */
  deleted: number
  gone: number
  back: number
  backGone: number
  idRefused: number
}

export function spanOf(f: Facts, from: number, to: number): Span {
  const within = <T extends { at: number }>(xs: readonly T[]) => xs.filter((x) => x.at >= from && x.at <= to)
  const refs = (xs: readonly { ref: string }[]) => new Set(xs.map((x) => x.ref))
  const replies = within(f.record.replies)
  const closed = (state: string) => f.record.requests.filter((r) => r.state === state && r.closedAt != null && r.closedAt >= from && r.closedAt <= to)
  const back = new Set(within(f.record.back).map((b) => b.listingId))
  return {
    letters: within(f.record.letters).length,
    forms: refs(within(f.record.forms)).size,
    answered: refs(replies.filter((r) => r.kind !== 'auto_reply')).size,
    deleted: refs([...replies.filter((r) => r.kind === 'deleted'), ...closed('deleted')]).size,
    gone: f.pages.filter((l) => l.status === 'removed' && l.removedAt! >= from && l.removedAt! <= to).length,
    back: back.size,
    backGone: f.pages.filter((l) => back.has(l.id) && l.status === 'removed').length,
    idRefused: refs(within(f.record.letters).filter((l) => l.letter === 'refuse_id')).size,
  }
}

/** Every company that did not say it deleted the person, once each: with the deletions these are the whole list. */
function theRest(st: ProgressStanding, next: boolean): UpdateSection[] {
  return [
    ...section('Still open', [
      ...(inTime(st) ? [{ n: inTime(st), text: inTime(st) === 1 ? 'still has time to answer' : 'still have time to answer' }] : []),
      ...(st.withSepia ? [{ n: st.withSepia, text: st.withSepia === 1 ? 'waits for a step of ours, such as its web form' : 'wait for a step of ours, such as their web form' }] : []),
      ...(st.toWrite ? [{ n: st.toWrite, text: 'not written to yet' }] : []),
    ]),
    ...section('What did not work', [...passedLine(st, next), ...otherEndings(st, 'you'), ...unableLines(st)]),
  ]
}
const dayOneMarks = (list: number, pages: number): PageMarks => ({ open: list, struck: 0, gone: 0, faint: 0, pagesUp: pages, pagesGone: 0 })

/** `monthly`: the pace they chose goes over to one message a month from here. */
export function ninetyDays(s: Scene, monthly = false): UpdateMessage {
  const st = s.facts.standing
  const first = s.facts.firstAt!
  const deleted = s.facts.everDeleted.size
  // The pages of the first weeks, without the ones the person said are not theirs.
  const early = s.facts.pages.filter((l) => l.firstSeenAt <= first + 7 * 86_400_000).length
  const none = !deleted && !st.pagesGone
  const next = s.dates[0]
  const day = (text: string, n: number, was = 0): UpdateLine => ({ n, was, text })
  const have = [...(st.reminded ? [`${st.reminded} ${st.reminded === 1 ? 'has' : 'have'} a reminder`] : []), ...(st.noticed ? [`${st.noticed} ${st.reminded ? '' : st.noticed === 1 ? 'has ' : 'have '}a final notice`] : [])]
  return message('ninety_days', 'Your first 90 days', ['90 days.', none ? 'No deletion confirmed yet.' : results(deleted, st.pagesGone, st.pages)], none ? (st.answered ? `${st.written} asked, ${st.answered} answered, none says it deleted you.` : `${st.written} asked, and none has answered yet.`) : 'Every number has the letters and replies behind it in your account.', {
    paragraphs: [
      ...(none ? [`${have.length ? `What we do now: ${have.join(', ')}. ` : ''}Every letter is in your account, so you can check.`] : []),
      ...(next ? [`The next ${next.count === 1 ? 'answer is' : `${next.count} answers are`} due by ${dayName(next.day, s.today)}.`] : []),
      ...(s.removal && monthly ? ['From here we write once a month, and sooner when there is a result.'] : []),
    ],
    sections: [
      ...section('Day one and today', [day('Written to', st.written), day('Answered', st.answered), day('Say they deleted you', deleted), ...(early ? [day('Pages showing you', st.pagesUp, early)] : [])]),
      ...theRest(st, s.removal && !s.held),
      ...cardsSection(s),
      ...othersSections(s.others, s),
    ],
    button: { label: 'Open your report', path: `${PROGRESS_PATH}?report=ninety_days` },
    marks: s.facts.marks,
    before: dayOneMarks(st.list, early),
  })
}

export function year(s: Scene, plan: { endsAt: number; renews: boolean }, from: number): UpdateMessage {
  const st = s.facts.standing
  const x = spanOf(s.facts, from, s.now)
  const end = dayOf(plan.endsAt, s)
  return message('year', 'Your year, in one page', ['One year.', results(x.deleted, st.pagesGone, st.pages) || 'No deletion confirmed yet.'], 'The whole year, month by month, is in your account.', {
    sections: [
      ...section('The year', [
        { n: x.letters + x.forms, text: 'letters and forms sent in your name' },
        ...(x.answered ? [{ n: x.answered, text: x.answered === 1 ? 'company answered' : 'companies answered' }] : []),
        ...(x.deleted ? [{ n: x.deleted, text: x.deleted === 1 ? 'says it deleted you' : 'say they deleted you' }] : []),
        ...(x.gone ? [{ n: x.gone, text: x.gone === 1 ? 'page we checked is gone' : 'pages we checked are gone' }] : []),
        ...(x.back ? [{ n: x.back, text: `came back, and ${x.backGone} of those ${x.backGone === 1 ? 'is' : 'are'} gone again` }] : []),
        ...(x.idRefused ? [{ n: x.idRefused, text: 'asked for your ID. None got it.' }] : []),
      ]),
      ...theRest(st, s.removal && !s.held),
      ...section('Your plan', [say(plan.renews ? `It renews on ${end}. If you want to stop, turn it off before then. Everything here stays yours to download.` : `It ends on ${end}. After that we send nothing new. Answers that still arrive are filed for you.`)]),
      ...othersSections(s.others, s),
    ],
    button: { label: 'Open your year', path: `${PROGRESS_PATH}?report=year` },
    marks: s.facts.marks,
    before: dayOneMarks(st.list, st.pages),
  })
}

export type OurCause = 'hold' | 'limit' | 'browser'
export const OURS_AGAIN: Record<OurCause, string> = { hold: 'Letters are going out again.', limit: 'The part of the work that was waiting has started again.', browser: 'Web forms are being filled in again.' }

/** Something on our side stands still. `since`: when it stopped, when that is known. */
export function ours(s: Scene, cause: OurCause, waiting: number, since: number | null): UpdateMessage {
  const from = since != null ? ` on ${dayOf(since, s)}` : ''
  const [subject, second, text] = {
    hold: ['Sending has stopped for now', `${waiting} of your letters ${waiting === 1 ? 'is' : 'are'} waiting.`, `It stopped${from}, for everybody. Your letters go out by themselves when it starts again.`],
    limit: ['Part of the work is waiting', 'Letters and dates carry on.', 'Your plan reached its limit for reading replies and filling in forms. The rest starts again by itself.'],
    browser: ['Web forms have stopped for now', `${waiting} of yours ${waiting === 1 ? 'is' : 'are'} waiting.`, `The part of Sepia that fills them in went down${from}. We try again every day.`],
  }[cause] as [string, string, string]
  return message('ours', subject, [`${subject}.`, second], cause === 'limit' ? 'You do not need to do anything.' : 'This is on our side. You do not need to do anything.', { paragraphs: [text], button: { label: 'See what is waiting', path: PROGRESS_PATH } })
}

/** A result for letters sent before the plan ended. */
export function lateAnswer(s: Scene): UpdateMessage {
  const [deleted, gone] = [s.news.deleted.length, s.news.gone.length]
  const st = s.facts.standing
  const open = st.waiting + st.overdue
  const [first, second] = !deleted
    ? [gone === 1 ? 'One more page is gone' : `${gone} more pages are gone`, gone === 1 ? 'We checked it ourselves.' : 'We checked each one.']
    : gone
      ? [`${deleted + gone} more down`, split(deleted, gone)]
      : [deleted === 1 ? 'One more answered' : `${deleted} more answered`, deleted === 1 ? 'It says it deleted you.' : 'They say they deleted you.']
  return message('late_answer', first, [`${first}.`, second], 'It is about letters sent while you had a plan.', {
    paragraphs: [`Nothing new is being sent.${open ? ` ${plural(open, 'answer')} ${open === 1 ? 'is' : 'are'} still open, and we file those for you too.` : ''}`],
    button: { label: deleted === 1 && !gone ? 'Read it' : 'See which ones', path: PROGRESS_PATH },
    marks: s.facts.marks,
  })
}
