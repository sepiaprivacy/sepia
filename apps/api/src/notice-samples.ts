// Every update, filled with made-up numbers: to look at them, and for a test that reads them all. The companies, pages
// and people behind the numbers do not exist. The words come from the same functions a customer's email is written with.

import type { UpdateMessage } from '@sepia/contracts'
import type { ReplyKind, RequestState } from '@sepia/core'
import type { ListingRecord, ProgressRecord } from '@sepia/db'
import * as account from './account-words.ts'
import type { AccountMail } from './notice-email.ts'
import { answerDates, factsOf, newsOf } from './notice-facts.ts'
import * as words from './notice-words.ts'
import { localTime } from './time-zone.ts'

const DAY = 86_400_000
const TZ = 'America/New_York'
const START = Date.parse('2027-02-03T15:00:00Z')

/** `day` days after the first letters, with this many companies in each state. */
function moment(day: number, o: { counts: Partial<Record<RequestState, number>>; closed?: number; letters?: number; pages?: number; pagesGone?: number; news?: { deleted?: number; answered?: number; letters?: number; gone?: number; back?: number; reminders?: number; notices?: number; id?: number; no?: number }; scan?: boolean }, over: Partial<words.Scene> = {}): words.Scene {
  const now = START + day * DAY
  const recent = now - 3_600_000
  const old = START + 1000
  const n = o.news ?? {}
  const requests: ProgressRecord['requests'] = []
  for (const [state, count] of Object.entries(o.counts) as [RequestState, number][]) {
    for (let i = 0; i < count; i++) {
      const closed = ['deleted', 'no_record', 'opted_out'].includes(state)
      const fresh = state === 'deleted' ? i < (n.deleted ?? 0) : state === 'no_record' ? i < (n.no ?? 0) : false
      requests.push({ ref: `${state}-${i}`, brokerId: `made-up-${state}-${i}`, state, channel: 'email', sentAt: state === 'draft' ? null : old, dueAt: closed || state === 'draft' ? null : START + (45 + (i % 30)) * DAY, closedAt: closed ? (fresh ? recent : old) : null, stuckReason: null, updatedAt: old })
    }
  }
  const open = requests.filter((r) => r.state === 'sent')
  const take = (count: number | undefined) => open.slice(0, count ?? 0)
  const reply = (ref: string, kind: ReplyKind, at: number) => ({ id: `m-${ref}`, ref, kind, at, receivedAt: at })
  const pages = Array.from({ length: o.pages ?? 0 }, (_, i) => ({ id: `page-${i}`, siteId: 'made-up', verdict: 'match', approved: true, status: i < (o.pagesGone ?? 0) ? 'removed' : i === (o.pages ?? 0) - 1 && n.back ? 'reappeared' : 'submitted', removedAt: i < (o.pagesGone ?? 0) ? (i < (n.gone ?? 0) ? recent : old) : null, firstSeenAt: START - DAY, screenshotKey: 'x' })) as unknown as ListingRecord[]
  const record: ProgressRecord = {
    requests,
    letters: [
      ...requests.filter((r) => r.sentAt != null).map((r, i, all) => ({ ref: r.ref, at: i >= all.length - (n.letters ?? 0) ? recent : old, letter: 'request' as const })),
      ...take(n.reminders).map((r) => ({ ref: r.ref, at: recent, letter: 'reminder' as const })),
      ...take(n.notices).map((r) => ({ ref: r.ref, at: recent, letter: 'final_notice' as const })),
      ...take(n.id).map((r) => ({ ref: r.ref, at: recent, letter: 'refuse_id' as const })),
    ].sort((a, b) => a.at - b.at),
    delivered: [],
    replies: [...requests.filter((r) => r.closedAt != null).map((r) => reply(r.ref, r.state as ReplyKind, r.closedAt!)), ...take(n.answered).map((r) => reply(r.ref, 'acknowledged', recent))],
    forms: [],
    optOuts: n.back ? [{ listingId: `page-${(o.pages ?? 0) - 1}`, at: recent + 1000 }] : [],
    back: n.back ? [{ id: 'e', listingId: `page-${(o.pages ?? 0) - 1}`, at: recent }] : [],
    scans: o.scan ? [{ id: 's', trigger: 'scheduled', status: 'done', sitesTotal: 14, sitesSearched: 14, startedAt: recent, finishedAt: recent }] : [],
    sites: o.scan ? Array.from({ length: 14 }, (_, i) => ({ siteId: `site-${i}`, scanId: 's', outcome: i < 11 ? 'none' : 'blocked', at: recent })) : [],
    complaints: [],
    trouble: { limit: null, browser: null },
  }
  const facts = factsOf(record, pages, now)
  return { now, today: localTime(now, TZ).day, tz: TZ, facts, news: newsOf(facts, [], recent - 1000, now), dates: answerDates(facts, now, TZ), others: [], cards: null, held: false, removal: true, nextSearchAt: now + 12 * DAY, before: true, ...over }
}

