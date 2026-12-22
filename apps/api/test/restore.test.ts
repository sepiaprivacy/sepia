// Restoring a backup must not bring back people who deleted their data after it was taken. Needs DATABASE_URL.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Me } from '@sepia/contracts'
import { parseTombstones, redoDeletions } from '../src/restore.ts'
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

  it('reads the tombstone file: one hash per line, anything else ignored', () => {
    const a = 'a'.repeat(64)
    const b = 'b'.repeat(64)
    expect(parseTombstones(`${a} 2027-12-22T00:00:00.000Z\n\n# a note\n${b}\nnot-a-hash\n`)).toEqual([a, b])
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
    // Step 1 of a restore, on the database about to be replaced: the hashes of deleted mailboxes. No address in it.
    const file = (await store.listMailboxTombstones()).map((t) => `${t.addressHash} ${new Date(t.expiresAt).toISOString()}`).join('\n')
    expect(file).not.toContain(ann.mailbox)
    expect(parseTombstones(file)).toHaveLength(1)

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
})
