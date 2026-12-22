// Background work: what each pg-boss job does. Every agent turn goes through AgentRunner.runTurn here.

import { PEOPLE_SEARCH_TURN_NOTE } from '@sepia/agent'
import { reconcileBilling, removalAccess, scheduleReconciles } from './billing.ts'
import { handleInbound } from './inbound.ts'
import { collectUnhandled } from './inbound-copy.ts'
import { runAuditLifecycle } from './marketing-campaigns.ts'
import { runOpsCheck } from './ops.ts'
import { runRetention } from './retention.ts'
import { runScan, scheduleScans } from './people-search.ts'
import { QUEUES, type TurnJob } from './jobs.ts'
import type { Deps } from './wiring.ts'

/** How long a turn that found another one running for the same customer waits before it is tried again. */
export const BUSY_RETRY_MS = 5 * 60_000
/** A scan with no job left this long after it was queued is dead: nothing will ever finish it. */
const DEAD_SCAN_MS = 15 * 60_000

/**
 * One turn per customer at a time, held in the database itself: a session-level advisory lock on a connection kept
 * for the length of the turn. The queue already runs one job per customer, but it can lose track of a turn that is
 * still working (its heartbeat was missed while the database was unreachable, or it outlived the time limit) and
 * hand the retry to another worker. Two turns at once would send a letter or submit a form twice. If the API dies,
 * its connection closes and Postgres frees the lock by itself.
 */
async function withTurnLock(deps: Deps, userId: string, run: () => Promise<void>): Promise<boolean> {
  const conn = await deps.db.$client.reserve()
  const key = `sepia-turn:${userId}`
  try {
    const [row] = await conn<{ locked: boolean }[]>`select pg_try_advisory_lock(hashtextextended(${key}, 0)) as locked`
    if (!row?.locked) return false
    try {
      await run()
    } finally {
      await conn`select pg_advisory_unlock(hashtextextended(${key}, 0))`.catch(() => {})
    }
    return true
  } finally {
    conn.release()
  }
}

export async function runAgentTurn(deps: Deps, { userId, trigger }: TurnJob): Promise<void> {
  // The operator's hold switch (ops.ts): nothing goes out, so no turn starts. Mail that arrived is already stored and
  // stays unhandled; it is read by the first turn after the switch is cleared.
  if (await deps.outbound.paused()) return deps.log.info('turn skipped: outgoing letters are held', { userId, trigger: trigger.type })
  const customer = await deps.store.getCustomer(userId)
  if (!customer) return deps.log.warn('turn for unknown customer', { userId })
  if (customer.status === 'paused') return deps.log.info('turn skipped: paused', { userId, trigger: trigger.type })
  // Before first letters are approved, a turn runs only for mail or for people-search opt-outs (send_letters still checks).
  const peopleSearch = trigger.type === 'user' && trigger.note === PEOPLE_SEARCH_TURN_NOTE
  if (!customer.firstLettersApprovedAt && trigger.type !== 'inbound' && !peopleSearch) return deps.log.info('turn skipped: not approved', { userId, trigger: trigger.type })
  // Without a plan (BILLING_MODE=live) there is nothing to remove: only inbound mail still runs, so unverified mail is
  // set aside for the person as always (the agent itself refuses every removal step too).
  if (trigger.type !== 'inbound' && !(await removalAccess(deps, userId)).removal) return deps.log.info('turn skipped: no plan', { userId, trigger: trigger.type })

  const ran = await withTurnLock(deps, userId, async () => {
    const started = Date.now()
    await deps.store.setAgentRun(userId, { lastRunAt: started })
    try {
      const result = await deps.agent.runTurn(userId, trigger)
      if (result.nextWakeAt) await deps.store.setAgentRun(userId, { nextRunAt: result.nextWakeAt })
      deps.log.info('agent turn done', {
        userId,
        trigger: trigger.type,
        ms: Date.now() - started,
        tools: result.toolCalls.length,
        failed: result.toolCalls.filter((t) => !t.ok).length,
        model: result.model,
        costUsd: result.costUsd,
      })
    } catch (err) {
      deps.log.error('agent turn failed', { userId, trigger: trigger.type, err })
      throw err // pg-boss retries per the queue policy
    }
  })
  if (!ran) {
    deps.log.warn('turn not started: one is still running for this customer', { userId, trigger: trigger.type })
    // What woke this turn (new mail, an answer) may have come after the running turn looked, so it is tried again
    // shortly. A daily tick needs no second try: the running turn is doing that work.
    if (trigger.type !== 'tick') await deps.jobs.enqueueTurn(userId, trigger, new Date(Date.now() + BUSY_RETRY_MS))
  }
}

export async function pollMail(deps: Deps): Promise<void> {
  const mails = await deps.mail.poll()
  for (const mail of mails) {
    try {
      await handleInbound(deps, mail)
    } catch (err) {
      deps.log.error('inbound handling failed', { err })
    }
  }
}

export async function startRuntime(deps: Deps, opts: { schedules?: boolean } = {}): Promise<void> {
  await deps.jobs.start()
  await deps.jobs.startWorkers(
    {
      runTurn: (job) => runAgentTurn(deps, job),
      activeUserIds: () => deps.store.listActiveUserIds(),
      pollMail: () => pollMail(deps),
      runScan: (job) => runScan(deps, job),
      reconcileBilling: async (userId) => {
        await reconcileBilling(deps, userId)
      },
      billingTick: async () => {
        const n = await scheduleReconciles(deps)
        deps.log.info('billing tick', { reconciles: n })
      },
      peopleSearchTick: async () => {
        const n = await scheduleScans(deps)
        deps.log.info('people-search tick', { scans: n })
      },
      opsCheck: async () => {
        // A scan whose job is gone would show as "running" for ever. Mark it failed so the report tells the truth.
        const dead = await deps.store.failStaleScans(Date.now() - DEAD_SCAN_MS, QUEUES.scan)
        if (dead) deps.log.error('people-search scans lost their job and were marked failed', { scans: dead })
        // Mail that arrived while the API was down for longer than Amazon retries (inbound-copy.ts).
        await collectUnhandled(deps).catch((err) => deps.log.error('collecting unhandled inbound mail failed', { err }))
        await runOpsCheck(deps)
      },
      retention: async () => {
        await runRetention(deps)
      },
      ...(deps.env.marketing.automations
        ? {
            marketingTick: async () => {
              await runAuditLifecycle(deps)
            },
          }
        : {}),
    },
    { schedules: opts.schedules ?? true, pollMail: deps.mail.kind !== 'ses' },
  )
}