export function samples(): { name: string; message: UpdateMessage }[] {
  const first = moment(0, { counts: { sent: 20, draft: 662 }, pages: 17 })
  const cards = { confirm: 3, questions: 1, packets: 0, all: 4 }
  const later = moment(63, { counts: { sent: 380, deleted: 88, no_record: 41, opted_out: 9, refused: 6, stuck: 26, draft: 132 }, pages: 17, pagesGone: 8, news: { deleted: 9, answered: 22, gone: 2, id: 1 } })
  const all: [string, UpdateMessage | null][] = [
    ['02-welcome', words.welcome(14)],
    ['03-half-way', words.halfWay('authorize')],
    ['04-audit-ready', words.auditReady({ searched: 12, turnedAway: 2, pages: 17, possible: 4, pictures: true, nothingSent: true })],
    ['04-audit-ready-nothing', words.auditReady({ searched: 14, turnedAway: 0, pages: 0, possible: 0, pictures: false, nothingSent: true })],
    ['04-audit-ready-turned-away', words.auditReady({ searched: 0, turnedAway: 14, pages: 0, possible: 0, pictures: false, nothingSent: true })],
    ['05-day-one', words.dayOne(first, { sent: 20, accepted: 18, perDay: 20, byLetter: 662, signedAt: START - DAY })],
    ['06-not-yet', words.notYet(682)],
    ['07-note-letters', words.note(moment(2, { counts: { sent: 60, draft: 622 }, pages: 17, news: { letters: 20 } }))],
    ['07-note-answers', words.note(moment(9, { counts: { sent: 200, draft: 482 }, pages: 17, news: { letters: 20, answered: 3 } }))],
    ['07-note-id', words.note(moment(5, { counts: { sent: 100, draft: 582 }, pages: 17, news: { id: 1, letters: 20 } }))],
    ['08-first-answer', words.firstAnswer(moment(1, { counts: { sent: 40, draft: 642 }, pages: 17, news: { answered: 1 } }, { news: moment(1, { counts: {} }).news }), 'answered the same day', 'sent-0')],
    ['09-first-deletion', words.firstDeletion(moment(6, { counts: { sent: 119, deleted: 1, draft: 562 }, pages: 17, news: { deleted: 1 } }, { news: moment(6, { counts: {} }).news }), 'deleted-0')],
    ['10-first-gone', words.pageGone(moment(12, { counts: { sent: 238, deleted: 2, draft: 442 }, pages: 17, pagesGone: 1 }), { checkedAt: START + 12 * DAY, last: false, picture: true, seenAt: START - DAY })],
    ['10-last-gone', words.pageGone(moment(80, { counts: { sent: 400, deleted: 200, draft: 0 }, pages: 17, pagesGone: 17 }), { checkedAt: START + 80 * DAY, last: true, picture: true, seenAt: START - DAY })],
    ['11-came-back', words.note(moment(50, { counts: { sent: 500, deleted: 60, draft: 122 }, pages: 17, pagesGone: 9, news: { back: 1 } }))],
    ['12-needs-you', words.needsYou({ ...later, cards }, 0, { running: true, auditOnly: false, whose: 'own' })],
    ['12-needs-you-last', words.needsYou({ ...later, cards }, 2, { running: true, auditOnly: false, whose: 'own' })],
    ['13-week', words.week(later, 'news')],
    ['14-quiet-week', words.week(moment(21, { counts: { sent: 420, deleted: 4, draft: 258 }, pages: 17 }), 'news')],
    ['15-dates', words.week(moment(49, { counts: { sent: 560, deleted: 60, no_record: 20, stuck: 12, draft: 30 }, pages: 17, news: { reminders: 84, answered: 5 } }), 'dates')],
    ['15-notices', words.week(moment(63, { counts: { sent: 480, deleted: 120, no_record: 40, stuck: 12, draft: 30 }, pages: 17, news: { notices: 41 } }), 'notices')],
    ['16-packet', words.needsYou({ ...later, cards: { confirm: 0, questions: 0, packets: 1, all: 1 } }, 0, { running: true, auditOnly: false, whose: 'own' })],
    ['17-month', words.month(moment(150, { counts: { sent: 60, deleted: 420, no_record: 90, opted_out: 30, refused: 40, stuck: 42 }, pages: 17, pagesGone: 15, news: { deleted: 6, answered: 8 }, scan: true }), START + 120 * DAY, START)],
    ['17-month-quiet', words.month(moment(30, { counts: { sent: 60, deleted: 420, no_record: 90, opted_out: 30, refused: 40, stuck: 42 }, pages: 17, pagesGone: 15, scan: true }), START + 5 * DAY, START)],
    ['18-ninety-days', words.ninetyDays(moment(70, { counts: { sent: 280, deleted: 208, no_record: 64, opted_out: 30, refused: 40, stuck: 60 }, pages: 17, pagesGone: 13 }), true)],
    ['18-ninety-days-nothing', words.ninetyDays(moment(40, { counts: { sent: 630, no_record: 12, stuck: 40 }, pages: 17 }))],
    ['19-year', words.year(moment(335, { counts: { sent: 20, deleted: 470, no_record: 80, opted_out: 30, refused: 40, stuck: 42 }, pages: 17, pagesGone: 16 }), { endsAt: START + 365 * DAY, renews: true }, START)],
    ['20-ours', words.ours(moment(20, { counts: { sent: 300, draft: 382 } }), 'hold', 382)],
    ['21-someone-you-manage', words.week({ ...later, others: [{ ...moment(63, { counts: { sent: 90, deleted: 12, draft: 20 }, news: { deleted: 2, answered: 3 } }), profileId: 'x', added: 'added March 3' }] }, 'news')],
    ['23-late-answer', words.lateAnswer(moment(60, { counts: { sent: 19, deleted: 21 }, news: { deleted: 1 } }, { removal: false }))],
  ]
  return all.flatMap(([name, message]) => (message ? [{ name, message }] : []))
}

