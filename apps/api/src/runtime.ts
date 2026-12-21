// Background work: what each pg-boss job does. Every agent turn goes through AgentRunner.runTurn here.

import { handleInbound } from './inbound.ts'
import type { TurnJob } from './jobs.ts'
import type { Deps } from './wiring.ts'

export async function runAgentTurn(deps: Deps, { userId, trigger }: TurnJob): Promise<void> {
  const customer = await deps.store.getCustomer(userId)
  if (!customer) return deps.log.warn('turn for unknown customer', { userId })
  if (customer.status === 'paused') return deps.log.info('turn skipped: paused', { userId, trigger: trigger.type })
  if (!customer.firstLettersApprovedAt && trigger.type !== 'inbound') return deps.log.info('turn skipped: not approved', { userId, trigger: trigger.type })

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
    },
    { schedules: opts.schedules ?? true, pollMail: deps.mail.kind !== 'ses' },
  )
}
