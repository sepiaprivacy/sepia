// The operator's weekly report: what removal costs, what failed and why, and what is stuck, so it can be fixed.
// Operator only. Brokers and sites are named; customers appear as profile ids in the money section and nowhere else.
//
//   pnpm --filter @sepia/api removals             the last 7 days, then the brokers and sites with problems (all time)
//   pnpm --filter @sepia/api removals --days 30   another window
//   pnpm --filter @sepia/api removals all         also every broker contacted, not only those with problems

import { CAP_MONTH_MS, CAP_YEAR_MS, readConfig } from '@sepia/agent'
import { brokers } from '@sepia/broker-data'
import { peopleSearchSites } from '@sepia/broker-data/people-search'
import { closeDb, createCipher, createDb, createStore } from '@sepia/db'
import { loadDotEnv, loadEnv } from './env.ts'
import { removalReport, weeklyReport } from './removals.ts'

const DAY = 86_400_000

loadDotEnv()
const env = loadEnv(process.env)
const args = process.argv.slice(2)
const at = args.indexOf('--days')
const days = at >= 0 ? Number(args[at + 1]) : 7
const rest = args.filter((_, n) => at < 0 || (n !== at && n !== at + 1))
if (!Number.isInteger(days) || days < 1 || days > 366 || rest.some((a) => a !== 'all')) {
  console.error('usage: removals [all] [--days N]')
  process.exit(2)
}
const db = createDb(env.databaseUrl, { max: 2 })
try {
  const store = createStore(db, { cipher: createCipher(env.encryptionKey) })
  const now = Date.now()
  const since = now - days * DAY
  const names = new Map([...brokers.map((b) => [b.id, b.name] as const), ...peopleSearchSites.map((s) => [`ps:${s.id}`, s.name] as const)])
  const [spend, month, year, todayUsd, health] = await Promise.all([store.spendReport(since), store.spendByProfile(now - CAP_MONTH_MS), store.spendByProfile(now - CAP_YEAR_MS), store.spentByAllSince(now - (now % DAY)), store.weeklyHealth(since)])
  console.log(weeklyReport({ now, days, caps: readConfig(env.raw).caps, spend, month, year, todayUsd, health, names }))
  console.log('\nALL TIME')
  console.log(removalReport(await store.removalHealth(), names, rest.includes('all')))
} finally {
  await closeDb(db)
}
