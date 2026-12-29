// The case as the person sees it: what is being done for them now, why, what came of the last steps and what waits for them
// (contracts `CaseNow`, part of GET /api/people-search). Read from the stored jobs. Nothing here decides anything.
//
// The sentences are made here, from fixed words and the person's own details. The one text a model wrote is the lead's
// reason: it never saw a value, its ids are written out (`plainWhy`), and one that still holds machine words is replaced by
// the fixed reason of that step.

import { HANDOVER_ANSWERS, LOOK_ANSWERS, WANTS_SAID, type CaseCard, type CaseNow, type CaseStep } from '@sepia/contracts'
import { listNames, WEB, type DirectionKind, type DirectionReason } from '@sepia/core'
import type { FactRecord, IntentDetailRecord } from '@sepia/db'
import { dependentName } from './about.ts'
import { investigatorFor, isWebQuestion, webChoice } from './investigator.ts'
import { getSite } from './sites.ts'
import type { Deps } from './wiring.ts'

const HOUR = 3_600_000
/** How far back finished steps are shown, and how many. */
const SHOWN_MS = 45 * 24 * HOUR
const SHOWN = 60

/** What a sentence is about: "you", or a dependent by name, because the adult who manages them reads it. */
interface Who {
  you: string
  your: string
  youAre: string
}
const who = (name: string | null): Who => (name ? { you: name, your: `${name}'s`, youAre: `${name} is` } : { you: 'you', your: 'your', youAre: 'you are' })

type Say = { doing: string; done: string; tried?: string; plan: string }
type Job = Pick<IntentDetailRecord, 'kind' | 'siteId' | 'nameId' | 'cityId' | 'query'>

/** The step in words: while it runs, once it is over, when it failed, and when it is still to come. */
function sentences(j: Job, facts: ReadonlyMap<string, FactRecord>, w: Who): Say {
  const site = (j.siteId && getSite(j.siteId)?.name) || 'the site'
  const text = (id: string | null) => {
    const f = id ? facts.get(id) : undefined
    return f?.text ? (f.kind === 'city' && f.region ? `${f.text}, ${f.region}` : f.text) : null
  }
  switch (j.kind as DirectionKind) {
    case 'search_site': {
      const city = text(j.cityId)
      const what = `${site} for ${text(j.nameId) ?? w.you}${city ? ` in ${city}` : ''}`
      return { doing: `Searching ${what}`, done: `Searched ${what}`, plan: `Search ${what}` }
    }
    case 'web_search': {
      const with_ = [...(j.query?.all ?? []), ...(j.query?.any ?? [])].flatMap((id) => (facts.get(id)?.kind === 'birth_year' ? [`${w.your} age`] : (text(id) ?? [])))
      const on = (j.query?.sites ?? []).map((id) => getSite(id)?.name ?? id)
      const what = `the web for ${text(j.query?.name ?? null) ?? w.you}${with_.length ? ` with ${listNames(with_)}` : ''}${on.length ? `, on ${listNames(on)}` : ''}`
      return { doing: `Searching ${what}`, done: `Searched ${what}`, plan: `Search ${what}` }
    }
    case 'open_listing':
      return { doing: `Reading the ${site} listing's own page`, done: `Read the ${site} listing's own page`, tried: `Tried to read the ${site} listing's own page`, plan: `Read the ${site} listing's own page` }
    case 'ask_person':
      return { doing: `Writing a question about ${site}`, done: `Asked about a listing on ${site}`, plan: `Ask about a listing on ${site}` }
    case 'opt_out':
      return { doing: `Sending ${site}'s removal form`, done: `Sent ${site}'s removal form`, tried: `Tried ${site}'s removal form`, plan: `Send ${site}'s removal form` }
    case 'confirm_link':
      return { doing: `Opening the link ${site} mailed`, done: `Opened the link ${site} mailed`, tried: `Tried the link ${site} mailed`, plan: `Open the link ${site} mailed` }
    case 'recheck':
      return { doing: `Checking whether the ${site} listing is gone`, done: `Checked whether the ${site} listing is gone`, tried: `Tried to check whether the ${site} listing is gone`, plan: `Check whether the ${site} listing is gone` }
    case 'send_letter':
      return { doing: `Writing to the company behind ${site}`, done: `Wrote to the company behind ${site}`, tried: `Tried to write to the company behind ${site}`, plan: `Write to the company behind ${site}` }
    case 'hand_over_removal':
      return { doing: `Getting ${site}'s removal form ready for ${w.your} own browser`, done: `Got ${site}'s removal form ready for ${w.your} own browser`, plan: `Get ${site}'s removal form ready for ${w.your} own browser` }
    case 'hand_over_look':
      return { doing: `Asking whether the ${site} listing is still there`, done: `Asked whether the ${site} listing is still there`, plan: `Ask whether the ${site} listing is still there` }
    case 'hand_over_search':
      return { doing: `Getting a search on ${site} ready for ${w.your} own browser`, done: `Got a search on ${site} ready for ${w.your} own browser`, plan: `Get a search on ${site} ready for ${w.your} own browser` }
  }
}

