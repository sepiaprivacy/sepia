// Operator CLI: what removal costs, what failed and why, where removals get stuck, and the commands to act on it.
// Operator only. Brokers and sites are named; customers appear as profile ids in the money section and nowhere else.
//
//   pnpm --filter @sepia/api removals                              the last 7 days (money, what failed, what is stuck),
//                                                                  then all time: brokers and sites with problems,
//                                                                  people-search per site, and mail that failed the
//                                                                  sender check by sender domain
//   pnpm --filter @sepia/api removals --days 30                    another window for the first part
//   pnpm --filter @sepia/api removals all                          also every broker contacted, not only those with problems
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
// `stuck` lists request references; a screenshot shows the form as it was filled, so it shows that customer's name and
// Sepia mailbox: open it to fix the form, then delete the file.
// `retry` needs the API running: its worker runs the agent turns this queues.
// `approve` sends the answer letters those replies call for, so it needs the same mail settings as the API.

import { writeFile } from 'node:fs/promises'
import { CAP_MONTH_MS, CAP_YEAR_MS, readConfig } from '@sepia/agent'
import { brokers } from '@sepia/broker-data'
import { peopleSearchSites } from '@sepia/broker-data/people-search'
import { loadDotEnv } from './env.ts'
import { createLogger } from './log.ts'
import { peopleSearchHealthReport } from './people-search-health.ts'
import { removalReport, requeueStuck, stuckReport, weeklyReport } from './removals.ts'
import { decideSenderDomain, SenderDomainError, senderReport } from './sender-domains.ts'
import { createDeps } from './wiring.ts'

const DAY = 86_400_000

loadDotEnv()
const args = process.argv.slice(2)
const at = args.indexOf('--days')
const days = at >= 0 ? Number(args[at + 1]) : 7
const [command, target, extra] = args.filter((_, n) => at < 0 || (n !== at && n !== at + 1))
const usage = (): never => {
  console.error('usage: removals [all] [--days N] | stuck | screenshot <ref> <file> | retry <broker id | ref> | senders | approve <broker id> <domain> | reject <broker id> <domain>')
  process.exit(2)
}
const decision = command === 'approve' || command === 'reject'
if (command !== undefined && !['all', 'stuck', 'screenshot', 'retry', 'senders', 'approve', 'reject'].includes(command)) usage()
if ((command === 'retry' && !target) || ((command === 'screenshot' || decision) && (!target || !extra))) usage()
if (!Number.isInteger(days) || days < 1 || days > 366) usage()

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
    const now = Date.now()
    const since = now - days * DAY
    const caps = readConfig(deps.env.raw).caps
    const all = command === 'all'
    const siteNames = new Map(peopleSearchSites.map((s) => [s.id, s.name]))
    const everyName = new Map([...names, ...peopleSearchSites.map((s) => [`ps:${s.id}`, s.name] as const)])
    const [spend, month, year, todayUsd, health] = await Promise.all([store.spendReport(since), store.spendByProfile(now - CAP_MONTH_MS), store.spendByProfile(now - CAP_YEAR_MS), store.spentByAllSince(now - (now % DAY)), store.weeklyHealth(since)])
    const payers = await store.sharedPayers()
    const ids = payers.map((p) => p.payerId)
    const [byMonth, byYear, monthBefore, yearBefore] = await Promise.all([store.sharedTotals(ids, now - CAP_MONTH_MS), store.sharedTotals(ids, now - CAP_YEAR_MS), store.sharedBeforeChange(payers, CAP_MONTH_MS), store.sharedBeforeChange(payers, CAP_YEAR_MS)])
    const households = payers.map((p, i) => ({ ...p, month: byMonth[i]!.usd, year: byYear[i]!.usd, monthBefore: monthBefore[i]!, yearBefore: yearBefore[i]! }))
    console.log(weeklyReport({ now, days, caps, households, spend, month, year, todayUsd, health, names: everyName }))
    console.log('\nALL TIME')
    // What is wrong on our own side is its first lines: a long outage, profiles over the spend cap.
    console.log(removalReport(await store.removalHealth(caps), everyName, all, caps))
    // People-search per site: searches (the free audit's too), opt-outs by outcome, and where listings are stuck.
    console.log('\n' + peopleSearchHealthReport(await store.peopleSearchHealth(now - 30 * DAY), siteNames, { all }))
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
