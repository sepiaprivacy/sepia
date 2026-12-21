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
