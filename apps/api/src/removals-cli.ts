// What removal is stuck on, so it can be fixed (operator only). Counts per broker over all customers; names no customer.
//
//   pnpm --filter @sepia/api removals          brokers and sites with failures, worst first; then people-search
//                                              per site: searches, opt-outs and why they failed, stuck listings
//   pnpm --filter @sepia/api removals all      every broker contacted

import { brokers } from '@sepia/broker-data'
import { peopleSearchSites } from '@sepia/broker-data/people-search'
import { closeDb, createCipher, createDb, createStore } from '@sepia/db'
import { loadDotEnv, loadEnv } from './env.ts'
import { peopleSearchHealthReport } from './people-search-health.ts'
import { removalReport } from './removals.ts'

loadDotEnv()
const env = loadEnv(process.env)
const [command] = process.argv.slice(2)
if (command !== undefined && command !== 'all') {
  console.error('usage: removals [all]')
  process.exit(2)
}
const db = createDb(env.databaseUrl, { max: 2 })
try {
  const store = createStore(db, { cipher: createCipher(env.encryptionKey) })
  console.log(removalReport(await store.removalHealth(), new Map(brokers.map((b) => [b.id, b.name])), command === 'all'))
  // People-search per site: searches (the free audit's too), opt-outs by outcome, and where listings are stuck.
  console.log('\n' + peopleSearchHealthReport(await store.peopleSearchHealth(Date.now() - 30 * 86_400_000), new Map(peopleSearchSites.map((s) => [s.id, s.name])), { all: command === 'all' }))
} finally {
  await closeDb(db)
}
