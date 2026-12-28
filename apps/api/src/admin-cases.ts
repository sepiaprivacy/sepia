// The admin panel's view of the investigator (docs/admin.md): what it handed out and how that ended, what code did not
// allow, what waits for people, and what it cost. Counts and dollars over everybody. No person, no case and no reason text.

import type { AdminCases } from '@sepia/contracts'
import type { Deps } from './wiring.ts'

const DAYS = 30

export async function adminCases(deps: Pick<Deps, 'env' | 'store'>, now: number): Promise<AdminCases> {
  const h = await deps.store.caseHealth(now - DAYS * 86_400_000)
  const { mode, allow, web } = deps.env.investigator
  const real = h.jobs.filter((j) => !j.shadow && j.kind)
  const jobs = [...new Set(real.filter((j) => j.status !== 'refused').map((j) => j.kind!))].map((kind) => {
    const mine = real.filter((j) => j.kind === kind && j.status !== 'refused')
    const sum = (of: typeof mine) => of.reduce((n, j) => n + j.n, 0)
    const outcomes = new Map<string, { outcome: string; worked: boolean; n: number }>()
    for (const j of mine) {
      if (!j.outcome || j.status === 'queued' || j.status === 'running') continue
      const key = `${j.status === 'done'}|${j.outcome}`
      outcomes.set(key, { outcome: j.outcome, worked: j.status === 'done', n: (outcomes.get(key)?.n ?? 0) + j.n })
    }
    return {
      kind, n: sum(mine), worked: sum(mine.filter((j) => j.status === 'done')), waiting: sum(mine.filter((j) => j.status === 'queued' || j.status === 'running')),
      usd: mine.reduce((n, j) => n + j.usd, 0), outcomes: [...outcomes.values()].sort((a, b) => b.n - a.n),
    }
  })
  const refused = new Map<string, number>()
  for (const j of h.jobs) if (!j.shadow && j.status === 'refused' && j.outcome) refused.set(j.outcome, (refused.get(j.outcome) ?? 0) + j.n)
  return {
    mode, allowed: allow.length, webSearch: web.on, days: DAYS,
    jobs: jobs.sort((a, b) => b.n - a.n),
    refused: [...refused].map(([why, n]) => ({ why, n })).sort((a, b) => b.n - a.n),
    handOvers: h.handOvers,
    unsettled: { n: h.unsettled, oldestAt: h.oldestUnsettledAt },
    cost: { ...h.cost, perCaseUsd: h.cost.cases ? h.cost.usd / h.cost.cases : null },
  }
}
