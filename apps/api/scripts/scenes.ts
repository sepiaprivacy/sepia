// Made-up accounts in every state the signed-in app has to show, built through the ordinary store and read back through the ordinary
// functions. So what the app's mock shows is what the API answers, word for word, and a change of a sentence here changes it there.
// Everybody in it is invented: Nora Whitfield, her mother June, the companies and sites of review-fixtures.ts.
//
// Used by scripts/app-scenes.ts (writes apps/app/src/api/scenes/*.json) and by test/signed-in-scenes.test.ts.

import { readFileSync } from 'node:fs'
import { ATTESTATION_TEXT, ATTESTATION_VERSION, LISTING_ANSWERS, type AsksView, type BillingStatus, type CaseNow, type Dashboard, type FillResult, type Household, type InboundMail, type InformationView, type Me, type NewsPage, type PageStory, type PeopleSearchReport, type ProgressView, type ReportsView, type RequestReport, type SearchHintsInput, type SearchReport } from '@sepia/contracts'
import { DAY, law, letter, newRef, newRequest, type LetterKind, type Profile, type ReplyKind, type RequestState } from '@sepia/core'
import { createCipher, createStore } from '@sepia/db'
import { randomCode } from '../src/access-codes.ts'
import { asksView } from '../src/asks.ts'
import { AUTHORIZATION_VERSION, authorizationText, sha256 } from '../src/authorization.ts'
import { billingStatus } from '../src/billing.ts'
import { buildHousehold } from '../src/household.ts'
import { informationView } from '../src/information.ts'
import { newsPage } from '../src/news.ts'
import { buildPeopleSearchReport } from '../src/people-search.ts'
import { setOutboundPaused } from '../src/ops.ts'
import { progressView, reportsOf } from '../src/progress.ts'
import { REVIEW_BROKERS, REVIEW_SITES } from '../src/review-fixtures.ts'
import { newReviewDependent, newReviewLogin, newReviewMailbox } from '../src/review-ids.ts'
import { searchReport } from '../src/searches.ts'
import { pageStory, reportsView, requestReport } from '../src/stories.ts'
import { buildDashboard, buildMe } from '../src/views.ts'
import type { Deps } from '../src/wiring.ts'

const HOUR = 3_600_000
const MINUTE = 60_000

export const SCENES = [
  'searching', 'unsigned', 'first_week', 'busy', 'ask_first', 'quiet', 'nothing_found', 'came_back', 'forms_down', 'letters_held',
  'email_bounced', 'paused', 'withdrawn', 'free_audit', 'family', 'stopped',
] as const
export type SceneName = (typeof SCENES)[number]

/** What the API answered for one profile. */
export interface SceneProfile {
  me: Me
  dashboard: Dashboard
  peopleSearch: PeopleSearchReport
  progress: ProgressView
  news: NewsPage
  asks: AsksView
  information: InformationView
  reports: ReportsView
  searches: Record<string, SearchReport>
  requests: Record<string, RequestReport>
  pages: Record<string, PageStory>
}
export interface Scene {
  name: SceneName
  /** The moment it was made: the app's mock moves every time in it by what has passed since. */
  at: number
  billing: BillingStatus
  household: Household | null
  /** The login's own profile first. */
  profiles: Record<string, SceneProfile>
  own: string
}

const NORA = { legalName: 'Nora Whitfield', city: 'Sacramento', region: 'CA', email: 'nora.whitfield@example.com', birthYear: 1984 }
const JUNE = { legalName: 'June Whitfield', city: 'Sacramento', region: 'CA' }

/** Days ago the first letter went, then what the company did, each so many days after it. */
interface CompanyStory {
  state: RequestState
  sent?: number
  then?: { after: number; reply?: { kind: ReplyKind; text: string }; letter?: LetterKind }[]
}
interface PageStoryIn {
  site: number
  verdict?: 'match' | 'possible'
  age?: number
  place?: string
  relatives?: string[]
  phones?: string[]
  found: number
  /** Said yes, and when. `auto`: nobody was asked. */
  yes?: number | 'auto'
  asked?: number
  gone?: number
  back?: number
  /** Looked and it was still up. */
  up?: number
  birthYearMissing?: true
  failed?: number
}

const said = (kind: ReplyKind): { kind: ReplyKind; text: string } =>
  ({
    deleted: { kind, text: 'We received your request. We have deleted the personal information we held about you, and you will not be added again.' },
    no_record: { kind, text: 'We searched our records with the details in your letter. We found no information about you.' },
    opted_out: { kind, text: 'You have been opted out of the sale and sharing of your personal information.' },
    wants_id: { kind, text: 'To process your request, please send a copy of your driver license.' },
    refused: { kind, text: 'We cannot honor this request. Our records are exempt.' },
    acknowledged: { kind, text: 'We have your request and will answer within 45 days.' },
  } as Partial<Record<ReplyKind, { kind: ReplyKind; text: string }>>)[kind]!
