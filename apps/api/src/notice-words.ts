// What the updates say. Pure functions from counted facts to a message (contracts UpdateMessage): the email, the page in
// the app and the reports all come from here, so they cannot disagree. docs/customer-updates.md has the whole plan.
//
// Rules every sentence keeps:
// - Only what the data shows. "Sent" is not "gone"; "they say they deleted you" is not "we checked"; "no record" is not
//   a removal. A line whose number is zero is left out, bad news never is.
// - The subject, the headline and the first sentence are what a locked phone shows somebody else. They hold no name, no
//   company, no place and nothing about where the person is listed.
// - No company or site is named in an email. The names are in the app, after sign-in.
// - Nothing is sold here, no work is invented, no effort is shown in place of a result.

import { PROGRESS_PATH, type UpdateKind, type UpdateLine, type UpdateMessage, type UpdateSection } from '@sepia/contracts'
import { dueWithin, newsLines, sitesSeen, standingLines, type Facts, type News } from './notice-facts.ts'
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
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const say = (text: string): UpdateLine => ({ n: null, text })
const dayOf = (at: number, d: Dates) => dayName(localTime(at, d.tz).day, d.today)
const section = (title: string, lines: UpdateLine[], look?: UpdateSection['look']): UpdateSection[] => (lines.length ? [{ title, lines, ...(look ? { look } : {}) }] : [])
const labeled = (label: string, text: string): UpdateLine => ({ n: null, label, text })
export const downOf = (n: Pick<News, 'gone' | 'deleted'>) => n.gone.length + n.deleted.length

function message(kind: UpdateKind, subject: string, headline: [string, string], intro: string, rest: Partial<Omit<UpdateMessage, 'kind' | 'subject' | 'headline' | 'intro'>> = {}): UpdateMessage {
  return { kind, subject, headline, intro, sections: rest.sections ?? [], paragraphs: rest.paragraphs ?? [], button: rest.button === undefined ? { label: 'See your page', path: PROGRESS_PATH } : rest.button, marks: rest.marks ?? null, ...(rest.before ? { before: rest.before } : {}) }
}

// ───────────── pieces ─────────────

/** The next day somebody has to answer by. Always the last thing in a message about the work. */
function nextDate(s: Scene): UpdateSection[] {
  const d = s.dates[0]
  return d ? section('The next date', [labeled(dayName(d.day, s.today), `${plural(d.count, 'company', 'companies')} should have answered by then.`)], 'dates') : []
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
    ...(c.questions ? [{ n: c.questions, text: c.questions === 1 ? 'question only you can answer' : 'questions only you can answer' }] : []),
    ...(c.packets ? [{ n: c.packets, text: c.packets === 1 ? 'complaint is ready to look at' : 'complaints are ready to look at' }] : []),
  ]
}
const cardsSection = (s: Scene): UpdateSection[] => (s.cards?.all ? section('Waiting for you', cardLines(s.cards)) : [])

const resumed = (s: Scene): string[] => (s.resumed ? [s.resumed] : [])
const heldNote = 'Sending is on hold for everybody at the moment, and that is on our side. What is queued goes out by itself.'

/** Pages that came back, and what was done about it. */
function backParagraphs(s: Scene): string[] {
  const n = s.news
  if (!n.back.length) return []
  if (!s.removal) return ['Your plan has ended, so nothing new is sent. This is only to let you know.']
  if (n.backAsked >= n.back.length && n.backAskedAt != null) return [`It happens, and it is why we keep looking. We asked again on ${dayOf(n.backAskedAt, s)}, and we will tell you when it is gone.`]
  return ['It happens, and it is why we keep looking. Asking again is next.']
}

interface Lead {
  subject: string
  headline: [string, string]
}

const MILESTONES = [10, 50]
/** 10, 50, 100 and each further 100: the largest one this message reaches. */
export function milestone(before: number, after: number): number | null {
  const hundred = Math.floor(after / 100) * 100
  if (hundred > 0 && before < hundred) return hundred
  return [...MILESTONES].reverse().find((m) => before < m && after >= m) ?? null
}

