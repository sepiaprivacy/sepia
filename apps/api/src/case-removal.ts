// Getting a listing taken down, and showing that it is: the workers of a case that act after the person said "that's me".
//
//   opt_out            the site's own form (packages/agent removal-work.ts), or nothing when a sister site's request covers it
//   confirm_link       the link the site mailed
//   recheck            the listing's page again. Gone: also a fresh search of the site for the same person
//   send_letter        the first deletion letter to the company, ahead of its turn
//   hand_over_removal  a card with the page, what to type and a button, for a site that turns our browser away
//   hand_over_look     a card that asks whether the listing is still there, when none of our looks could read its page
//   hand_over_search   a ready search the person opens themselves, and a place for the address they find
//
// The lead chooses between them (case-work.ts). What must hold whoever chooses is here and in the store: the person's
// consent and plan read again right before anything goes out, one key per submission, no second try while the first is
// unclear, and "gone" only from a page that says so.

import { browserModelConfigured, checkBudget, handoffTask, isPeopleSearchRef, listingIdOfRef, mayHaveGoneOut, NEEDS_LABEL, OPT_OUT_ROUNDS, optOutValues, readConfig, UNCONFIRMED_WAIT_DAYS, verifyPage, type RemovalEnd } from '@sepia/agent'
import { coveredWith, optOutTarget, searchable, siteNeeds, type PeopleSearchSite } from '@sepia/broker-data/people-search'
import { HANDOVER_ANSWERS, LISTING_ANSWERS, LOOK_ANSWERS, WEB_ENGINE_NAMES, type CaseEvidence, type Task, type TaskHandover, type WebEngine } from '@sepia/contracts'
import { composeWebQuery, RECHECK_DAYS, sameRecord } from '@sepia/core'
import { normalizeListingUrl, type ClaimedIntent, type Customer, type IntentResult, type ListingRecord, type RecoveredIntent } from '@sepia/db'
import { mayAct } from './authorization.ts'
import { removalAccess, sharedLimitOf } from './billing.ts'
import { awayUntil, clearingSearches, FROM_PERSON, judgeFor, knownPerson, letterBrokerFor, listingState, loadCase, nameIsCommon, onSite, pagesShut, queryable, queryFacts, takesCity, variantsFor, type CaseFile, type JobDetail } from './case-file.ts'
import { calledOff, noAnswer, place, placeOf, roomFor, siteResult, stillWanted } from './case-work.ts'
import { allowRemoval } from './identity.ts'
import { investigatorFor, investigatorStop } from './investigator.ts'
import { listingPageLine, listingPageState, pageIsAway, samePage, type PageState } from './people-search-proof.ts'
import { ANSWERED, awaitsApproval, MAX_LISTINGS, scanMayUseAi, searchWithRetry, SENT, stillUp } from './people-search.ts'
import { TURN_EXPIRE_SECONDS } from './jobs.ts'
import { siteAsKnown, takesLetters } from './playbook.ts'
import { withLock } from './runtime.ts'
import { getSite } from './sites.ts'
import type { Deps } from './wiring.ts'

const MINUTE = 60_000
const DAY = 86_400_000
/** A request to one owner covers its other sites this long. Then each is asked again. */
const COVERED_MS = 30 * DAY

export interface RemovalStanding {
  /** May anything be done in the person's name now? If not, the first thing that stands against it. */
  state: 'on' | 'dry_run' | 'stopped' | 'not_signed' | 'not_approved' | 'no_plan' | 'held'
  /** There is a browser model and money left for it. Looks, cards and letters need neither. */
  model: boolean
}

/** Read when the case is loaded, and again right before something goes out. */
export async function removalStanding(deps: Deps, userId: string, customer?: Customer | null): Promise<RemovalStanding> {
  const c = customer ?? (await deps.store.getCustomer(userId))
  const no = (state: RemovalStanding['state']): RemovalStanding => ({ state, model: false })
  if (deps.env.auditOnly || (await deps.store.peopleSearchMode(userId)) === 'dry_run') return no('dry_run')
  if (!c || c.stoppedByPersonAt != null || c.status === 'paused' || c.status === 'deleting') return no('stopped')
  if (!mayAct(deps, c) || !(await allowRemoval(deps, userId)).ok) return no('not_signed')
  if (awaitsApproval(deps, c)) return no('not_approved')
  if (!(await removalAccess(deps, userId)).removal) return no('no_plan')
  if (await deps.outbound.paused()) return no('held')
  const now = Date.now()
  const over = async () => (await checkBudget(deps.store, readConfig(deps.env.raw).caps, userId, now, await sharedLimitOf(deps, userId, now))).stop !== null
  return { state: 'on', model: browserModelConfigured(deps.env.raw) && !(await over()) }
}

/** Something about a removal changed: the person's lead hears of it. Does nothing where the investigator is not on. */
export async function wakeCase(deps: Deps, userId: string): Promise<boolean> {
  if ((await investigatorFor(deps, userId)) !== 'on') return false
  await deps.jobs.enqueueLead(userId)
  return true
}

