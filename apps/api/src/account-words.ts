// What account email says: signing in, addresses, invitations, security, plans, goodbye. Pure functions, so that the
// preview command (`updates samples`) shows exactly what is sent. The layout is `accountMail` in notice-email.ts.
//
// The subject, the headline and the first sentence show on a locked phone: they name nobody, no place and no company. No
// removal results and no offers here.

import { SUPPORT, type AccountMail } from './notice-email.ts'

const ASKED = 'You get this because somebody asked to sign in with this address.'
const SECURITY = 'This email is about the security of your account, so it always comes.'
const PLAN = 'This email is about your plan, so it always comes.'
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// ───────────── signing in, addresses, invitations ─────────────

export const signInMail = (o: { url: string; minutes: number }): AccountMail => ({
  subject: 'Your sign-in link',
  headline: ['Come on in.', 'This link signs you in once.'],
  intro: `It works for ${o.minutes} minutes and only once.`,
  button: { label: 'Sign in', url: o.url },
  after: ['If you did not ask for it, ignore this email and nothing happens.'],
  why: ASKED,
})

export const notTodayMail = (text: string): AccountMail => ({
  subject: 'We could not start your account today',
  headline: ['Not today.', 'Try again tomorrow.'],
  intro: text,
  paragraphs: ['A different network also works, for example mobile data instead of Wi-Fi.', 'If you did not ask for this, ignore this email.'],
  why: ASKED,
})

export const confirmMail = (url: string): AccountMail => ({
  subject: 'Confirm this address',
  headline: ['Is this yours?', 'Confirm this address.'],
  intro: 'One press, and we know it is you.',
  paragraphs: ['Data brokers may know you by this address. Once you confirm it, letters can ask them to delete it too.'],
  button: { label: 'Confirm', url },
  after: ['If you did not ask for this, ignore this email.'],
  why: 'You get this because somebody added this address to their account.',
})

export const invitationMail = (o: { inviter: string | null; url: string }): AccountMail => ({
  // Who asks is not in the subject or the first line: those show on a locked phone.
  subject: 'You have an invitation',
  headline: ['You have an invitation.', 'Nothing starts without you.'],
  intro: 'There is a place for you on a Sepia Privacy plan. Sepia writes to data brokers and asks them to delete what they hold about you.',
  paragraphs: [
    `${o.inviter ?? 'Somebody you know'} asked us to send you this.`,
    `Your letters, replies and pages stay yours. ${o.inviter ?? 'Whoever invited you'} sees totals only.`,
    'You can sign in or make an account with any email address. The link works once, for 7 days. If you do not know who asked, ignore this email.',
  ],
  button: { label: 'Read the invitation', url: o.url },
  why: 'You get this because somebody gave us this address to invite you.',
})

export const viewLinkMail = (o: { manager: string | null; days: number; url: string }): AccountMail => ({
  subject: 'What is done in your name',
  headline: ['What is done in your name.', 'You can stop it.'],
  intro: 'Sepia Privacy asks data brokers to delete your personal data. This private link shows what has been done.',
  paragraphs: [
    `${o.manager ?? 'Someone who looks after your affairs'} set this up and says you agreed to it.`,
    `The link works for ${o.days} days and needs no account. Anyone who has it can see the same page, so keep it to yourself.`,
    'If you did not agree to this, open the link and choose "Stop everything", or write to us.',
  ],
  button: { label: 'See what was done', url: o.url },
  why: 'You get this because somebody who looks after your affairs gave us this address.',
})

// ───────────── security ─────────────

const IF_NOT = `If it was not you: open Settings, choose "Sign out everywhere else", then write to ${SUPPORT}.`
interface Security {
  /** The time, with its zone written out. */
  when: string
  appUrl: string
}
const settings = (appUrl: string) => ({ label: 'Open settings', url: `${appUrl}/settings` })

export const newSignInMail = (o: Security & { device: string }): AccountMail => ({
  subject: 'New sign-in to your account',
  headline: ['A new sign-in.', 'Was this you?'],
  intro: 'If it was, there is nothing to do.',
  receipt: [['Device', o.device], ['When', o.when]],
  paragraphs: [IF_NOT],
  button: settings(o.appUrl),
  why: SECURITY,
})

export const downloadedMail = (o: Security & { dependent: boolean }): AccountMail => ({
  subject: 'Your data was downloaded',
  headline: ['Your data was downloaded.', 'Was this you?'],
  intro: 'If it was, there is nothing to do.',
  receipt: [['What', o.dependent ? 'The data Sepia holds for someone you manage' : 'Everything Sepia holds for you'], ['When', o.when]],
  paragraphs: [IF_NOT],
  button: settings(o.appUrl),
  why: SECURITY,
})

export type AccountChange = 'authorization_revoked' | 'name_changed' | 'stopped_by_person' | 'allowed_by_person'
const CHANGES: Record<AccountChange, [subject: string, then: string, text: string]> = {
  authorization_revoked: ['An authorization was withdrawn', 'Nothing new is sent.', 'Nothing more is sent or submitted until a new one is signed in Settings.'],
  name_changed: ['A name was changed', 'Letters use the new one.', 'It is the legal name letters are written in. Letters sent from now on use the new one.'],
  stopped_by_person: ['Work was stopped for someone you manage', 'They asked for it.', 'They used their private link to stop everything done in their name. The authorization signed for them is withdrawn and nothing more is sent. It cannot be signed again or resumed until they allow it themselves, from their own link.'],
  allowed_by_person: ['Someone you manage allowed the work again', 'It needs a new signature.', 'They used their private link. Nothing is sent until the authorization is signed for them again in Settings.'],
}
export function changedMail(o: Security & { what: AccountChange; own: boolean }): AccountMail {
  const [subject, then, text] = CHANGES[o.what]
  return { subject, headline: [`${subject}.`, then], intro: `${o.when}${o.own ? '' : ', for someone you manage'}.`, paragraphs: [text, IF_NOT], button: settings(o.appUrl), why: SECURITY }
}