const answered = (state: RequestState, kind: ReplyKind, sent: number, after: number): CompanyStory => ({ state, sent, then: [{ after, reply: said(kind) }] })
const deleted = (sent: number, after: number) => answered('deleted', 'deleted', sent, after)
const waiting = (sent: number): CompanyStory => ({ state: 'sent', sent })

const BUSY: CompanyStory[] = [
  { state: 'deleted', sent: 48, then: [{ after: 3, reply: said('wants_id') }, { after: 3.02, letter: 'refuse_id' }, { after: 45.2, reply: said('deleted') }] },
  ...[2, 5, 6, 9, 14, 20, 28, 45, 46, 46].map((after) => deleted(48, after)),
  answered('no_record', 'no_record', 47, 4), answered('no_record', 'no_record', 47, 46), answered('no_record', 'no_record', 46, 21),
  answered('opted_out', 'opted_out', 46, 8),
  { state: 'complaint_ready', sent: 60, then: [{ after: 10, reply: said('refused') }, { after: 10.1, letter: 'refusal_response' }, { after: 30, reply: said('refused') }] },
  { state: 'sent', sent: 50, then: [{ after: 47, letter: 'reminder' }] },
  { state: 'answered', sent: 12, then: [{ after: 10.5, reply: said('wants_id') }, { after: 10.6, letter: 'refuse_id' }] },
  answered('acknowledged', 'acknowledged', 9, 2),
  waiting(9), waiting(8), waiting(8), waiting(3), waiting(1),
  { state: 'form_needed', sent: 20 },
]
/** One of each kind, for the states that are about something else. */
const FEW = [0, 1, 2, 9, 11, 14, 15, 16, 17, 18, 23, 24].map((i) => BUSY[i]!)
const FEW_TOTAL = 17
const SEVEN_PAGES: PageStoryIn[] = [
  { site: 0, found: 50, yes: 50, asked: 48, gone: 22, relatives: ['June Whitfield'], phones: ['916-555-0142'] },
  { site: 1, found: 50, yes: 50, asked: 48, gone: 19 },
  { site: 2, found: 50, yes: 50, asked: 47, gone: 2.2, phones: ['916-555-0142'] },
  { site: 3, found: 50, yes: 50, asked: 47, gone: 8 },
  { site: 4, found: 50, yes: 50, asked: 6, up: 3 },
  { site: 5, found: 50, yes: 3, asked: 2.5 },
  { site: 6, found: 3, yes: 2, asked: 1 },
]
const MAYBES: PageStoryIn[] = [
  { site: 7, verdict: 'possible', found: 3, age: 42, place: 'Reno, NV', relatives: ['Dale Whitfield'] },
  { site: 8, verdict: 'possible', found: 3, age: 41, place: 'Reno, NV', phones: ['775-555-0163'] },
]

