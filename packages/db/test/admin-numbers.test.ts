// The migration that gives customers their numbers (0016): those who are here already are numbered in the order they joined.

import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { expect, it } from 'vitest'
import { createTestDatabase } from '../src/testing.ts'

const DATABASE_URL = process.env.DATABASE_URL

it.skipIf(!DATABASE_URL)('numbers existing customers by when they joined, and goes on from there', async () => {
  const t = await createTestDatabase(DATABASE_URL!)
  const q = postgres(t.url, { max: 1, onnotice: () => {} })
  try {
    const steps = readFileSync(new URL('../drizzle/0016_admin_panel.sql', import.meta.url), 'utf8').split('--> statement-breakpoint').filter((s) => s.includes('"customers"'))
    // As an install from before the panel: an empty one first, then one with customers.
    const before = () => q`alter table customers drop column number`
    const migrate = () => q.begin(async (tx) => {
      for (const s of steps) await tx.unsafe(s)
    })
    const join = (id: string, at: number) => q`insert into customers (user_id, created_at) values (${id}, ${at})`
    const numbers = async () => (await q`select user_id, number from customers order by number`).map((r) => [r.user_id, r.number])
    await before()
    await migrate()
    await join('u0', 5)
    expect(await numbers()).toEqual([['u0', 1]])

    await before()
    for (const [id, at] of [['u1', 10], ['u2', 20], ['u3', 30]] as const) await join(id, at)
    // Postgres moves a row that is changed behind the others.
    await q`update customers set city = 'x' where user_id in ('u0', 'u1')`
    await migrate()
    await join('u4', 1)
    expect(await numbers()).toEqual([['u0', 1], ['u1', 2], ['u2', 3], ['u3', 4], ['u4', 5]])
  } finally {
    await q.end()
    await t.drop()
  }
})
