import { serve } from '@hono/node-server'
import { runMigrations } from '@sepia/db'
import { createApp } from './app.ts'
import { startRuntime } from './runtime.ts'
import { loadDotEnv } from './env.ts'
import { checkMailbox } from './mail-health.ts'
import { createDeps, ensureLocalUser } from './wiring.ts'

loadDotEnv()

const deps = createDeps(process.env)
const { env, log } = deps

if (env.mode !== 'cloud') {
  // Local modes migrate on boot; cloud runs `pnpm --filter @sepia/api migrate` as a deploy step.
  await runMigrations(env.databaseUrl)
}
await ensureLocalUser(deps)
await startRuntime(deps)
// An own mailbox (SMTP/IMAP): try its settings now, in the background, so a wrong one shows up at once and not as
// silence. Does nothing for Mailpit and SES, which have no login to try.
void checkMailbox(deps)

const app = createApp(deps)
const server = serve({ fetch: app.fetch, port: env.port, hostname: env.hostname }, (info) => {
  log.info('listening', { address: info.address, port: info.port, mailDriver: deps.mail.kind })
})

let stopping = false
async function shutdown(signal: string) {
  if (stopping) return
  stopping = true
  log.info('shutting down', { signal })
  const force = setTimeout(() => process.exit(1), 30_000)
  force.unref()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await deps.close()
  log.info('stopped')
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('unhandledRejection', (err) => log.error('unhandledRejection', { err }))
