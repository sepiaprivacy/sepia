// What removal is stuck on, so it can be fixed (operator only).
//
//   pnpm --filter @sepia/api removals                         brokers and sites with failures, worst first (counts only)
//   pnpm --filter @sepia/api removals all                     every broker contacted
//   pnpm --filter @sepia/api removals stuck                   every request Sepia could not finish, with the reason and last run
//   pnpm --filter @sepia/api removals screenshot <ref> <file> write the last run's screenshot of a stuck request to a file
//   pnpm --filter @sepia/api removals retry <broker id | ref> put stuck requests back to work once the cause is fixed
//
// The first two name no customer. `stuck` lists request references; a screenshot shows the form as it was filled, so
// it shows that customer's name and Sepia mailbox: open it to fix the form, then delete the file.
// `retry` needs the API running: its worker runs the agent turns this queues.

import { writeFile } from 'node:fs/promises'
import { readConfig } from '@sepia/agent'
import { brokers } from '@sepia/broker-data'
import { closeDb, createCipher, createDb, createStore } from '@sepia/db'
import { loadDotEnv, loadEnv } from './env.ts'
import { createLocalFiles, createS3Files } from './files.ts'
import { createJobs } from './jobs.ts'
import { createLogger } from './log.ts'
import { removalReport, requeueStuck, stuckReport } from './removals.ts'

loadDotEnv()
const env = loadEnv(process.env)
const [command, target, file] = process.argv.slice(2)
const usage = (): never => {
  console.error('usage: removals [all | stuck | screenshot <ref> <file> | retry <broker id | ref>]')
  process.exit(2)
}
if (command !== undefined && !['all', 'stuck', 'screenshot', 'retry'].includes(command)) usage()
if ((command === 'retry' && !target) || (command === 'screenshot' && (!target || !file))) usage()

const names = new Map(brokers.map((b) => [b.id, b.name]))
const db = createDb(env.databaseUrl, { max: 2 })
try {
  const files = env.raw.S3_BUCKET ? createS3Files(env.raw.S3_BUCKET, env.raw.AWS_REGION || 'us-east-1') : createLocalFiles(env.filesDir)
  const store = createStore(db, { cipher: createCipher(env.encryptionKey), files })
  if (command === 'stuck') console.log(stuckReport(await store.stuckRequests(), names))
  else if (command === 'screenshot') {
    const run = (await store.stuckRequests()).find((s) => s.ref === target)?.lastRun
    const png = run?.screenshotKey ? await store.readFile(run.screenshotKey) : null
    if (!png) throw new Error(`No screenshot for a stuck request ${target}.`)
    await writeFile(file!, png)
    console.log(`wrote ${file} (${png.length} bytes). It shows a customer's details: delete it when you are done.`)
  } else if (command === 'retry') {
    const jobs = createJobs(env.databaseUrl, createLogger({ service: 'removals-cli' }, 'warn'))
    await jobs.start()
    const n = await requeueStuck(store, (userId) => jobs.enqueueTurn(userId, { type: 'tick' }), target!, names)
    await jobs.stop()
    console.log(n ? `re-queued ${n} request${n === 1 ? '' : 's'}; the running API picks them up` : `nothing stuck matches ${target}`)
  } else {
    const config = readConfig(env.raw)
    const caps = { monthUsd: config.spendCapMonthUsd, yearUsd: config.spendCapYearUsd }
    console.log(removalReport(await store.removalHealth(caps), names, command === 'all', caps))
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await closeDb(db)
}
