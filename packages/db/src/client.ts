import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import * as authSchema from './auth-schema.ts'
import * as domainSchema from './schema.ts'

export const fullSchema = { ...domainSchema, ...authSchema }

export function createDb(url: string, options: { max?: number } = {}) {
  const client = postgres(url, { max: options.max ?? 10, onnotice: () => {} })
  return drizzle(client, { schema: fullSchema })
}

export type Db = ReturnType<typeof createDb>

/**
 * One connection of its own, never recycled, for a session-level advisory lock that is held for as long as some
 * work runs (apps/api runtime.ts). Deliberately not taken from the pool: a pooled connection is retired after 30
 * to 60 minutes, and a connection handed out by `reserve()` that has dropped crashes the process on its next query
 * (postgres.js writes to a socket that is gone). This one reconnects on its next query instead, as a new session,
 * which the lock's owner notices. Close it with `.end()`: that ends the session and frees the lock.
 */
export function createPinnedConnection(url: string) {
  return postgres(url, { max: 1, max_lifetime: 0, idle_timeout: 0, fetch_types: false, onnotice: () => {} })
}

/** The folder drizzle-kit writes migrations to (committed). */
export const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url))

/** Apply every pending migration. Safe to run on each boot and from several instances (drizzle takes a lock-free
 * journal approach, so run it from one place in production: `pnpm --filter @sepia/api migrate`). */
export async function runMigrations(url: string): Promise<void> {
  const client = postgres(url, { max: 1, onnotice: () => {} })
  try {
    await migrate(drizzle(client), { migrationsFolder })
  } finally {
    await client.end()
  }
}

export async function closeDb(db: Db): Promise<void> {
  await db.$client.end({ timeout: 5 })
}
