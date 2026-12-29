// Every update there is, from one made-up customer at the day each is written (notice-story.ts): to look at them, and for a
// test that reads them all. The words come from the same functions a customer's email is written with. What does not
// happen to that one person (nothing found, nobody answers, sending stopped) is written from a second one.

import type { UpdateKind, UpdateMessage } from '@sepia/contracts'
import * as account from './account-words.ts'
import type { AccountMail } from './notice-email.ts'
import { person, sceneAt, START, story } from './notice-story.ts'
import * as words from './notice-words.ts'

const DAY = 86_400_000

let all: { name: string; message: UpdateMessage }[] | null = null
export function samples(): { name: string; message: UpdateMessage }[] {
  if (all) return all
  const p = person()
  const told = story(p, { days: 340 })
  /** From that person's year, as it was decided and written there. */
  const real = (kind: UpdateKind, subject = /./): UpdateMessage => {
    const m = told.find((t) => t.message.kind === kind && subject.test(t.message.subject))
    if (!m) throw new Error(`the story has no ${kind} ${subject}`)
    return m.message
  }
  const silent = person({ kind: 'silent' })
  const child = person({ list: 120, formOnly: 5, pages: 0, start: START + 28 * DAY, salt: 2 })
  const later = sceneAt(p, 63, 56)
  const cards = { confirm: 3, questions: 1, packets: 0, all: 4 }
  const own = { running: true, auditOnly: false, whose: 'own' as const }
  const late = sceneAt(p, 60, 53, { removal: false })
  const answers = [3, 4, 5, 8, 9, 10, 11, 12].map((d) => words.note({ ...sceneAt(silent, d, d - 1) })).find((m) => m && /answers came in/.test(m.subject)) ?? null
  const list: [string, UpdateMessage | null][] = [
    ['02-welcome', words.welcome(14)],
    ['03-half-way', words.halfWay('authorize')],
    ['04-audit-ready', real('audit_ready')],
    ['04-audit-ready-nothing', words.auditReady({ searched: 14, pages: 0, possible: 0, pictures: false, nothingSent: true })],
    ['04-audit-ready-shut', words.auditReady({ searched: 0, humanCheck: 9, wantsFirst: 3, refused: 2, pages: 0, possible: 0, pictures: false, nothingSent: true })],
    ['05-day-one', real('day_one')],
    ['06-not-yet', words.notYet(652)],
    ['07-note-letters', real('note', /written to$/)],
    ['07-note-answers', answers],
    ['07-note-id', real('note', /asked for your ID/)],
    ['07-note-down', real('note', /down so far$/)],
    ['08-first-answer', real('first_answer')],
    ['09-first-deletion', real('first_deletion')],
    ['10-first-gone', real('first_gone')],
    ['10-last-gone', real('last_gone')],
    ['11-came-back', real('note', /came back$/)],
    ['12-needs-you', words.needsYou({ ...later, cards }, 0, own)],
    ['12-needs-you-last', words.needsYou({ ...later, cards }, 2, own)],
    ['13-week', words.week(sceneAt(p, 70, 63), 'news')],
    ['13-week-milestone', real('week', /^\d+ down$/)],
    ['14-quiet-week', words.week(sceneAt(silent, 42, 41), 'news')],
    ['15-dates', real('week', /^Time is up/)],
    ['15-notices', real('week', /final notices/)],
    ['16-packet', real('needs_you', /complaint/)],
    ['17-month', words.month(sceneAt(p, 119, 91), START + 91 * DAY, START)],
    ['17-month-quiet', words.month(sceneAt(p, 329, 310), START + 303 * DAY, START)],
    ['18-ninety-days', real('ninety_days')],
    ['18-ninety-days-nothing', words.ninetyDays(sceneAt(silent, 90, 84), true)],
    ['19-year', real('year')],
    ['20-ours', words.ours(sceneAt(p, 20, 14), 'hold', sceneAt(p, 20, 14).facts.standing.toWrite, START + 17 * DAY)],
    ['21-someone-you-manage', words.week({ ...sceneAt(silent, 42, 41), others: [{ ...sceneAt(child, 42, 35), profileId: 'x', added: 'added March 3' }] }, 'news')],
    ['23-late-answer', words.lateAnswer({ ...late, news: { ...late.news, deleted: late.news.deleted.slice(0, 1), gone: [] } })],
  ]
  return (all = list.flatMap(([name, message]) => (message ? [{ name, message }] : [])))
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
    { name: '22-plan-renews', mail: account.renewsMail({ day: 'February 3, 2028', url }) },
    { name: '22-plan-ends', mail: account.endsMail({ day: 'February 3, 2028', waiting: 36, url }) },
    { name: '22-plan-cancelled', mail: account.cancelledMail({ day: 'February 3, 2028', url }) },
    { name: '22-plan-ended', mail: account.endedMail({ moved: false, what: null, record, next: 'To carry on with removal, choose a plan in the app.', button: 'Open your plan', url }) },
    { name: '22-card-failed', mail: account.cardMail({ where: 'in the App Store', until: 'February 3, 2028', url }) },
    { name: '22-place-ended', mail: account.placeEndedMail({ what: 'The plan that covered you has ended.', then: 'Answers to letters already sent are still filed for you.', url: `${appUrl}/home` }) },
    { name: '24-invitation', mail: account.invitationMail({ inviter: 'Sam Example', url: `${appUrl}/invite?token=made-up` }) },
    { name: '24-private-link', mail: account.viewLinkMail({ manager: 'Sam Example', days: 30, url: `${appUrl}/shared?token=made-up` }) },
    { name: '25-new-sign-in', mail: account.newSignInMail({ device: 'Safari on iPhone', when, appUrl }) },
    { name: '25-downloaded', mail: account.downloadedMail({ dependent: false, when, appUrl }) },
    { name: '25-name-changed', mail: account.changedMail({ what: 'name_changed', own: true, when, appUrl }) },
    { name: '25-stopped-by-person', mail: account.changedMail({ what: 'stopped_by_person', own: false, when, appUrl }) },
    { name: '26-goodbye', mail: account.goodbyeMail({ backupDays: 30, subscription: null }) },
    { name: '26-goodbye-subscription', mail: account.goodbyeMail({ backupDays: 30, subscription: { message: 'Your subscription is not canceled by this. Cancel it in the App Store, or it will renew.', url: 'https://apps.apple.com/account/subscriptions' } }) },
  ]
}
