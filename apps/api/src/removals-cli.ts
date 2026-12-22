// What removal is stuck on, so it can be fixed (operator only). Counts per broker over all customers; names no customer.
//
//   pnpm --filter @sepia/api removals                              brokers and sites with failures, worst first, then
//                                                                  mail that failed the sender check by sender domain
//   pnpm --filter @sepia/api removals all                          every broker contacted
//   pnpm --filter @sepia/api removals senders                      domains brokers answered from or linked to that are
//                                                                  not on their list, waiting for a decision
//   pnpm --filter @sepia/api removals approve <broker id> <domain> accept the domain for that broker, for everyone, and
//                                                                  apply the replies held because of it
//   pnpm --filter @sepia/api removals reject <broker id> <domain>  drop them
//
// `approve` sends the answer letters those replies call for, so it needs the same mail settings as the API.

import { brokers } from '@sepia/broker-data'
import { loadDotEnv } from './env.ts'
import { createLogger } from './log.ts'
import { removalReport } from './removals.ts'
import { decideSenderDomain, SenderDomainError, senderReport } from './sender-domains.ts'
import { createDeps } from './wiring.ts'

loadDotEnv()
const [command, brokerId, domain] = process.argv.slice(2)
const decision = command === 'approve' || command === 'reject'
if ((command !== undefined && !['all', 'senders', 'approve', 'reject'].includes(command)) || (decision && (!brokerId || !domain))) {
  console.error('usage: removals [all | senders | approve <broker id> <domain> | reject <broker id> <domain>]')
  process.exit(2)
}
// The same dependencies as the API, without starting workers.
const deps = createDeps(process.env, { log: createLogger({ service: 'removals-cli' }, 'warn') })
try {
  if (command === 'senders') console.log(await senderReport(deps))
  else if (decision) {
    // Approving wakes agents for confirmation links: the queue has to be reachable.
    await deps.jobs.start()
    const d = await decideSenderDomain(deps, brokerId!, domain!, command === 'approve' ? 'approved' : 'rejected')
    console.log(`${d.domain} ${d.status} for ${d.brokerId}: ${d.replies} held ${d.replies === 1 ? 'reply' : 'replies'} ${d.status === 'approved' ? 'applied' : 'dropped'} for ${d.customers} ${d.customers === 1 ? 'customer' : 'customers'}.`)
  } else {
    console.log(removalReport(await deps.store.removalHealth(), new Map(brokers.map((b) => [b.id, b.name])), command === 'all'))
    console.log(await senderReport(deps))
  }
} catch (err) {
  if (!(err instanceof SenderDomainError)) throw err
  console.error(err.message)
  process.exitCode = 1
} finally {
  await deps.close()
}
