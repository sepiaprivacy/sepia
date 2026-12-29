// People-search: the mode switch, what a search and an opt-out may be given, and the store surface the agent's
// people-search tools use. Deterministic; no model here.

import { fieldSites, fillSearchUrl, stateCode, type PeopleSearchSite } from '@sepia/broker-data/people-search'
import type { FillResult, ListingNeeds, ListingStatus, PeopleSearchMode, PickedRecord, SearchHintsInput, SearchInputs, Task } from '@sepia/contracts'
import { birthValues, doubleSurname, matchRecord, nameParts, nameReadings, parsePlace, personalFields, type BirthDetail, type MatchProfile, type Profile } from '@sepia/core'

export const PEOPLE_SEARCH_MODES: readonly PeopleSearchMode[] = ['dry_run', 'approve', 'auto']

/**
 * The default mode for every profile. Hosted (MODE=cloud): `approve`, the customer confirms "that's me" and Sepia
 * submits the opt-out. Anywhere else: `dry_run` until PEOPLE_SEARCH_MODE says otherwise. A value that is not
 * recognised is dry_run, so a typo never turns submitting on. `auto` is never a default: the operator switches it on
 * for one profile at a time (people-search-cli), so here it reads as `approve`.
 */
export function envPeopleSearchMode(env: NodeJS.ProcessEnv): PeopleSearchMode {
  const v = env.PEOPLE_SEARCH_MODE?.trim().toLowerCase()
  if (!v) return env.MODE?.trim().toLowerCase() === 'cloud' ? 'approve' : 'dry_run'
  if (v === 'auto') return 'approve'
  return v === 'approve' ? 'approve' : 'dry_run'
}

/** The operator's per-profile override wins over the environment. */
export function effectiveMode(env: NodeJS.ProcessEnv, override: PeopleSearchMode | null | undefined): PeopleSearchMode {
  return override ?? envPeopleSearchMode(env)
}

/**
 * First and last name as a search box or an opt-out form takes them: no title, no Jr or III (a site would look for the
 * surname "Jr"), a hyphenated or "de la" surname kept whole. "Minh Van Nguyen" gives the surname Nguyen: a lone "Van"
 * or "Le" before a Vietnamese family name is a middle name (`core.nameParts`).
 */
export function splitName(legalName: string): { first: string; last: string } {
  const typed = nameParts(legalName)?.typed
  return typed ? { first: typed.first, last: typed.last } : { first: legalName.trim().split(/\s+/)[0] ?? '', last: '' }
}

type SearchProfile = Pick<Profile, 'legalName' | 'city' | 'region'>

/**
 * The search for one site: its results URL and the only values the browser may type. Name, city and state; an age
 * only if the site's search takes one and we know the birth year. Never a phone number: a site whose search takes
 * one is searched by name. Null when the site cannot be searched for this person.
 * Sites are asked for the first and last name only. In a box for the whole name a middle name ends up in the surname
 * (the site splits it after the first word), and the site finds nobody. Matching still uses the whole legal name.
 * `name` is the first and last name to search with, when it is not the usual reading of the legal name.
 */
export function searchFor(site: PeopleSearchSite, profile: SearchProfile, hints: { birthYear?: number | null } = {}, now = Date.now(), name = splitName(profile.legalName)): { url: string; inputs: SearchInputs } | null {
  if (typeof site.searchUrl !== 'string' || site.searchUrl === 'unknown' || site.needsAccount === true) return null
  const { first, last } = name
  if (!first || !last) return null
  const state = stateCode(profile.region) ?? undefined
  const city = profile.city?.trim() || undefined
  const age = hints.birthYear && site.searchInputs.includes('age') ? new Date(now).getUTCFullYear() - hints.birthYear : undefined
  // A template that needs a value we do not have (a city, say) cannot be searched for this person.
  const url = fillSearchUrl(site.searchUrl, { first, last, ...(city ? { city } : {}), ...(state ? { state } : {}), ...(age ? { age } : {}) })
  if (!url) return null
  const inputs: SearchInputs = { fullName: `${first} ${last}`, firstName: first, lastName: last }
  if (city && site.searchInputs.includes('city')) inputs.city = city
  if (state && site.searchInputs.includes('state')) inputs.state = state
  if (age && site.searchInputs.includes('age')) inputs.age = String(age)
  return { url, inputs }
}