const said = (text: string): { detail: JobDetail } => ({ detail: { said: text } })
const ended = (outcome: string, text: string): IntentResult => ({ status: 'failed', outcome, ...said(text) })
const toResult = (r: RemovalEnd): IntentResult => ({
  status: r.status, outcome: r.outcome, ...said(r.said),
  ...(r.evidence ? { evidence: r.evidence } : {}), ...(r.submission ? { submission: r.submission } : {}), ...(r.costUsd ? { costUsd: r.costUsd } : {}), ...(r.retryAt ? { retryAt: r.retryAt } : {}),
})

/**
 * The operator let the investigator go again a moment ago. A turn that began before still sends forms itself, perhaps for this very
 * listing: the case waits until it is over. Turns that begin later leave these listings alone.
 */
async function turnStillRuns(deps: Deps, userId: string): Promise<boolean> {
  const stop = await investigatorStop(deps)
  if (!stop || stop.on || Date.now() - stop.at > TURN_EXPIRE_SECONDS * 1000) return false
  return !(await withLock(deps, `sepia-turn:${userId}`, async () => {}))
}

/** The last checks before something goes out in the person's name. The store reads the signature once more with the key. */
async function mayGoOut(deps: Deps, job: ClaimedIntent, needsModel: boolean): Promise<IntentResult | null> {
  if (!(await stillWanted(deps, job))) return calledOff()
  const now = await removalStanding(deps, job.userId)
  if (now.state !== 'on') return { status: 'put_back', outcome: `removal_${now.state}`, retryAt: Date.now() + 15 * MINUTE }
  if (await turnStillRuns(deps, job.userId)) return { status: 'put_back', outcome: 'busy', retryAt: Date.now() + 5 * MINUTE }
  return needsModel && !now.model ? { status: 'put_back', outcome: 'budget', retryAt: Date.now() + 60 * MINUTE } : null
}

/**
 * Asked last, once the site is ours alone and right before the form or link goes out: minutes can lie between the key and this. The
 * signature, a pause, "not me", the plan and the operator's hold are all read afresh. Anything against it: nothing is started.
 */
const mayStillGoOut = async (deps: Deps, job: ClaimedIntent): Promise<boolean> =>
  (await stillWanted(deps, job)) && (await deps.store.getListing(job.userId, job.listingId!))?.approved === true && (await removalStanding(deps, job.userId)).state === 'on'

const goalDone = async (deps: Deps, userId: string, listingId: string, outcome: string, evidence: CaseEvidence) => {
  for (const kind of ['remove_listing', 'prove_gone'] as const) await deps.store.closeGoal(userId, await deps.store.openGoal(userId, { kind, listingId }), { status: 'done', outcome, evidence })
}

// ───────────── the form ─────────────

export async function optOutJob(deps: Deps, job: ClaimedIntent): Promise<IntentResult> {
  const site = getSite(job.siteId!)!
  let out: IntentResult | undefined
  const go = async () => {
    out = await sendForm(deps, job, site)
  }
  // Sites that one request covers are worked one after the other: the second finds what the first sent.
  if (!site.optOutGroup) await go()
  else if (!(await withLock(deps, `sepia-optout:${job.userId}:${site.optOutGroup}`, go))) return { status: 'put_back', outcome: 'same_request', retryAt: Date.now() + 2 * MINUTE }
  return out!
}

async function sendForm(deps: Deps, job: ClaimedIntent, site: PeopleSearchSite): Promise<IntentResult> {
  const { store } = deps
  const { userId } = job
  const no = await mayGoOut(deps, job, true)
  if (no) return no
  const listing = await store.getListing(userId, job.listingId!)
  if (!listing?.approved) return ended('answered_meanwhile', 'the person took back their yes')
  const covered = await coveredBySister(deps, userId, listing, site)
  if (covered) return covered
  const r = await deps.removal.optOut({ userId, listingId: listing.id, begin: () => store.beginSubmission(job.id, job.token), ready: () => mayStillGoOut(deps, job) })
  if (r.submission === 'sent') await store.openGoal(userId, { kind: 'prove_gone', listingId: listing.id })
  return toResult(r)
}

/** One request to the owner went out for another of its sites, and the owner's page says that it covers this one. */
async function coveredBySister(deps: Deps, userId: string, listing: ListingRecord, site: PeopleSearchSite): Promise<IntentResult | null> {
  const { store } = deps
  const sisters = new Set(coveredWith(site).map((s) => s.id))
  if (!sisters.size) return null
  const since = Math.max(Date.now() - COVERED_MS, listing.submittedAt ?? 0)
  const other = (await store.listListings(userId)).filter((l) => l.approved && sisters.has(l.siteId) && (SENT.includes(l.status) || l.status === 'removed') && (l.submittedAt ?? 0) > since).sort((a, b) => b.submittedAt! - a.submittedAt!)[0]
  if (!other) return null
  if ((await store.unsettledSubmissions(userId)).some((s) => s.listingId === other.id)) return ended('same_request', 'one request covers it, and it is unclear whether that went out: look at the other listing first')
  const run = (await store.listOptOutRuns(userId, other.id)).filter((x) => !x.dryRun).at(-1)
  const evidence: CaseEvidence | null = run ? { kind: 'opt_out', id: run.id } : other.taskId ? { kind: 'task', id: other.taskId } : null
  if (!evidence) return null
  await store.setListingStatus(userId, listing.id, other.status === 'opted_out' ? 'opted_out' : 'submitted', { retryAt: null, needs: null, submittedAt: other.submittedAt })
  await store.openGoal(userId, { kind: 'prove_gone', listingId: listing.id })
  await store.addEvent(userId, { actor: 'agent', kind: 'ps_opt_out_covered', ref: null, summary: `${site.name} and ${getSite(other.siteId)!.name} belong to one company, and its page says that one request covers both. The one already sent counts for this listing too.`, data: { listingId: listing.id, siteId: site.id, with: other.id } })
  return { status: 'done', outcome: 'covered', evidence, ...said(`the request sent on ${other.siteId} covers this site too`) }
}