export async function buildScene(deps: Deps, name: SceneName, email = NORA.email): Promise<{ login: string; profiles: string[]; undo(): Promise<void> }> {
  const start = Date.now()
  let clock = start
  const store = createStore(deps.db, { cipher: createCipher(deps.env.encryptionKey), files: deps.files, now: () => clock })
  /** Never later than now. */
  const at = (daysAgo: number) => (clock = Math.min(start, start - Math.round(daysAgo * DAY)))
  const png = (which: 'listing' | 'opted-out') => readFileSync(new URL(`../assets/review-${which}.png`, import.meta.url)).toString('base64')
  const shots = { page: png('listing'), done: png('opted-out') }

  const login = newReviewLogin()
  const undoes: (() => Promise<void>)[] = []

  async function person(id: string, who: { legalName: string; city: string; region: string; email?: string }, o: { since: number; signed?: number; hints?: SearchHintsInput; guardian?: true }) {
    at(o.since)
    await store.ensureCustomer(id)
    await store.updateCustomer(id, { legalName: who.legalName, jurisdiction: 'us-ca', city: who.city, region: who.region, country: 'US' })
    if (o.hints) await store.saveSearchHints(id, o.hints)
    if (o.signed === undefined) return
    at(o.signed)
    const guardian = o.guardian ? { name: NORA.legalName, relationship: 'managed_adult' as const } : null
    const text = authorizationText({ legalName: who.legalName, jurisdiction: 'us-ca', guardian }, clock)
    const record = { signedName: guardian?.name ?? who.legalName, version: AUTHORIZATION_VERSION, ip: null, userAgent: null, text, textHash: sha256(text), ...(guardian ? { onBehalfOf: who.legalName, signedByUserId: login, relationship: guardian.relationship } : {}) }
    await store.updateCustomer(id, { authorization: { ...record, signedAt: clock }, mailbox: newReviewMailbox(deps.env.mailDomain), firstLettersApprovedAt: clock, status: 'active' })
    await store.addAuthorizationRecord(id, { kind: 'signed', ...record })
    await store.addEvent(id, { actor: 'user', kind: 'authorized', ref: null, summary: 'You signed the authorization.' })
  }

  async function companies(id: string, stories: readonly CompanyStory[], total: number) {
    const c = (await store.getCustomer(id))!
    const p: Profile = { legalName: c.legalName!, replyTo: c.mailbox!, knownEmails: c.knownEmails.filter((e) => e.verifiedAt && e.letters !== false).map((e) => e.address), city: c.city!, region: c.region!, country: 'US', jurisdiction: 'us-ca', agent: { signedAt: c.authorization!.signedAt, signedBy: c.authorization!.signedName } }
    for (const [i, broker] of REVIEW_BROKERS.slice(0, total).entries()) {
      const base = newRequest(newRef(), broker.id, 'us-ca', 'email')
      const story = stories[i]
      if (!story || story.sent === undefined) {
        await store.saveRequest(id, base)
        continue
      }
      const post = async (kind: LetterKind) => {
        const l = letter({ kind, profile: p, broker, request: { ...base, state: 'sent', sentAt: clock }, now: clock })
        await store.addMessage(id, { ref: base.ref, direction: 'out', messageId: `<${base.ref}.${kind}@${c.mailbox!.split('@')[1]}>`, mail: { from: l.from, to: l.to, subject: l.subject, text: l.body } })
        await store.addEvent(id, { actor: 'agent', kind: 'letter_sent', ref: base.ref, summary: `${broker.name}: a letter went out`, ...(kind === 'request' ? {} : { data: { letter: kind } }) })
        clock += MINUTE
        await store.addEvent(id, { actor: 'system', kind: 'letter_delivered', ref: base.ref, summary: 'Their mail server took it.' })
        return l
      }
      const sentAt = at(story.sent)
      const first = await post('request')
      let last = sentAt
      let escalation: 0 | 1 | 2 = 0
      let refusals = 0
      for (const [n, step] of (story.then ?? []).entries()) {
        last = at(story.sent - step.after)
        if (step.letter) {
          await post(step.letter)
          if (step.letter === 'reminder') escalation = 1
        }
        if (!step.reply) continue
        if (step.reply.kind === 'refused') refusals++
        const mail: InboundMail = { to: c.mailbox!, from: broker.email!, subject: `Re: ${first.subject}`, text: `${step.reply.text}\n\nPrivacy Team, ${broker.name}`, messageId: `<${base.ref}.${n}@${broker.domains[0]}>`, references: [], spf: 'pass', dkim: 'pass', receivedAt: clock, raw: '' }
        const m = await store.addInbound(id, { mail, ref: base.ref, authentic: true })
        await store.classifyMessage(id, m.id, step.reply.kind, step.reply.text.split('. ').find((s) => /deleted|found no|opted out|driver|cannot|45 days/.test(s))!)
        await store.markHandled(id, m.id)
        await store.addEvent(id, { actor: 'broker', kind: 'reply_applied', ref: base.ref, summary: `${broker.name} answered.` })
      }
      const closed = ['deleted', 'no_record', 'opted_out'].includes(story.state)
      await store.saveRequest(id, { ...base, state: story.state, sentAt, dueAt: escalation ? last + 15 * DAY : sentAt + law('us-ca').responseDays * DAY, escalation, refusals, ...(closed ? { closedAt: last } : {}) })
    }
    clock = start
    await store.setAgentRun(id, { lastRunAt: start - 3 * HOUR, nextRunAt: start + 20 * HOUR })
  }

  const search = async (id: string, daysAgo: number, trigger: 'audit' | 'scheduled', o: { running?: number; refused?: number[] } = {}) => {
    const began = at(daysAgo)
    const scanId = await store.createScan(id, { trigger, mode: 'approve', sitesTotal: REVIEW_SITES.length })
    await store.updateScan(id, scanId, { status: 'running', startedAt: began })
    return {
      scanId,
      /** Every site's answer, once the pages of this search are in. */
      async finish(found: readonly number[]) {
        const c = (await store.getCustomer(id))!
        for (const [i, site] of REVIEW_SITES.entries()) {
          if (o.running !== undefined && i >= o.running) break
          clock = began + (i + 1) * 2 * MINUTE + 20_000
          if (clock > start) clock = start
          const no = o.refused?.indexOf(i) ?? -1
          const shut = no >= 0 ? (['captcha_failed', 'wants_email', 'blocked', 'failed'] as const)[no % 4]! : null
          const outcome = shut === 'wants_email' ? 'blocked' : (shut ?? (found.includes(i) ? 'found' : 'none'))
          const url = `https://${site.domains[0]}/search?name=${c.legalName!.toLowerCase().replace(' ', '-')}`
          const label = `${c.legalName} in ${c.city}, ${c.region}`
          const attemptId = await store.addSearchAttempt(id, {
            scanId, siteId: site.id, label, outcome, notes: '', screenshot: shots.page, ...(shut === 'wants_email' ? { why: shut } : {}),
            proof: { startUrl: url, finalUrl: url, pageTitle: `Results for ${c.legalName}`, searchedName: c.legalName!, nameSent: true, searchedPlace: `${c.city}, ${c.region}`, startedAt: clock - 25_000, finishedAt: clock, answer: outcome === 'none' ? 'We found no results for this name.' : outcome === 'captcha_failed' ? 'Please confirm that you are a person.' : outcome === 'blocked' ? 'Access denied.' : null, httpStatus: outcome === 'blocked' ? 403 : 200, browser: 'Chromium' },
          })
          await store.addSiteResult(id, scanId, site.id, { outcome, candidates: found.includes(i) ? 1 : 0, notes: '', finalUrl: url, screenshot: null, attemptId, queries: [{ label, outcome }], steps: 0, costUsd: 0 })
        }
        if (o.running === undefined) await store.updateScan(id, scanId, { status: 'done', sitesSearched: REVIEW_SITES.length, finishedAt: Math.min(start, began + 21 * MINUTE) })
        else await store.updateScan(id, scanId, { sitesSearched: o.running })
      },
    }
  }

  const result = (outcome: FillResult['outcome'], domain: string): FillResult => ({ outcome, finalUrl: `https://${domain}/opt-out/done`, screenshot: outcome === 'submitted' ? shots.done : null, notes: '', steps: 0, model: '', seconds: 30, costUsd: 0, proof: { startUrl: `https://${domain}/opt-out`, finalUrl: `https://${domain}/opt-out/done`, pageTitle: 'Opt out', startedAt: clock - 30_000, finishedAt: clock, pressedAt: clock - 5_000, answer: outcome === 'submitted' ? 'Your request has been received.' : null, humanCheck: false, httpStatus: 200, browser: 'Chromium' } })

  /** The pages as each search showed them, then what was done about each. */
  async function pages(id: string, scans: readonly { scanId: string; daysAgo: number }[], list: readonly PageStoryIn[]) {
    const c = (await store.getCustomer(id))!
    const first = c.legalName!.toLowerCase().replace(' ', '-')
    for (const p of list) {
      const site = REVIEW_SITES[p.site]!
      const listingUrl = `https://${site.domains[0]}/person/${first}${p.verdict === 'possible' ? '-2' : ''}`
      let lid = ''
      for (const s of scans) {
        // A search shows it from the day it was found until the day it was gone, and again after it came back.
        const there = s.daysAgo <= p.found && (p.gone === undefined || s.daysAgo > p.gone || (p.back !== undefined && s.daysAgo <= p.back))
        if (!there) continue
        clock = Math.min(start, start - s.daysAgo * DAY + (p.site + 1) * 2 * MINUTE)
        const back = p.back !== undefined && s.daysAgo <= p.back
        const up = await store.upsertListing(id, { siteId: site.id, listingUrl, verdict: p.verdict ?? 'match', scanId: s.scanId, now: clock, screenshot: shots.page, details: { name: c.legalName!, age: p.age ?? 42, locations: [p.place ?? 'Sacramento, CA'], relatives: p.relatives ?? [], phones: p.phones ?? [], score: p.verdict === 'possible' ? 40 : 90, reasons: p.verdict === 'possible' ? ['Name matches.'] : ['Name matches.', 'Lists your city (Sacramento, CA).', 'Age 42 fits your birth year.'] } })
        lid = up.listing.id
        if (back) {
          await store.setListingStatus(id, lid, 'reappeared', { returnedAt: clock })
          await store.addEvent(id, { actor: 'system', kind: 'ps_listing_reappeared', ref: null, summary: `Your listing on ${site.name} is back.`, data: { listingId: lid, siteId: site.id } })
          continue
        }
        if (!up.created) continue
        if (p.yes !== undefined) {
          clock += HOUR
          await store.approveListing(id, lid, true)
          await store.setListingStatus(id, lid, 'confirmed')
          await store.addEvent(id, { actor: p.yes === 'auto' ? 'system' : 'user', kind: p.yes === 'auto' ? 'ps_listing_auto_approved' : 'ps_listing_confirmed', ref: null, summary: `Your listing on ${site.name}.`, data: { listingId: lid, siteId: site.id } })
        } else if (p.verdict === 'possible') {
          const task = await store.addTask(id, { ref: null, kind: 'confirm_listing', title: `Is this you on ${site.name}?`, body: `${site.name} lists ${c.legalName}, ${p.age ?? 42} (${p.place}). Name matches. If it is you, we ask ${site.name} to remove it.`, options: [LISTING_ANSWERS.yes, LISTING_ANSWERS.no] }, { quiet: true })
          await store.setListingTask(id, lid, task)
        }
        if (p.birthYearMissing) await store.setListingStatus(id, lid, 'manual', { needs: 'birthYear' })
        if (p.asked !== undefined) {
          at(p.asked)
          await store.addOptOutRun(id, lid, { kind: 'opt_out', dryRun: false, result: result('submitted', site.domains[0]!) })
          await store.setListingStatus(id, lid, 'submitted', { submittedAt: clock, recordKnown: true, pickChecked: true })
          await store.addEvent(id, { actor: 'agent', kind: 'ps_opt_out_submitted', ref: null, summary: `Asked ${site.name} to remove your listing.`, data: { listingId: lid, siteId: site.id } })
        }
        for (const [when, outcome] of [[p.up, 'listed'], [p.gone, 'gone']] as const) {
          if (when === undefined) continue
          at(when)
          await store.addSearchAttempt(id, { scanId: s.scanId, siteId: site.id, listingId: lid, label: `${site.name} listing`, outcome, notes: '', screenshot: shots.page, proof: { startUrl: listingUrl, finalUrl: listingUrl, pageTitle: null, searchedName: c.legalName!, searchedPlace: null, startedAt: clock - 9_000, finishedAt: clock, answer: outcome === 'gone' ? 'This record is no longer available.' : null, httpStatus: outcome === 'gone' ? 404 : 200, browser: 'Chromium' } })
          if (outcome !== 'gone') continue
          await store.setListingStatus(id, lid, 'removed')
          await store.addEvent(id, { actor: 'agent', kind: 'ps_listing_removed', ref: null, summary: `Your listing on ${site.name} is gone.`, data: { listingId: lid, siteId: site.id } })
        }
      }
      if (p.back !== undefined && lid) {
        at(p.back - 0.02)
        await store.addOptOutRun(id, lid, { kind: 'opt_out', dryRun: false, result: result('submitted', site.domains[0]!) })
        await store.setListingStatus(id, lid, 'submitted', { submittedAt: clock, recordKnown: true, pickChecked: true })
      }
    }
    clock = start
  }

  /** A message that really told what stood in the news until then. */
  async function mailed(daysAgo: number, id: string, after = 100) {
    const from = start - after * DAY
    const upTo = at(daysAgo)
    const record = await store.progressRecord(id)
    const until = <T extends { at: number }>(xs: readonly T[]) => xs.filter((x) => x.at <= upTo && x.at > from)
    const token = (x: string, t: number) => `${x}@${t}`
    const closed = (state: RequestState) => record.requests.flatMap((r) => (r.state === state && r.closedAt != null && r.closedAt <= upTo && r.closedAt > from ? [token(r.ref, r.closedAt)] : []))
    const gone = until(record.checkedGone)
    const update = await store.claimUpdate({
      userId: login, kind: 'week', day: new Date(upTo).toISOString().slice(0, 10), keys: [`regular:${daysAgo}`], discreet: false, at: upTo,
      told: { profiles: { [id]: { upTo, deleted: closed('deleted'), optedOut: closed('opted_out'), noRecord: closed('no_record'), gone: gone.map((g) => token(g.listingId, g.at)), back: until(record.back).map((b) => token(b.listingId, b.at)) } } },
      message: { kind: 'week', subject: 'Your week', headline: gone.length ? [`${gone.length} ${gone.length === 1 ? 'page is' : 'pages are'} gone.`, 'We opened each one again.'] : closed('deleted').length ? [`${closed('deleted').length} ${closed('deleted').length === 1 ? 'company says it' : 'companies say they'} deleted you.`, 'We have it in writing.'] : ['Nothing came down this week.', 'We go on asking.'], intro: 'This is what happened since the last message.', sections: [], paragraphs: [], button: { label: 'See all of it', path: '/progress' }, marks: null },
    })
    if (update) await store.finishUpdate(update, 'sent')
    clock = start
  }

  /** One a week, each about its own week, as the usual pace has it. */
  async function weekly(id: string, last: number) {
    for (let d = last + 42; d >= last; d -= 7) await mailed(d, id, d + 7)
  }

  // ───────────── the account ─────────────

  const free = name === 'free_audit' || name === 'unsigned'
  const young = name === 'searching' ? 0.02 : name === 'unsigned' ? 0.1 : name === 'first_week' ? 4 : name === 'free_audit' ? 2 : 51
  at(young)
  await store.ensureUser({ id: login, email, name: null })
  const signed = name === 'searching' || free ? undefined : name === 'first_week' ? 3.5 : 50
  await person(login, NORA, {
    since: young, ...(signed === undefined ? {} : { signed }),
    hints: { otherNames: ['Nora Castellan'], ...(name === 'ask_first' || name === 'busy' ? {} : { relatives: ['June Whitfield'], phones: ['(916) 555-0142'] }), ...(name === 'ask_first' || name === 'free_audit' ? {} : { birthYear: NORA.birthYear }) },
  })
  if (signed !== undefined) {
    await store.addVerifiedEmail(login, 'nora@castellan.example')
    if (name === 'busy') await store.addKnownEmail(login, 'nwhitfield@example.org')
  }
  if (name !== 'free_audit') {
    clock = start
    const code = randomCode()
    await store.createAccessCode({ code, label: 'scene', plan: 'sepia', people: name === 'family' || name === 'stopped' ? 3 : 1, days: 300, maxUses: 1, redeemUntil: start + DAY })
    await store.redeemAccessCode({ code, userId: login, email })
  }

  const profiles = [login]
  const REFUSED = [9, 8, 7]
  /** Fifty days ago and three days ago: the audit, and the search after it. */
  const both = async (id: string, list: readonly PageStoryIn[], refused = REFUSED.filter((i) => !list.some((p) => p.site === i)), latest = 3) => {
    const a = await search(id, 50, 'audit', { refused })
    const b = await search(id, latest, 'scheduled', { refused })
    await pages(id, [{ scanId: a.scanId, daysAgo: 50 }, { scanId: b.scanId, daysAgo: latest }], list)
    const seen = (daysAgo: number) => list.filter((p) => daysAgo <= p.found && (p.gone === undefined || daysAgo > p.gone || (p.back !== undefined && daysAgo <= p.back))).map((p) => p.site)
    await a.finish(seen(50))
    await b.finish(seen(latest))
    clock = start
  }
  const single = async (daysAgo: number, list: readonly PageStoryIn[], o: { running?: number } = {}) => {
    const s = await search(login, daysAgo, 'audit', { refused: REFUSED, ...o })
    await pages(login, [{ scanId: s.scanId, daysAgo }], list)
    await s.finish(list.map((p) => p.site))
    clock = start
  }
  const found = (sites: readonly number[], day: number, more: Partial<PageStoryIn> = {}): PageStoryIn[] => sites.map((site) => ({ site, found: day, ...more }))

  switch (name) {
    case 'searching':
      await single(0.008, found([0, 2, 4], 1), { running: 5 })
      break
    case 'unsigned':
    case 'free_audit':
      await single(free && name === 'free_audit' ? 1.9 : 0.06, [...found([0, 1, 2, 3, 4], 30), ...(name === 'free_audit' ? [{ ...MAYBES[0]!, site: 5, found: 30 }] : [])])
      break
    case 'first_week':
      await single(3.9, [...found([0, 1, 2], 5, { yes: 3.8, asked: 2.4 }), ...found([3], 5, { yes: 3.8, asked: 0.4 }), ...found([4], 5, { yes: 3.8 })])
      await companies(login, [...Array.from({ length: 6 }, () => waiting(3.4)), ...Array.from({ length: 4 }, () => waiting(0.3))], 24)
      break
    case 'quiet':
      await both(login, SEVEN_PAGES.map((p, i) => ({ ...p, found: 50, asked: 46, gone: 20 - i * 2, up: undefined })) as PageStoryIn[], undefined, 3)
      await companies(login, FEW.map((s) => (['deleted', 'no_record', 'opted_out'].includes(s.state) ? s : deleted(48, 30))), FEW.length)
      await weekly(login, 2)
      await store.readNews(login, login, start - DAY / 2)
      break
    case 'nothing_found':
      await both(login, [])
      await companies(login, FEW, FEW_TOTAL)
      break
    case 'came_back':
      await both(login, SEVEN_PAGES.slice(0, 5).map((p, i) => ({ site: p.site, found: 50, yes: 50, asked: 46, gone: 24 - i, ...(i === 2 ? { back: 3 } : {}) })))
      await companies(login, FEW, FEW_TOTAL)
      await weekly(login, 6)
      break
    case 'ask_first':
      await both(login, [...SEVEN_PAGES.slice(0, 2), ...found([2, 3, 4, 5], 3), { site: 6, found: 50, yes: 50, birthYearMissing: true }, ...MAYBES])
      await companies(login, FEW, FEW_TOTAL)
      break
    case 'family': {
      await both(login, SEVEN_PAGES.slice(0, 4))
      await companies(login, FEW, FEW_TOTAL)
      break
    }
    default:
      // Where our forms are down, none of them went out since.
      await both(login, [...SEVEN_PAGES.map((p) => (name === 'letters_held' && p.site === 5 ? { ...p, yes: 'auto' } : name === 'forms_down' && p.asked !== undefined && p.asked < 5 ? { ...p, found: Math.max(p.found, 6), asked: p.site === 6 ? undefined : 5 } : p)), ...MAYBES] as PageStoryIn[])
      await companies(login, name === 'busy' ? BUSY : FEW, name === 'busy' ? REVIEW_BROKERS.length : FEW_TOTAL)
      await weekly(login, 4)
      await store.readNews(login, login, start - 3.5 * DAY)
  }

  if (name === 'family' || name === 'stopped') {
    at(40)
    const june = newReviewDependent()
    const h = await store.createHousehold({ name: 'The Whitfield household', plan: 'sepia', seats: 3, ownerProfileId: login })
    await store.addDependent({ householdId: h.id, profileId: june, relationship: 'managed_adult', createdBy: login })
    await store.ensureCustomer(june)
    await store.saveAttestation({ profileId: june, byUserId: login, relationship: 'managed_adult', version: ATTESTATION_VERSION, text: ATTESTATION_TEXT.managed_adult, ip: null, at: clock })
    await person(june, JUNE, { since: 40, signed: 39, guardian: true })
    await both(june, [{ site: 0, found: 50, yes: 39, asked: 38, gone: 9 }, { site: 2, found: 50, yes: 39, asked: 4 }, { site: 5, found: 50, yes: 39, asked: 4 }])
    await companies(june, BUSY.slice(4, 9).map((s) => ({ ...s, sent: 38, then: (s.then ?? []).map((x) => ({ ...x, after: Math.min(x.after, 30) })) })), 9)
    profiles.push(june)
    if (name === 'stopped') {
      at(1)
      await store.updateCustomer(june, { authorization: null, authorizationRevokedAt: clock, status: 'paused', stoppedByPersonAt: clock })
      await store.addEvent(june, { actor: 'user', kind: 'stopped_by_person', ref: null, summary: 'The person this profile is about asked for everything to stop.' })
    }
    clock = start
  }

  if (name === 'busy') {
    const ref = (await store.listRequests(login)).find((r) => r.state === 'acknowledged')!.ref
    await store.addTask(login, { ref, kind: 'unclear_reply', title: `We could not tell what ${REVIEW_BROKERS[18]!.name} means. Can you?`, body: 'Read it, then say what it says.', options: ['They deleted my data', 'Keep asking them', 'Skip this broker'] }, { quiet: true })
  }
  if (name === 'forms_down') {
    const ref = (await store.listRequests(login)).find((r) => r.state === 'form_needed')!.ref
    for (let i = 0; i < 9; i++) {
      at(2.9 - i * 0.3)
      await store.addFormRun(login, ref, { ...result('unavailable', 'example.example'), proof: undefined }, {})
    }
    at(2.9)
    await store.addEvent(login, { actor: 'system', kind: 'browser_outage', ref: null, summary: 'Our own browser has not been available.', data: { outages: 8 } })
    const update = await store.claimUpdate({ userId: login, kind: 'ours', day: new Date(clock).toISOString().slice(0, 10), keys: ['ours:browser'], discreet: false, at: clock, told: { ours: { browser: clock } }, message: { kind: 'ours', subject: 'Web forms have stopped for now', headline: ['Web forms have stopped for now.', '1 of yours is waiting.'], intro: 'This is on our side. You do not need to do anything.', sections: [], paragraphs: [], button: null, marks: null } })
    if (update) await store.finishUpdate(update, 'sent')
  }
  if (name === 'letters_held') {
    await setOutboundPaused(deps, true, 'scene')
    undoes.push(async () => void (await setOutboundPaused(deps, false)))
  }
  if (name === 'email_bounced') await store.setNoticeState(login, { trouble: { at: start - DAY, why: 'bounced' } })
  if (name === 'paused') await store.updateCustomer(login, { status: 'paused' })
  if (name === 'withdrawn') await store.updateCustomer(login, { authorization: null, authorizationRevokedAt: start - 2 * DAY, status: 'paused' })
  clock = start

  return {
    login, profiles,
    async undo() {
      for (const u of undoes) await u()
      const h = await store.membershipOf(login)
      for (const id of profiles.slice(1)) {
        await store.deleteProfileFiles(id)
        await store.deleteProfile(id, { login: false, kind: 'dependent', tombstoneDays: 0 })
      }
      if (h) await store.deleteHousehold(h.householdId)
      await store.deleteProfileFiles(login)
      await store.deleteProfile(login, { login: true, kind: 'account', tombstoneDays: 0 })
    },
  }
}

