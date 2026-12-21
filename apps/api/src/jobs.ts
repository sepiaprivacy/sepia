// pg-boss on the same Postgres. Every agent turn, whatever woke it, runs on one queue (`agent-turn`) whose
// `singleton` policy plus singletonKey = userId means at most one turn per customer is active at a time, across all
// API instances. The other queues only decide *when* to enqueue a turn:
//   agent-tick  daily cron; fans out one turn per active customer
//   agent-wake  delayed jobs from Store.scheduleWake; forwards to agent-turn when due
//   mail-poll   every minute, for pull drivers (mailpit, smtp/imap); SES arrives at POST /api/inbound/ses instead

import { PgBoss } from 'pg-boss'
import type { AgentTrigger } from '@sepia/contracts'
import type { Logger } from './log.ts'

export const QUEUES = { turn: 'agent-turn', tick: 'agent-tick', wake: 'agent-wake', poll: 'mail-poll' } as const
export const TICK_CRON = '0 15 * * *' // daily, 15:00 UTC (morning in the US)
export const POLL_CRON = '* * * * *'

export interface TurnJob {
  userId: string
  trigger: AgentTrigger
}

export interface JobHandlers {
  runTurn(job: TurnJob): Promise<void>
  /** User ids the daily tick wakes. */
  activeUserIds(): Promise<string[]>
  pollMail?(): Promise<void>
}

export interface Jobs {
  readonly boss: PgBoss
  start(): Promise<void>
  /** Register workers and cron schedules. `schedules: false` in tests (they drain queues by hand). */
  startWorkers(handlers: JobHandlers, opts?: { schedules?: boolean; pollMail?: boolean }): Promise<void>
  enqueueTurn(userId: string, trigger: AgentTrigger, startAfter?: Date): Promise<string | null>
  scheduleWake(userId: string, at: number, trigger: AgentTrigger): Promise<void>
  isWorking(userId: string): Promise<boolean>
  /**
   * Delete every job (queued, scheduled, finished or failed) that names this profile, on every per-customer queue,
   * so the job tables keep no trace of it. A turn already running is left to finish; returns how many are running.
   */
  forget(userId: string): Promise<{ deleted: number; active: number }>
  /** Process everything ready on a queue now (tests, `POST /api/agent/run` in self mode is still async). */
  drain(queue: string): Promise<void>
  stop(): Promise<void>
}

export function createJobs(databaseUrl: string, log: Logger): Jobs {
  const boss = new PgBoss({ connectionString: databaseUrl, application_name: 'sepia-api', max: 5 })
  boss.on('error', (err) => log.error('pg-boss error', { err }))
  let started = false

  const jobs: Jobs = {
    boss,

    async start() {
      if (started) return
      await boss.start()
      started = true
      await boss.createQueue(QUEUES.turn, { policy: 'singleton', retryLimit: 2, retryDelay: 60, retryBackoff: true, expireInSeconds: 15 * 60 })
      await boss.createQueue(QUEUES.wake, { policy: 'standard', retryLimit: 5, retryDelay: 30, retentionSeconds: 400 * 86_400 })
      await boss.createQueue(QUEUES.tick, { policy: 'singleton', retryLimit: 1 })
      await boss.createQueue(QUEUES.poll, { policy: 'singleton', retryLimit: 0, expireInSeconds: 120 })
    },

    async startWorkers(handlers, opts = {}) {
      await boss.work<TurnJob>(QUEUES.turn, { batchSize: 1, localConcurrency: 4, pollingIntervalSeconds: 2 }, async ([job]) => {
        if (job) await handlers.runTurn(job.data)
      })
      await boss.work<TurnJob>(QUEUES.wake, { batchSize: 20, pollingIntervalSeconds: 10 }, async (batch) => {
        for (const job of batch) await jobs.enqueueTurn(job.data.userId, job.data.trigger)
      })
      await boss.work(QUEUES.tick, async () => {
        const ids = await handlers.activeUserIds()
        for (const userId of ids) await jobs.enqueueTurn(userId, { type: 'tick' })
        log.info('agent tick', { customers: ids.length })
      })
      if (opts.pollMail && handlers.pollMail) {
        const poll = handlers.pollMail
        await boss.work(QUEUES.poll, { pollingIntervalSeconds: 5 }, async () => poll())
      }
      if (opts.schedules !== false) {
        await boss.schedule(QUEUES.tick, TICK_CRON, null, { tz: 'UTC' })
        if (opts.pollMail) await boss.schedule(QUEUES.poll, POLL_CRON)
        else await boss.unschedule(QUEUES.poll).catch(() => {})
      }
    },

    async enqueueTurn(userId, trigger, startAfter) {
      const id = await boss.send(QUEUES.turn, { userId, trigger } satisfies TurnJob, { singletonKey: userId, ...(startAfter ? { startAfter } : {}) })
      log.debug('turn enqueued', { userId, trigger: trigger.type, jobId: id })
      return id
    },

    async scheduleWake(userId, at, trigger) {
      await boss.send(QUEUES.wake, { userId, trigger } satisfies TurnJob, { startAfter: new Date(Math.max(at, Date.now())) })
    },

    async isWorking(userId) {
      try {
        const found = await boss.findJobs(QUEUES.turn, { key: userId, limit: 20 })
        return found.some((j) => (j as { state?: string }).state === 'active')
      } catch {
        return false
      }
    },

    async forget(userId) {
      let deleted = 0
      let active = 0
      for (const queue of [QUEUES.turn, QUEUES.wake]) {
        const found = [
          ...(await boss.findJobs<TurnJob>(queue, { data: { userId }, limit: 100_000 })),
          ...(await boss.findJobs<TurnJob>(queue, { key: userId, limit: 100_000 })),
        ]
        const ids = new Set<string>()
        for (const j of found) {
          if ((j as { state?: string }).state === 'active') active++
          else ids.add(j.id)
        }
        if (ids.size) {
          await boss.deleteJob(queue, [...ids])
          deleted += ids.size
        }
      }
      return { deleted, active }
    },

    async drain(queue) {
      await boss.drain(queue)
    },

    async stop() {
      if (!started) return
      started = false
      await boss.stop({ graceful: true, timeout: 20_000 })
    },
  }
  return jobs
}
