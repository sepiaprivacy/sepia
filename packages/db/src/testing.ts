// Test helper: a fresh, migrated database per test file (created next to DATABASE_URL's database, dropped after),
// so test files can run in parallel without sharing rows or pg-boss state.

import { randomBytes } from 'node:crypto'
import postgres from 'postgres'
import { runMigrations } from './client.ts'

export async function createTestDatabase(baseUrl: string): Promise<{ url: string; drop(): Promise<void> }> {
  const name = `bh_test_${randomBytes(5).toString('hex')}`
  const admin = postgres(baseUrl, { max: 1, onnotice: () => {} })
  await admin.unsafe(`CREATE DATABASE "${name}"`)
  const url = new URL(baseUrl)
  url.pathname = `/${name}`
  await runMigrations(url.toString())
  return {
    url: url.toString(),
    async drop() {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      await admin.end()
    },
  }
}

/** A named database on the same server, made if it is not there: for a local API whose data outlives a restart. */
export async function ensureDatabase(baseUrl: string, name: string): Promise<string> {
  const admin = postgres(baseUrl, { max: 1, onnotice: () => {} })
  const [there] = await admin`select 1 from pg_database where datname = ${name}`
  if (!there) await admin.unsafe(`CREATE DATABASE "${name}"`)
  await admin.end()
  const url = new URL(baseUrl)
  url.pathname = `/${name}`
  return url.toString()
}

export async function dropDatabase(baseUrl: string, name: string): Promise<void> {
  const admin = postgres(baseUrl, { max: 1, onnotice: () => {} })
  await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
  await admin.end()
}