/** As the hosted service has it. In the free audit no engine is asked. */
const ENGINES = { engines: ['Google', 'Startpage'], answer: true }

/**
 * The investigator works for nobody with a made-up account, so what it does in these scenes is written here, in the words
 * case-now.ts uses. Everything else in a scene is what the API answered.
 */
function caseOf(name: SceneName, r: PeopleSearchReport, now: number): CaseNow | null {
  const next = r.sites.find((s) => s.status === 'pending')
  const step = (what: string, why: string, siteId: string | null, kind: CaseNow['now'][number]['kind']): CaseNow['now'][number] => ({ id: `scene-${name}`, kind, siteId, listingId: null, what, why, chosenBy: 'lead', state: 'now', at: now - 40_000, result: null })
  const quiet: CaseNow = { state: 'quiet', now: [], later: [], done: [], cards: [], web: r.scan?.trigger === 'audit' ? null : { ...ENGINES } }
  if (name === 'searching' && next) return { ...quiet, state: 'working', now: [step(`Searching ${next.name} for Nora Whitfield in Sacramento, CA`, 'No search has asked this site yet.', next.siteId, 'search_site')] }
  const open = r.sites.flatMap((s) => s.listings.filter((l) => l.status === 'confirmed').map(() => s))[0]
  if (name === 'first_week' && open) return { ...quiet, state: 'working', now: [step(`Sending ${open.name}'s removal form`, 'You said this page is yours.', open.siteId, 'opt_out')] }
  const up = r.sites.find((s) => s.listings.some((l) => l.status === 'submitted'))
  if ((name === 'busy' || name === 'came_back') && up) return { ...quiet, state: 'working', now: [step(`Checking whether the ${up.name} listing is gone`, 'Its removal was asked for some days ago.', up.siteId, 'recheck')] }
  if (name === 'paused' || name === 'withdrawn' || name === 'stopped') return { ...quiet, state: 'paused' }
  return quiet
}

