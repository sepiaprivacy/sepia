// Operator commands for people-search. Customers can never change their mode: this script is the only way.
//
//   pnpm --filter @sepia/api people-search mode <email | profile id>                       show the mode
//   pnpm --filter @sepia/api people-search mode <email | profile id> dry_run|approve|auto  set it for that profile
//   pnpm --filter @sepia/api people-search mode <email | profile id> default               back to PEOPLE_SEARCH_MODE
//   pnpm --filter @sepia/api people-search scan <email | profile id>                       queue a scan now
//   pnpm --filter @sepia/api people-search retry <site id>                                 after a fix: try every opt-out on that site that Sepia gave up on again
//
// The API must be running for a queued scan to be picked up (its pg-boss worker runs scans).

import { PeopleSearchMode } from '@sepia/contracts'
import { authSchema, closeDb, createCipher, createDb, createStore } from '@sepia/db'
import { eq } from 'drizzle-orm'
import { envPeopleSearchMode } from '@sepia/agent'
import { loadDotEnv, loadEnv } from './env.ts'
import { createJobs } from './jobs.ts'
import { createLogger } from './log.ts'
import { requeueFailedListings, scanSites } from './people-search.ts'
import { createDeps } from './wiring.ts'

loadDotEnv()
const env = loadEnv(process.env)
const log = createLogger({ service: 'people-search-cli' }, 'warn')
const [command, who, value] = process.argv.slice(2)

function usage(): never {
  console.error('usage: people-search mode <email|profile id> [dry_run|approve|auto|default]\n       people-search scan <email|profile id>\n       people-search retry <site id>')
  process.exit(2)
}
if (!command || !who) usage()

if (command === 'retry') {
  // Over all customers, by site: the same dependencies as the API (waking an agent asks the plan and the authorization).
  const deps = createDeps(process.env, { log })
  try {
    await deps.jobs.start()
    const n = await requeueFailedListings(deps, who)
    console.log(n ? `${n} listing${n === 1 ? '' : 's'} on ${who} are due again; the running API picks them up` : `nothing on ${who} was given up on (or no such site)`)
  } catch (err) {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  } finally {
    await deps.close()
  }
  process.exit(process.exitCode ?? 0)
}

const db = createDb(env.databaseUrl, { max: 2 })
const store = createStore(db, { cipher: createCipher(env.encryptionKey), peopleSearchMode: envPeopleSearchMode(env.raw) })
try {
  let profileId = who
  if (who.includes('@')) {
    const [u] = await db.select({ id: authSchema.user.id }).from(authSchema.user).where(eq(authSchema.user.email, who.toLowerCase()))
    if (!u) throw new Error(`No login with email ${who}`)
    profileId = u.id
  }
  const customer = await store.getCustomer(profileId)
  if (!customer) throw new Error(`No profile ${profileId}`)

  if (command === 'mode') {
    if (value) {
      if (value === 'default') await store.setModeOverride(profileId, null)
      else {
        const mode = PeopleSearchMode.safeParse(value)
        if (!mode.success) usage()
        await store.setModeOverride(profileId, mode.data)
      }
      await store.addEvent(profileId, { actor: 'system', kind: 'ps_mode_set', ref: null, summary: `People-search mode set to ${value === 'default' ? `the default (${envPeopleSearchMode(env.raw)})` : value} by the operator.` })
    }
    const override = await store.getModeOverride(profileId)
    console.log(`${profileId}: ${await store.peopleSearchMode(profileId)}${override ? ' (override)' : ' (PEOPLE_SEARCH_MODE default)'}`)
  } else if (command === 'scan') {
    // The operator's scan covers every site and may use the model, whatever the plan.
    const jobs = createJobs(env.databaseUrl, log)
    await jobs.start()
    const scanId = await store.createScan(profileId, { trigger: 'manual', mode: await store.peopleSearchMode(profileId), sitesTotal: scanSites().length })
    await jobs.enqueueScan({ userId: profileId, scanId })
    await jobs.stop()
    console.log(`queued scan ${scanId} for ${profileId}; the running API picks it up`)
  } else usage()
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await closeDb(db)
}
