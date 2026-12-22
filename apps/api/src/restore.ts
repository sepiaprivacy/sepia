// After a database backup is restored: delete again everyone who deleted their data after the backup was taken.
//
// A restore brings back every row as it was that night, so a person who was told "your data is deleted" a day later
// is in the database again. A deletion leaves two traces, both keyed hashes that cannot be read back: one of the
// profile's id (deletion_log; every deletion has it) and one of its mailbox address (the tombstone; only profiles
// that got as far as signing the authorization have a mailbox). So the restore procedure (docs/deploy.md, "Restore a
// backup") is:
//
//   1. before restoring, on the database being replaced:   pnpm --filter @sepia/api ops tombstones > tombstones.txt
//   2. restore the backup
//   3. on the restored database:                           pnpm --filter @sepia/api ops redo-deletions tombstones.txt
//
// Step 3 finds every restored profile or login whose id or mailbox hashes to a line of the file and runs the normal
// deletion routine on it (rows, files, jobs, a fresh tombstone). Someone who only ran the free audit and then
// deleted their account has no mailbox and is found by the id. If the old database is lost and step 1 is
// impossible, the deletions since the backup cannot be redone from anything Sepia keeps: that is why the dump is
// taken nightly and why the file from step 1 should be made before every planned restore.
//
// The id hashes were first written by the release that added them. A profile deleted before that release is in the
// file only by its mailbox, if it had one.

import { deleteProfileEverywhere } from './account.ts'
import type { Deps } from './wiring.ts'

export interface Tombstones {
  /** Keyed hashes of deleted profiles' mailbox addresses (lines `m:<hash>`, or a bare hash from an older file). */
  mailboxes: string[]
  /** Keyed hashes of deleted profiles' ids (lines `p:<hash>`). */
  profiles: string[]
}

/** The file `ops tombstones` prints: one line per hash, the kind in front. */
export function formatTombstones(t: { mailboxes: { addressHash: string; expiresAt: number }[]; profiles: { profileHash: string; deletedAt: number }[] }): string {
  return [
    ...t.mailboxes.map((m) => `m:${m.addressHash} expires ${new Date(m.expiresAt).toISOString()}`),
    ...t.profiles.map((p) => `p:${p.profileHash} deleted ${new Date(p.deletedAt).toISOString()}`),
  ].join('\n')
}

/** One hash per line (anything after the hash is ignored). Lines that are not a 64-character hex hash are skipped. */
export function parseTombstones(text: string): Tombstones {
  const out: Tombstones = { mailboxes: [], profiles: [] }
  for (const line of text.split(/\r?\n/)) {
    const m = /^(?:([mp]):)?([0-9a-f]{64})$/.exec(line.trim().split(/\s+/)[0] ?? '')
    if (m) (m[1] === 'p' ? out.profiles : out.mailboxes).push(m[2]!)
  }
  return out
}

export async function redoDeletions(deps: Deps, hashes: Tombstones): Promise<{ profiles: number }> {
  const { store, log } = deps
  const ids = await store.profilesDeletedBefore(hashes)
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