// ───────────── the link ─────────────

export async function confirmLinkJob(deps: Deps, job: ClaimedIntent): Promise<IntentResult> {
  const { store } = deps
  const { userId } = job
  const no = await mayGoOut(deps, job, true)
  if (no) return no
  // The site answered: whatever was unclear about the form, it arrived.
  const mail = (await store.unhandledInbound(userId)).find((m) => m.authentic && isPeopleSearchRef(m.ref) && listingIdOfRef(m.ref) === job.listingId)
  if (mail) for (const s of await store.unsettledSubmissions(userId)) if (s.listingId === job.listingId && s.kind === 'opt_out' && s.state === 'unclear') await store.settleSubmission(userId, s.key, 'sent', { kind: 'message', id: mail.id })
  return toResult(await deps.removal.confirmLink({ userId, listingId: job.listingId!, begin: () => store.beginSubmission(job.id, job.token), ready: () => mayStillGoOut(deps, job) }))
}

// ───────────── the letter ─────────────

/** Under the lock of the person's turn: both write to the same requests, and count the same day's letters. */
export async function letterJob(deps: Deps, job: ClaimedIntent): Promise<IntentResult> {
  const { store } = deps
  const { userId } = job
  const no = await mayGoOut(deps, job, false)
  if (no) return no
  const site = getSite(job.siteId!)!
  const customer = await store.getCustomer(userId)
  const broker = customer?.jurisdiction ? letterBrokerFor(site, customer.jurisdiction, await takesLetters(deps)) : undefined
  if (!broker) return ended('no_address', 'the company has no address for letters')
  let r: RemovalEnd | undefined
  let approved = false
  const free = await withLock(deps, `sepia-turn:${userId}`, async () => {
    // The letter is about this listing. Code can take the yes back too: the address shows somebody else, or the legal name changed.
    approved = (await store.getListing(userId, job.listingId!))?.approved === true
    if (approved) r = await deps.removal.firstLetter({ userId, brokerId: broker.id, begin: () => store.beginSubmission(job.id, job.token), ready: () => mayStillGoOut(deps, job) })
  })
  if (!free) return { status: 'put_back', outcome: 'busy', retryAt: Date.now() + 3 * MINUTE }
  if (!approved) return ended('answered_meanwhile', 'the yes to that listing was taken back')
  const sent = r!.ref && r!.status === 'done' ? await store.lastOutbound(userId, r!.ref) : null
  return toResult({ ...r!, ...(sent ? { evidence: { kind: 'message', id: sent.id } } : {}) })
}

// ───────────── looking again ─────────────

/** What a look says about forms and links nobody saw the end of: still there, so nothing shows that they arrived. */
async function settle(deps: Deps, userId: string, listingId: string, state: 'sent' | 'not_sent', attemptId: string): Promise<void> {
  for (const s of await deps.store.unsettledSubmissions(userId)) if (s.listingId === listingId && s.state === 'unclear') await deps.store.settleSubmission(userId, s.key, state, { kind: 'attempt', id: attemptId })
}

