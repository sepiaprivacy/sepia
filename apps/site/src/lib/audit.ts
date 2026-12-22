// What the free audit and the letters really cover, computed at build time from the same data the product runs on, so
// the copy can never claim more than the code does. Nothing here is typed by hand except the two defaults at the
// bottom, and test/honesty.test.ts holds those to the code.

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

/** Whole weeks it takes to send a first letter to every company on a US resident's list that takes email, at that pace. */
export const weeksToWriteAll = Math.ceil(coverage.email / LETTERS_PER_DAY / 7)
