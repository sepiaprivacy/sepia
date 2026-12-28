// The daily retention run (pg-boss `retention`): deletes what Sepia no longer needs. Every period, and everything
// kept without a limit, is listed in docs/retention.md; change the two together.
//
// The files go first, then the rows are emptied. If the run stops in between, the row still names a file that is
// gone (the app shows no screenshot) and the next run finishes the job. Nothing personal is logged: counts only.

import { QUEUES } from './jobs.ts'
import type { Deps } from './wiring.ts'

const DAY = 86_400_000
/** A scan still "running" this long with no job behind it is dead (runtime.ts checks sooner; this is the backstop). */
const STALE_SCAN_MS = 6 * 3_600_000

export interface RetentionCounts {
  /** Listings the person said are not them, emptied to a keyed hash. */
  rejectedListings: number
  /** Screenshots of search results pages. */
  resultScreenshots: number
  /** Lines quoted from pages that listed people with the name. */
  quotedPeople: number
  /** Texts of the case: words quoted from pages, and what was written about ended jobs. */
  caseTexts: number
  /** Choices of the lead that were only written down (shadow mode). */
  shadowChoices: number
  /** Facts that only a listing showed that is gone or was not theirs. */
  leftoverFacts: number
  files: number
  sessions: number
  signInLinks: number
  staleScans: number
  /** Uses of access codes left by deleted accounts, once the code can no longer be used. */
  spentCodeUses: number
}

export async function runRetention(deps: Pick<Deps, 'env' | 'store' | 'log'>, now = Date.now()): Promise<RetentionCounts> {
  const { env, store, log } = deps
  const counts: RetentionCounts = { rejectedListings: 0, resultScreenshots: 0, quotedPeople: 0, caseTexts: 0, shadowChoices: 0, leftoverFacts: 0, files: 0, sessions: 0, signInLinks: 0, staleScans: 0, spentCodeUses: 0 }
  const remove = async (key: string) => {
    await store.deleteFile(key)
    counts.files++
  }

  // "Not me": the listing describes a stranger. After a few days to undo a wrong tap, only its keyed hash is kept.
  for (;;) {
    const batch = await store.rejectedListingsToEmpty(now - env.retention.rejectedListingDays * DAY)
    for (const l of batch) {
      for (const key of l.files) await remove(key)
      await store.emptyRejectedListing(l.userId, l.id)
      counts.rejectedListings++
    }
    if (batch.length < 500) break
  }

  // Results pages show everyone with a similar name. The outcome of the search is kept; the picture is not.
  for (;;) {
    const batch = await store.resultScreenshotsBefore(now - env.retention.resultsScreenshotDays * DAY)
    for (const r of batch) await remove(r.key)
    await store.forgetResultScreenshots(batch.map((r) => r.id))
    counts.resultScreenshots += batch.length
    if (batch.length < 500) break
  }

  // The line quoted from such a page goes with its picture. What a page said when it listed nobody is kept.
  counts.quotedPeople = await store.forgetQuotedPeople(now - env.retention.resultsScreenshotDays * DAY)

  // The same line can stand in the case, as where a fact came from or in what a job reported.
  const inCase = await store.forgetCaseTexts(now - env.retention.resultsScreenshotDays * DAY)
  counts.caseTexts = inCase.texts
  counts.shadowChoices = inCase.shadow
  counts.leftoverFacts = inCase.facts

  // Sign-in leftovers: ended sessions, and sign-in links past their 15 minutes (each row holds an email address).
  // The devices those sessions registered for notifications stay (push.ts): signing out removes them, time does not.
  const auth = await store.deleteExpiredAuthRows()
  counts.sessions = auth.sessions
  counts.signInLinks = auth.verifications
  counts.staleScans = await store.failStaleScans(now - STALE_SCAN_MS, QUEUES.scan)

  counts.spentCodeUses = await store.forgetSpentUses()

  log.info('retention run done', { ...counts })
  return counts
}
