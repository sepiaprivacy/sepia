// The latest look at each people-search site's own public page, and what it changed (apps/api/src/site-checks.ts,
// docs/admin.md "Site checks"). One row and one picture per site, both overwritten by the next look.

import type { SiteCheckReason, SiteCheckResult } from '@sepia/contracts'
import { eq, gt, or } from 'drizzle-orm'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { siteChecks } from './schema.ts'
import type { FileStore } from './store.ts'

export interface SiteCheckRow {
  siteId: string
  at: number
  result: SiteCheckResult
  reason: SiteCheckReason | null
  siteResult: Exclude<SiteCheckResult, 'our_error'> | null
  siteReason: SiteCheckReason | null
  siteAt: number | null
  lastGoodAt: number | null
  lastChangeAt: number | null
  failedInARow: number
  failingSince: number | null
  stoppedAt: number | null
  backAt: number | null
  screenshotKey: string | null
}

/** Failed looks in a row before a site that worked is said to have stopped. One can be a bad minute. */
export const STOPPED_AFTER = 2

type State = Omit<SiteCheckRow, 'siteId' | 'screenshotKey'>

/** What is known of a site after one more look. A look that failed on our side changes nothing we know about the site. */
export function afterCheck(before: State | null, look: { result: SiteCheckResult; reason: SiteCheckReason | null }, at: number): State {
  const was = before ?? { at, result: look.result, reason: look.reason, siteResult: null, siteReason: null, siteAt: null, lastGoodAt: null, lastChangeAt: null, failedInARow: 0, failingSince: null, stoppedAt: null, backAt: null }
  if (look.result === 'our_error') return { ...was, at, result: look.result, reason: look.reason }
  const good = look.result === 'works'
  const failedInARow = good ? 0 : was.failedInARow + 1
  return {
    at,
    result: look.result,
    reason: look.reason,
    siteResult: look.result,
    siteReason: look.reason,
    siteAt: at,
    lastGoodAt: good ? at : was.lastGoodAt,
    lastChangeAt: was.siteResult !== null && was.siteResult !== look.result ? at : was.lastChangeAt,
    failedInARow,
    failingSince: good ? null : (was.failingSince ?? at),
    stoppedAt: good ? null : (was.stoppedAt ?? (was.lastGoodAt !== null && failedInARow >= STOPPED_AFTER ? at : null)),
    backAt: good && was.stoppedAt !== null ? at : was.backAt,
  }
}

export interface SiteCheckStore {
  all(): Promise<SiteCheckRow[]>
  /** Write down one look and its picture (PNG), in place of the one before. A look that failed on our side leaves the picture. One at a time per site: the caller holds the lock. */
  save(siteId: string, look: { result: SiteCheckResult; reason: SiteCheckReason | null; screenshot: Uint8Array | null }, at: number): Promise<SiteCheckRow>
  screenshot(siteId: string): Promise<Uint8Array | null>
  /** Sites that stopped working, or came back, after `since`. */
  changedSince(since: number): Promise<SiteCheckRow[]>
}

export function createSiteCheckStore(db: Db, cipher: Cipher, files: FileStore): SiteCheckStore {
  const rowOf = async (siteId: string) => ((await db.select().from(siteChecks).where(eq(siteChecks.siteId, siteId)))[0] as SiteCheckRow | undefined) ?? null
  return {
    all: async () => (await db.select().from(siteChecks)) as SiteCheckRow[],

    async save(siteId, look, at) {
      if (!/^[a-z0-9-]+$/.test(siteId)) throw new Error('bad site id')
      const before = await rowOf(siteId)
      let screenshotKey = before?.screenshotKey ?? null
      if (look.result !== 'our_error') {
        const key = `site-checks/${siteId}.png`
        // Deleted and not only overwritten: a versioned bucket would keep the old picture for a while.
        await files.delete(key)
        if (look.screenshot) await files.put(key, cipher.encryptBytes(look.screenshot))
        screenshotKey = look.screenshot ? key : null
      }
      const next = { ...afterCheck(before, look, at), screenshotKey }
      await db.insert(siteChecks).values({ siteId, ...next }).onConflictDoUpdate({ target: siteChecks.siteId, set: next })
      return { siteId, ...next }
    },

    async screenshot(siteId) {
      const key = (await rowOf(siteId))?.screenshotKey
      const data = key ? await files.get(key) : null
      return data ? cipher.decryptBytes(data) : null
    },

    changedSince: async (since) => (await db.select().from(siteChecks).where(or(gt(siteChecks.stoppedAt, since), gt(siteChecks.backAt, since))).orderBy(siteChecks.siteId)) as SiteCheckRow[],
  }
}