/** The strongest fact gives the subject and the headline: gone, deleted, back, push-back, answers, forms, letters. */
function leadOf(n: News, f: Facts, span: '' | ' this week' | ' this month' = ''): Lead | null {
  const s = f.standing
  const down = downOf(n)
  const total = s.deleted + s.pagesGone
  const reached = milestone(total - down, total)
  if (down && reached) return { subject: `${reached} down`, headline: [`${total} down.`, `${s.deleted} by their word, ${s.pagesGone} we checked.`] }
  if (!span && n.gone.length && !n.deleted.length) return { subject: n.gone.length === 1 ? 'We looked again. It is gone.' : `We looked again. ${n.gone.length} are gone.`, headline: ['We looked again.', n.gone.length === 1 ? 'It is gone.' : `${n.gone.length} are gone.`] }
  if (down) return { subject: span ? `${down} down${span}` : `${down} more down`, headline: [span ? `${down} down${span}.` : `${down} more down.`, `${total} in all.`] }
  if (n.back.length) return { subject: n.back.length === 1 ? 'One came back' : `${n.back.length} came back`, headline: [n.back.length === 1 ? 'One came back.' : `${n.back.length} came back.`, n.backAsked >= n.back.length ? 'We have asked again.' : 'Asking again is next.'] }
  if (!span && n.idRefused) return { subject: n.idRefused === 1 ? 'They asked for your ID. We said no.' : `${n.idRefused} asked for your ID. We said no.`, headline: [n.idRefused === 1 ? 'They asked for your ID.' : `${n.idRefused} asked for your ID.`, 'We said no.'] }
  if (!span && n.pushedBack) return { subject: 'They refused. We wrote back.', headline: [n.pushedBack === 1 ? 'They refused.' : `${n.pushedBack} refused.`, 'We wrote back.'] }
  if (n.answeredCompanies) {
    const a = n.answeredCompanies
    return span
      ? { subject: `${plural(a, 'answer')}${span}`, headline: [`${plural(a, 'answer')}${span}.`, s.waiting ? `${s.waiting} still to come.` : 'We read every one.'] }
      : { subject: a === 1 ? 'An answer came in' : `${a} answers came in`, headline: [a === 1 ? 'An answer came in.' : `${a} answers came in.`, a === 1 ? 'We read it.' : 'We read every one.'] }
  }
  if (n.forms) return { subject: `${plural(n.forms, 'web form')} went through${span}`, headline: [`${plural(n.forms, 'web form')} went through${span}.`, `${s.written} of ${s.list} asked.`] }
  if (n.firstContacts) return { subject: `${n.firstContacts}${span ? '' : ' more'} ${n.firstContacts === 1 ? 'letter' : 'letters'} went out${span}`, headline: [`${n.firstContacts} more${span}.`, `${s.written} of ${s.list} written to.`] }
  if (n.letters) return { subject: `${plural(n.letters, 'letter')} went out${span}`, headline: [`${plural(n.letters, 'letter')} went out${span}.`, 'Each one to a company we wrote to before.'] }
  return null
}

/** Nothing new of their own: the message is led by somebody they manage. */
function aboutOther(s: Scene, m: (lead: Lead) => UpdateMessage, span: '' | ' this week' | ' this month' = ''): UpdateMessage | null {
  const other = s.others.map((o) => ({ o, lead: leadOf(o.news, o.facts, span) })).find((x) => x.lead)
  if (!other) return null
  return m({ subject: 'An update for someone you manage', headline: [other.lead!.headline[0].replace('your ID', 'an ID'), 'For someone you manage.'] })
}

// ───────────── the messages ─────────────

export const welcome = (sites: number): UpdateMessage =>
  message('welcome', 'Here is what happens next', ['Hello.', 'Here is what happens next.'], 'Your search is running now.', {
    paragraphs: [
      `We are looking at ${plural(sites, 'people-search site')} for pages that look like you.`,
      'When it is done you get one email with the result. We ask you which pages are really yours. Nothing is sent to anybody before you say so.',
      'You can close the app. We will write.',
    ],
    button: { label: 'Watch it run', path: '/people-search' },
  })

export type SetupStep = 'profile' | 'authorize' | 'mailbox' | 'approve'
export const halfWay = (step: SetupStep): UpdateMessage =>
  message('half_way', 'You were nearly done', ['You were nearly done.', 'We kept your place.'], `Setup stopped at one step: ${{ profile: 'your name and state', authorize: 'your signature', mailbox: 'your private mailbox', approve: 'your approval of the first letter' }[step]}.`, {
    paragraphs: ['Until it is finished, nothing is sent in your name.', 'If you changed your mind, you can delete the account in Settings, and we will not write about this again.'],
    button: { label: 'Finish setup', path: '/onboarding' },
  })