/** Null: the step says it by itself, and a reason would only repeat that. */
const reasons = (w: Who): Record<DirectionReason, string | null> => ({
  confirmation_waits: 'The site only acts once its link is opened.',
  // In mode `auto` a sure match is approved without the person, so no yes of theirs is claimed.
  person_confirmed: 'This listing was approved for removal.',
  retry_removal: 'The last try did not go through.',
  still_listed: 'The listing is still up.',
  recheck_due: 'Enough time has passed to check again.',
  check_unclear_submission: 'It is not clear whether the last form arrived. Nothing is sent again before this check.',
  confirm_match: 'It fits, and nothing is sent without your yes.',
  only_person_can_say: 'No page can settle this one.',
  page_did_not_settle_it: 'Its own page did not settle it.',
  page_cannot_be_read: 'Its own page could not be read.',
  page_may_show_more: 'Its own page may name another place or name to search for.',
  page_may_settle_it: `Its own page may show whether it is ${w.you}.`,
  never_searched: null,
  other_name: 'Sites also file people under another name.',
  past_city: 'Old addresses stay listed for years.',
  found_fact: `One of ${w.your} listings shows this, so we search for it too.`,
  retry_search: 'The last try could not be read.',
  search_again: 'It is time to search this site again.',
  site_turned_us_away: 'The site does not let our browser look.',
  person_has_to_finish: 'This step needs a person.',
  removal_keeps_failing: "The site's form keeps failing.",
  looks_unreadable: 'We looked several times and could not read the page. That does not say whether the request worked.',
  web_lead: 'A search engine may show a page the site does not show us.',
  challenged: 'The first answer rested on little, so it is checked again.',
})

/**
 * What came of it. While a round is open the job says how many it showed (case-work.ts). That is forgotten when the round ends,
 * with the strangers in it: from then on it is what is listed on that site now (`onSite`).
 */
