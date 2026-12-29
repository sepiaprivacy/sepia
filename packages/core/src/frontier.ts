// What could be done next in one person's case? Pure code: it takes the case as ids and states, lists every open
// direction, says why the others are closed, and ranks the open ones. A model may choose from the list; without one,
// `nextDirections()` in this order does the work.
//
// Nothing here holds a name, a city, an age or an address: only ids, kinds and states. So the list can be shown to a
// model as it is, and an id is turned into a value by the code that runs the job. A relative is no kind of direction:
// relatives are compared with, never searched for.
//
// This list is advice about order. Consent, spending, sending limits and the site rules are checked again by the code
// that starts a job, right before it acts.

import { independentSources, type FactKind, type MatchVerdictKind, type MissingFact } from './match.ts'
import { SEARCH_AGAIN_DAYS } from './plan.ts'

// ───────────── the case ─────────────

/**
 * `given`: the person told us. `proven`: confirmed by the person, or on proven listings of unrelated companies.
 * `lead`: on a listing that is theirs, not confirmed: it may start a search and proves nothing. `rejected`: not theirs.
 */
export type FactStanding = 'given' | 'proven' | 'lead' | 'rejected'

export interface FrontierName {
  id: string
  kind: 'legal' | 'other'
  standing: FactStanding
}

export interface FrontierCity {
  id: string
  kind: 'current' | 'past'
  standing: FactStanding
}

export interface FrontierSite {
  id: string
  /** The company behind it, when known. */
  owner: string | null
  /** In the list of allowed sites, running, and searchable without an account. */
  searchable: boolean
  /** Whether its search takes a place. Without one, a name is searched once and not once per city. */
  takesPlace: boolean
  /** Only a model can read its results, so a search costs money. */
  needsModel: boolean
  /** Share of past searches the site answered, 0 to 1, over everybody. Null: never measured. */
  answerRate: number | null
  /**
   * How removal works there. `form`: Sepia sends its opt-out. `person`: only the person can finish it (a phone call, an
   * account). `none`: no way known.
   */
  removal: 'form' | 'person' | 'none'
  /** A deletion letter to the company: can still be sent, is out, or there is no address for one. */
  letter: 'available' | 'sent' | 'none'
  /** Sites with the same word are covered by one opt-out: the owner says so. Then one request goes out for all of them. */
  optOutGroup?: string | null
}

/**
 * How a search ended. `answered`: people, or the site's own "no results". `refused` and `human_check`: the site turned
 * the browser away. `wants_first`: it let us in and wants an agreement, an email address, a card or an account before it shows anything, or
 * it sends the search on to another company. Sepia gives none of these for anybody, so it is closed for the round like the other two. `failed`: it could not be read. `ours`: our side was down or out of budget, so it does not count.
 */
export type SearchEnd = 'answered' | 'refused' | 'human_check' | 'wants_first' | 'failed' | 'ours'
/** The site showed nothing and will not in this round. */
export const isShut = (end: SearchEnd | null | undefined): boolean => end === 'refused' || end === 'human_check' || end === 'wants_first'

export interface FrontierSearch {
  siteId: string
  nameId: string
  /** Null on a site that takes no place, or for a name searched without one. */
  cityId: string | null
  end: SearchEnd
  at: number
}