// ───────────── the plan ─────────────

const plan = (url: string, label = 'Open your plan') => ({ label, url })

export const renewsMail = (o: { day: string; url: string }): AccountMail => ({
  subject: `Your plan renews on ${o.day}`,
  headline: [`Your plan renews on ${o.day}.`, 'The work carries on as it is.'],
  intro: 'If you want to stop, turn renewal off before then.',
  button: plan(o.url),
  why: PLAN,
  discreet: { text: `Your plan renews on ${o.day}. If you want to stop, turn renewal off before then.` },
})

export const endsMail = (o: { day: string; waiting: number; url: string }): AccountMail => ({
  subject: `Your plan ends on ${o.day}`,
  headline: [`Your plan ends on ${o.day}.`, o.waiting ? `${plural(o.waiting, 'answer is', 'answers are')} still due.` : 'Your record stays yours.'],
  intro: 'We keep working until then.',
  paragraphs: ['After that nothing new is sent. Replies that still arrive are filed for you, and everything stays yours to read and download.'],
  button: plan(o.url),
  why: PLAN,
  discreet: { text: `Your plan ends on ${o.day}.` },
})

export const cancelledMail = (o: { day: string; url: string }): AccountMail => ({
  subject: 'Your plan will not renew',
  headline: ['Your plan will not renew.', `It runs until ${o.day}.`],
  intro: 'We keep working until then.',
  paragraphs: ['After that nothing new is sent, and replies that still arrive are filed for you. Everything stays yours to read and download.'],
  button: plan(o.url),
  why: PLAN,
})

export interface PlanRecord {
  written: number
  list: number
  deleted: number
  pages: number
  pagesGone: number
  waiting: number
}
/** `what`: why it ended, when there is more to say than that it did. `next`: how to go on. */
export const endedMail = (o: { moved: boolean; what: string | null; record: PlanRecord; next: string; button: string; url: string }): AccountMail => ({
  subject: o.moved ? 'Your plan was moved' : 'Your plan has ended',
  headline: [o.moved ? 'Your plan was moved.' : 'Your plan has ended.', 'Your record stays.'],
  intro: 'Nothing new is sent from here on.',
  // What was done until now, counted from the requests. Nothing when nothing was ever sent.
  record: o.record.written
    ? [
        { n: o.record.written, of: o.record.list, text: 'written to' },
        ...(o.record.deleted ? [{ n: o.record.deleted, ...(o.record.deleted <= o.record.written ? { of: o.record.written } : {}), text: o.record.deleted === 1 ? 'says it deleted you' : 'say they deleted you' }] : []),
        ...(o.record.pagesGone ? [{ n: o.record.pagesGone, of: o.record.pages, text: o.record.pagesGone === 1 ? 'page we checked is gone' : 'pages we checked are gone' }] : []),
        ...(o.record.waiting ? [{ n: o.record.waiting, text: o.record.waiting === 1 ? 'answer is still due' : 'answers are still due' }] : []),
      ]
    : [],
  paragraphs: [
    ...(o.what ? [o.what] : []),
    'Answers to letters already sent are still filed for you. The free audit, your export and deletion all still work.',
    o.next,
  ],
  button: plan(o.url, o.button),
  why: PLAN,
})

/** `where`: "in the App Store", "on the web". `until`: the day the plan ends if the charge keeps failing, in words. */
export const cardMail = (o: { where: string; until: string | null; url: string }): AccountMail => ({
  subject: 'There is a problem with your plan',
  headline: ['Your card was not accepted.', o.until ? `The work carries on until ${o.until}.` : 'It is being tried again.'],
  intro: 'The charge for your plan did not go through.',
  paragraphs: [`Update your card ${o.where} and nothing changes.`, `If the charge still fails ${o.until ? `on ${o.until}` : 'after the last try'}, the plan ends and we send nothing new. Answers to letters already sent are still filed for you.`],
  button: plan(o.url, 'Update your card'),
  why: PLAN,
  discreet: { text: 'A charge for your plan did not go through. Update your card and nothing changes.' },
})

export const placeEndedMail = (o: { what: string; then: string; url: string }): AccountMail => ({
  subject: 'Your place on a shared plan has ended',
  headline: ['Your place on a shared plan has ended.', 'Your record stays yours.'],
  intro: 'Nothing new is sent from here on.',
  paragraphs: [`${o.what} Whoever owns your household manages that plan.`, `${o.then} Your account stays as it is. The free audit, your export and deletion all still work.`],
  button: { label: 'Open your account', url: o.url },
  why: PLAN,
})

export const goodbyeMail = (o: { backupDays: number; subscription: { message: string; url: string | null } | null }): AccountMail => ({
  subject: o.subscription ? 'Your account is deleted. Your subscription still needs canceling' : 'Your account is deleted',
  headline: ['You are gone from here too.', 'As it should be.'],
  intro: 'Your account and everything in it is deleted.',
  paragraphs: [
    `Backups that still hold a copy are overwritten within ${o.backupDays} days.`,
    'Companies that were written to may still act on those letters. We can no longer see their answers.',
    ...(o.subscription ? [o.subscription.message, 'We no longer hold your details, so we cannot cancel it for you.'] : []),
  ],
  button: o.subscription?.url ? { label: 'Cancel the subscription', url: o.subscription.url } : null,
  why: 'This is the last email you get from us.',
  // Nothing is left to sign in to, and signing in with this address would begin a new account.
  discreet: { text: 'Your account is closed. This is the last email.', last: true },
})
