// After a database backup is restored: delete again everyone who deleted their data after the backup was taken.
//
// A restore brings back every row as it was that night, so a person who was told "your data is deleted" a day later
// is in the database again. The one trace a deletion leaves is the tombstone of the profile's mailbox, a keyed hash
// (never the address). So the restore procedure (docs/deploy.md, "Restore a backup") is:
//
//   1. before restoring, on the database being replaced:   pnpm --filter @sepia/api ops tombstones > tombstones.txt
//   2. restore the backup
//   3. on the restored database:                           pnpm --filter @sepia/api ops redo-deletions tombstones.txt
//
// Step 3 finds every restored profile whose mailbox hashes to a line of the file and runs the normal deletion routine
// on it (rows, files, jobs, a fresh tombstone). If the old database is lost and step 1 is impossible, the deletions
// since the backup cannot be redone from anything Sepia keeps: that is why the dump is taken nightly and why the
// file from step 1 should be made before every planned restore.

import { deleteProfileEverywhere } from './account.ts'
import type { Deps } from './wiring.ts'

/** One hash per line (anything after the hash is ignored). Lines that are not a 64-character hex hash are skipped. */
export function parseTombstones(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/)[0] ?? '')
    .filter((h) => /^[0-9a-f]{64}$/.test(h))
}

export async function redoDeletions(deps: Deps, hashes: readonly string[]): Promise<{ profiles: number }> {
  const { store, log } = deps
  const ids = await store.profilesWithTombstonedMailbox(hashes)
  // Dependents (no login) first, then the logins that managed them.
  const isDependent = (id: string) => id.startsWith('prf_')
  ids.sort((a, b) => Number(isDependent(b)) - Number(isDependent(a)))
  for (const id of ids) {
    const membership = await store.membershipOf(id)
    await deleteProfileEverywhere(deps, id, { login: !isDependent(id), kind: isDependent(id) ? 'dependent' : 'account' })
    // An owner's household goes with them once nobody is left in it (the API deletes it the same way).
    if (membership?.role === 'owner' && (await store.listMembers(membership.householdId)).length === 0) await store.deleteHousehold(membership.householdId)
  }
  log.warn('deletions redone after a restore', { profiles: ids.length })
  return { profiles: ids.length }
}
