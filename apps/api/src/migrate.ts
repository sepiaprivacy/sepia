// `pnpm --filter @brokerhub/api migrate`: apply the committed Drizzle migrations (packages/db/drizzle). pg-boss
// creates and migrates its own `pgboss` schema when the API starts.

import { runMigrations } from '@brokerhub/db'
import { loadDotEnv, loadEnv } from './env.ts'
import { createLogger } from './log.ts'

loadDotEnv()
const env = loadEnv(process.env)
const log = createLogger({ service: 'migrate' })
await runMigrations(env.databaseUrl)
log.info('migrations applied')