export interface FrontierListing {
  id: string
  siteId: string
  verdict: MatchVerdictKind
  /** From `matchListing()`. */
  missing: readonly MissingFact[]
  agrees: readonly FactKind[]
  score: number
  /** The listing's own page was read whole since the last change to it. */
  pageRead: boolean
  /** Tries to open its page that did not work, and when the last one was. */
  openFailures: number
  lastOpenAt: number | null
  /**
   * `none`: never asked, or due to be asked again. `open`: waiting for the person. `yes`, `no`: answered (`yes` also
   * for a listing approved another way the person agreed to). `later`: put off.
   */
  question: 'none' | 'open' | 'yes' | 'no' | 'later'
  /**
   * `none`: nothing sent. `sent`: the opt-out went out. `unclear`: the button was pressed and nothing confirmed it.
   * `failed`: it did not go out. `person`: handed to the person. `gone`: its removal is proven.
   */
  removal: 'none' | 'sent' | 'unclear' | 'failed' | 'person' | 'gone'
  /** When the opt-out was last submitted, or may have been. */
  submittedAt: number | null
  /** No opt-out before this time (the wait after a failed one). */
  retryAt: number | null
  /** Opt-outs that failed so far. */
  removalFailures: number
  /** The site refused the opt-out itself, or asked for a human check there: it is not tried again by Sepia's browser. */
  removalTurnedAway: boolean
  /** A confirmation link from the site waits to be opened. */
  confirmLink: boolean
  /** Looks at its page since the last opt-out was sent: when the last one was, how many, and what it showed. */
  recheckedAt: number | null
  rechecks: number
  lastRecheck: 'gone' | 'still_there' | 'cannot_confirm' | null
  /** Its removal was put to the person lately, whatever came of it: they are not asked for the same step again. */
  handedOver?: boolean
  /**
   * No form of ours is out, and somebody else was asked: the company got a letter, or the person a card. When that was. The
   * listing may go because of it, so it is looked at on the same days. `rechecks` then counts from here.
   */
  askedOtherwiseAt?: number | null
  /**
   * After the form went out and our own looks showed nothing, the person was asked to look with their own browser. `open`: no answer
   * yet. `gone`: they saw that it is gone. `unsure`: they could not tell. Seen still up, it is a removal that did not work.
   */
  ownLook?: 'open' | 'gone' | 'unsure' | null
  /** The last look at its site, of any kind, ended in a refusal or a human check: nobody goes back to its page before this time. */
  awayUntil?: number | null
}

export interface FrontierCase {
  now: number
  consent: { search: boolean; remove: boolean }
  names: readonly FrontierName[]
  cities: readonly FrontierCity[]
  sites: readonly FrontierSite[]
  searches: readonly FrontierSearch[]
  listings: readonly FrontierListing[]
  /** Keys of directions that are queued, running or dropped as not worth it: not offered again. */
  taken?: ReadonlySet<string>
  /** Those of them that were dropped. A listing whose page is not worth opening is asked about instead, never left lying. */
  dropped?: ReadonlySet<string>
  /**
   * Read a listing's own page once before the person is asked about it, also when it could not change the verdict: it often names a
   * city or another name that leads to more listings, and once the listing is down it is too late to read it.
   */
  readFirst?: boolean
  /** Sites already handed to the person for a search on their own device, with no answer yet. */
  handedOver?: ReadonlySet<string>
}

export interface FrontierLimits {
  /** Different searches on one site in one round, the first included. */
  searchesPerSite: number
  /** Questions that may wait for the person at once. */
  openQuestions: number
  /** Times a page or a search that could not be read is tried again. */
  retries: number
  /** Opt-outs that may fail on one listing before the person or a letter takes over. */
  removalTries: number
  /** How long a failed read rests, and how long a site that turned the browser away does. In days. */
  failedRestDays: number
  refusedRestDays: number
}
export const FRONTIER_LIMITS: FrontierLimits = { searchesPerSite: 4, openQuestions: 5, retries: 2, removalTries: 4, failedRestDays: 1, refusedRestDays: 30 }

/** After an opt-out a listing is looked at again about this many days after it was sent. */
export const RECHECK_DAYS = [3, 10, 30] as const

const DAY = 86_400_000

/** When a listing's next look is due: null when nothing was sent, it is gone, or every planned look was made. */
export function recheckDueAt(l: Pick<FrontierListing, 'removal' | 'submittedAt' | 'rechecks' | 'recheckedAt'>): number | null {
  if (l.submittedAt === null || (l.removal !== 'sent' && l.removal !== 'unclear')) return null
  // Nobody knows whether an unclear opt-out went out, so its first look comes before anything else is tried.
  if (l.removal === 'unclear' && (l.recheckedAt === null || l.recheckedAt < l.submittedAt)) return l.submittedAt + DAY
  const days = RECHECK_DAYS[l.rechecks]
  return days === undefined ? null : l.submittedAt + days * DAY
}

