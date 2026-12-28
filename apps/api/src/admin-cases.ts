// How the investigator does over all customers, for the admin panel's pages Customers and Money (docs/admin.md). Counts and
// dollars. No person, no case and no reason text.

import type { AdminAgent } from '@sepia/contracts'
import { stuckRounds } from './ops.ts'
import type { Deps } from './wiring.ts'

const DAYS = 30

/** null: it worked on nobody in that time. In shadow it only writes down what it would do, and that is nobody's case. */
export async function adminAgent(deps: Pick<Deps, 'env' | 'store'>, now: number): Promise<AdminAgent | null> {
  const [h, rounds] = await Promise.all([deps.store.caseHealth(now - DAYS * 86_400_000), deps.store.runningRounds()])
  if (!h.cost.cases && !rounds.length) return null
  const refused = new Map<string, number>()
  let steps = 0
  for (const j of h.jobs) {
    if (j.shadow) continue
    if (j.status !== 'refused') steps += j.n
    else if (j.outcome) refused.set(j.outcome, (refused.get(j.outcome) ?? 0) + j.n)
  }
  const oldest = h.handOvers.flatMap((x) => (x.waiting && x.oldestAt !== null ? [x.oldestAt] : []))
  return {
    days: DAYS, cases: h.cost.cases, running: rounds.length, stuck: stuckRounds(deps.env, rounds, now).length, steps,
    refused: [...refused].map(([why, n]) => ({ why, n })).sort((a, b) => b.n - a.n),
    handedOver: { n: h.handOvers.reduce((n, x) => n + x.waiting, 0), oldestAt: oldest.length ? Math.min(...oldest) : null },
    unsettled: h.unsettled, usd: h.cost.usd,
  }
}
