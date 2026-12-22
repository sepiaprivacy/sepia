// People-search: the mode switch, what a search and an opt-out may be given, and the store surface the agent's
// people-search tools use. Deterministic; no model here.

import { fieldSites, fillSearchUrl, stateCode, type PeopleSearchSite } from '@sepia/broker-data/people-search'
import type { FillResult, ListingNeeds, ListingStatus, PeopleSearchMode, SearchHintsInput, SearchInputs, Task } from '@sepia/contracts'
import { birthValues, personalFields, type BirthDetail, type Profile } from '@sepia/core'

export const PEOPLE_SEARCH_MODES: readonly PeopleSearchMode[] = ['dry_run', 'approve', 'auto']

/** PEOPLE_SEARCH_MODE, default dry_run. Anything unrecognised is dry_run: a typo never turns submitting on. */
export function envPeopleSearchMode(env: NodeJS.ProcessEnv): PeopleSearchMode {
  const v = env.PEOPLE_SEARCH_MODE?.trim().toLowerCase()
  return (PEOPLE_SEARCH_MODES as readonly string[]).includes(v ?? '') ? (v as PeopleSearchMode) : 'dry_run'
}

/** The operator's per-profile override wins over the environment. */
export function effectiveMode(env: NodeJS.ProcessEnv, override: PeopleSearchMode | null | undefined): PeopleSearchMode {
  return override ?? envPeopleSearchMode(env)
}

export function splitName(legalName: string): { first: string; last: string } {
  const parts = legalName.trim().split(/\s+/)
  return { first: parts[0] ?? '', last: parts.length > 1 ? parts[parts.length - 1]! : '' }
}

/**
 * The search for one site: its results URL and the only values the browser may type. Name, city and state; age and
 * phone only if the site's search takes them and we know them. Null when the site cannot be searched for this person.
 */
