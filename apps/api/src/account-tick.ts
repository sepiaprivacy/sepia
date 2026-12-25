// The daily account tick: what has to happen for customers without anyone pressing anything.
//
// 1. Progress email: the first confirmed deletion (once) and the weekly summary (notices.ts).
// 2. A dependent removed from a household more than REMOVED_DEPENDENT_DAYS ago is deleted for good. The removal
//    dialog says so, and the household's owner and admins are told when it happens.
// 3. The store reviewers' demo account, when it was left behind (review.ts).
// 4. The orphan sweep: rows and files left under profiles that no longer exist (account.ts).

import { REMOVED_DEPENDENT_DAYS } from '@sepia/contracts'
import { deleteProfileEverywhere, sweepOrphans } from './account.ts'
import { sendProgressNotices } from './notices.ts'
import { tidyReview } from './review.ts'
import type { Deps } from './wiring.ts'

const DAY = 86_400_000

export async function deleteExpiredDependents(deps: Deps, now = Date.now()): Promise<number> {
  if (deps.env.mode === 'self') return 0
  let deleted = 0
  for (const d of await deps.store.removedDependentsBefore(now - REMOVED_DEPENDENT_DAYS * DAY)) {
    try {
      const managers = (await deps.store.listMembers(d.householdId)).filter((m) => m.kind === 'adult' && m.status === 'active' && (m.role === 'owner' || m.role === 'admin'))
      await deleteProfileEverywhere(deps, d.profileId, { login: false, kind: 'dependent' })
      for (const m of managers) {
        await deps.store.addEvent(m.profileId, { actor: 'system', kind: 'dependent_deleted', ref: null, summary: `Someone you removed from your household ${REMOVED_DEPENDENT_DAYS} days ago was deleted for good, as the removal said.` })
      }
      deleted++
    } catch (err) {
      deps.log.error('could not delete a removed dependent', { err })
    }
  }
  return deleted
}

export async function runAccountTick(deps: Deps, now = Date.now()): Promise<Record<string, number>> {
  const notices = await sendProgressNotices(deps, now)
  const dependents = await deleteExpiredDependents(deps, now)
  await tidyReview(deps)
  const orphans = await sweepOrphans(deps)
  return { ...notices, dependentsDeleted: dependents, orphanRows: orphans.rows, orphanFiles: orphans.files }
}
