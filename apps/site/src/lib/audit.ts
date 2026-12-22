// What the free audit and the letters really cover, computed at build time from the same data the product runs on, so
// the copy can never claim more than the code does. Nothing here is typed by hand except the defaults and switches at
// the bottom, and test/honesty.test.ts holds those to the code.

import { peopleSearchSites, searchable, siteNeeds } from '@sepia/broker-data/people-search'
import { listNames } from '@sepia/core'
import { coverage } from './registry'

/** The same rule as the API's `auditSites()` (apps/api/src/people-search.ts): searchable and read by plain code. */
const read = peopleSearchSites.filter((s) => searchable(s) && s.plainSearch)
const active = peopleSearchSites.filter((s) => s.active)

export const audit = {
  /** People-search sites the free audit reads today. */
  count: read.length,
  names: read.map((s) => s.name),
  /** "Spokeo, MyLife and 411.com" */
  list: listNames(read.map((s) => s.name)),
  /** Active sites in the catalog: every one is named in the report, scanned or not. */
  catalog: active.length,
  notScanned: active.length - read.length,
  /** Sites whose opt-out ends in a phone call, a text or an account: Sepia cannot finish those yet. */
  handOff: active.filter((s) => siteNeeds(s) !== null).map((s) => s.name),
}

/** First letters per person per day (packages/agent/src/config.ts `lettersPerDay`, LETTERS_PER_DAY). */
export const LETTERS_PER_DAY = 20
/** Listing screenshots per site per scan (apps/api/src/people-search.ts `maxScreenshots`). */
export const LISTING_SHOTS = 3

/**
 * The address a person signs in with is added to their profile and confirmed for letters without a question
 * (apps/api/src/app.ts, the profile route), so every letter lists it. Set to false in the commit that stops that:
 * the copy that says so follows this switch, and test/honesty.test.ts holds the switch to the code.
 */
export const SIGN_IN_EMAIL_IN_LETTERS = true
/**
 * The scan at the end of a free audit can call an AI model: when a listing is unclear, the research step opens it to
 * tell people with the same name apart (apps/api/src/people-search.ts `research`, whenever a model key is set). Set
 * to false in the commit that skips research for audits; the same test holds it.
 */
export const AUDIT_MAY_USE_AI = true

/** Whole weeks it takes to send a first letter to every company on a US resident's list that takes email, at that pace. */
export const weeksToWriteAll = Math.ceil(coverage.email / LETTERS_PER_DAY / 7)