export function searchFor(site: PeopleSearchSite, profile: Pick<Profile, 'legalName' | 'city' | 'region' | 'phone'>, hints: { birthYear?: number | null } = {}, now = Date.now()): { url: string; inputs: SearchInputs } | null {
  if (typeof site.searchUrl !== 'string' || site.searchUrl === 'unknown' || site.needsAccount === true) return null
  const { first, last } = splitName(profile.legalName)
  if (!first || !last) return null
  const state = stateCode(profile.region) ?? undefined
  const city = profile.city?.trim() || undefined
  const age = hints.birthYear && site.searchInputs.includes('age') ? new Date(now).getUTCFullYear() - hints.birthYear : undefined
  // A template that needs a value we do not have (a city, say) cannot be searched for this person.
  const url = fillSearchUrl(site.searchUrl, { first, last, ...(city ? { city } : {}), ...(state ? { state } : {}), ...(age ? { age } : {}) })
  if (!url) return null
  const inputs: SearchInputs = { fullName: profile.legalName.trim(), firstName: first, lastName: last }
  if (city && site.searchInputs.includes('city')) inputs.city = city
  if (state && site.searchInputs.includes('state')) inputs.state = state
  if (age && site.searchInputs.includes('age')) inputs.age = String(age)
  if (profile.phone && site.searchInputs.includes('phone')) inputs.phone = profile.phone
  return { url, inputs }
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

export const OPT_OUT_GOAL =
  "Remove one listing from this people-search site with the site's own opt-out (remove my information) form. The listing to remove is the value listingUrl. If the form asks for the listing's URL, give listingUrl. If the form makes you search first, search with the name and pick the record whose link is listingUrl (or that matches the name, city and state given). Use the email value for any confirmation email. Type only the values provided. Give a birth year or date of birth only if it is among the values. Never create an account, never pay, never give a phone number, never upload anything: if the form demands one of these, stop and report blocked (or needs_id for an ID document)."

/**
 * The page behind a people-search confirmation link: often just "confirmed", often the real removal form (many sites
 * email a link to it after a first step). The same values as the opt-out, nothing more.
 */
export const OPT_OUT_CONFIRM_GOAL =
  "This page was opened from the people-search site's confirmation email for removing one listing (the value listingUrl). If it simply confirms, you are done. If it shows the removal form or asks you to find the record, complete it: give listingUrl where a listing URL is asked, or search with the name and pick the record whose link is listingUrl (or that matches the name, city and state given), then press its remove/submit button once. Type only the values provided. Never create an account, never pay, never give a phone number, never upload anything."

/** One people-search listing as the agent sees it. */
export interface AgentListing {
  id: string
  siteId: string
  listingUrl: string
  name: string
  status: ListingStatus
  /** The customer said "Yes, that's me" (or auto mode approved a sure match). */
  approved: boolean
  /** Opt-out rounds that failed so far, and the backoff: no try before retryAt. */
  attempts: number
  retryAt: number | null
}

/** Optional store methods for people-search. The Postgres store and the memory store implement them. */
export interface PeopleSearchAgentStore {
  peopleSearchMode(userId: string): Promise<PeopleSearchMode>
  listListings(userId: string, statuses?: readonly ListingStatus[]): Promise<AgentListing[]>
  getListing(userId: string, id: string): Promise<AgentListing | null>
  setListingStatus(userId: string, id: string, status: ListingStatus, extra?: { attempts?: number; retryAt?: number | null; needs?: ListingNeeds | null }): Promise<void>
  setListingTask(userId: string, id: string, taskId: string | null): Promise<void>
  /** Evidence of an opt-out or confirmation-link attempt (screenshot kept). */
  addOptOutRun(userId: string, listingId: string, run: { kind: 'opt_out' | 'verify'; result: FillResult; dryRun: boolean }): Promise<string>
  /** broker_stats per site, so the best model and the failure rate are known. */
  recordSiteStat(siteId: string, outcome: FillResult['outcome'] | 'searched' | 'search_failed', model: string): Promise<void>
  /** The person's optional details (encrypted): the opt-out reads only the birth year or date, for sites that require it. */
  getSearchHints(userId: string): Promise<SearchHintsInput>
}

/** Opt-out rounds before the customer is asked; the wait after each failed round. */
export const OPT_OUT_ROUNDS = 3
export const OPT_OUT_BACKOFF_MS = [60 * 60_000, 6 * 60 * 60_000]

const BIRTH_WORDS: Record<BirthDetail, string> = { birthYear: 'birth year', birthDate: 'date of birth' }

/** How a hand-off reason reads in a sentence ("it needs …"). */
export const NEEDS_LABEL: Record<ListingNeeds, string> = { phone: 'a phone call', account: 'an account', birthYear: 'your birth year', birthDate: 'your date of birth' }

/** One clear task with one action per hand-off reason. */
export function handoffTask(reason: ListingNeeds | 'failed', site: { name: string; domains: string[]; optOutUrl: string }, tries = 0): { kind: Task['kind']; title: string; body: string; options: string[] } {
  const where = site.optOutUrl !== 'unknown' ? site.optOutUrl : `https://${site.domains[0]}/`
  switch (reason) {
    case 'phone':
      return { kind: 'form_blocked', title: `Remove your ${site.name} listing: it needs a phone call`, body: `${site.name} only confirms a removal by calling or texting a phone number, and Sepia has no phone line for you yet. Open ${where}, follow its steps with your listing, and answer the call. We check that it is gone at the next monthly scan.`, options: ['I did it'] }
    case 'account':
      return { kind: 'form_blocked', title: `Remove your ${site.name} listing: it needs an account`, body: `${site.name} only removes listings from inside an account with a password, which Sepia does not create for you yet. Sign in at ${where} and remove the listing. We check that it is gone at the next monthly scan.`, options: ['I did it'] }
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
    case 'failed':
      return { kind: 'form_blocked', title: `Remove your ${site.name} listing yourself`, body: `Sepia tried ${site.name}'s opt-out ${tries} times over several hours and it kept failing. Open ${where} and submit it with your listing; we check that it is gone at the next monthly scan.`, options: ['I did it'] }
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
