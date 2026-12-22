// Background work: what each pg-boss job does. Every agent turn goes through AgentRunner.runTurn here.

import { PEOPLE_SEARCH_TURN_NOTE, readConfig } from '@sepia/agent'
import { ProfileGoneError } from '@sepia/db'
import { reconcileBilling, removalAccess, scheduleReconciles } from './billing.ts'
import { handleInbound } from './inbound.ts'
import { runAuditLifecycle } from './marketing-campaigns.ts'
import { runScan, scheduleScans } from './people-search.ts'
import type { TurnJob } from './jobs.ts'
import type { Deps } from './wiring.ts'

const DAY = 86_400_000
let stopLoggedFor = ''

/**
 * The service-wide daily spend stop is the operator's to know about, not each customer's: logged as an error once a
 * day, the first time a turn finds it reached. From then on every turn that day does only what needs no model.
 */
export async function noteGlobalStop(deps: Deps, now = Date.now()): Promise<void> {
  const cap = readConfig(deps.env.raw).caps.globalDayUsd
  const today = new Date(now).toISOString().slice(0, 10)
  if (!(cap > 0) || stopLoggedFor === today) return
  const spentUsd = await deps.store.spentByAllSince(now - (now % DAY))
  if (spentUsd < cap) return
  stopLoggedFor = today
  deps.log.error('daily spend stop reached: AI work for every profile waits until tomorrow (UTC)', { spentUsd, capUsd: cap })
}

export async function runAgentTurn(deps: Deps, { userId, trigger }: TurnJob): Promise<void> {
  const customer = await deps.store.getCustomer(userId)
  if (!customer) return deps.log.warn('turn for unknown customer', { userId })
  // Being deleted: nothing runs for this profile any more.
  if (customer.status === 'deleting') return deps.log.info('turn skipped: deleting', { trigger: trigger.type })
  // Paused by the person: a full stop, as the app and the site say. Nothing runs and no model reads their mail; it
  // waits unread, and the turn that resuming queues reads it before any reminder goes out.
  if (customer.status === 'paused') return deps.log.info('turn skipped: paused', { userId, trigger: trigger.type })
  // On hold (no plan covers removal with BILLING_MODE=live): requests keep their state and nothing is sent. Only new
  // mail still runs a turn, and that turn only files it: unverified mail is set aside for the person, a broker's
  // answer is recorded (the agent refuses every step that sends).
  if (trigger.type !== 'inbound' && !(await removalAccess(deps, userId)).removal) return deps.log.info('turn skipped: no plan', { userId, trigger: trigger.type })
  // Before first letters are approved, a turn runs only for mail or for people-search opt-outs (send_letters still checks).
  const peopleSearch = trigger.type === 'user' && trigger.note === PEOPLE_SEARCH_TURN_NOTE
  if (!customer.firstLettersApprovedAt && trigger.type !== 'inbound' && !peopleSearch) return deps.log.info('turn skipped: not approved', { userId, trigger: trigger.type })

  const started = Date.now()
  await noteGlobalStop(deps, started).catch(() => {})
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
    // The account was deleted while the turn ran: its writes were refused, and there is nothing to retry.
    if (err instanceof ProfileGoneError) return deps.log.info('agent turn ended: profile deleted', { trigger: trigger.type })
    deps.log.error('agent turn failed', { userId, trigger: trigger.type, err })
    throw err // pg-boss retries per the queue policy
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
