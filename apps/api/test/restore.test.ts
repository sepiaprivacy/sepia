// Restoring a backup must not bring back people who deleted their data after it was taken. Needs DATABASE_URL.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Me } from '@sepia/contracts'
import { formatTombstones, parseTombstones, redoDeletions } from '../src/restore.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

describe.skipIf(!DATABASE_URL)('after a restore', () => {
  let h: Harness
  const who: Record<string, { token: string; id: string; mailbox: string }> = {}
  beforeAll(async () => {
    h = await setup('dev')
    for (const name of ['ann', 'ben']) {
      const token = await h.signIn(`${name}@example.com`)
      const id = (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id
      await h.callAs(token, 'POST', '/api/onboarding/profile', { legalName: `${name} Lee`, jurisdiction: 'us-ca' })
      await h.callAs(token, 'POST', '/api/onboarding/authorize', { signedName: `${name} Lee`, agree: true })
      who[name] = { token, id, mailbox: (await h.deps.store.getCustomer(id))!.mailbox! }
    }
  })
  afterAll(async () => {
    await h?.close()
  })

  /** Step 1 of a restore, on the database about to be replaced: what `ops tombstones` prints. */
  const tombstoneFile = async () => formatTombstones({ mailboxes: await h.deps.store.listMailboxTombstones(), profiles: await h.deps.store.listDeletedProfileHashes() })

  it('reads the tombstone file: one hash per line with its kind, anything else ignored', () => {
    const a = 'a'.repeat(64)
    const b = 'b'.repeat(64)
    const c = 'c'.repeat(64)
    // A bare hash is a mailbox: the file an older release wrote.
    expect(parseTombstones(`m:${a} expires 2027-12-22T00:00:00.000Z\n\n# a note\np:${b} deleted 2026-12-22T00:00:00.000Z\n${c}\nnot-a-hash\nx:${a}\n`)).toEqual({ mailboxes: [a, c], profiles: [b] })
  })

  it('deletes again everyone deleted since the backup, and nobody else', async () => {
    const sql = h.deps.db.$client
    const { store } = h.deps
    const ann = who.ann!
    const ben = who.ben!
    // Last night's backup: both accounts exist.
    await sql`create table backup_customers as select * from customers`
    await sql`create table backup_user as select * from "user"`

    // Today ann deletes her account and is told her data is gone.
    expect((await h.callAs(ann.token, 'DELETE', '/api/account', { confirm: 'DELETE' })).status).toBe(200)
    expect(await store.getCustomer(ann.id)).toBeNull()
    // Step 1 of a restore: the keyed hashes of deleted mailboxes and profile ids. No address and no id in it.
    const file = await tombstoneFile()
    expect(file).not.toContain(ann.mailbox)
    expect(file).not.toContain(ann.id)
    expect(parseTombstones(file)).toMatchObject({ mailboxes: [expect.any(String)], profiles: [expect.any(String)] })

    // Step 2: the backup is restored. Ann is back, and the restored database knows nothing of her deletion.
    await sql`delete from mailbox_tombstones`
    await sql`insert into "user" select * from backup_user b where not exists (select 1 from "user" u where u.id = b.id)`
    await sql`insert into customers select * from backup_customers b where not exists (select 1 from customers c where c.user_id = b.user_id)`
    expect((await store.getCustomer(ann.id))?.legalName).toBe('ann Lee')
    expect(await store.isMailboxTombstoned(ann.mailbox)).toBe(false)

    // Step 3.
    expect(await redoDeletions(h.deps, parseTombstones(file))).toEqual({ profiles: 1 })
    expect(await store.getCustomer(ann.id)).toBeNull()
    expect((await sql`select count(*)::int as n from "user" where id = ${ann.id}`)[0]!.n).toBe(0)
    expect(await store.isMailboxTombstoned(ann.mailbox)).toBe(true)
    expect((await store.getCustomer(ben.id))?.legalName).toBe('ben Lee')
    // Running it twice changes nothing.
    expect(await redoDeletions(h.deps, parseTombstones(file))).toEqual({ profiles: 0 })
  })

  it('someone who deleted their account before they had a mailbox (the free audit) is deleted again too', async () => {
    const sql = h.deps.db.$client
    const { store } = h.deps
    // Cy gives a legal name, runs the free audit and never signs the authorization: no mailbox.
    const token = await h.signIn('cy@example.com')
    const id = (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id
    await h.callAs(token, 'POST', '/api/onboarding/profile', { legalName: 'Cy Moss', jurisdiction: 'us-ca' })
    expect((await store.getCustomer(id))!.mailbox).toBeNull()
    const scanId = await store.createScan(id, { trigger: 'audit', mode: 'dry_run', sitesTotal: 1 })
    await store.upsertListing(id, { siteId: 'spokeo', listingUrl: 'https://www.spokeo.com/Cy-Moss/p1', verdict: 'possible', details: { name: 'Cy Moss', age: 40, locations: ['Reno, NV'], relatives: ['A Stranger'], phones: [], reasons: ['Same name'] }, screenshot: null, scanId, now: Date.now() })

    // Last night's backup.
    await sql`create table backup2_customers as select * from customers`
    await sql`create table backup2_user as select * from "user"`
    await sql`create table backup2_listings as select * from people_search_listings`

    const tombstonesBefore = (await store.listMailboxTombstones()).length
    expect((await h.callAs(token, 'DELETE', '/api/account', { confirm: 'DELETE' })).status).toBe(200)
    // No mailbox, so no mailbox tombstone. What is left is the keyed hash of the id.
    expect(await store.listMailboxTombstones()).toHaveLength(tombstonesBefore)
    const file = await tombstoneFile()
    expect(file).not.toContain(id)
    expect((await sql`select count(*)::int as n from deletion_log where profile_hash is not null and position(${id} in profile_hash) = 0`)[0]!.n).toBeGreaterThanOrEqual(1)

    // The backup is restored: Cy is back, name and listings and all.
    await sql`delete from deletion_log`
    await sql`insert into "user" select * from backup2_user b where not exists (select 1 from "user" u where u.id = b.id)`
    await sql`insert into customers select * from backup2_customers b where not exists (select 1 from customers c where c.user_id = b.user_id)`
    await sql`insert into people_search_listings select * from backup2_listings b where not exists (select 1 from people_search_listings l where l.id = b.id)`
    expect((await store.getCustomer(id))?.legalName).toBe('Cy Moss')
    expect(await store.listListings(id)).toHaveLength(1)

    const ben = who.ben!
    expect(await redoDeletions(h.deps, parseTombstones(file))).toEqual({ profiles: 1 })
    expect(await store.getCustomer(id)).toBeNull()
    expect(await store.listListings(id)).toEqual([])
    expect((await sql`select count(*)::int as n from "user" where id = ${id}`)[0]!.n).toBe(0)
    expect((await store.getCustomer(ben.id))?.legalName).toBe('ben Lee')
    // The redone deletion is itself on record, so a second restore of the same backup is covered as well.
    expect(parseTombstones(await tombstoneFile()).profiles).toHaveLength(1)

    // A login that came back without its profile row is found by the same hash.
    await sql`insert into "user" select * from backup2_user b where b.id = ${id}`
    expect(await redoDeletions(h.deps, parseTombstones(file))).toEqual({ profiles: 1 })
    expect((await sql`select count(*)::int as n from "user" where id = ${id}`)[0]!.n).toBe(0)
  })

  it('the hash of the id is kept as long as a mailbox tombstone, then emptied', async () => {
    const sql = h.deps.db.$client
    const { store } = h.deps
    await sql`delete from deletion_log`
    await store.ensureCustomer('prf_old_deletion')
    await store.deleteProfile('prf_old_deletion', { login: false, kind: 'dependent', tombstoneDays: 365 })
    expect(await store.listDeletedProfileHashes()).toHaveLength(1)
    // More than a year later someone else is deleted: the old hash goes, the count-only record stays.
    await sql`update deletion_log set at = at - ${366 * 86_400_000}`
    await store.ensureCustomer('prf_new_deletion')
    await store.deleteProfile('prf_new_deletion', { login: false, kind: 'dependent', tombstoneDays: 365 })
    expect(await store.listDeletedProfileHashes()).toHaveLength(1)
    expect((await sql`select count(*)::int as n from deletion_log`)[0]!.n).toBe(2)
  })
})