export function auditReady(a: { searched: number; turnedAway: number; pages: number; possible: number; pictures: boolean; nothingSent: boolean }): UpdateMessage {
  const paragraphs: string[] = []
  const found: UpdateLine[] = [
    ...(a.pages ? [{ n: a.pages, text: a.pages === 1 ? 'page looks like you' : 'pages look like you' }] : []),
    ...(a.possible ? [{ n: a.possible, text: `${a.possible === 1 ? 'page' : 'pages'} might be you, or somebody with the same name` }] : []),
  ]
  if (!a.searched) paragraphs.push('No site let us finish a search this time, so this says nothing about whether you are listed.')
  else if (found.length) paragraphs.push(`Tell us which are yours.${a.nothingSent ? ' Nothing has been sent to anybody yet.' : ''}`)
  else paragraphs.push(`We searched ${plural(a.searched, 'site')} and found no page that looks like you. That is good news about ${a.searched === 1 ? 'that site' : 'those sites'} only. Data brokers do not show the public what they hold, so this does not mean they hold nothing.`)
  if (a.turnedAway) paragraphs.push(`${plural(a.turnedAway, 'site')} did not let us search. The report names ${a.turnedAway === 1 ? 'it' : 'them'}.`)
  const sections = a.searched ? section('What we found', [...found, ...(found.length ? [{ n: a.searched, text: `${a.searched === 1 ? 'site' : 'sites'} searched` }] : [])], 'figure') : []
  return message('audit_ready', 'Your audit is ready', ['Your audit is ready.', 'See what we found.'], `The search is finished and the full report is in your account${a.pictures ? ', with a picture of every page we found' : ''}.`, { paragraphs, sections, button: { label: 'Open the report', path: '/people-search' } })
}

export function dayOne(s: Scene, o: { sent: number; accepted: number; perDay: number; byLetter: number; signedAt: number | null }): UpdateMessage {
  const last = o.byLetter && o.perDay ? addDays(s.today, Math.ceil(o.byLetter / o.perDay)) : null
  const sentAt = s.facts.record.letters.at(-1)?.at ?? null
  return message('day_one', 'Your first letters are out', ['Your first letters are out.', o.sent === 1 ? 'One company, one letter.' : `${o.sent} companies, one letter each.`], 'Each one asks the company to delete what it holds about you and to say so in writing.', {
    paragraphs: [
      o.accepted ? 'Accepted means delivered. It does not mean read, and nothing is deleted yet.' : 'Nothing is deleted yet. Now they have to answer.',
      'You can read every letter, word for word.',
      ...(o.signedAt != null ? [`You signed the authorization for this on ${dayOf(o.signedAt, s)}. You can read or withdraw it in Settings.`] : []),
    ],
    sections: [
      ...section('What went out', [
        labeled('Letters', o.sent === 1 ? 'One, to one company' : `${o.sent}, one to each company`),
        ...(sentAt != null ? [labeled('Sent', dayOf(sentAt, s))] : []),
        ...(o.accepted ? [labeled('Accepted', `${o.accepted} of ${o.sent} so far, by their mail servers`)] : []),
        labeled('Asks for', 'Deletion, confirmed in writing'),
        ...(s.dates[0] ? [labeled('Answer by', dayName(s.dates[0].day, s.today))] : []),
      ], 'receipt'),
      ...section('How far along', o.byLetter ? [{ n: s.facts.standing.written, of: s.facts.standing.list, text: `written to. About ${o.perDay} more each day.` }] : []),
      ...section('The next dates', [
        ...(last ? [labeled(`Around ${dayName(last, s.today)}`, 'the last first letter goes.')] : []),
        ...(s.dates[0] ? [labeled(dayName(s.dates[0].day, s.today), 'the first answers are due.')] : []),
      ], 'dates'),
    ],
    button: { label: 'Read your letters', path: PROGRESS_PATH },
    marks: s.facts.marks,
  })
}

export const notYet = (queued: number): UpdateMessage =>
  message('not_yet', 'Your letters are waiting', ['Your letters are ready.', 'They have not gone out yet.'], 'This is on our side. You do not need to do anything.', {
    paragraphs: [`Sending is on hold for everybody at the moment, and yours are queued: ${plural(queued, 'company', 'companies')} to write to.`, 'We will write when the first ones have really gone out, not before.'],
    button: { label: 'See what is queued', path: PROGRESS_PATH },
  })

