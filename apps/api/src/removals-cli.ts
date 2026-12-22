// Operator CLI: where removals get stuck, across all customers, and the commands to act on it.
//
//   pnpm --filter @sepia/api removals                              brokers and sites with failures, worst first (counts
//                                                                  only); people-search per site (searches, opt-outs
//                                                                  and why they failed, stuck listings); then mail
//                                                                  that failed the sender check by sender domain
//   pnpm --filter @sepia/api removals all                          every broker contacted
//   pnpm --filter @sepia/api removals stuck                        every request Sepia could not finish, with the reason
//                                                                  and last run
//   pnpm --filter @sepia/api removals screenshot <ref> <file>      write the last run's screenshot of a stuck request to
//                                                                  a file
//   pnpm --filter @sepia/api removals retry <broker id | ref>      put stuck requests back to work once the cause is fixed
//   pnpm --filter @sepia/api removals senders                      domains brokers answered from or linked to that are
//                                                                  not on their list, waiting for a decision
//   pnpm --filter @sepia/api removals approve <broker id> <domain> accept the domain for that broker, for everyone, and
//                                                                  apply the replies held because of it
//   pnpm --filter @sepia/api removals reject <broker id> <domain>  drop them
//
// The reports name no customer. `stuck` lists request references; a screenshot shows the form as it was filled, so
// it shows that customer's name and Sepia mailbox: open it to fix the form, then delete the file.
// `retry` needs the API running: its worker runs the agent turns this queues.
// `approve` sends the answer letters those replies call for, so it needs the same mail settings as the API.

import { writeFile } from 'node:fs/promises'
import { readConfig } from '@sepia/agent'
import { brokers } from '@sepia/broker-data'
import { peopleSearchSites } from '@sepia/broker-data/people-search'
import { loadDotEnv } from './env.ts'
import { createLogger } from './log.ts'
import { peopleSearchHealthReport } from './people-search-health.ts'
import { removalReport, requeueStuck, stuckReport } from './removals.ts'
import { decideSenderDomain, SenderDomainError, senderReport } from './sender-domains.ts'
import { createDeps } from './wiring.ts'

loadDotEnv()
const [command, target, extra] = process.argv.slice(2)
const usage = (): never => {
  console.error('usage: removals [all | stuck | screenshot <ref> <file> | retry <broker id | ref> | senders | approve <broker id> <domain> | reject <broker id> <domain>]')
  process.exit(2)
}
const decision = command === 'approve' || command === 'reject'
if (command !== undefined && !['all', 'stuck', 'screenshot', 'retry', 'senders', 'approve', 'reject'].includes(command)) usage()
if ((command === 'retry' && !target) || ((command === 'screenshot' || decision) && (!target || !extra))) usage()

const names = new Map(brokers.map((b) => [b.id, b.name]))
// The same dependencies as the API, without starting workers.
const deps = createDeps(process.env, { log: createLogger({ service: 'removals-cli' }, 'warn') })
const { store } = deps
try {
  if (command === 'stuck') console.log(stuckReport(await store.stuckRequests(), names))
  else if (command === 'screenshot') {
    const run = (await store.stuckRequests()).find((s) => s.ref === target)?.lastRun
    const png = run?.screenshotKey ? await store.readFile(run.screenshotKey) : null
    if (!png) throw new Error(`No screenshot for a stuck request ${target}.`)
    await writeFile(extra!, png)
    console.log(`wrote ${extra} (${png.length} bytes). It shows a customer's details: delete it when you are done.`)
  } else if (command === 'retry') {
    await deps.jobs.start()
    const n = await requeueStuck(store, (userId) => deps.jobs.enqueueTurn(userId, { type: 'tick' }), target!, names)
    console.log(n ? `re-queued ${n} request${n === 1 ? '' : 's'}; the running API picks them up` : `nothing stuck matches ${target}`)
  } else if (command === 'senders') console.log(await senderReport(deps))
  else if (decision) {
    // Approving wakes agents for confirmation links: the queue has to be reachable.
    await deps.jobs.start()
    const d = await decideSenderDomain(deps, target!, extra!, command === 'approve' ? 'approved' : 'rejected')
    console.log(`${d.domain} ${d.status} for ${d.brokerId}: ${d.replies} held ${d.replies === 1 ? 'reply' : 'replies'} ${d.status === 'approved' ? 'applied' : 'dropped'} for ${d.customers} ${d.customers === 1 ? 'customer' : 'customers'}.`)
  } else {
    const config = readConfig(deps.env.raw)
    const caps = { monthUsd: config.spendCapMonthUsd, yearUsd: config.spendCapYearUsd }
    console.log(removalReport(await store.removalHealth(caps), names, command === 'all', caps))
    // People-search per site: searches (the free audit's too), opt-outs by outcome, and where listings are stuck.
    console.log('\n' + peopleSearchHealthReport(await store.peopleSearchHealth(Date.now() - 30 * 86_400_000), new Map(peopleSearchSites.map((s) => [s.id, s.name])), { all: command === 'all' }))
    console.log(await senderReport(deps))
  }
} catch (err) {
  // An operator's mistake (unknown domain, nothing stuck) is one line; anything else keeps its stack.
  if (!(err instanceof SenderDomainError) && !(err instanceof Error && /^No screenshot/.test(err.message))) throw err
  console.error(err.message)
  process.exitCode = 1
} finally {
  await deps.close()
}