/** Account email, the same way: signing in, addresses, invitations, security, plans, goodbye. Nobody in it exists. */
export function accountSamples(appUrl: string): { name: string; mail: AccountMail }[] {
  const when = 'February 9, 2027 at 10:04 AM (Eastern Time)'
  const url = `${appUrl}/plan`
  const record = { written: 682, list: 682, deleted: 208, pages: 17, pagesGone: 13, waiting: 36 }
  return [
    { name: '01-sign-in', mail: account.signInMail({ url: `${appUrl}/auth/open?token=made-up`, minutes: 15 }) },
    { name: '01-confirm-address', mail: account.confirmMail(`${appUrl}/made-up`) },
    { name: '01-not-today', mail: account.notTodayMail('Too many new accounts were started from your network today.') },
    { name: '22-plan-renews', mail: account.renewsMail({ day: 'March 15', url }) },
    { name: '22-plan-ends', mail: account.endsMail({ day: 'March 15', waiting: 36, url }) },
    { name: '22-plan-cancelled', mail: account.cancelledMail({ day: 'March 15, 2027', url }) },
    { name: '22-plan-ended', mail: account.endedMail({ moved: false, what: null, record, next: 'To carry on with removal, choose a plan in the app.', button: 'Open your plan', url }) },
    { name: '22-card-failed', mail: account.cardMail({ fix: 'Update it in the App Store; your plan stays on until 2027-03-15.', until: 'March 15, 2027', url }) },
    { name: '22-place-ended', mail: account.placeEndedMail({ what: 'The plan that covered you has ended.', then: 'Your agent sends nothing new. Requests already sent keep their place, and what brokers answer is still filed.', url: `${appUrl}/home` }) },
    { name: '24-invitation', mail: account.invitationMail({ inviter: 'Sam Example', url: `${appUrl}/invite?token=made-up` }) },
    { name: '24-private-link', mail: account.viewLinkMail({ manager: 'Sam Example', days: 30, url: `${appUrl}/shared?token=made-up` }) },
    { name: '25-new-sign-in', mail: account.newSignInMail({ device: 'Safari on iPhone', when, appUrl }) },
    { name: '25-downloaded', mail: account.downloadedMail({ dependent: false, when, appUrl }) },
    { name: '25-name-changed', mail: account.changedMail({ what: 'name_changed', own: true, when, appUrl }) },
    { name: '25-stopped-by-person', mail: account.changedMail({ what: 'stopped_by_person', own: false, when, appUrl }) },
    { name: '26-goodbye', mail: account.goodbyeMail({ backupDays: 35, subscription: null }) },
    { name: '26-goodbye-subscription', mail: account.goodbyeMail({ backupDays: 35, subscription: { message: 'Your subscription is not canceled by this. Cancel it in the App Store, or it will renew.', url: 'https://apps.apple.com/account/subscriptions' } }) },
  ]
}