// ───────────── the directions ─────────────

export type DirectionKind =
  | 'confirm_link' | 'opt_out' | 'recheck' | 'ask_person' | 'open_listing' | 'search_site'
  /** A query on a search engine. Not in this list: the lead composes it, and web-query.ts has the plain ones for without it. */
  | 'web_search'
  /** The person runs a ready-made search on their own device, or finishes a removal only they can. */
  | 'hand_over_search' | 'hand_over_removal'
  /** The person looks at a listing's page with their own browser, where ours could not read it. */
  | 'hand_over_look'
  | 'send_letter'

export type DirectionReason =
  | 'confirmation_waits' | 'person_confirmed' | 'retry_removal' | 'still_listed'
  | 'recheck_due' | 'check_unclear_submission'
  | 'confirm_match' | 'only_person_can_say' | 'page_did_not_settle_it' | 'page_cannot_be_read'
  | 'page_may_settle_it' | 'page_may_show_more'
  | 'never_searched' | 'other_name' | 'past_city' | 'found_fact' | 'retry_search' | 'search_again'
  | 'site_turned_us_away' | 'person_has_to_finish' | 'removal_keeps_failing' | 'looks_unreadable'
  | 'web_lead' | 'challenged'

export interface Direction {
  /** The same for the same work in the same case, so it can be recognised when it comes round again. Ids only. */
  key: string
  kind: DirectionKind
  reason: DirectionReason
  siteId: string
  nameId: string | null
  cityId: string | null
  listingId: string | null
  /** Opens a page on the site: one such job per site at a time. */
  visitsSite: boolean
  needsModel: boolean
  /** Higher first. It has meaning only within one list. */
  rank: number
}

export type ClosedWhy =
  | 'no_consent' | 'already_taken' | 'already_searched' | 'resting' | 'turned_away' | 'wants_first' | 'site_not_searchable' | 'site_limit'
  | 'no_route' | 'same_request' | 'handed_over' | 'question_limit' | 'question_open' | 'retries_used' | 'not_due' | 'unknown_site'

/** Work that exists and is not open now. `until`: when it opens by itself, when that is known. */
export interface ClosedDirection {
  key: string
  kind: DirectionKind
  siteId: string
  listingId: string | null
  why: ClosedWhy
  until: number | null
}

export interface Frontier {
  /** Best first. */
  open: Direction[]
  closed: ClosedDirection[]
  /** The earliest time something closed opens by itself: when to look again if nothing else happens. */
  nextAt: number | null
}

/**
 * The default order. Finishing a removal comes first, then what is due, then what could change a verdict, then new
 * ground. Steps are far enough apart that the points added within a kind never cross into the next.
 */
const BASE: Record<DirectionKind, number> = {
  confirm_link: 9000,
  opt_out: 8000,
  recheck: 7000,
  ask_person: 6000,
  open_listing: 5000,
  search_site: 4000,
  web_search: 3500,
  hand_over_removal: 3000,
  hand_over_look: 2500,
  send_letter: 2000,
  hand_over_search: 1000,
}

/** A site nobody measured yet is tried before one that mostly refuses and after one that mostly answers. */
const UNKNOWN_ANSWER_RATE = 0.5

const usable = (standing: FactStanding) => standing !== 'rejected'
const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n))

export const directionKey = {
  search: (siteId: string, nameId: string, cityId: string | null) => `search_site|${siteId}|${nameId}|${cityId ?? '-'}`,
  listing: (kind: Exclude<DirectionKind, 'search_site' | 'web_search' | 'hand_over_search'>, listingId: string, round: number | string = 0) => `${kind}|${listingId}|${round}`,
  handOverSearch: (siteId: string) => `hand_over_search|${siteId}`,
}