function resultOf(j: Pick<IntentDetailRecord, 'kind' | 'outcome' | 'status' | 'detail'>, w: Who, onSite: { sure: number; possible: number }): string {
  const said = (j.detail as { said?: string } | null)?.said ?? ''
  const away: Record<string, string> = {
    human_check: 'It asked for a human check, and we stop there.',
    refused: 'The site refused to let us look.',
    ...WANTS_SAID,
    unreadable: 'The page could not be read.',
    our_side: 'Our own browser was down.',
    our_error: 'Something broke on our side.',
  }
  const words: Record<string, string> = {
    none: j.kind === 'web_search' ? `Nothing that fits ${w.you}.` : 'It showed no match.',
    engines_rest: 'The search engines did not let us look. They rest for now.',
    settled_yes: `The page fits ${w.you}.`,
    settled_no: 'It is somebody else.',
    still_unclear: `Still not clear whether it is ${w.you}.`,
    page_says_little: 'The page does not say enough.',
    not_there_now: 'The listing is not there any more.',
    not_a_listing: 'That page is not a listing of one person.',
    asked: 'The question waits for your answer.',
    sent: 'It went out. The site needs some days.',
    covered: 'One request to the owner covers this site too.',
    same_request: 'One request to the owner covers this site too.',
    needs_person: 'It needs something only you have. There is a card for it.',
    id_refused: 'It wanted an ID document. We refused.',
    unconfirmed: 'We could not see whether it arrived. We check before anything is sent again.',
    record_unclear: 'The form may have been about another person of that name, so we stopped.',
    form_wants_more: 'The form asks for more than we give.',
    confirmed: 'The site confirmed the request.',
    page_gone: `That page no longer shows ${w.you}.`,
    not_found_again: `Gone, and a new search of the site did not show ${w.you} either.`,
    still_there: 'It is still up. We check again.',
    outlived_opt_out: 'It is still up, so that try did not work.',
    other_person: 'It shows somebody else now, so we ask before anything is sent.',
    letter_sent: 'The letter is out.',
    handed_over: 'There is a card for you.',
  }
  if (j.kind === 'search_site' && j.outcome === 'found') {
    const counted = /(\d+) sure, (\d+) possible/.exec(said)
    const { sure, possible } = counted ? { sure: Number(counted[1]), possible: Number(counted[2]) } : onSite
    if (sure) return `${sure} listing${sure === 1 ? '' : 's'} that ${sure === 1 ? 'fits' : 'fit'} ${w.you}${possible ? `, ${possible} that may` : ''}.`
    return possible ? `${possible} listing${possible === 1 ? '' : 's'} that may be ${w.you}.` : `Nobody who fits ${w.you}.`
  }
  if (j.kind === 'web_search' && j.outcome === 'found') {
    if (!said) return `It showed some pages. What may be about ${w.you} is in the list of sites.`
    const n = new Set(said.match(/\{L:[^}]+\}/g)).size
    return n ? `${n} page${n === 1 ? '' : 's'} that may be about ${w.you}.` : `Nothing that fits ${w.you}.`
  }
  // On a page that was opened to look, the site did not let us look; a form it stopped is the same words.
  return away[j.outcome ?? ''] ?? words[j.outcome ?? ''] ?? (j.status === 'done' ? 'Done.' : 'It did not work this time.')
}

/** Ended without having been a step: put back, called off, or answered in the meantime. */
const NO_STEP: ReadonlySet<string> = new Set(['called_off', 'round_ended', 'switched_off', 'spaced_out', 'answered_meanwhile', 'removal_waits', 'fact_withdrawn', 'web_off', 'web_used_up', 'name_not_allowed', 'not_searchable', 'budget', 'busy', 'held', 'letters_wait', 'letters_used_up', 'look_rests'])

/** Words of the machine room, and ids that stand for nothing. A reason with one of these is not shown. */
const NOT_PLAIN = /\b[FLD]\d+\b|[a-z]_[a-z]|[{}<>]|https?:/