export async function captureScene(deps: Deps, name: SceneName, s: { login: string; profiles: string[] }): Promise<Scene> {
  const now = Date.now()
  const read = async (id: string): Promise<SceneProfile> => {
    const [me, dashboard, found, progress, news, asks, information, record] = await Promise.all([buildMe(deps, s.login, id), buildDashboard(deps, id), buildPeopleSearchReport(deps, id), progressView(deps, s.login, id, now), newsPage(deps, s.login, id, { limit: 60 }, now), asksView(deps, s.login, id), informationView(deps, s.login, id, now), deps.store.progressRecord(id)])
    // What the investigator compared stands beside a page that may be theirs. It works for nobody here, so it is written as it writes it.
    for (const a of asks.items) if (a.do.type === 'pages') for (const x of a.pages) x.facts = [{ kind: 'age', effect: 'agrees', ours: String(NORA.birthYear), shown: String(x.age) }, { kind: 'other_place', effect: 'hint', ours: null, shown: x.places[0]! }, ...x.relatives.map((r) => ({ kind: 'relative' as const, effect: 'hint' as const, ours: null, shown: r }))]
    const reports = await reportsView(deps, id, reportsOf(record.letters[0]?.at ?? null, now), now)
    // The reports somebody is likely to open: each search, each page, and one company of each kind.
    const many = name === 'busy'
    const cards = dashboard.tasks.flatMap((t) => (t.ref ? [t.ref] : []))
    const refs = [...new Map(reports.companies.rows.map((r) => [r.part, r.ref])).values()].slice(0, many ? undefined : 4)
    const some = news.items.flatMap((i) => i.about.map((a) => a.to.match(/^\/request\/(.+)$/)?.[1])).filter((x): x is string => !!x).slice(0, many ? 4 : 1)
    const record_ = async <T>(ids: readonly string[], get: (x: string) => Promise<T | null>) => Object.fromEntries((await Promise.all([...new Set(ids)].map(async (x) => [x, await get(x)] as const))).filter((e): e is [string, Awaited<T> & {}] => e[1] !== null))
    return {
      me, dashboard, progress, news, asks, information: { ...information, engines: found.scan?.trigger === 'audit' ? null : { names: ENGINES.engines, on: ENGINES.answer } }, reports,
      peopleSearch: { ...found, case: caseOf(name, found, now) },
      searches: await record_(reports.searches.map((x) => x.id), (x) => searchReport(deps, id, x, now)),
      requests: await record_([...cards, ...refs, ...some], (x) => requestReport(deps, id, x, now)),
      pages: await record_(reports.pages.map((x) => x.page.listingId), (x) => pageStory(deps, id, x)),
    }
  }
  const profiles: Scene['profiles'] = {}
  for (const id of s.profiles) profiles[id] = await read(id)
  return { name, at: now, billing: await billingStatus(deps, s.login, s.login, now), household: await buildHousehold(deps, s.login), profiles, own: s.login }
}

