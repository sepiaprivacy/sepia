// What the store reviewers' demo account holds (review.ts): a made-up person, her made-up child, and six weeks of made-up
// work with companies that do not exist (review-fixtures.ts). The letters are the product's own templates, so a reviewer
// reads the words Sepia really sends. The store screenshots are taken of this account too (apps/app/store/README.md).
//
// Written through the ordinary store, encrypted like anybody's data, with a clock that can be set to the past.

import { readFileSync } from 'node:fs'
import { ATTESTATION_TEXT, ATTESTATION_VERSION, LISTING_ANSWERS, type InboundMail } from '@sepia/contracts'
import { DAY, law, letter, newRef, newRequest, type LetterKind, type Profile, type ReplyKind, type Request, type RequestState } from '@sepia/core'
import { createCipher, createStore } from '@sepia/db'
import { randomCode } from './access-codes.ts'
import { AUTHORIZATION_VERSION, authorizationText, sha256 } from './authorization.ts'
import { REVIEW_BROKERS, REVIEW_SITES } from './review-fixtures.ts'
import { newReviewDependent, newReviewLogin, newReviewMailbox } from './review-ids.ts'
import type { Deps } from './wiring.ts'

const HOUR = 3_600_000
/** The plan is a free one from a code, as real accounts have it; a reviewer can still buy one over it. */
const PLAN_DAYS = 90
/** Room for one more than the two who are there, so a reviewer can add somebody, and buy a bigger or a smaller plan. */
const PLAN_PEOPLE = 3

const ADULT = { legalName: 'Jordan Kim', city: 'Oakland', region: 'CA', email: 'jordan.kim@example.com', birthYear: 1991 }
const CHILD = { legalName: 'Maya Kim', city: 'Oakland', region: 'CA' }

const picture = (name: 'listing' | 'opted-out') => readFileSync(new URL(`../assets/review-${name}.png`, import.meta.url)).toString('base64')

/** How one request went: when its first letter left (days ago), and what came after (days after that letter). */
interface Story {
  state: RequestState
  sent: number
  steps?: { after: number; reply?: { kind: ReplyKind; text: string }; answer?: LetterKind; says: string; kind: string }[]
  card?: boolean
}

const deleted = (sent: number, after: number): Story => ({
  state: 'deleted',
  sent,
  steps: [{ after, kind: 'reply_applied', says: 'says it deleted your data', reply: { kind: 'deleted', text: 'We have received your request. The personal information we held about you has been deleted from our systems, and you will not be added again.' } }],
})
const noRecord = (sent: number, after: number): Story => ({
  state: 'no_record',
  sent,
  steps: [{ after, kind: 'reply_applied', says: 'found no record of you', reply: { kind: 'no_record', text: 'We searched our records with the details in your letter and found no information about you.' } }],
})
const askedForId = (sent: number, closes: number | null): Story => ({
  state: closes === null ? 'answered' : 'deleted',
  sent,
  steps: [
    { after: 2, kind: 'reply_applied', says: 'asked for a copy of your ID', reply: { kind: 'wants_id', text: 'To process your request, please send a copy of your driver license.' }, answer: 'refuse_id' },
    ...(closes === null ? [] : [{ after: closes, kind: 'reply_applied', says: 'says it deleted your data', reply: { kind: 'deleted' as const, text: 'Thank you for your reply. A document is not needed. Your information has been deleted.' } }]),
  ],
})
const acknowledged = (sent: number): Story => ({
  state: 'acknowledged',
  sent,
  steps: [{ after: 1, kind: 'reply_applied', says: 'has your request and is working on it', reply: { kind: 'acknowledged', text: 'We have received your request and will answer within 45 days.' } }],
})
const sent = (days: number): Story => ({ state: 'sent', sent: days })