/** Could reading the listing's whole page settle it? Not when something only the person can say is missing. */
export const pageCouldSettle = (missing: readonly MissingFact[]): boolean => missing.length > 0 && missing.every((m) => m.from === 'page')

interface PlannedSearch {
  nameId: string
  cityId: string | null
  reason: DirectionReason
  /** Higher: more likely to find the person. */
  worth: number
}

/**
 * The searches worth running on one site, best first: the legal name where they live, then one thing changed at a time
 * (another name, a past city), then another given name in a given past city. A fact that is only a lead is tried with
 * the legal name or the current city, never with another lead.
 */
export function plannedSearches(c: Pick<FrontierCase, 'names' | 'cities'>, takesPlace: boolean): PlannedSearch[] {
  const names = c.names.filter((n) => usable(n.standing))
  const cities: (FrontierCity | null)[] = takesPlace ? c.cities.filter((x) => usable(x.standing)) : [null]
  if (!cities.length) cities.push(null)
  const out: PlannedSearch[] = []
  // A person with no current city given is searched by the cities there are, so the first one stands in for it.
  const home = cities.find((x) => x?.kind === 'current') ?? cities[0]!
  for (const n of names) {
    for (const city of cities) {
      const moved = city !== home
      const renamed = n.kind !== 'legal'
      const leads = Number(n.standing === 'lead') + Number(city?.standing === 'lead')
      if (leads && moved && renamed) continue
      out.push({
        nameId: n.id,
        cityId: city?.id ?? null,
        reason: leads ? 'found_fact' : renamed ? 'other_name' : moved ? 'past_city' : 'never_searched',
        worth: 100 - 25 * Number(moved) - 30 * Number(renamed) - 10 * leads,
      })
    }
  }
  // Array sort is stable, so names and cities of equal worth stay in the order the person gave them.
  return out.sort((a, b) => b.worth - a.worth)
}