export interface SearchVariant {
  /** What the report says this search looked for: "Mary Jones in Columbus, OH". */
  label: string
  url: string
  inputs: SearchInputs
  /**
   * The city's own page: the label of the wider search before it. Only when that one said that it has nobody does this page have nothing to add.
   * A short list there says nothing: it is what could be read, not what the site has.
   */
  narrower?: string
}

/**
 * Every search worth running on one site for this person: the legal name where they live now, then the other names
 * they listed (a maiden name, a nickname) and the cities they used to live in, because brokers mostly hold old
 * addresses and old names. A name whose surname can be read two ways ("Erik Van Dyke": Van Dyke, or Dyke) is searched
 * both ways; "Maria Garcia Lopez" is searched as Lopez, and at the end as Garcia Lopez too. Where the site has a page for one
 * city (`placeUrl`), it follows the page for the whole country. A search that would be the same as an earlier one (the site takes no city) is
 * left out. `extra` caps the searches after the first, and the pages for one city by themselves.
 */
export function searchVariants(
  site: PeopleSearchSite,
  profile: SearchProfile,
  hints: Pick<SearchHintsInput, 'birthYear' | 'otherNames' | 'pastCities'> = {},
  extra = 3,
  now = Date.now(),
): SearchVariant[] {
  const out: SearchVariant[] = []
  const seen = new Set<string>()
  const later: SearchVariant[] = []
  const room = (narrower: boolean) => [...out, ...later].filter((v) => !!v.narrower === narrower).length < extra + (narrower ? 0 : 1)
  const add = (p: SearchProfile, names = nameReadings(p.legalName).map((r) => ({ first: r.typed.first, last: r.typed.last })), from = 0, place: SearchVariant[] = out) => {
    for (const [i, name] of names.entries()) {
      if (!room(false) && !room(true)) return
      const s = searchFor(site, p, hints, now, name)
      if (!s) continue
      // Where the address is the whole question, a city that is not in it was not asked for.
      const template = site.searchUrl!.includes('{')
      const wide = template && !!site.placeUrl && !/\{(?:city|state)/.test(site.searchUrl!)
      const key = wide ? s.url : JSON.stringify([s.url, s.inputs])
      const home = [s.inputs.city, s.inputs.state].filter(Boolean).join(', ')
      const called = `${s.inputs.fullName}${i + from ? ` (surname ${s.inputs.lastName})` : ''}`
      const label = `${called}${home && !wide ? ` in ${home}` : ''}`
      if (!seen.has(key)) {
        if (!room(false)) continue
        seen.add(key)
        out.push({ ...s, label })
      }
      const there = site.placeUrl && s.inputs.city && s.inputs.state ? fillSearchUrl(site.placeUrl, { first: name.first, last: name.last, city: s.inputs.city, state: s.inputs.state }) : null
      if (!there || seen.has(there) || !room(true)) continue
      seen.add(there)
      place.push({ url: there, inputs: s.inputs, label: `${called} in ${home}${wide ? '' : ' (the page for that city)'}`, narrower: label })
    }
  }
  add(profile)
  // Another name in the whole country says more than its page for one city, so those pages wait.
  for (const legalName of hints.otherNames ?? []) add({ ...profile, legalName }, undefined, 0, later)
  for (const p of hints.pastCities ?? []) add({ legalName: profile.legalName, city: p.city, ...(p.region ? { region: p.region } : {}) })
  out.push(...later)
  // Last, so that what the person told us themselves is not left out for a guess about their middle name.
  const double = doubleSurname(profile.legalName)
  if (double) add(profile, [double], 1)
  return out
}

/**
 * What a site's opt-out form may receive: the listing, the name, the Sepia mailbox (so the confirmation comes to us),
 * and where. Plus a birth year or date of birth only for a site whose opt-out requires it (catalog `formRequires`),
 * only at the precision it requires, and only if the person gave it (`core.birthValues`).
 */
export function optOutValues(profile: Pick<Profile, 'legalName' | 'replyTo' | 'city' | 'region'>, listingUrl: string, site?: Pick<PeopleSearchSite, 'formRequires'>, birth: Pick<SearchHintsInput, 'birthYear' | 'birthDate'> = {}): Record<string, string> {
  const { first, last } = splitName(profile.legalName)
  const values: Record<string, string> = { listingUrl, fullName: profile.legalName, firstName: first, lastName: last, email: profile.replyTo }
  if (profile.city) values.city = profile.city
  const st = stateCode(profile.region)
  if (st) values.state = st
  if (site) Object.assign(values, birthValues(site, birth))
  return values
}

const PICK_RULE =
  "If the form makes you search first, search with the name and choose the record whose link is listingUrl. If no link says so, choose only the record that fits the facts for recognising it (name, age, places, relatives), and report the record you chose. A parent, child or spouse can share the name, the address and the phone: the age and the relatives tell them apart. If more than one record fits, or none does, do not choose and do not submit: stop and report blocked."

export const OPT_OUT_GOAL = `Remove one listing from this people-search site with the site's own opt-out (remove my information) form. The listing to remove is the value listingUrl. If the form asks for the listing's URL, give listingUrl. ${PICK_RULE} Use the email value for any confirmation email. Type only the values provided. Give a birth year or date of birth only if it is among the values. Never create an account, never pay, never give a phone number, never upload anything: if the form demands one of these, stop and report blocked (or needs_id for an ID document).`

/**
 * The page behind a people-search confirmation link: often just "confirmed", often the real removal form (many sites
 * email a link to it after a first step). The same values as the opt-out, nothing more.
 */
export const OPT_OUT_CONFIRM_GOAL = `This page was opened from the people-search site's confirmation email for removing one listing (the value listingUrl). If it simply confirms, you are done. If it shows the removal form or asks you to find the record, complete it: give listingUrl where a listing URL is asked. ${PICK_RULE} Then press its remove/submit button once. Type only the values provided. Never create an account, never pay, never give a phone number, never upload anything.`

/** What the approved listing showed, kept with it: the facts that tell this record from a namesake's. */
export interface ListingFacts {
  name: string
  age?: number | null
  locations?: string[]
  relatives?: string[]
  phones?: string[]
}

/**
 * The facts the browser gets for recognising the approved record in a list. Read-only (`FillRequest.identify`): the
 * typing guard only ever allows `values`, so none of this can be typed into a site. Phones are left out: the opt-out
 * never gives one.
 */
export function identifyFacts(listing: ListingFacts): Record<string, string | string[]> {
  const facts: Record<string, string | string[]> = { name: listing.name }
  if (listing.age) facts.age = String(listing.age)
  if (listing.locations?.length) facts.places = listing.locations.slice(0, 6)
  if (listing.relatives?.length) facts.relatives = listing.relatives.slice(0, 6)
  return facts
}

export type PickCheck = { ok: true; by: 'listing_url' | 'facts' | 'typed_url' | 'nothing_to_choose' } | { ok: false; reason: 'ambiguous' | 'mismatch' | 'not_reported'; detail: string }

const sameUrl = (a: string, b: string) => {
  const norm = (u: string) => u.trim().split('#')[0]!.replace(/\/+$/, '').replace(/^https?:\/\/(www\.)?/i, '').toLowerCase()
  return norm(a) === norm(b)
}

/**
 * Did the run act on the record the customer approved? The browser model chooses; this code checks, and it goes by
 * what the browser service's own code saw, never by the model's word alone (the model is handed the listing's link
 * and facts, so it could simply repeat them).
 *
 * A run counts when one of these holds:
 * - `typed_url`: the listing's link was really typed into the form (`typedKeys`), so the site was told which record.
 *   The browser service refuses a click inside another person's row or card before it happens (`otherRecordClicks`
 *   counts them), so a form that takes the link and then still shows a list cannot be sent for somebody else's row.
 *   From a service that reports no such count, a typed link does not count once a list of namesakes was shown.
 * - `listing_url` / `facts`: the record the run says it chose was printed on a page of the run (`pickedOnPage`) and
 *   carries the listing's own link, or agrees with the listing's facts as surely as `core.matchRecord()` demands.
 * - `nothing_to_choose`: no page of the run showed anyone of that surname (`sameNameShown` 0), as on a form that only
 *   takes an email address. On the page behind a confirmation link (`step: 'link'`) that counts only when the form
 *   before it passed this check (`pickChecked`): a page that says "confirmed" and names nobody proves nothing about
 *   a form nobody checked. Or the link's page named one person and the form before it had already told the site
 *   which record (`recordKnown`).
 *
 * A run that saw more than one fitting record never counts. Anything else is "not reported": the form may have made
 * the run choose, and nothing shows what it chose. A browser service that reports none of this fails closed.
 */
export function checkPick(
  listing: ListingFacts & { listingUrl: string; recordKnown?: boolean; pickChecked?: boolean },
  result: Pick<FillResult, 'picked' | 'fitting' | 'typedKeys' | 'pickedOnPage' | 'sameNameShown' | 'otherRecordClicks'>,
  step: 'form' | 'link',
  now = Date.now(),
): PickCheck {
  if ((result.fitting ?? 0) > 1) return { ok: false, reason: 'ambiguous', detail: `${result.fitting} records on the site fit this listing.` }
  const picked: PickedRecord | null = result.picked ?? null
  if (picked) {
    const shown = `${picked.name}${picked.age ? `, ${picked.age}` : ''}`
    if (!result.pickedOnPage) return { ok: false, reason: 'mismatch', detail: `The record the run says it chose (${shown}) was not on a page it saw.` }
    if (picked.url && sameUrl(picked.url, listing.listingUrl)) return { ok: true, by: 'listing_url' }
    const [home, ...older] = listing.locations ?? []
    const place = home ? parsePlace(home) : null
    const asProfile: MatchProfile = {
      legalName: listing.name,
      birthYear: listing.age ? new Date(now).getUTCFullYear() - listing.age : null,
      city: place?.city ?? null,
      region: place?.state ?? null,
      pastCities: older.map(parsePlace).filter((p) => p.city).map((p) => ({ city: p.city!, region: p.state })),
      relatives: listing.relatives ?? [],
    }
    const m = matchRecord(asProfile, { name: picked.name, age: picked.age, locations: picked.locations, relatives: picked.relatives }, { now })
    if (m.verdict === 'match') return { ok: true, by: 'facts' }
    return { ok: false, reason: 'mismatch', detail: `The record chosen (${shown}) could not be confirmed as the approved listing.` }
  }
  if (result.typedKeys?.includes('listingUrl')) {
    // A form that took the link can still show a list to choose from. That is safe only because the service refuses
    // a click inside another person's record before it happens. A service that does not report those refusals (an
    // older one) gives no such assurance, so with a list of namesakes on the page its run is not counted.
    if ((result.sameNameShown ?? 0) > 1 && result.otherRecordClicks == null) return { ok: false, reason: 'not_reported', detail: 'The form listed several people with that name, and nothing shows which record the run acted on.' }
    return { ok: true, by: 'typed_url' }
  }
  if (result.sameNameShown === 0 && (step === 'form' || listing.pickChecked)) return { ok: true, by: 'nothing_to_choose' }
  if (step === 'link' && listing.recordKnown && result.sameNameShown === 1) return { ok: true, by: 'nothing_to_choose' }
  return { ok: false, reason: 'not_reported', detail: "The form was not given the listing's link, and nothing shows which record it acted on." }
}

/** One people-search listing as the agent sees it. */
export interface AgentListing extends ListingFacts {
  id: string
  siteId: string
  listingUrl: string
  status: ListingStatus
  /** The customer said "Yes, that's me" (or auto mode approved a sure match). */
  approved: boolean
  /** Opt-out rounds that failed so far, and the backoff: no try before retryAt. */
  attempts: number
  retryAt: number | null
  /** When the opt-out form was last submitted, and when a confirmation email was tied to this listing. */
  submittedAt?: number | null
  confirmMailAt?: number | null
  /** The opt-out form that was sent told the site which record this is (its link was typed, or the choice was checked). */
  recordKnown?: boolean
  /** The form that was sent, or may have been, passed the right-record check (`checkPick`), whichever way. */
  pickChecked?: boolean
  /** When the site's form turned our browser away, when the person got that form on a card, and when the listing was last back after it was gone. */
  formClosedAt?: number | null
  formCardAt?: number | null
  returnedAt?: number | null
}

/** What one listing's form tells about another on the same site: for this long our browser stays away from both. */
const FORM_CLOSED_MS = 90 * 24 * 60 * 60_000

/** The person has had this form on a card since the listing was last put up. They are not asked for the same step again. */
export const formHandedOver = (l: Pick<AgentListing, 'formCardAt' | 'returnedAt'>): boolean => l.formCardAt != null && l.formCardAt >= (l.returnedAt ?? 0)

/**
 * May our browser use the site's form for this listing? A human check or a refusal closes it: then the person gets it on a card, once,
 * and when that did not take the listing down it is for the operator (`stuck`), and a letter where the company takes one. `all`: the
 * person's listings, because a form that turned us away for one of them does so for the next.
 */
export function formDoor(l: AgentListing, all: readonly AgentListing[], now: number): 'open' | 'card' | 'stuck' {
  const closed = l.formClosedAt != null || all.some((x) => x.siteId === l.siteId && x.formClosedAt != null && x.formClosedAt > now - FORM_CLOSED_MS)
  return !closed ? 'open' : formHandedOver(l) ? 'stuck' : 'card'
}

/** A request for it went out since it was last put up, whether or not anything confirmed that. */
export const mayHaveGoneOut = (l: Pick<AgentListing, 'submittedAt' | 'returnedAt'>): boolean => l.submittedAt != null && l.submittedAt >= (l.returnedAt ?? 0)

/** Optional store methods for people-search. The Postgres store and the memory store implement them. */
export interface PeopleSearchAgentStore {
  peopleSearchMode(userId: string): Promise<PeopleSearchMode>
  listListings(userId: string, statuses?: readonly ListingStatus[]): Promise<AgentListing[]>
  getListing(userId: string, id: string): Promise<AgentListing | null>
  setListingStatus(userId: string, id: string, status: ListingStatus, extra?: { attempts?: number; retryAt?: number | null; needs?: ListingNeeds | null; submittedAt?: number | null; confirmMailAt?: number | null; recordKnown?: boolean; pickChecked?: boolean; unproven?: true }): Promise<void>
  setListingTask(userId: string, id: string, taskId: string | null): Promise<void>
  /** Writes down that the site's form turned our browser away, or that the person got it on a card. */
  noteForm(userId: string, id: string, at: { closedAt?: number; cardAt?: number | null }): Promise<void>
  /** Evidence of an opt-out or confirmation-link attempt (screenshot kept). */
  addOptOutRun(userId: string, listingId: string, run: { kind: 'opt_out' | 'verify'; result: FillResult; dryRun: boolean }): Promise<string>
  /** broker_stats per site, so the best model and the failure rate are known. */
  recordSiteStat(siteId: string, outcome: FillResult['outcome'] | 'searched' | 'search_failed', model: string): Promise<void>
  /** The person's optional details (encrypted): the opt-out reads only the birth year or date, for sites that require it. */
  getSearchHints(userId: string): Promise<SearchHintsInput>
}

/**
 * Opt-out rounds before Sepia gives up on a listing, and the wait after each failed round: 1, 3 and 7 days, the same
 * as a broker's web form (form-ladder.ts), for forms that did not work. One that asks for a human check or refuses the
 * browser is not tried again at all: the person gets it on a card (`needs: 'site'`). Given up, the listing is `failed` and goes to the operator
 * (the health check alerts), never to a card.
 */
export const OPT_OUT_ROUNDS = 4
const DAY_MS = 24 * 60 * 60_000
export const OPT_OUT_BACKOFF_MS = [DAY_MS, 3 * DAY_MS, 7 * DAY_MS]

const BIRTH_WORDS: Record<BirthDetail, string> = { birthYear: 'birth year', birthDate: 'date of birth' }

/** How a hand-off reason reads in a sentence ("it needs …"). */
export const NEEDS_LABEL: Record<ListingNeeds, string> = { phone: 'a phone call', account: 'an account', birthYear: 'your birth year', birthDate: 'your date of birth', pick: 'you to say which record is yours', site: 'your own browser' }

/**
 * One clear task with one action per hand-off reason. Only for what nobody but the person can do: a phone call, an
 * account, a birth detail, saying which record is theirs, a form that lets only their own browser in. An opt-out that
 * keeps failing is not one of them.
 * `sent`: the form went out already, or may have, so the card says so.
 */
export function handoffTask(reason: ListingNeeds, site: { name: string; domains: string[]; optOutUrl: string }, opts: { sent?: boolean } = {}): { kind: Task['kind']; title: string; body: string; options: string[] } {
  const where = site.optOutUrl !== 'unknown' ? site.optOutUrl : `https://${site.domains[0]}/`
  switch (reason) {
    case 'phone':
      return { kind: 'form_blocked', title: `Remove your ${site.name} listing: it needs a phone call`, body: `${site.name} only confirms a removal by calling or texting a phone number, and Sepia has no phone line for you yet. Open ${where}, follow its steps with your listing, and answer the call. A later scan checks whether it is gone.`, options: ['I did it'] }
    case 'account':
      return { kind: 'form_blocked', title: `Remove your ${site.name} listing: it needs an account`, body: `${site.name} only removes listings from inside an account with a password, which Sepia does not create for you yet. Sign in at ${where} and remove the listing. A later scan checks whether it is gone.`, options: ['I did it'] }
    case 'site':
      return {
        kind: 'form_blocked',
        title: `Send ${site.name}'s removal form yourself`,
        body: `${site.name} does not let Sepia's browser finish its removal form, and Sepia does not get around that. Your own browser is usually let in. Open the form, use the details below, and send it. If it asks for an email address, use your Sepia address: Sepia then sees the confirmation and takes care of it.${opts.sent ? ' A request may already have gone out, but nothing shows that it worked, so please send the form once more.' : ''}`,
        options: ['I did it', 'It did not work'],
      }
    case 'birthYear':
    case 'birthDate': {
      // The explanation comes from the field registry, computed against the catalog.
      const field = personalFields(fieldSites())[reason]
      return {
        kind: 'add_detail',
        title: `${site.name} won’t remove you without your ${BIRTH_WORDS[reason]}. Add it?`,
        body: `${field.why} ${field.storage} Add it and your agent finishes the removal, or remove the listing yourself at ${where}.`,
        options: ['I did it'],
      }
    }
    case 'pick':
      return {
        kind: 'form_blocked',
        title: `Which ${site.name} record is yours?`,
        body: opts.sent
          ? `Sepia sent ${site.name}'s removal form, and afterwards could not confirm that the form acted on your record and not on a relative's or a namesake's. A request went to ${site.name}, and it may concern another person's record. Sepia does not count it, does not open its confirmation email and sends nothing more. Adding your birth year, a relative or a past city under "Details" lets your agent tell the records apart and try again. Or remove your own record at ${where}; a later scan checks whether it is gone.`
          : `Sepia could not confirm that ${site.name}'s removal form was acting on your record and not on a relative's or a namesake's, so it stopped before sending anything. It will not guess. Adding your birth year, a relative or a past city under "Details" lets your agent tell the records apart and try again. Or remove your own record at ${where}; a later scan checks whether it is gone.`,
        options: ['I did it'],
      }
  }
}

/** Listings whose opt-out the agent should submit now. */
export const OPT_OUT_DUE: readonly ListingStatus[] = ['confirmed', 'reappeared']
/** Listings that may receive a confirmation email. */
export const AWAITING_MAIL: readonly ListingStatus[] = ['awaiting_email', 'submitted']

/** Trigger note for agent turns that exist to submit people-search opt-outs (they run before first letters too). */
export const PEOPLE_SEARCH_TURN_NOTE = 'people-search opt-outs'

/** Message refs for people-search confirmation mail: `ps-<listingId>`. */
export const PS_REF_PREFIX = 'ps-'
export const isPeopleSearchRef = (ref: string | null | undefined): ref is string => !!ref && ref.startsWith(PS_REF_PREFIX)
export const listingIdOfRef = (ref: string) => ref.slice(PS_REF_PREFIX.length)