export async function recheckJob(deps: Deps, job: ClaimedIntent, c: CaseFile): Promise<IntentResult> {
  const { store } = deps
  const { userId } = c
  const site = getSite(job.siteId!)!
  const listing = await store.getListing(userId, job.listingId!)
  if (!listing?.approved || listing.status === 'removed' || listing.status === 'rejected') return ended('answered_meanwhile', 'there is nothing to look at any more')
  if (!deps.browser.page) return ended('our_side', 'our own browser cannot open pages')
  // Planned some days ago, and the site turned somebody away since: what held then is asked again now.
  if ((awayUntil(c, site.id) ?? 0) > c.now) return ended('look_rests', 'the last look at that site ended in a human check or a refusal, so nobody goes back there for some weeks')
  if (pagesShut(c, site)) return ended('look_rests', 'its page could not be read earlier today, so it is not opened twice')
  if (!(await stillWanted(deps, job))) return calledOff()
  const startedAt = Date.now()
  const page = await deps.browser.page({ url: listing.listingUrl, domains: site.domains }, { ready: () => stillWanted(deps, job) }).catch(noAnswer(deps, job))
  if (!page || page.reason) return { status: 'retry', outcome: 'our_side', retryAt: Date.now() + 10 * MINUTE, ...said('our own browser was not available') }

  const names = [c.legalName, ...(c.hints.otherNames ?? []), listing.name]
  const finalUrl = page.proof?.finalUrl ?? null
  const moved = !finalUrl || !samePage(finalUrl, listing.listingUrl)
  const text = page.lines.map((l) => l.text).join('\n')
  let verdict: PageState = page.outcome === 'read' ? listingPageState(text, names, site, moved) : 'unreadable'
  // A name in a side box ("others named so") is not this listing.
  if (verdict === 'listed' && listingPageState(page.lines.flatMap((l) => (l.kind === 'main' ? [l.text] : [])).join('\n'), names, site, moved) !== 'listed') verdict = 'unreadable'
  // Not found, by its status: the same proof `openListing` takes, and never where the page names somebody of that name.
  if (page.outcome === 'read' && verdict === 'unreadable' && pageIsAway(page.proof?.httpStatus, text, names)) verdict = 'gone'
  if (verdict === 'listed') {
    // An address is not a person: another record there now is asked about, never removed on the old yes.
    // Another one only where nothing we knew is on the page any more, or a detail that is clearly theirs does not fit.
    const { candidate, elsewhere } = await verifyPage({ harness: null, model: '', maxCostUsd: 0, lines: page.lines, names, relatives: listing.relatives })
    if (candidate && !sameRecord(listing, candidate, { now: c.now, readAt: listing.lastSeenAt, elsewhere })) {
      const id = await store.addSearchAttempt(userId, { scanId: c.scanId, siteId: site.id, listingId: listing.id, label: '', outcome: 'read', notes: '', screenshot: null, proof: { startUrl: listing.listingUrl, finalUrl, pageTitle: null, searchedName: listing.name, searchedPlace: null, startedAt, finishedAt: Date.now(), answer: null, browser: page.proof?.browser ?? null } })
      // Drops the old yes, keeps what the address shows now, and asks (`place`).
      await place(deps, c, judgeFor(deps, c), site, { ...candidate, phones: candidate.phones ?? [], listingUrl: listing.listingUrl, screenshot: page.screenshot })
      return { status: 'done', outcome: 'other_person', evidence: { kind: 'attempt', id }, ...said(`{L:${listing.id}} shows somebody else now; nothing more is sent for it before the person says whether it is them`) }
    }
  }
  const attemptId = await store.addSearchAttempt(userId, {
    scanId: c.scanId, siteId: site.id, listingId: listing.id, label: listing.name, outcome: verdict, screenshot: page.screenshot,
    notes: page.outcome === 'read' ? '' : page.outcome === 'captcha_failed' ? 'The page asked for a human check.' : page.outcome === 'blocked' ? 'The site did not let us see the page.' : 'The page could not be read.',
    page: { lines: page.lines, textHash: page.textHash },
    proof: { startUrl: listing.listingUrl, finalUrl, pageTitle: page.proof?.pageTitle ?? null, searchedName: listing.name, searchedPlace: null, startedAt: page.proof?.startedAt ?? startedAt, finishedAt: page.proof?.finishedAt ?? Date.now(), answer: listingPageLine(text, names, site, verdict), httpStatus: page.proof?.httpStatus ?? null, browser: page.proof?.browser ?? null },
  })
  const evidence: CaseEvidence = { kind: 'attempt', id: attemptId }

  if (verdict === 'gone') {
    await settle(deps, userId, listing.id, 'sent', attemptId)
    await store.setListingStatus(userId, listing.id, 'removed')
    // It went without the step the person had a card for: nothing is asked of them any more.
    // The question whether it is still there closed with the status.
    if (listing.status === 'manual' && listing.taskId && c.openTasks.has(listing.taskId)) await store.resolveTask(userId, listing.taskId, null)
    const again = await searchAfresh(deps, job, c, site, listing).catch((err) => (deps.log.error('the search after a removal failed', { userId, siteId: site.id, err }), { found: null, costUsd: 0 }))
    const more = { none: ` A new search of ${site.name} did not show you either.`, other: ` A new search of ${site.name} showed another listing that may be you.`, same: ` ${site.name}'s search still names it; that usually goes by itself.` }
    await store.addEvent(userId, { actor: 'system', kind: 'ps_listing_removed', ref: null, summary: `Your listing on ${site.name} is gone: its page no longer shows you.${again.found ? more[again.found] : ''}`, data: { listingId: listing.id, siteId: site.id, search: again.found } })
    await goalDone(deps, userId, listing.id, again.found === 'none' ? 'not_found_again' : 'page_gone', evidence)
    return { status: 'done', outcome: again.found === 'none' ? 'not_found_again' : 'page_gone', evidence, costUsd: again.costUsd, ...said({ none: 'gone, and a fresh search of the site shows nobody who fits', other: 'that page is gone, but a fresh search shows another listing that may be them', same: 'that page is gone; the site still names it in its search', no: 'that page is gone; the site did not answer every search that would show whether they are still there' }[again.found ?? 'no']) }
  }
  if (verdict === 'listed') {
    const state = listingState(listing, c)
    await settle(deps, userId, listing.id, 'not_sent', attemptId)
    // No form of ours is out: a letter or the person was asked, and there is no try to count.
    if (!SENT.includes(listing.status)) return { status: 'done', outcome: 'still_there', evidence, ...said(`{L:${listing.id}} is still up; the company or the person was asked, so it is looked at again`) }
    // Sites take days. It is sent again only when nobody knew whether it had gone, or after the last planned look.
    const over = state.removal === 'unclear' || state.rechecks + 1 >= RECHECK_DAYS.length
    if (!over) return { status: 'done', outcome: 'still_there', evidence, ...said(`{L:${listing.id}} is still up; sites take days, so it is looked at again`) }
    const attempts = await outlived(deps, userId, listing, site, 'system')
    return { status: 'done', outcome: 'outlived_opt_out', evidence, ...said(`{L:${listing.id}} is still up, so that try did not work (${attempts} of ${OPT_OUT_ROUNDS})`) }
  }
  const away = page.outcome === 'captcha_failed' ? 'human_check' : page.outcome === 'blocked' ? 'refused' : 'unreadable'
  return { status: 'failed', outcome: away, evidence, ...said(away === 'unreadable' ? 'the page could not be read as an answer; it is looked at again later' : `the site does not let us look${listing.status === 'opted_out' ? '; it did confirm the removal' : ''}. That proves nothing either way`) }
}