const DET = "(?:the|your|their|his|her|a|an|this|that)"
const KIND = "(?:(?:the )?person's|given|uncommon|common|rare|full|legal|exact)"
/** The lead often names the kind before the id ("the legal name F1"). Written out, the id says it alone. */
function withoutKinds(why: string, kindOf: (id: string) => 'legal' | 'birth_year' | 'city' | 'relative' | null): string {
  const before = (words: string, kind: ReturnType<typeof kindOf>, to = '') => (s: string) => s.replace(new RegExp(`${words}(?=\\{F:([^}]+)\\})`, 'gi'), (all: string, ...m: unknown[]) => (kindOf(m.at(-3) as string) === kind ? to : all))
  return [
    before(`(?:\\b${DET} )?(?:\\b${KIND} )*(?:\\b(?:legal name|full name|name|person) )?`, 'legal'),
    before(`(?:\\b${DET} )?(?:\\bperson's )?(?:\\b(?:birth year|year of birth|age) )?`, 'birth_year'),
    before(`\\b${DET} (?:person's )?city `, 'city'),
    (s: string) => s.replace(/\b(?:the person's|the|their|your|an?) (?:person's )?(current|past|earlier|former|previous|old|other) (city|home|address) (?=\{F:)/gi, "the person's $1 $2 "),
    (s: string) => s.replace(/\b(?:the person's|the|their|your|a) relative (?=\{F:)/gi, "the person's relative "),
    (s: string) => s.replace(/\b(?:(?:the|a|this) (?:confirmed )?|their |your )?listing (?=\{L:)/gi, ''),
  ].reduce((s, f) => f(s), why)
}

/** "The person lives" becomes "you live". */
const VERBS = 'lives|gives|says|confirms|uses|needs|wants|knows|appears|shares|names|asks|answers|agrees|adds|goes|does|matches'
const plural = (verb: string) => verb.replace(/(?<=go|do|match)es$|s$/, '')
/** Two words for one thing beside each other: not a sentence after all. */
const GARBLED = /\b(?:name|uncommon|common|legal|full|the|an?) your\b|\byour (?:your|the)\b|\byou (?:is|has|was)\b|\bthe the\b/i

/**
 * The lead's reason with its ids written out (case-file.ts `keepWhy`). Null when it is not a sentence for a person.
 * `name`: a dependent's, on their profile.
 */
export function plainWhy(why: string | null, c: { facts: ReadonlyMap<string, Pick<FactRecord, 'kind' | 'role' | 'text' | 'region'>>; siteOfListing: (id: string) => string | null }, name: string | null): string | null {
  if (!why) return null
  const w = who(name)
  const siteName = (id: string | null) => (id && getSite(id)?.name) || null
  let gap = false
  const lost = () => ((gap = true), '')
  const fact = (id: string) => c.facts.get(id)
  const out = withoutKinds(why, (id) => {
    const f = fact(id)
    return f?.kind === 'name' ? (f.role === 'legal' ? 'legal' : null) : f?.kind === 'city' || f?.kind === 'birth_year' || f?.kind === 'relative' ? f.kind : null
  })
    .replace(/\{(\w+):([^}]+)\}/g, (_, kind: string, id: string) => {
      if (kind === 'S') return siteName(id) ?? lost()
      if (kind === 'L') {
        const site = siteName(c.siteOfListing(id))
        return site ? `the ${site} listing` : lost()
      }
      const f = c.facts.get(id)
      if (!f?.text) return lost()
      if (f.kind === 'birth_year') return `${w.your} age`
      if (f.kind === 'name' && f.role === 'legal') return `${w.your} name`
      return f.kind === 'city' && f.region ? `${f.text}, ${f.region}` : f.text
    })
    // "listing the Spokeo listing", "city Reno": the lead often names the kind before the id.
    .replace(/\b(listing|the listing) (the [^.,;]+? listing)\b/gi, '$2')
    // A site's id, as the lead knows it, is one word like "peoplefinders".
    .replace(/\b[a-z][a-z0-9-]{4,}\b/gi, (id) => (/^.[a-z0-9-]+$/.test(id) ? siteName(id.toLowerCase()) : null) ?? id)
    .replace(/\bthe the\b/gi, 'the')
    // "the Spokeo listing on Spokeo".
    .replace(/\bthe ([^.,;{}]+?) listing (?:on|at|from) \1\b/gi, 'the $1 listing')
    .replace(/\bthe person's\b/gi, w.your)
    .replace(/\bthe person (is|has|was)\b/gi, (_, verb: string) => (name ? `${name} ${verb}` : `you ${{ is: 'are', has: 'have', was: 'were' }[verb.toLowerCase() as 'is']}`))
    .replace(new RegExp(`\\bthe person (${VERBS})\\b`, 'gi'), (_, verb: string) => `${w.you} ${name ? verb : plural(verb)}`)
    .replace(/\bthe person\b/gi, w.you)
    .replace(/\btheirs\b/gi, name ? w.your : 'yours')
    .replace(/\btheir (?=(?:legal|current|past|earlier|former|own|given|other)\b|(?:name|age|city|relatives?|answer|yes|word|birth year)\b)/gi, `${w.your} `)
    .replace(/\bthey (said|confirmed|gave|told|answered)\b/gi, `${w.you} $1`)
    .replace(/\s+/g, ' ')
    .trim()
  if (gap || out.length < 8 || NOT_PLAIN.test(out) || GARBLED.test(out)) return null
  const line = out.slice(0, 300)
  return `${line[0]!.toUpperCase()}${line.slice(1)}${/[.!?]$/.test(line) ? '' : '.'}`
}

/** Null where the investigator is not on for this person: the app then shows what it always did. */
export async function caseNow(deps: Deps, userId: string, now = Date.now()): Promise<CaseNow | null> {
  const { store } = deps
  if ((await investigatorFor(deps, userId)) !== 'on') return null
  const customer = await store.getCustomer(userId)
  if (!customer?.legalName) return null
  const [scan, intents, factRows, listings, tasks, web] = await Promise.all([store.latestScan(userId), store.listIntents(userId, { since: now - SHOWN_MS }), store.listFacts(userId), store.listListings(userId), store.listTasks(userId, 'open'), webChoice(deps, userId)])
  const facts = new Map(factRows.map((f) => [f.id, f]))
  const siteOfListing = new Map(listings.map((l) => [l.id, l.siteId]))
  const name = dependentName(userId, customer.legalName)
  const w = who(name)
  const why = reasons(w)
  const jobs = intents.filter((j) => !j.goal && !j.shadow && j.kind)

  const here = (siteId: string | null) => {
    const up = listings.filter((l) => l.siteId === siteId && l.status !== 'rejected' && !l.ruledOut && !l.engine)
    const sure = up.filter((l) => l.approved || l.verdict === 'match').length
    return { sure, possible: up.length - sure }
  }
  /** Each round asks every site first: in a later one that is a search made again, not a site nobody asked. */
  const askedBefore = (j: IntentDetailRecord) => jobs.some((x) => x.kind === 'search_site' && x.siteId === j.siteId && x.finishedAt !== null && x.finishedAt < j.createdAt) || (!!scan?.round && j.createdAt >= scan.round.since && scan.round.again.includes(j.siteId ?? ''))
  const step = (j: IntentDetailRecord): CaseStep => {
    const over = j.status === 'done' || j.status === 'failed'
    const state = j.status === 'running' ? 'now' : over ? (j.status as 'done' | 'failed') : j.runAfter > now + HOUR ? 'later' : 'next'
    const say = sentences(j, facts, w)
    return {
      id: j.id,
      kind: j.kind as DirectionKind,
      siteId: j.siteId === WEB ? null : j.siteId,
      listingId: j.listingId,
      what: state === 'later' ? say.plan : !over ? say.doing : j.status === 'failed' ? (say.tried ?? say.done) : say.done,
      why: (j.chosenBy === 'lead' ? plainWhy(j.why, { facts, siteOfListing: (id) => siteOfListing.get(id) ?? null }, name) : null) ?? why[j.reason === 'never_searched' && askedBefore(j) ? 'search_again' : (j.reason as DirectionReason)] ?? null,
      chosenBy: j.chosenBy,
      state,
      at: over ? (j.finishedAt ?? j.updatedAt) : state === 'now' ? j.updatedAt : j.runAfter,
      result: over ? resultOf(j, w, here(j.siteId)) : null,
    }
  }
  const running = jobs.filter((j) => j.status === 'running').map(step)
  const queued = jobs.filter((j) => j.status === 'queued').map(step)
  const next = queued.filter((s) => s.state === 'next')

  const cards = tasks.flatMap((t): CaseCard[] => {
    // An old card that asked about search engines: closed when the service starts, and not shown until then.
    if (isWebQuestion(t)) return []
    if (t.kind === 'question' && t.options.includes(HANDOVER_ANSWERS.nothing)) return [{ taskId: t.id, kind: 'search', title: t.title, siteId: jobs.find((j) => j.kind === 'hand_over_search' && j.evidence?.id === t.id)?.siteId ?? null, listingId: null }]
    if (t.options.includes(LOOK_ANSWERS.up)) return listings.filter((x) => x.taskId === t.id && x.approved).map((l) => ({ taskId: t.id, kind: 'look', title: t.title, siteId: l.siteId, listingId: l.id }))
    // Also the link a site mailed that only their own browser gets through.
    const l = listings.find((x) => x.taskId === t.id && (x.status === 'manual' || (t.kind === 'verify_email' && x.status === 'awaiting_email')))
    return l ? [{ taskId: t.id, kind: 'removal', title: t.title, siteId: l.siteId, listingId: l.id }] : []
  })
  const asks = cards.length > 0 || listings.some((l) => l.status === 'found' && !l.approved && !l.ruledOut)
  const searching = scan?.status === 'running' || scan?.status === 'queued'
  const paused = customer.status === 'paused' || customer.stoppedByPersonAt != null
  return {
    state: paused ? 'paused' : running.length || next.length ? 'working' : searching ? 'deciding' : asks ? 'needs_you' : 'quiet',
    now: [...running, ...next],
    later: queued.filter((s) => s.state === 'later').sort((a, b) => a.at - b.at),
    done: jobs.filter((j) => (j.status === 'done' || j.status === 'failed') && !NO_STEP.has(j.outcome ?? '')).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0)).slice(0, SHOWN).map(step),
    cards,
    web,
  }
}
