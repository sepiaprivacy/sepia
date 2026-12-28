// A worker in a process of its own, for cases.test.ts: it can be killed for real, in the middle of its work.
//   claim: claims until nothing is left, prints each job, and keeps them all.
//   crash-before, crash-after: claims one job, begins its submission in the second case, prints it and hangs.
//   crash-inside: holds an open transaction that has already marked the job as running, and hangs.

import { sql } from 'drizzle-orm'
import { createCipher, createDb, createStore } from '../src/index.ts'

const [mode, url, key, leaseMs] = process.argv.slice(2) as [string, string, string, string]
const db = createDb(url, { max: 4 })
const store = createStore(db, { cipher: createCipher(key) })
const say = (v: unknown) => process.stdout.write(JSON.stringify(v) + '\n')
const hang = () => new Promise(() => setInterval(() => {}, 1000))
const claim = () => store.claimIntent({ worker: `process-${process.pid}`, leaseMs: Number(leaseMs) })

if (mode === 'claim') {
  for (let c = await claim(); c; c = await claim()) say({ id: c.id, siteId: c.siteId })
  process.exit(0)
}
if (mode === 'crash-inside') {
  await db.transaction(async (tx) => {
    await tx.execute(sql`update case_intents set status = 'running', claim_token = 'half', attempts = attempts + 1 where status = 'queued'`)
    say({ inside: true })
    await hang()
  })
}
const job = (await claim())!
const submission = mode === 'crash-after' ? await store.beginSubmission(job.id, job.token) : null
say({ id: job.id, token: job.token, submission })
await hang()