/** Seen still up after its opt-out, by us or by the person: that try did not work. Returns how many did not. */
async function outlived(deps: Deps, userId: string, listing: ListingRecord, site: PeopleSearchSite, by: 'system' | 'user'): Promise<number> {
  const { attempts, gaveUp, next } = await stillUp(deps, userId, listing)
  await deps.store.addEvent(userId, { actor: by, kind: 'ps_still_listed', ref: null, summary: `${by === 'user' ? `You looked: your listing on ${site.name}` : `Your listing on ${site.name}`} is still up after the opt-out. ${gaveUp ? 'The form does not help there, so your agent looks for another way.' : next}`, data: { listingId: listing.id, siteId: site.id, attempts, gaveUp } })
  return attempts
}

/**
 * The second level of "gone": the page is away, and the site's own search shows no listing that may be them: asked as the listing was
 * found (a former name, a past city) and as they are called and live now (`searchesForGone`). Unless every one of these was answered,
 * nothing is said about the site. What it shows instead is kept and judged like any other find: people come back at a new address.
 */
async function searchAfresh(deps: Deps, job: ClaimedIntent, c: CaseFile, site: PeopleSearchSite, listing: ListingRecord): Promise<{ found: 'none' | 'other' | 'same' | null; costUsd: number }> {
  const { userId } = c
  if (!searchable(site)) return { found: null, costUsd: 0 }
  const wanted = clearingSearches(site, listing, knownPerson(c), c.now)
  // Without the listing's own name and place the usual search is still worth making: it may show them at a new address.
  const legal = c.facts.find((f) => f.kind === 'name' && f.role === 'legal' && f.standing === 'given')
  const home = c.facts.find((f) => f.kind === 'city' && f.role === 'current' && f.standing === 'given')
  const usual = legal ? variantsFor(c, site, legal.id, takesCity(site) ? (home?.id ?? null) : null, c.now).slice(0, 1) : []
  const gone = normalizeListingUrl(listing.listingUrl)
  let costUsd = 0
  let answered = 0
  let found: 'none' | 'other' | 'same' = 'none'
  let now = c
  for (const v of wanted ?? usual) {
    if (!(await stillWanted(deps, job)) || (!site.plainSearch && !(await scanMayUseAi(deps, userId, { quiet: true, again: true })))) break
    const room = roomFor(deps, job, c)
    if (!site.plainSearch && (await room()) !== 'ok') break
    const { res, attemptId } = await searchWithRetry(deps, site, { url: v.url, domains: site.domains, inputs: v.inputs, maxCandidates: MAX_LISTINGS, maxScreenshots: pagesShut(c, site) ? 0 : 3, timeoutSeconds: site.plainSearch ? 120 : 240, ...(site.plainSearch ? { useAi: false } : {}) }, { userId, scanId: c.scanId, ref: c.ref, again: true, label: v.label, room, ready: () => stillWanted(deps, job) }, 1)
    costUsd += res.costUsd ?? 0
    // One that was not answered leaves the question open, and a site that turned us away is not asked for the next.
    if (!ANSWERED.has(res.outcome) || !attemptId) break
    answered++
    now = (await loadCase(deps, userId, c.scanId, c.searching ? c.round : null))!
    const judge = judgeFor(deps, now, res.candidates)
    for (const x of res.candidates) {
      if (normalizeListingUrl(x.listingUrl) === gone) {
        if (found === 'none') found = 'same'
      } else if (await place(deps, now, judge, site, x, { attemptId, foundAs: { name: v.inputs.fullName, place: placeOf(v) } })) found = 'other'
    }
  }
  if (!answered) return { found: null, costUsd }
  // The report calls a site clear only from a result written after the page was gone.
  if (found !== 'same') await siteResult(deps, now, site, costUsd)
  return { found: found === 'none' && (!wanted || answered < wanted.length) ? null : found, costUsd }
}

