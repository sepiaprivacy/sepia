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

/** The folder drizzle-kit writes migrations to (committed). */
export const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url))

/** Apply every pending migration. Safe to run on each boot and from several instances (drizzle takes a lock-free
 * journal approach, so run it from one place in production: `pnpm --filter @brokerhub/api migrate`). */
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