/** One for each company of REVIEW_BROKERS, in the same order; the rest are still waiting for their first letter. */
const ADULT_STORIES: readonly Story[] = [
  askedForId(33, 9), deleted(41, 6), deleted(41, 11), deleted(40, 4), deleted(39, 15), deleted(38, 8), deleted(36, 19), deleted(35, 12), deleted(34, 21), deleted(30, 16), deleted(29, 5), deleted(27, 22),
  noRecord(41, 3), noRecord(37, 7), noRecord(31, 10),
  { state: 'opted_out', sent: 32, steps: [{ after: 6, kind: 'reply_applied', says: 'opted you out of the sale of your data', reply: { kind: 'opted_out', text: 'You have been opted out of the sale and sharing of your personal information.' } }] },
  {
    state: 'acknowledged',
    sent: 20,
    card: true,
    steps: [{ after: 18, kind: 'reply_applied', says: 'replied, and your agent could not tell what the reply means', reply: { kind: 'unclear', text: 'Hello. Your ticket has been moved to our records team. The file under your name was closed on our side last week. Regards, the privacy desk.' } }],
  },
  askedForId(12, null), acknowledged(18), acknowledged(9), sent(16), sent(13), sent(8), sent(5), sent(2), sent(1),
]
const CHILD_STORIES: readonly Story[] = [deleted(24, 7), deleted(23, 10), noRecord(22, 5), acknowledged(14), sent(6), sent(3)]

