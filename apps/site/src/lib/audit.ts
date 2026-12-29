// What the free audit and the letters really cover, computed at build time from the same data the product runs on, so
// the copy can never claim more than the code does. Nothing here is typed by hand except the defaults and switches at
// the bottom, and test/honesty.test.ts holds those to the code.

import { peopleSearchSites, searchable, siteNeeds } from '@sepia/broker-data/people-search'
import { listNames } from '@sepia/core'
import { coverage } from './registry'

/** The same rule as the API's `auditSites()` (apps/api/src/people-search.ts): searchable, and searched by plain code. */
const read = peopleSearchSites.filter((s) => searchable(s) && s.plainSearch)
const active = peopleSearchSites.filter((s) => s.active)

export const audit = {
  /** People-search sites the free audit searches today. How many of them let the search through is not measured. */
  count: read.length,
  names: read.map((s) => s.name),
  /** Every site a plan with removal searches: all that can be searched at all. */
  searchable: peopleSearchSites.filter(searchable).length,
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
 * Is the address a person signs in with put into their letters without a question? No: it is listed only if the
 * person adds it (apps/api/src/profile.ts `saveProfile` adds no address; `addEmail` takes it without a link when they
 * do). The copy that says so follows this switch, and test/honesty.test.ts holds the switch to the code.
 */
export const SIGN_IN_EMAIL_IN_LETTERS = false
/**
 * Can the scan of a free audit call an AI model? No: an audit searches only the sites marked for plain code, and the
 * research step that opens an unclear listing returns at once for an audit (apps/api/src/people-search.ts
 * `research`). The same test holds this switch to that code.
 */
export const AUDIT_MAY_USE_AI = false

/** Whole weeks it takes to send a first letter to every company on a US resident's list that takes email, at that pace. */
export const weeksToWriteAll = Math.ceil(coverage.email / LETTERS_PER_DAY / 7)
