// Operator commands for the demo account of the store reviewers (review.ts, docs/mobile-release.md "Reviewer access").
//
//   pnpm --filter @sepia/api review key       print a new key for REVIEW_KEY. Nothing is stored; it is not shown again
//   pnpm --filter @sepia/api review status    is it on, is there an account, how many are signed in to it
//   pnpm --filter @sepia/api review reset     delete the account now, with its sessions. The next sign-in makes a new one
//
// Switching it off: empty REVIEW_EMAIL and REVIEW_KEY and restart the API. The account is deleted at that start.

import { loadDotEnv } from './env.ts'
import { createLogger } from './log.ts'
import { newReviewKey } from './review-key.ts'
import { deleteReviewAccounts, findReviewLogins } from './review.ts'
import { createDeps } from './wiring.ts'

const command = process.argv[2]
if (command === 'key') console.log(newReviewKey())
else if (command === 'status' || command === 'reset') {
  loadDotEnv()
  const deps = createDeps(process.env, { log: createLogger({ service: 'review-cli' }, 'warn') })
  try {
    if (command === 'reset') {
      // Its jobs are deleted with it, so the queue has to be there.
      await deps.jobs.start()
      console.log((await deleteReviewAccounts(deps)) ? 'The demo account is deleted. The next review sign-in makes a new one.' : 'There is no demo account.')
    } else {
      const [login] = await findReviewLogins(deps.db)
      console.log(`Review sign-in: ${deps.env.review ? `on, as ${deps.env.review.email}` : 'off'}`)
      console.log(login ? `Demo account: made ${new Date(login.createdAt).toISOString().slice(0, 10)}, ${(await deps.store.listSessions(login.id)).length} signed in` : 'Demo account: none')
    }
  } finally {
    await deps.close()
  }
} else {
  console.error('usage: review key | status | reset')
  process.exitCode = 2
}