export async function buildReviewAccount(deps: Deps, email: string): Promise<string> {
  const start = Date.now()
  let clock = start
  // The same database, key and files as everybody's, with its own clock, and with nobody told about what it writes.
  const store = createStore(deps.db, { cipher: createCipher(deps.env.encryptionKey), files: deps.files, now: () => clock })
  const at = (daysAgo: number, hour = 0) => (clock = Math.min(start - Math.round(daysAgo * DAY) + hour * HOUR, start))
  const id = newReviewLogin()

  at(44)
  // Fails when a real account has this address: its owner keeps it, and the reviewer is refused.
  await store.ensureUser({ id, email, name: null })
  try {
    await fill(id)
  } catch (err) {
    await store.deleteProfileFiles(id).catch(() => 0)
    await store.deleteProfile(id, { login: true, kind: 'account', tombstoneDays: 0 }).catch(() => null)
    throw err
  }
  return id

  async function fill(id: string) {
    await store.ensureCustomer(id)
    await store.updateCustomer(id, { legalName: ADULT.legalName, jurisdiction: 'us-ca', city: ADULT.city, region: ADULT.region, country: 'US' })
    await store.addVerifiedEmail(id, ADULT.email)
    await store.saveSearchHints(id, { birthYear: ADULT.birthYear, pastCities: [{ city: 'Fresno', region: 'CA' }] })
    await store.addEvent(id, { actor: 'user', kind: 'signed_in', ref: null, summary: 'You signed in for the first time.' })

    clock = start
    const code = randomCode()
    await store.createAccessCode({ code, label: 'store review', plan: 'sepia', people: PLAN_PEOPLE, days: PLAN_DAYS, maxUses: 1, redeemUntil: start + DAY })
    await store.redeemAccessCode({ code, userId: id, email })

    at(44)
    await sign(id, { legalName: ADULT.legalName, guardian: null })
    await work(id, { ...ADULT, agent: { signedAt: clock, signedBy: ADULT.legalName } }, ADULT_STORIES, REVIEW_BROKERS.length)
    await audit(id)

    at(25)
    const child = newReviewDependent()
    const household = await store.createHousehold({ name: 'The Kim household', plan: 'sepia', seats: PLAN_PEOPLE, ownerProfileId: id })
    await store.addDependent({ householdId: household.id, profileId: child, relationship: 'child', createdBy: id })
    await store.ensureCustomer(child)
    await store.saveAttestation({ profileId: child, byUserId: id, relationship: 'child', version: ATTESTATION_VERSION, text: ATTESTATION_TEXT.child, ip: null, at: clock })
    await store.updateCustomer(child, { legalName: CHILD.legalName, jurisdiction: 'us-ca', city: CHILD.city, region: CHILD.region, country: 'US' })
    await store.addEvent(child, { actor: 'user', kind: 'dependent_added', ref: null, summary: 'A parent or guardian added this profile and confirmed they may act for this child.', data: { attestedBy: id } })
    const guardian = { name: ADULT.legalName, relationship: 'child' as const }
    await sign(child, { legalName: CHILD.legalName, guardian }, id)
    await work(child, { ...CHILD, agent: { signedAt: clock, signedBy: ADULT.legalName, guardian } }, CHILD_STORIES, 14)
    clock = start
  }

  async function sign(profileId: string, who: { legalName: string; guardian: { name: string; relationship: 'child' } | null }, signer?: string) {
    const text = authorizationText({ legalName: who.legalName, jurisdiction: 'us-ca', guardian: who.guardian }, clock)
    const signedName = who.guardian?.name ?? who.legalName
    const extra = who.guardian ? { onBehalfOf: who.legalName, signedByUserId: signer!, relationship: who.guardian.relationship } : {}
    const record = { signedName, version: AUTHORIZATION_VERSION, ip: null, userAgent: null, text, textHash: sha256(text), ...extra }
    await store.updateCustomer(profileId, { authorization: { ...record, signedAt: clock }, mailbox: newReviewMailbox(deps.env.mailDomain), firstLettersApprovedAt: clock, status: 'active' })
    await store.addAuthorizationRecord(profileId, { kind: 'signed', ...record })
    await store.addEvent(profileId, { actor: 'user', kind: 'authorized', ref: null, summary: who.guardian ? `Signed by a guardian on this person's behalf (version ${AUTHORIZATION_VERSION}).` : `You signed the authorization (version ${AUTHORIZATION_VERSION}).`, ...(signer ? { data: { signedByUserId: signer } } : {}) })
    await store.addEvent(profileId, { actor: 'user', kind: 'approved', ref: null, summary: 'You approved the first letters. Your agent is starting.' })
  }

  /** The letters and replies of one profile, as the agent would have left them. */
  async function work(profileId: string, who: { legalName: string; city: string; region: string; email?: string; agent: NonNullable<Profile['agent']> }, stories: readonly Story[], companies: number) {
    const mailbox = (await store.getCustomer(profileId))!.mailbox!
    const profile: Profile = { legalName: who.legalName, replyTo: mailbox, knownEmails: who.email ? [who.email] : [], city: who.city, region: who.region, country: 'US', jurisdiction: 'us-ca', agent: who.agent }
    const days = law('us-ca').responseDays
    for (const [i, broker] of REVIEW_BROKERS.slice(0, companies).entries()) {
      const story = stories[i]
      const base = newRequest(newRef(), broker.id, 'us-ca', 'email')
      if (!story) {
        await store.saveRequest(profileId, base)
        continue
      }
      const ref = base.ref
      const post = async (kind: LetterKind, says: string, inReplyTo?: string) => {
        const l = letter({ kind, profile, broker, request: { ...base, state: 'sent', sentAt: clock }, now: clock })
        const messageId = `<${ref}.${kind}@${mailbox.split('@')[1]}>`
        await store.addMessage(profileId, { ref, direction: 'out', messageId, mail: { from: l.from, to: l.to, subject: l.subject, text: l.body, ...(inReplyTo ? { inReplyTo } : {}) } })
        await store.addEvent(profileId, { actor: 'agent', kind: 'letter_sent', ref, summary: `${broker.name}: ${says}` })
        return { messageId, subject: l.subject }
      }
      const sentAt = at(story.sent, 1 + (i % 5) * 0.2)
      const first = await post('request', 'sent the deletion request')
      let last = sentAt
      const answered: ReplyKind[] = []
      for (const [n, step] of (story.steps ?? []).entries()) {
        last = at(story.sent - step.after, 3 + (i % 7))
        if (!step.reply) continue
        const messageId = `<${ref}.${n}@${broker.domains[0]}>`
        const mail: InboundMail = { to: mailbox, from: broker.email!, subject: `Re: ${first.subject}`, text: step.reply.text, messageId, inReplyTo: first.messageId, references: [first.messageId], spf: 'pass', dkim: 'pass', receivedAt: clock, raw: '' }
        const stored = await store.addInbound(profileId, { mail, ref, authentic: true })
        await store.classifyMessage(profileId, stored.id, step.reply.kind, step.reply.text.split('. ')[0]!)
        await store.markHandled(profileId, stored.id)
        await store.addEvent(profileId, { actor: 'broker', kind: 'reply_applied', ref, summary: `${broker.name} ${step.says}` })
        if (step.answer) {
          clock += HOUR
          await post(step.answer, 'refused in writing to send an ID', messageId)
          answered.push(step.reply.kind)
        }
        if (story.card) {
          await store.addTask(profileId, { ref, kind: 'unclear_reply', title: `What does ${broker.name}'s reply mean?`, body: `${broker.name} replied and your agent could not tell what the reply means. Read it, then say what it says.`, options: ['They deleted my data'], messageId: stored.id }, { quiet: true })
        }
      }
      const request: Request = { ...base, state: story.state, sentAt, dueAt: sentAt + days * DAY, answered, deletionChased: false, ...(story.state === 'deleted' || story.state === 'no_record' ? { closedAt: last } : {}) }
      await store.saveRequest(profileId, request)
    }
    await store.setAgentRun(profileId, { lastRunAt: start - 5 * HOUR, nextRunAt: start + 19 * HOUR })
  }

  /** People-search: one listing proven gone, one opt-out sent, one that asks "Is this you?", and sites with nothing. */
  async function audit(profileId: string) {
    const shot = { listing: picture('listing'), optedOut: picture('opted-out') }
    const run = async (daysAgo: number, trigger: 'audit' | 'scheduled') => {
      at(daysAgo)
      const scanId = await store.createScan(profileId, { trigger, mode: 'approve', sitesTotal: REVIEW_SITES.length })
      await store.updateScan(profileId, scanId, { status: 'done', sitesSearched: REVIEW_SITES.length, startedAt: clock, finishedAt: clock + 9 * 60_000, costUsd: 0 })
      return scanId
    }
    const first = await run(44, 'audit')
    const url = (site: (typeof REVIEW_SITES)[number], slug: string) => `https://${site.domains[0]}/person/${slug}`
    const listing = async (i: number, scanId: string, p: { slug: string; age: number; city: string; verdict: 'match' | 'possible'; score: number; reasons: string[] }) => {
      const site = REVIEW_SITES[i]!
      const { listing } = await store.upsertListing(profileId, { siteId: site.id, listingUrl: url(site, p.slug), verdict: p.verdict, screenshot: shot.listing, scanId, now: clock, details: { name: ADULT.legalName, age: p.age, locations: [p.city], relatives: [], phones: [], score: p.score, reasons: p.reasons } })
      return { site, id: listing.id }
    }
    const age = new Date(start).getUTCFullYear() - ADULT.birthYear
    const mine = { slug: 'jordan-kim-oakland', age, city: 'Oakland, CA', verdict: 'match' as const, score: 90, reasons: ['Name matches.', 'Lists your city (Oakland, CA).', `Age ${age} fits your birth year.`] }
    const optOut = (listingId: string, site: string) =>
      store.addOptOutRun(profileId, listingId, { kind: 'opt_out', dryRun: false, result: { outcome: 'submitted', finalUrl: `https://${site}/opt-out/done`, screenshot: shot.optedOut, notes: 'Submitted the site\u2019s opt-out for this listing. The site showed a confirmation page.', steps: 0, model: '', seconds: 40, costUsd: 0 } })

    for (const [i, gone] of [[0, 28], [1, 27], [2, null]] as const) {
      at(44)
      const { site, id } = await listing(i, first, mine)
      const sentOn = at(gone === null ? 6 : 42, 2 + i)
      await store.approveListing(profileId, id, true)
      await optOut(id, site.domains[0]!)
      await store.setListingStatus(profileId, id, 'submitted', { submittedAt: sentOn, recordKnown: true, pickChecked: true })
      await store.addEvent(profileId, { actor: 'agent', kind: 'ps_opt_out_submitted', ref: null, summary: `Sent ${site.name}'s opt-out for your listing` })
      if (gone === null) continue
      at(gone)
      await store.setListingStatus(profileId, id, 'removed')
      await store.addEvent(profileId, { actor: 'agent', kind: 'ps_listing_removed', ref: null, summary: `Your listing on ${site.name} is gone. Sepia read the page to check`, data: { listingId: id, siteId: site.id } })
    }
    const latest = await run(3, 'scheduled')
    const asked = await listing(3, latest, { slug: 'jordan-kim-fresno', age: age + 1, city: 'Fresno, CA', verdict: 'possible', score: 55, reasons: ['Name matches.', 'Lists a city you lived in before (Fresno, CA).'] })
    const task = await store.addTask(profileId, { ref: null, kind: 'confirm_listing', title: `Is this you on ${asked.site.name}?`, body: `${asked.site.name} lists ${ADULT.legalName}, ${age + 1} (Fresno, CA). Name matches. Lists a city you lived in before (Fresno, CA). If it is you, we ask ${asked.site.name} to remove it.`, options: [LISTING_ANSWERS.yes, LISTING_ANSWERS.no] }, { quiet: true })
    await store.setListingTask(profileId, asked.id, task)
    for (const [i, site] of REVIEW_SITES.entries()) {
      const found = i === 2 || i === 3
      await store.addSiteResult(profileId, latest, site.id, { outcome: found ? 'found' : 'none', candidates: found ? 1 : 0, notes: '', finalUrl: null, screenshot: null, steps: 0, costUsd: 0 })
    }
    await store.addEvent(profileId, { actor: 'agent', kind: 'ps_scan_done', ref: null, summary: `Searched ${REVIEW_SITES.length} people-search sites` })
  }
}