// ───────────── handing over to the person ─────────────

export async function handOverRemovalJob(deps: Deps, job: ClaimedIntent, c: CaseFile): Promise<IntentResult> {
  const { store } = deps
  const { userId } = c
  const site = getSite(job.siteId!)!
  const listing = await store.getListing(userId, job.listingId!)
  if (!listing?.approved || ['removed', 'rejected', 'manual'].includes(listing.status)) return ended('answered_meanwhile', 'there is nothing to hand over any more')
  if ((await removalStanding(deps, userId)).state !== 'on') return { status: 'put_back', outcome: 'removal_waits', retryAt: Date.now() + 15 * MINUTE }
  const blocker = siteNeeds(site)
  const needs = blocker === 'phone' || blocker === 'account' ? blocker : 'site'
  const card = handoffTask(needs, await siteAsKnown(deps, site), { sent: mayHaveGoneOut(listing) })
  const also = coveredWith(site).filter((s) => c.listings.some((l) => l.siteId === s.id && l.approved && l.status !== 'removed')).map((s) => s.name)
  const id = await store.addTask(userId, { ref: null, ...card, body: also.length ? `${card.body} The company says one request there also covers ${also.join(' and ')}.` : card.body })
  await store.setListingStatus(userId, listing.id, 'manual', { needs, retryAt: null })
  await store.setListingTask(userId, listing.id, id)
  if (needs === 'site') await store.noteForm(userId, listing.id, { cardAt: Date.now() })
  await store.addEvent(userId, { actor: 'agent', kind: 'ps_handoff', ref: null, summary: `${site.name}'s opt-out needs ${NEEDS_LABEL[needs]}. A card has everything ready.`, data: { listingId: listing.id, siteId: site.id, reason: needs } })
  return { status: 'done', outcome: 'handed_over', evidence: { kind: 'task', id }, ...said(`the person has a card for {L:${listing.id}} with the page and what to type`) }
}

/** Asks the person to look with their own browser. The request went out, and that nobody of ours could look is no word against it. */
export async function handOverLookJob(deps: Deps, job: ClaimedIntent, c: CaseFile): Promise<IntentResult> {
  const { store } = deps
  const { userId } = c
  const site = getSite(job.siteId!)!
  const listing = await store.getListing(userId, job.listingId!)
  if (!listing?.approved || !SENT.includes(listing.status)) return ended('answered_meanwhile', 'there is nothing to look at any more')
  if ((await removalStanding(deps, userId)).state !== 'on') return { status: 'put_back', outcome: 'removal_waits', retryAt: Date.now() + 15 * MINUTE }
  const id = await store.addTask(userId, {
    ref: null, kind: 'question', title: `Is your listing on ${site.name} still there?`,
    body: `We asked ${site.name} to remove this listing. We looked at its page several times since and could not read it, so we do not know whether it is gone. Your own browser may show it. Open the page and tell us what you see.`,
    options: Object.values(LOOK_ANSWERS),
  })
  await store.setListingTask(userId, listing.id, id)
  await store.addEvent(userId, { actor: 'agent', kind: 'ps_handoff', ref: null, summary: `Sepia could not read the page of your listing on ${site.name}, so it cannot say whether the listing is gone. A card asks you to look.`, data: { listingId: listing.id, siteId: site.id, reason: 'look' } })
  return { status: 'done', outcome: 'handed_over', evidence: { kind: 'task', id }, ...said(`the person was asked to look at {L:${listing.id}} with their own browser`) }
}

/** What they saw. "Gone" is their word and is kept as that: only a page we read ourselves proves it. */
export async function applyLookAnswer(deps: Deps, userId: string, listing: ListingRecord, taskId: string, answer: string | null): Promise<void> {
  const site = getSite(listing.siteId)
  // Something else has settled it since the card went up.
  if (!site || !listing.approved || !SENT.includes(listing.status)) return
  // Asked about an earlier request: what they saw says nothing about the one that went out since.
  const askedAt = (await deps.store.getTask(userId, taskId))?.createdAt ?? 0
  if (listing.submittedAt !== null && askedAt < listing.submittedAt) return
  if (answer === LOOK_ANSWERS.up) await outlived(deps, userId, listing, site, 'user')
  else await deps.store.addEvent(userId, { actor: 'user', kind: 'ps_looked_yourself', ref: null, summary: answer === LOOK_ANSWERS.gone ? `You looked at your listing on ${site.name} and saw that it is gone. Sepia could not read the page itself.` : `You looked at your listing on ${site.name} and could not tell whether it is still there.`, data: { listingId: listing.id, siteId: site.id, gone: answer === LOOK_ANSWERS.gone } })
}