/** The morning note: what happened since the last message. Null when nothing did. */
export function note(s: Scene): UpdateMessage | null {
  const lead = leadOf(s.news, s.facts)
  const build = (l: Lead) =>
    message('note', l.subject, l.headline, 'This is your page as it stands this morning.', {
      sections: [...section(s.before ? 'Since we last wrote' : 'So far', newsLines(s.news, 'you')), ...cardsSection(s), ...nextDate(s), ...othersSections(s.others, s)],
      paragraphs: [...backParagraphs(s), ...(s.held && s.facts.standing.toWrite ? [heldNote] : []), ...resumed(s)],
      button: { label: 'See them', path: PROGRESS_PATH },
      marks: s.facts.firstAt != null ? s.facts.marks : null,
    })
  return lead ? build(lead) : aboutOther(s, build)
}

/** The four things that do not wait for the morning. `s.news` holds the rest of the day when it is folded in. */
export function firstAnswer(s: Scene, did: string, ref?: string): UpdateMessage {
  const st = s.facts.standing
  const when = ref ? asked(s, ref, (r) => r.kind !== 'auto_reply') : null
  return message('first_answer', 'The first answer is in', ['The first answer is in.', 'You can read it.'], 'A company on your list has written back to your private mailbox.', {
    paragraphs: [`We read it and ${did}.`, ...(st.waiting ? [`${plural(st.waiting, 'other')} still ${st.waiting === 1 ? 'has' : 'have'} time.${s.dates[0] ? ` The next answers are due by ${dayName(s.dates[0].day, s.today)}.` : ''}`] : [])],
    sections: [...(when ? section('Letter and answer', [labeled(when.letter, 'Our letter went out.'), labeled(when.reply, 'They wrote back.')], 'change') : []), ...section('Also since we last wrote', newsLines(s.news, 'you')), ...othersSections(s.others, s)],
    button: { label: 'Read the answer', path: PROGRESS_PATH },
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
  const st = s.facts.standing
  const when = ref ? asked(s, ref, (r) => r.kind === 'deleted') : null
  return message('first_deletion', 'One down', ['One down.', 'We have it in writing.'], 'This is the first one, and you can read it yourself.', {
    paragraphs: ["A data broker on your list has written back to say it deleted your data. That is the company's word. We keep the letter and the reply together, so you can hold them to it."],
    sections: [
      ...(when ? section('Letter and reply', [labeled(when.letter, 'We asked them to delete you.'), labeled(when.reply, 'They wrote that they did.')], 'change') : []),
      ...section('So far', [{ n: st.written, of: st.list, text: 'written to' }, { n: st.answered, ...(st.answered <= st.written ? { of: st.written } : {}), text: 'answered' }, ...(st.waiting ? [{ n: st.waiting, text: st.waiting === 1 ? 'still has time to answer' : 'still have time to answer' }] : [])]),
      ...section('Also since we last wrote', newsLines(s.news, 'you')),
      ...othersSections(s.others, s),
    ],
    button: { label: 'Read their reply', path: PROGRESS_PATH },
    marks: s.facts.marks,
  })
}

export function pageGone(s: Scene, o: { checkedAt: number; last: boolean; picture: boolean; seenAt?: number }): UpdateMessage {
  const st = s.facts.standing
  const paragraphs = [`A people-search site was showing a page about you. We asked for it to come down, and on ${dayOf(o.checkedAt, s)} we opened that page again. You are no longer on it.`]
  if (o.last) paragraphs.push(`That was the last open page on the sites we can search.${s.removal ? ' Pages do come back, so we look again in turns.' : ''}`)
  else paragraphs.push(`${st.pagesGone} of ${plural(st.pages, 'page')} ${st.pagesGone === 1 ? 'is' : 'are'} gone. ${st.pagesUp} ${st.pagesUp === 1 ? 'is' : 'are'} still up${s.removal ? ', and we keep at them' : ''}.`)
  return message(o.last ? 'last_gone' : 'first_gone', 'We looked again. It is gone.', ['We looked again.', 'It is gone.'], "This is one we checked ourselves, so you do not have to take anybody's word for it.", {
    paragraphs,
    sections: [
      ...(o.seenAt != null && o.seenAt < o.checkedAt ? section('Before and after', [labeled(dayOf(o.seenAt, s), 'The page showed you.'), labeled(dayOf(o.checkedAt, s), 'You are not on it.')], 'change') : []),
      ...section('Also since we last wrote', newsLines(s.news, 'you')),
      ...othersSections(s.others, s),
    ],
    button: { label: o.picture ? 'See the page we found' : 'See which one', path: PROGRESS_PATH },
    marks: s.facts.marks,
  })
}

/** Questions only the person can answer. `stage`: 0 the first time, 1 after three days, 2 the last time. */
export function needsYou(s: Scene, stage: number, o: { running: boolean; auditOnly: boolean; whose: 'own' | 'other' | 'both' }): UpdateMessage {
  const c = s.cards!
  const one = c.all === 1
  const subject = o.whose === 'other' ? 'Something needs an answer' : one ? 'One thing needs you' : `${c.all} things need you`
  const last = stage >= 2
  const packetsOnly = c.packets === c.all
  const headline: [string, string] = last ? ['Still waiting for you.', 'This is the last reminder.'] : packetsOnly ? [one ? 'Your complaint is ready.' : 'Your complaints are ready.', 'Filing is up to you.'] : [one ? 'One thing needs you.' : `${c.all} things need you.`, 'Nobody else can answer.']
  return message('needs_you', packetsOnly && !last ? 'There is something to file, if you want to' : subject, headline, o.whose === 'other' ? 'It is about someone you manage.' : o.running ? 'Everything else carries on while you decide.' : 'It is in your account.', {
    sections: section('Waiting for you', cardLines(c)),
    paragraphs: [
      ...(c.confirm && !o.auditOnly ? ['Until you answer, we do not ask for a page to come down, because it could be about somebody else.'] : []),
      ...(c.packets ? ['We put the record together: every letter, every date, every reply. We do not file it. The regulator wants to hear from you, and the page says where it goes and what to attach.'] : []),
      ...(last ? ['We will not write about these on their own again. They stay in your account.', ...(c.confirm ? ['Pages we are unsure about are cleared 35 days after we last saw them.'] : [])] : []),
      ...(o.auditOnly ? ['You get this email at most once in 30 days.'] : []),
    ],
    button: { label: one ? 'Answer it' : 'Answer them', path: '/home' },
  })
}

export type WeekForm = 'news' | 'quiet' | 'dates' | 'notices'

/** Once a week. Null when there is nothing to say: no change, no date ahead and no search planned. */
export function week(s: Scene, form: WeekForm): UpdateMessage | null {
  const st = s.facts.standing
  const due = dueWithin(s.dates, s.today, 7)
  const nextWeek = due ? [say(`${plural(due, 'company', 'companies')} ${due === 1 ? 'reaches' : 'reach'} the date we asked for an answer by. If they stay silent, we take the next step.`)] : []
  // Somebody who only manages others has no work of their own to stand anywhere.
  const own = s.facts.firstAt != null
  const stands = own ? section('Where it stands', standingLines(st, 'you')) : []
  const common = { marks: own ? s.facts.marks : null, button: { label: 'See the week', path: PROGRESS_PATH } }
  const paragraphs = [...backParagraphs(s), ...(s.held ? [heldNote] : []), ...resumed(s)]

  if (form === 'dates' && s.news.reminders.length) {
    const n = s.news.reminders.length
    return message('week', 'The first answer dates are here', [`Time is up for ${n}.`, 'We have written again.'], 'They did not answer by the date we gave them.', {
      ...common,
      marks: null,
      paragraphs: [`${plural(n, 'company', 'companies')} ${n === 1 ? 'has' : 'have'} a reminder now, with a new date.`, `${st.answered} of ${st.written} have answered so far.`, ...paragraphs],
      sections: [...nextDate(s), ...section('This week', newsLines(s.news, 'you')), ...cardsSection(s), ...stands, ...othersSections(s.others, s)],
      button: { label: 'Read the reminder', path: PROGRESS_PATH },
    })
  }
  if (form === 'notices' && s.news.finalNotices.length) {
    const n = s.news.finalNotices.length
    return message('week', 'Our final notices are out', [`${n} had two chances.`, n === 1 ? 'It has our final notice.' : 'They have our final notice.'], 'They stayed silent through a letter and a reminder.', {
      ...common,
      marks: null,
      paragraphs: [`Where a privacy law covers them and they still refuse, we prepare a complaint for you to file.`, `${st.answered} of ${st.written} have answered so far.`, ...paragraphs],
      sections: [...section('This week', newsLines(s.news, 'you')), ...cardsSection(s), ...nextDate(s), ...stands, ...othersSections(s.others, s)],
      button: { label: 'Read the notice', path: PROGRESS_PATH },
    })
  }

  const lead = leadOf(s.news, s.facts, ' this week')
  const news = (l: Lead) =>
    message('week', l.subject, l.headline, 'This is your page as it stands this week.', {
      ...common,
      sections: [...section('This week', newsLines(s.news, 'you')), ...cardsSection(s), ...stands, ...section('Next week', nextWeek), ...othersSections(s.others, s)],
      paragraphs,
    })
  if (lead) return news(lead)
  const other = aboutOther(s, news, ' this week')
  if (other) return other

  const ahead = s.dates.slice(0, 3)
  const next = s.nextSearchAt != null && s.nextSearchAt > s.now ? s.nextSearchAt : null
  if (!ahead.length && next == null && !(s.held && st.toWrite)) return null
  const lastScan = [...s.facts.record.scans].reverse().find((x) => x.status === 'done' && x.finishedAt != null)
  const seen = lastScan ? sitesSeen(s.facts, (r) => r.scanId === lastScan.id).searched : 0
  return message('week', 'Nothing moved this week', ['Nothing moved this week.', ahead.length ? 'Here is what is due.' : 'Here is what is next.'], ahead.length ? 'These are the dates we are watching.' : 'No answer is due right now.', {
    ...common,
    marks: null,
    sections: [
      ...section('Answers due', ahead.map((d) => labeled(dayName(d.day, s.today), `${plural(d.count, 'answer')} due`)), 'dates'),
      ...(ahead.length ? [] : section('Next', [...(lastScan && seen ? [say(`The last search was on ${dayOf(lastScan.finishedAt!, s)}, across ${plural(seen, 'site')}.`)] : []), ...(next != null ? [say(`The next one is planned around ${dayOf(next, s)}.`)] : [])])),
      ...cardsSection(s),
      ...othersSections(s.others, s),
    ],
    paragraphs: [...(ahead.length ? [`${plural(st.waiting, 'company', 'companies')} still ${st.waiting === 1 ? 'has' : 'have'} time to answer.${s.held ? '' : ' If a date passes in silence, we take the next step. You do not need to do anything.'}`] : []), ...paragraphs],
    button: { label: ahead.length ? 'See the dates' : 'See your page', path: PROGRESS_PATH },
  })
}

/** Once a month. `since`: the end of the last message, for what was looked at in between. */
export function month(s: Scene, since: number, startedAt: number): UpdateMessage | null {
  const st = s.facts.standing
  const looked = s.facts.record.scans.some((x) => x.status === 'done' && (x.finishedAt ?? 0) > since)
  const sites = sitesSeen(s.facts, (r) => r.at > since)
  const lead = leadOf(s.news, s.facts, ' this month')
  const total = st.deleted + st.pagesGone
  const l: Lead | null = lead && downOf(s.news) && !/^\d+ down$/.test(lead.subject) ? { ...lead, headline: [lead.headline[0], `${total} since ${new Date(startedAt).toLocaleDateString('en-US', { month: 'long', timeZone: s.tz })}.`] } : lead
  const next = s.dates[0]
  const open: UpdateLine[] = [
    ...(st.waiting ? [{ n: st.waiting, text: `${st.waiting === 1 ? 'answer' : 'answers'} due${next ? `, the next on ${dayName(next.day, s.today)}` : ''}` }] : []),
    ...(st.overdue ? [{ n: st.overdue, text: 'past the date we gave' }] : []),
    ...(st.unable ? [{ n: st.unable, text: 'we could not finish' }] : []),
  ]
  const done: UpdateLine[] = [
    ...(sites.searched ? [{ n: sites.searched, text: `people-search ${sites.searched === 1 ? 'site' : 'sites'} searched again` }] : []),
    ...(sites.turnedAway ? [{ n: sites.turnedAway, text: 'turned us away' }] : []),
    ...newsLines(s.news, 'you'),
  ]
  const build = (x: Lead, intro: string) =>
    message('month', x.subject, x.headline, intro, {
      sections: [...section('This month', done), ...cardsSection(s), ...section('Still open', open), ...othersSections(s.others, s)],
      paragraphs: [...backParagraphs(s), ...(s.held ? [heldNote] : []), ...resumed(s)],
      button: { label: 'See the month', path: PROGRESS_PATH },
      marks: s.facts.firstAt != null ? s.facts.marks : null,
    })
  if (l) return build(l, 'This is your page as it stands this month.')
  const other = aboutOther(s, (x) => build(x, 'This is their page as it stands this month.'), ' this month')
  if (other) return other
  // Only what was searched, and only when a search finished: a quiet month without one says what is due instead.
  if (looked && sites.searched) return build({ subject: 'A quiet month. We looked.', headline: ['A quiet month.', 'We looked, and nothing came back.'] }, 'That is about the sites we could search.')
  if (!open.length && !(s.nextSearchAt != null && s.nextSearchAt > s.now)) return null
  return build({ subject: 'A quiet month', headline: ['A quiet month.', open.length ? 'Here is what is due.' : 'Here is what is next.'] }, open.length ? 'Nothing new came in, and this is what we are waiting for.' : `The next search is planned around ${dayOf(s.nextSearchAt!, s)}.`)
}

/** Everything over a stretch of time, from the record itself: a yearly round reopens requests, so states alone undercount. */
export interface Span {
  letters: number
  forms: number
  answered: number
  /** Companies that wrote that they deleted the data, or that the person recorded as having said so. */
  deleted: number
  noRecord: number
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
    noRecord: refs([...replies.filter((r) => r.kind === 'no_record'), ...closed('no_record')]).size,
    gone: f.pages.filter((l) => l.status === 'removed' && l.removedAt != null && l.removedAt >= from && l.removedAt <= to).length,
    back: back.size,
    backGone: f.pages.filter((l) => back.has(l.id) && l.status === 'removed').length,
    idRefused: refs(within(f.record.letters).filter((l) => l.letter === 'refuse_id')).size,
  }
}

/** `monthly`: the pace they chose goes over to one message a month from here. */
export function ninetyDays(s: Scene, monthly = false): UpdateMessage {
  const st = s.facts.standing
  const first = s.facts.firstAt!
  const span = spanOf(s.facts, 0, s.now)
  // The pages of the first weeks, without the ones the person said are not theirs.
  const early = s.facts.pages.filter((l) => l.firstSeenAt <= first + 7 * 86_400_000).length
  const last = s.dates.at(-1)
  const none = !span.deleted && !st.pagesGone
  const next = s.dates[0]
  const day = (text: string, n: number, was = 0): UpdateLine => ({ n, was, text })
  return message('ninety_days', 'Your first 90 days', ['90 days.', none ? 'No deletion confirmed yet.' : 'Here is all of it.'], none ? 'That is not what we want to write.' : 'Every number has the letters and replies behind it in your account.', {
    paragraphs: [
      ...(none ? [`${st.written} were asked, ${st.answered} answered.${next ? ` The next ${plural(next.count, 'answer')} ${next.count === 1 ? 'is' : 'are'} due by ${dayName(next.day, s.today)}.` : ''}`] : []),
      ...(st.waiting && last ? [`${plural(st.waiting, 'answer')} ${st.waiting === 1 ? 'is' : 'are'} still due, the last by ${dayName(last.day, s.today)}.`] : []),
      ...(s.removal && monthly ? ['From here we write once a month, and sooner when there is a result.'] : []),
    ],
    sections: [
      ...section('Day one and today', [day('Written to', st.written), day('Answered', st.answered), day('Say they deleted you', span.deleted), ...(early ? [day('Pages showing you', st.pagesUp, early)] : [])]),
      ...section('What did not work', [
        ...(st.noRecord ? [{ n: st.noRecord, text: `${st.noRecord === 1 ? 'says it' : 'say they'} found no record of you. We do not count that as a removal.` }] : []),
        ...(st.refused ? [{ n: st.refused, text: 'refused or stayed silent' }] : []),
        ...(st.unable ? [{ n: st.unable, text: 'we could not reach or finish' }] : []),
      ]),
      ...cardsSection(s),
      ...othersSections(s.others, s),
    ],
    button: { label: 'Open your report', path: `${PROGRESS_PATH}?report=ninety_days` },
    marks: s.facts.marks,
    before: { open: st.list, struck: 0, gone: 0, faint: 0, pagesUp: early, pagesGone: 0 },
  })
}

export function year(s: Scene, plan: { endsAt: number; renews: boolean }, from: number): UpdateMessage {
  const st = s.facts.standing
  const x = spanOf(s.facts, from, s.now)
  const end = dayOf(plan.endsAt, s)
  return message('year', 'Your year, in one page', ['One year.', `${plural(x.deleted, 'deletion')} by their word, ${plural(x.gone, 'page')} gone.`], 'The whole year, month by month, is in your account.', {
    sections: [
      ...section('The year', [
        { n: x.letters + x.forms, text: 'letters and forms sent in your name' },
        ...(x.answered ? [{ n: x.answered, text: x.answered === 1 ? 'company answered' : 'companies answered' }] : []),
        ...(x.deleted ? [{ n: x.deleted, text: x.deleted === 1 ? 'says it deleted you' : 'say they deleted you' }] : []),
        ...(x.gone ? [{ n: x.gone, text: x.gone === 1 ? 'page we checked is gone' : 'pages we checked are gone' }] : []),
        ...(x.back ? [{ n: x.back, text: `came back, and ${x.backGone} of those ${x.backGone === 1 ? 'is' : 'are'} gone again` }] : []),
        ...(x.idRefused ? [{ n: x.idRefused, text: 'asked for your ID. None got it.' }] : []),
      ]),
      ...section('Still open', [...(st.waiting ? [{ n: st.waiting, text: st.waiting === 1 ? 'answer due' : 'answers due' }] : []), ...(st.unable ? [{ n: st.unable, text: 'we could not finish' }] : [])]),
      ...section('Your plan', [say(plan.renews ? `It renews on ${end}. If you want to stop, turn it off before then in Settings. Everything here stays yours to download.` : `It ends on ${end}. After that we send nothing new. Replies that still arrive are filed.`)]),
      ...othersSections(s.others, s),
    ],
    button: { label: 'Open your year', path: `${PROGRESS_PATH}?report=year` },
    marks: s.facts.marks,
    before: { open: st.list, struck: 0, gone: 0, faint: 0, pagesUp: st.pages, pagesGone: 0 },
  })
}

export type OurCause = 'hold' | 'limit' | 'browser'
export const OURS_AGAIN: Record<OurCause, string> = { hold: 'Letters are going out again.', limit: 'The part of the work that was waiting has started again.', browser: 'Web forms are being filled in again.' }

export function ours(s: Scene, cause: OurCause, waiting: number): UpdateMessage {
  const text = {
    hold: [`Sending is on hold for everybody. ${plural(waiting, 'company', 'companies')} still to write to, and those letters go out by themselves.`],
    limit: ['Your plan reached its limit for reading replies and filling in forms. Letters and dates carry on. The rest starts again by itself.'],
    browser: [`The part that fills in web forms is down. ${plural(waiting, 'form')} ${waiting === 1 ? 'is' : 'are'} waiting. We try again every day.`],
  }[cause]
  return message('ours', 'Something is slow on our side', ['Part of the work is waiting.', 'You should hear it from us.'], 'You do not need to do anything.', { paragraphs: text, sections: nextDate(s), button: { label: 'See what is waiting', path: PROGRESS_PATH } })
}

/** A result for letters sent before the plan ended. */
export function lateAnswer(s: Scene): UpdateMessage {
  const n = s.news
  const st = s.facts.standing
  return message('late_answer', 'An answer still came', ['An answer still came.', 'We kept it for you.'], 'It is about letters sent while you had a plan.', {
    sections: section('Since we last wrote', newsLines({ ...n, letters: 0, forms: 0, answered: [], answeredCompanies: 0, idRefused: 0, pushedBack: 0, filed: [], optedOut: [], noRecord: [], back: [] }, 'you')),
    paragraphs: [`Nothing new is being sent.${st.waiting ? ` ${plural(st.waiting, 'answer')} ${st.waiting === 1 ? 'is' : 'are'} still open, and we file those too.` : ''}`],
    button: { label: n.deleted.length ? 'Read it' : 'See which one', path: PROGRESS_PATH },
    marks: s.facts.marks,
  })
}