/** Every open direction of the case, best first, with what is closed and why. */
export function frontier(c: FrontierCase, limits: Partial<FrontierLimits> = {}): Frontier {
  const max = { ...FRONTIER_LIMITS, ...limits }
  const open: Direction[] = []
  const closed: ClosedDirection[] = []
  const sites = new Map(c.sites.map((s) => [s.id, s]))
  const taken = c.taken ?? new Set<string>()

  type Offer = Pick<Direction, 'key' | 'kind' | 'reason' | 'siteId'> & Partial<Pick<Direction, 'nameId' | 'cityId' | 'listingId' | 'needsModel'>> & { points: number }
  const close = (d: Pick<Direction, 'key' | 'kind' | 'siteId'> & { listingId?: string | null }, why: ClosedWhy, until: number | null = null) =>
    closed.push({ key: d.key, kind: d.kind, siteId: d.siteId, listingId: d.listingId ?? null, why, until })
  const offer = (d: Offer): boolean => {
    if (taken.has(d.key)) {
      close(d, 'already_taken')
      return false
    }
    const { points, ...rest } = d
    const visitsSite = !['ask_person', 'hand_over_search', 'hand_over_removal', 'hand_over_look', 'send_letter'].includes(d.kind)
    open.push({ nameId: null, cityId: null, listingId: null, needsModel: false, ...rest, visitsSite, rank: BASE[d.kind] + clamp(points, 999) })
    return true
  }

  // A site that turned the browser away, or wants something first, is left alone for a while: no other name, no listing page.
  const turnedAway = new Map<string, number>()
  const latest = new Map<string, FrontierSearch>()
  for (const s of c.searches) {
    if (s.end !== 'ours' && s.at >= (latest.get(s.siteId)?.at ?? -Infinity)) latest.set(s.siteId, s)
  }
  for (const s of latest.values()) {
    const until = s.at + max.refusedRestDays * DAY
    if (isShut(s.end) && until > c.now) turnedAway.set(s.siteId, until)
  }

  // ── listings ──
  const questions = c.listings.filter((l) => l.question === 'open').length
  const asks: { ask: Offer; read: Offer | null }[] = []
  for (const l of c.listings) {
    const site = sites.get(l.siteId)
    const ref = { siteId: l.siteId, listingId: l.id }
    if (!site) {
      close({ ...ref, key: directionKey.listing('open_listing', l.id), kind: 'open_listing' }, 'unknown_site')
      continue
    }
    if (l.question === 'no' || l.removal === 'gone') continue
    const away = turnedAway.get(l.siteId) ?? null

    if (l.question === 'yes') {
      listingRemoval(l, site, Math.max(away ?? 0, l.awayUntil && l.awayUntil > c.now ? l.awayUntil : 0) || null)
      continue
    }
    if (l.verdict === 'no') continue

    // Not confirmed yet. Read its page while that could settle it; then ask.
    const openKey = directionKey.listing('open_listing', l.id, l.openFailures)
    const askKey = directionKey.listing('ask_person', l.id)
    const couldSettle = l.verdict === 'possible' && !l.pageRead && pageCouldSettle(l.missing)
    const readable = !away && l.openFailures <= max.retries
    const passedOver = !!c.dropped?.has(openKey)
    if (couldSettle && readable && !passedOver) {
      const until = l.openFailures && l.lastOpenAt !== null ? l.lastOpenAt + max.failedRestDays * DAY : 0
      const d = { ...ref, key: openKey, kind: 'open_listing' as const }
      if (!c.consent.search) close(d, 'no_consent')
      else if (until > c.now) close(d, 'resting', until)
      // The fewer facts missing, the likelier one page settles it.
      else offer({ ...d, reason: 'page_may_settle_it', points: 600 - 200 * (l.missing.length - 1) + clamp(l.score * 10, 300) })
      continue
    }
    if (couldSettle && !passedOver) close({ ...ref, key: openKey, kind: 'open_listing' }, away ? 'turned_away' : 'retries_used', away)
    if (l.question !== 'none') {
      close({ ...ref, key: askKey, kind: 'ask_person' }, 'question_open')
      continue
    }
    const reason: DirectionReason = l.verdict === 'match' ? 'confirm_match' : couldSettle && !passedOver ? 'page_cannot_be_read' : l.pageRead && pageCouldSettle(l.missing) ? 'page_did_not_settle_it' : 'only_person_can_say'
    const points = (l.verdict === 'match' ? 600 : 0) + clamp(l.score * 10, 300)
    const unread = c.readFirst && c.consent.search && !l.pageRead && !l.openFailures && !passedOver && !away && !(l.awayUntil && l.awayUntil > c.now)
    asks.push({ ask: { ...ref, key: askKey, kind: 'ask_person', reason, points }, read: unread ? { ...ref, key: openKey, kind: 'open_listing', reason: 'page_may_show_more', points } : null })
  }
  // The likeliest listings are asked about first, a few at a time.
  let room = max.openQuestions - questions
  for (const { ask, read } of asks.sort((x, y) => y.ask.points - x.ask.points || x.ask.key.localeCompare(y.ask.key))) {
    if (room <= 0) close(ask, 'question_limit')
    // Only pages of listings that are asked about next are read for this: no more visits than there are questions.
    else if (offer(read ?? ask) || read) room--
  }

  /** The person said yes: everything until the listing is proven gone. */
  function listingRemoval(l: FrontierListing, site: FrontierSite, away: number | null) {
    const ref = { siteId: l.siteId, listingId: l.id }
    // Looking again is part of the search the person agreed to. Everything that acts in their name needs more.
    const due = recheckDueAt(l)
    const lookKey = directionKey.listing('recheck', l.id, `${l.submittedAt ?? 0}.${l.rechecks}`)
    const unclear = l.removal === 'unclear' && (l.recheckedAt === null || l.recheckedAt < (l.submittedAt ?? 0))
    if (l.confirmLink) {
      const d = { ...ref, key: directionKey.listing('confirm_link', l.id, l.submittedAt ?? 0), kind: 'confirm_link' as const }
      if (!c.consent.remove) close(d, 'no_consent')
      else {
        // The form is not sent again and nothing is looked up while the site only waits for this link. The link is the
        // site's own request, so it is tried once even where searches were turned away.
        if (offer({ ...d, reason: 'confirmation_waits', needsModel: true, points: 0 })) return
      }
    }
    const seenAgain = l.lastRecheck === 'still_there' && l.submittedAt !== null && (l.recheckedAt ?? 0) > l.submittedAt
    // Still there shortly after an opt-out is normal: sites take days. It is sent again once the planned looks are over,
    // or right after the look when it was never clear that it went out.
    const again = seenAgain && (l.removal === 'unclear' || (l.removal === 'sent' && due === null))
    // Nobody knows whether it went out, and the site does not let us see: the same form is not sent on a guess. Another way is.
    const blind = l.removal === 'unclear' && !again && (due === null || (due <= c.now && away !== null))
    if (blind) close({ ...ref, key: lookKey, kind: 'recheck' }, away !== null ? 'turned_away' : 'retries_used', away)
    if ((l.removal === 'sent' || l.removal === 'unclear') && !again && !blind) {
      const d = { ...ref, key: lookKey, kind: 'recheck' as const }
      if (due === null) {
        nobodyCouldLook(l, site)
        return
      }
      if (!c.consent.search) close(d, 'no_consent')
      else if (away) {
        close(d, 'turned_away', Math.max(away, due))
        // We cannot see whether the form did anything, and the time it needed is over: the company can still be written to.
        if (due <= c.now && c.consent.remove && site.letter === 'available') offer({ ...ref, key: directionKey.listing('send_letter', l.id), kind: 'send_letter', reason: 'site_turned_us_away', points: 0 })
      } else if (due > c.now) close(d, 'not_due', due)
      else offer({ ...d, reason: unclear ? 'check_unclear_submission' : 'recheck_due', points: (unclear ? 500 : 0) + clamp((c.now - due) / DAY, 400) })
      return
    }

    const optOut = { ...ref, key: directionKey.listing('opt_out', l.id, `${l.submittedAt ?? 0}.${l.removalFailures}`), kind: 'opt_out' as const }
    if (!c.consent.remove) {
      close(optOut, 'no_consent')
      return
    }
    // The site's own opt-out form is another door than its search, so it is tried where searches were turned away. When
    // the form itself refuses, that is the answer: the person or a letter takes over.
    const canSend = !blind && site.removal === 'form' && l.removal !== 'person' && !l.removalTurnedAway && l.removalFailures < max.removalTries
    if (canSend) {
      if (l.retryAt !== null && l.retryAt > c.now) close(optOut, 'resting', l.retryAt)
      else offer({ ...optOut, reason: again ? 'still_listed' : l.removalFailures ? 'retry_removal' : 'person_confirmed', needsModel: true, points: 900 - 100 * l.removalFailures })
      return
    }
    if (site.removal === 'form' && l.removal !== 'person') close(optOut, l.removalTurnedAway ? 'turned_away' : 'retries_used')
    const why: DirectionReason = l.removalTurnedAway || (blind && away !== null) ? 'site_turned_us_away' : site.removal === 'form' && l.removal !== 'person' ? 'removal_keeps_failing' : 'person_has_to_finish'
    if (site.letter === 'available') offer({ ...ref, key: directionKey.listing('send_letter', l.id), kind: 'send_letter', reason: why, points: 0 })
    if (site.removal !== 'none' && l.removal !== 'person') {
      const d = { ...ref, key: directionKey.listing('hand_over_removal', l.id), kind: 'hand_over_removal' as const }
      if (l.handedOver) close(d, 'handed_over')
      else offer({ ...d, reason: why, points: 0 })
    }
    if (site.removal === 'none' && site.letter === 'none') close(optOut, 'no_route')
    const asked = l.askedOtherwiseAt ?? null
    const days = RECHECK_DAYS[l.rechecks]
    if (asked !== null && days !== undefined) {
      const d = { ...ref, key: directionKey.listing('recheck', l.id, `${asked}.${l.rechecks}`), kind: 'recheck' as const }
      const at = asked + days * DAY
      if (!c.consent.search) close(d, 'no_consent')
      else if (away) close(d, 'turned_away', Math.max(away, at))
      else if (at > c.now) close(d, 'not_due', at)
      else offer({ ...d, reason: 'recheck_due', points: clamp((c.now - at) / DAY, 400) })
    }
  }

  /**
   * The form went out, the planned looks are over and the last one could not read the page. That says nothing about the form, so it is
   * not sent again and not handed over. The person's own browser may see what ours could not, and the company can be written to.
   */
  function nobodyCouldLook(l: FrontierListing, site: FrontierSite) {
    if (l.removal !== 'sent' || l.lastRecheck !== 'cannot_confirm' || l.ownLook === 'gone') return
    const ref = { siteId: l.siteId, listingId: l.id }
    const look = { ...ref, key: directionKey.listing('hand_over_look', l.id, l.submittedAt ?? 0), kind: 'hand_over_look' as const }
    if (!c.consent.remove) {
      close(look, 'no_consent')
      return
    }
    if (l.ownLook) close(look, l.ownLook === 'open' ? 'question_open' : 'handed_over')
    else offer({ ...look, reason: 'looks_unreadable', points: 0 })
    if (site.letter === 'available') offer({ ...ref, key: directionKey.listing('send_letter', l.id), kind: 'send_letter', reason: 'looks_unreadable', points: 0 })
  }

  /** Sites that one opt-out covers get one opt-out, and the person one card: the best of them stays open. */
  function oneRequestPerGroup() {
    const group = (siteId: string) => sites.get(siteId)?.optOutGroup ?? null
    for (const kind of ['opt_out', 'hand_over_removal'] as const) {
      const held = new Set(c.listings.filter((l) => l.question === 'yes' && (l.removal === 'person' || [...taken].some((k) => k.startsWith(`${kind}|${l.id}|`)))).map((l) => group(l.siteId)))
      for (const d of open.filter((x) => x.kind === kind).sort((a, b) => b.rank - a.rank || (a.key < b.key ? -1 : 1))) {
        const g = group(d.siteId)
        if (!g) continue
        if (held.has(g)) {
          open.splice(open.indexOf(d), 1)
          close(d, 'same_request')
        } else held.add(g)
      }
    }
  }

  // ── searches ──
  for (const site of c.sites) {
    const planned = plannedSearches(c, site.takesPlace)
    const first = planned[0]
    if (!first) continue
    const keyOf = (p: PlannedSearch) => directionKey.search(site.id, p.nameId, p.cityId)
    const shut = (why: ClosedWhy, until: number | null = null) => close({ key: keyOf(first), kind: 'search_site', siteId: site.id }, why, until)
    if (!c.consent.search) {
      shut('no_consent')
      continue
    }
    const away = turnedAway.get(site.id)
    if (away !== undefined || !site.searchable) {
      const wants = latest.get(site.id)?.end === 'wants_first'
      shut(away === undefined ? 'site_not_searchable' : wants ? 'wants_first' : 'turned_away', away ?? null)
      // Nobody is sent to a page that wants their agreement, email address or card: that is no search they were asked to make.
      if (away === undefined || wants) continue
      // The person's own browser may be let in. They open the search themselves and bring back an address.
      const d = { key: directionKey.handOverSearch(site.id), kind: 'hand_over_search' as const, siteId: site.id }
      if (c.handedOver?.has(site.id)) close(d, 'question_open')
      // A listing of theirs there is known: that is what the search was for.
      else if (!c.listings.some((l) => l.siteId === site.id && l.question !== 'no' && l.verdict !== 'no')) offer({ ...d, nameId: first.nameId, cityId: first.cityId, reason: 'site_turned_us_away', points: 0 })
      continue
    }

    const mine = c.searches.filter((s) => s.siteId === site.id && s.end !== 'ours')
    // A site with an opt-out out, or a listing that was removed, is worth another look sooner.
    const soon = c.listings.some((l) => l.siteId === site.id && (l.removal === 'sent' || l.removal === 'unclear' || l.removal === 'gone'))
    const round = (soon ? SEARCH_AGAIN_DAYS.soon : SEARCH_AGAIN_DAYS.usual) * DAY
    const thisRound = mine.filter((s) => c.now - s.at < round)
    const same = (s: FrontierSearch, p: PlannedSearch) => s.nameId === p.nameId && s.cityId === p.cityId
    // Different searches count toward the limit; a second try at one of them does not.
    let used = new Set(thisRound.map((s) => directionKey.search(s.siteId, s.nameId, s.cityId))).size
    const rate = clamp(site.answerRate ?? UNKNOWN_ANSWER_RATE, 1)
    for (const p of planned) {
      const d = { key: keyOf(p), kind: 'search_site' as const, siteId: site.id }
      const before = thisRound.filter((s) => same(s, p))
      const last = before.reduce<FrontierSearch | null>((a, s) => (!a || s.at >= a.at ? s : a), null)
      if (last && last.end === 'answered') {
        close(d, 'already_searched', last.at + round)
        continue
      }
      if (last) {
        // Its last read failed, or the site turned it away longer ago than it has to rest.
        const tries = before.filter((s) => s.end === 'failed').length
        const until = last.at + (last.end === 'failed' ? max.failedRestDays : max.refusedRestDays) * DAY
        if (tries > max.retries) {
          close(d, 'retries_used', last.at + round)
          continue
        }
        if (until > c.now) {
          close(d, 'resting', until)
          continue
        }
      } else if (used >= max.searchesPerSite) {
        close(d, 'site_limit')
        continue
      } else used++
      const everDone = mine.some((s) => same(s, p))
      // The first search of a new site comes first, by how often the site answers; then more names and cities; then tries again.
      const points = (mine.length || p !== first ? 0 : 500) + p.worth * 2 + Math.round(rate * 200) - (last ? 150 : 0)
      offer({ ...d, nameId: p.nameId, cityId: p.cityId, reason: last ? 'retry_search' : everDone ? 'search_again' : p.reason, needsModel: site.needsModel, points })
    }
  }

  oneRequestPerGroup()
  open.sort((a, b) => b.rank - a.rank || Number(a.needsModel) - Number(b.needsModel) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const times = closed.map((d) => d.until).filter((t): t is number => t !== null && t > c.now)
  return { open, closed, nextAt: times.length ? Math.min(...times) : null }
}

/**
 * The next jobs to start, in the default order: at most `count`, never two that open pages on one site, and none on a
 * site a job is on already. `prefer` holds keys a model chose, in its order: they go first, but only when they are
 * open. Anything else it names is ignored, so it can choose from this list and add nothing to it.
 */
export function nextDirections(f: Pick<Frontier, 'open'>, o: { count: number; busySites?: ReadonlySet<string>; prefer?: readonly string[]; allowModel?: boolean }): Direction[] {
  const byKey = new Map(f.open.map((d) => [d.key, d]))
  const chosen = (o.prefer ?? []).flatMap((k) => byKey.get(k) ?? [])
  const busy = new Set(o.busySites)
  const out: Direction[] = []
  for (const d of new Set([...chosen, ...f.open])) {
    if (out.length >= o.count) break
    if (o.allowModel === false && d.needsModel) continue
    if (d.visitsSite) {
      if (busy.has(d.siteId)) continue
      busy.add(d.siteId)
    }
    out.push(d)
  }
  return out
}

/** Companies that listed the person, counted once per owner: "listed by 3 companies". */
export function companiesListing(c: Pick<FrontierCase, 'sites' | 'listings'>): number {
  const sites = new Map(c.sites.map((s) => [s.id, s]))
  return independentSources(c.listings.filter((l) => l.question === 'yes').map((l) => ({ siteId: l.siteId, owner: sites.get(l.siteId)?.owner ?? null })))
}
