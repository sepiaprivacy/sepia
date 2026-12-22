// What removal is stuck on, so it can be fixed (operator only). Counts per broker over all customers; names no customer.
//
//   pnpm --filter @sepia/api removals          brokers and sites with failures, worst first
//   pnpm --filter @sepia/api removals all      every broker contacted

import { brokers } from '@sepia/broker-data'
import { closeDb, createCipher, createDb, createStore } from '@sepia/db'
import { loadDotEnv, loadEnv } from './env.ts'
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
} finally {
  await closeDb(db)
}