export async function handOverSearchJob(deps: Deps, job: ClaimedIntent, c: CaseFile): Promise<IntentResult> {
  const site = getSite(job.siteId!)!
  if (!readySearch(deps, c, site).length) return ended('not_searchable', 'there is no ready search for that site')
  const id = await deps.store.addTask(c.userId, {
    ref: null, kind: 'question', title: `Look for yourself on ${site.name}?`,
    body: `${site.name} does not let Sepia's browser search it. Your own browser is usually let in. Open the ready search below. If you see a listing that is you, copy its web address and paste it here. Sepia checks it and starts the removal once you confirm it.`,
    options: [HANDOVER_ANSWERS.nothing, HANDOVER_ANSWERS.skip],
  })
  await deps.store.addEvent(c.userId, { actor: 'agent', kind: 'ps_handoff', ref: null, summary: `${site.name} does not let Sepia's browser search it. A card has a search ready for you.`, data: { siteId: site.id, reason: 'search' } })
  return { status: 'done', outcome: 'handed_over', evidence: { kind: 'task', id }, ...said(`the person has a ready search for ${site.id}`) }
}

/**
 * Where a ready search opens. This is the whole of the "search provider" for the person's own device: a query goes in, an
 * address comes out, and nothing is asked by us.
 */
const READY_SEARCH: Record<WebEngine, (query: string) => string> = {
  google: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  startpage: (q) => `https://www.startpage.com/sp/search?query=${encodeURIComponent(q)}`,
  duckduckgo: (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
  bing: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
  brave: (q) => `https://search.brave.com/search?q=${encodeURIComponent(q)}`,
  mojeek: (q) => `https://www.mojeek.com/search?q=${encodeURIComponent(q)}`,
}

/** The site's own search with their name filled in, and the same on a search engine, unless they want none asked. */
function readySearch(deps: Pick<Deps, 'env'>, c: CaseFile, site: PeopleSearchSite): { label: string; url: string }[] {
  const facts = queryFacts(c)
  const legal = facts.find((f) => f.kind === 'name' && f.role === 'legal')
  if (!legal) return []
  const home = facts.find((f) => f.kind === 'city' && f.role === 'current') ?? null
  const own = variantsFor(c, site, legal.id, takesCity(site) ? (home?.id ?? null) : null, c.now)[0]?.url
  const made = composeWebQuery({ name: legal.id, spelling: 'first_last', all: home ? [home.id] : [], any: [], sites: [site.id], notSites: [], words: [] }, facts, queryable(), { commonName: nameIsCommon(c.legalName) && !!home, now: c.now })
  const engine = deps.env.investigator.web.engines[0]
  return [
    ...(own?.startsWith('https://') ? [{ label: `Search ${site.name}`, url: own }] : []),
    ...(made.ok && engine && c.hints.webSearch !== false ? [{ label: `Search for ${site.name} pages on ${WEB_ENGINE_NAMES[engine]}`, url: READY_SEARCH[engine](made.query.text) }] : []),
  ]
}

const VALUE_LABELS: readonly [key: string, label: string][] = [['listingUrl', 'Address of your listing'], ['fullName', 'Name'], ['email', 'Your Sepia email address'], ['city', 'City'], ['state', 'State'], ['birthYear', 'Birth year'], ['dateOfBirth', 'Date of birth']]

/** The site a ready search was handed over for, by its card. */
export async function searchSiteOf(deps: Pick<Deps, 'store'>, userId: string, task: Pick<Task, 'id' | 'kind' | 'options'>): Promise<PeopleSearchSite | null> {
  if (task.kind !== 'question' || !task.options.includes(HANDOVER_ANSWERS.nothing)) return null
  const job = (await deps.store.intentOutlines(userId, { statuses: ['done'], limit: 2000 })).find((j) => j.kind === 'hand_over_search' && j.evidence?.id === task.id)
  return (job?.siteId && getSite(job.siteId)) || null
}

/** What a card that hands over a step shows besides its text. Made when it is looked at, so nothing personal is kept on the card. */
export async function presentHandover(deps: Deps, userId: string, task: Task, listing: ListingRecord | null): Promise<{ link: Task['link']; handover: TaskHandover | null; outcomes: Record<string, string> } | null> {
  if (listing) {
    const site = getSite(listing.siteId)
    if (site && task.options.includes(LOOK_ANSWERS.up))
      return {
        link: { label: `Open the listing on ${site.name}`, url: listing.listingUrl },
        handover: null,
        outcomes: { [LOOK_ANSWERS.gone]: 'We note that you saw it gone. We do not count it as proven, because we could not read the page ourselves.', [LOOK_ANSWERS.up]: 'We ask for its removal again, or look for another way.', [LOOK_ANSWERS.unsure]: 'We note that. It proves nothing either way.' },
      }
    const profile = listing.needs === 'site' && listing.status === 'manual' ? await deps.store.getProfile(userId) : null
    if (!site || !profile) return null
    const values = optOutValues(profile, listing.listingUrl, site, site.formRequires ? await deps.store.getSearchHints(userId) : {})
    return {
      link: { label: `Open ${site.name}'s removal form`, url: optOutTarget(await siteAsKnown(deps, site)) },
      handover: { links: [{ label: 'See the listing', url: listing.listingUrl }], values: VALUE_LABELS.flatMap(([k, label]) => (values[k] ? [{ label, value: values[k] }] : [])), paste: null },
      outcomes: {
        [LISTING_ANSWERS.done]: `We note that you sent it, watch for ${site.name}'s email and check the listing in a few days.`,
        [HANDOVER_ANSWERS.couldNot]: 'We note that and look for another way, such as a letter to the company.',
      },
    }
  }
  const site = await searchSiteOf(deps, userId, task)
  const scan = site && (await deps.store.latestScan(userId))
  const c = scan && (await loadCase(deps, userId, scan.id, null))
  if (!site || !c) return null
  const [first, ...more] = readySearch(deps, c, site)
  return {
    link: first ?? null,
    handover: { links: more, values: [], paste: { site: site.name, domain: site.domains[0]! } },
    outcomes: { [HANDOVER_ANSWERS.nothing]: `We note that you saw nothing on ${site.name}. That does not prove you are not listed.`, [HANDOVER_ANSWERS.skip]: `We do not ask about ${site.name} again for some months.` },
  }
}

/** The answer to a ready search without an address. True when the card was one. */
export async function applySearchAnswer(deps: Deps, userId: string, task: Pick<Task, 'id' | 'kind' | 'options'>, answer: string | null): Promise<boolean> {
  const site = await searchSiteOf(deps, userId, task)
  if (!site) return false
  if (answer === HANDOVER_ANSWERS.nothing) await deps.store.addEvent(userId, { actor: 'user', kind: 'ps_searched_yourself', ref: null, summary: `You looked on ${site.name} yourself and saw no listing of yours.`, data: { siteId: site.id } })
  await wakeCase(deps, userId)
  return true
}

/** Pages of a site that are never somebody's listing. */
const NOT_A_LISTING = /opt-?out|remov(?:e|al)|suppress|log-?in|sign-?(?:in|up)|register|checkout|account|privacy|contact/i

export type Pasted = { ok: true } | { ok: false; error: 'not_found' | 'not_a_listing' | 'said_not_you'; message: string }

/**
 * The address of a listing the person found on their own device. It is a lead like any other: opened where the site lets us,
 * judged by the same rules, and asked about before anything is sent. Only what they pasted is known of it.
 */
export async function pasteListing(deps: Deps, userId: string, task: Task, pasted: string): Promise<Pasted> {
  const { store } = deps
  const site = task.status === 'open' ? await searchSiteOf(deps, userId, task) : null
  const scan = site && (await store.latestScan(userId))
  const c = scan && (await loadCase(deps, userId, scan.id, scan.status === 'running' ? scan.round : null))
  if (!site || !c) return { ok: false, error: 'not_found', message: 'This card is closed.' }
  const url = normalizeListingUrl(pasted.trim())
  if (!onSite(url, site) || NOT_A_LISTING.test(new URL(url).pathname)) return { ok: false, error: 'not_a_listing', message: `That is not the address of a listing on ${site.name}. It starts with https:// and has ${site.domains[0]} in it. Open your listing and copy the address from the top of your browser.` }
  const judge = judgeFor(deps, c)
  const p = await place(deps, c, judge, site, { listingUrl: url, name: c.legalName, age: null, locations: [], relatives: [], phones: [], screenshot: null }, { engine: FROM_PERSON })
  if (!p) return { ok: false, error: 'said_not_you', message: 'You said before that this listing is not you. You can change that under People search.' }
  await store.resolveTask(userId, task.id, null)
  await store.addEvent(userId, { actor: 'user', kind: 'ps_listing_pasted', ref: null, summary: `You gave Sepia the address of a listing on ${site.name}. It is checked now.`, data: { listingId: p.listing.id, siteId: site.id } })
  await wakeCase(deps, userId)
  return { ok: true }
}

// ───────────── what is left after a crash ─────────────

/**
 * The worker died with the key out: the form may have gone. The listing waits like one whose page did not confirm it: the
 * site's email is still matched to it, and it is looked at before anything is sent again.
 */
export async function noteMayHaveSent(deps: Deps, lost: readonly RecoveredIntent[]): Promise<void> {
  const { store } = deps
  for (const r of lost) {
    if (!r.mayHaveSent || !r.listingId || r.kind !== 'opt_out') continue
    const l = await store.getListing(r.userId, r.listingId)
    if (!l?.approved || l.status === 'removed') continue
    const now = Date.now()
    await store.setListingStatus(r.userId, l.id, 'awaiting_email', { submittedAt: now, confirmMailAt: null, retryAt: now + UNCONFIRMED_WAIT_DAYS * DAY, recordKnown: false, pickChecked: false })
    await store.addEvent(r.userId, { actor: 'system', kind: 'ps_opt_out_unconfirmed', ref: null, summary: `${getSite(l.siteId)?.name ?? 'A site'}'s opt-out was cut off on our side and may have been sent. Sepia looks at the listing before it sends anything again.`, data: { listingId: l.id, siteId: l.siteId, final: false, reason: 'cut_off' } })
  }
}
