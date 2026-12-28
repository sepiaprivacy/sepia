// pg-boss on the same Postgres. Every agent turn, whatever woke it, runs on one queue (`agent-turn`) whose
// `singleton` policy plus singletonKey = userId means at most one turn per customer is active at a time, across all
// API instances.
//
// Long jobs (turns, scans) prove they are alive with a heartbeat instead of a short time limit. A turn can run for
// well over an hour (each web form may take 14 minutes), and a job that expires while its handler is still working
// is handed to another worker, which is how one customer once got two turns at the same moment. So: the time limit
// is far above any real turn, the worker refreshes `heartbeat_on` every 30 seconds while the handler runs, and a job
// whose heartbeat stops (the API restarted or crashed) is failed and retried about a minute later. runtime.ts adds a
// database lock per customer, so even a wrongly retried turn cannot run beside the first.
//
// The other queues only decide *when* to enqueue a turn:
//   agent-tick  daily cron; fans out one turn per active customer
//   agent-wake  delayed jobs from Store.scheduleWake; forwards to agent-turn when due
//   mail-poll   every minute, for pull drivers (mailpit, smtp/imap); SES arrives at POST /api/inbound/ses instead
//   people-search-scan  one customer's people-search scan (singleton per customer, one at a time per instance)
//   people-search-tick  daily cron: first scans, the next one every 30 days and retries of failed sites, per customer
//   billing-reconcile   re-read one account from RevenueCat (after a webhook; singleton per account)
//   billing-tick        daily cron: reconcile paid accounts about to expire or not read for a week
//   marketing-tick      hourly cron, only with MARKETING_AUTOMATIONS=on: the lifecycle email (marketing-campaigns.ts)
//   ops-check           every 10 minutes: the operator's health check and alert email (ops.ts)
//   site-check          every 10 minutes, only with SITE_CHECKS: one look at one site's own search page, if one is due (site-checks.ts)
//   retention           daily cron: delete what is no longer needed (retention.ts, docs/retention.md)
//   updates-tick        every 10 minutes: progress email and alerts, each person's in their own waking hours (notices.ts)
//   account-tick        daily cron: removed dependents past their 30 days, orphan sweep (account-tick.ts)
//   case-lead           the investigator's lead for one person, woken by every change of their case (case-work.ts). At most one runs
//                       and one waits per person, so ten changes at once are one waking that sees all ten
//   case-work           a nudge: claim the case jobs that may run now (packages/db cases.ts) and work until there are none
//   case-tick           every minute: jobs whose worker died, jobs whose time came, rounds nobody woke
//   playbook-study      the strategist looks at one company after enough requests to it ended (playbook-learn.ts). One at a time
//   orphan-sweep        delayed, after a deletion: rows a still-running job wrote under a deleted profile (account.ts)

import { PgBoss } from 'pg-boss'
import type { AgentTrigger } from '@sepia/contracts'
import type { Logger } from './log.ts'

export const QUEUES = { turn: 'agent-turn', tick: 'agent-tick', wake: 'agent-wake', poll: 'mail-poll', scan: 'people-search-scan', psTick: 'people-search-tick', billing: 'billing-reconcile', billingTick: 'billing-tick', marketing: 'marketing-tick', ops: 'ops-check', siteCheck: 'site-check', retention: 'retention', accountTick: 'account-tick', updates: 'updates-tick', lead: 'case-lead', caseWork: 'case-work', caseTick: 'case-tick', study: 'playbook-study', sweep: 'orphan-sweep' } as const
export const TICK_CRON = '0 15 * * *' // daily, 15:00 UTC (morning in the US)
export const PS_TICK_CRON = '0 9 * * *' // daily, 09:00 UTC (night in the US: quiet hours for the sites)
export const POLL_CRON = '* * * * *'
export const BILLING_TICK_CRON = '30 8 * * *' // daily, 08:30 UTC
export const MARKETING_TICK_CRON = '40 * * * *' // hourly: the lifecycle email (MARKETING_AUTOMATIONS=on only)
export const OPS_CHECK_CRON = '*/10 * * * *'
export const SITE_CHECK_CRON = '3-59/10 * * * *' // one site each time, so about 50 sites are spread over the first third of a day
export const UPDATES_CRON = '5-59/10 * * * *'
export const CASE_TICK_CRON = '* * * * *'
export const RETENTION_CRON = '20 7 * * *' // daily, 07:20 UTC

/** Seconds without a heartbeat before a long job counts as dead and is retried. The worker refreshes at half this. */
export const HEARTBEAT_SECONDS = 60
/** Far above the longest real turn (5 forms of up to 14 minutes, plus opt-outs): only a hung handler reaches it. */
export const TURN_EXPIRE_SECONDS = 6 * 3600
export const SCAN_EXPIRE_SECONDS = 3 * 3600
export const ACCOUNT_TICK_CRON = '10 16 * * *' // daily, 16:10 UTC (after the agent tick, morning in the US)

export interface TurnJob {
  userId: string
  trigger: AgentTrigger
}

export interface ScanJobData {
  userId: string
  scanId: string
  siteIds?: string[]
  audit?: boolean
}

export interface LeadJobData {
  userId: string
  /** Shadow: let the lead replay this finished scan. Nothing is visited. */
  shadow?: string
}

export interface JobHandlers {
  runTurn(job: TurnJob): Promise<void>
  runScan?(job: ScanJobData): Promise<void>
  /** The daily people-search tick: queues the scans that are due. */
  peopleSearchTick?(): Promise<void>
  /** Re-read one account's entitlement from RevenueCat. */
  reconcileBilling?(userId: string): Promise<void>
  /** The daily billing tick: queues the reconciles that are due. */
  billingTick?(): Promise<void>
  /** The hourly marketing tick (lifecycle email). Given only with MARKETING_AUTOMATIONS=on. */
  marketingTick?(): Promise<void>
  /** The operator's health check (ops.ts). */
  opsCheck?(): Promise<void>
  /** Look at the next people-search site that is due (site-checks.ts). Given only with SITE_CHECKS. */
  siteCheck?(): Promise<void>
  /** The daily retention run (retention.ts). */
  retention?(): Promise<void>
  /** Progress email and alerts that are due now (notices.ts). */
  updatesTick?(): Promise<void>
  /** The daily account tick: removed dependents past their keep time, the orphan sweep. */
  accountTick?(): Promise<void>
  /** One waking of a person's lead. Given with the next two while the investigator can be on for somebody. */
  runLead?(job: LeadJobData): Promise<void>
  /** Work through the case jobs that may run now. */
  caseWork?(): Promise<void>
  caseTick?(): Promise<void>
  /** Case jobs at once. */
  caseWorkers?: number
  /** Let the strategist look at one company. Given only with a model and PLAYBOOK_LEARN. */
  study?(subject: string): Promise<void>
  /** Delete rows and files left under profiles that no longer exist. */
  sweepOrphans?(): Promise<void>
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
  /** `afterSeconds`: not before then. */
  enqueueScan(job: ScanJobData, afterSeconds?: number): Promise<string | null>
  /** Wake a person's lead. Null: it is about to run already, and will see this change too. */
  enqueueLead(userId: string, shadow?: string): Promise<string | null>
  /** Tell idle workers that there are case jobs. */
  nudgeCaseWork(n?: number): Promise<void>
  enqueueReconcile(userId: string): Promise<string | null>
  /** Wake the strategist for a company. The job names no customer. */
  enqueueStudy(subject: string): Promise<string | null>
  scheduleWake(userId: string, at: number, trigger: AgentTrigger): Promise<void>
  /** Run the orphan sweep after `delaySeconds`. The job names no profile. */
  scheduleSweep(delaySeconds: number): Promise<void>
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
  // Slow queries, a queue that is backing up, a handler that outlived its job: none of these throw, so log them.
  boss.on('warning', (w) => log.warn('pg-boss warning', { message: w.message, data: w.data }))
  let started = false
  // createQueue leaves an existing queue as it is, so a queue made by an older release would keep its old limits
  // (the 15 minute turn limit above all). updateQueue brings it to today's settings on every start.
  const ensureQueue = async (name: string, options: { policy: 'singleton' | 'stately' | 'standard'; retryLimit: number; retryDelay: number; retryBackoff?: boolean; expireInSeconds: number; heartbeatSeconds: number }) => {
    await boss.createQueue(name, options)
    const { policy: _fixed, ...settings } = options
    await boss.updateQueue(name, settings)
  }

  const jobs: Jobs = {
    boss,

    async start() {
      if (started) return
      await boss.start()
      started = true
      await ensureQueue(QUEUES.turn, { policy: 'singleton', retryLimit: 2, retryDelay: 60, retryBackoff: true, expireInSeconds: TURN_EXPIRE_SECONDS, heartbeatSeconds: HEARTBEAT_SECONDS })
      await boss.createQueue(QUEUES.wake, { policy: 'standard', retryLimit: 5, retryDelay: 30, retentionSeconds: 400 * 86_400 })
      await boss.createQueue(QUEUES.tick, { policy: 'singleton', retryLimit: 1 })
      await boss.createQueue(QUEUES.poll, { policy: 'singleton', retryLimit: 0, expireInSeconds: 120 })
      // A scan is about 10-30 browser jobs, a few at a time. One cut off by a restart or crash is started again from
      // the top (its heartbeat stops, the queue retries it): a new person's first audit must not just end as "failed".
      await ensureQueue(QUEUES.scan, { policy: 'singleton', retryLimit: 2, retryDelay: 30, expireInSeconds: SCAN_EXPIRE_SECONDS, heartbeatSeconds: HEARTBEAT_SECONDS })
      await boss.createQueue(QUEUES.psTick, { policy: 'singleton', retryLimit: 1 })
      await boss.createQueue(QUEUES.billing, { policy: 'singleton', retryLimit: 5, retryDelay: 60, retryBackoff: true })
      await boss.createQueue(QUEUES.billingTick, { policy: 'singleton', retryLimit: 1 })
      // Not retried: a failed send is retried by the next hourly run (the send row is left `failed`).
      await boss.createQueue(QUEUES.marketing, { policy: 'singleton', retryLimit: 0, expireInSeconds: 30 * 60 })
      // Not retried: the next run is minutes (ops) or a day (retention) away and does the same work.
      await boss.createQueue(QUEUES.ops, { policy: 'singleton', retryLimit: 0, expireInSeconds: 5 * 60 })
      // The time limit covers the visit and everything around it.
      await boss.createQueue(QUEUES.siteCheck, { policy: 'singleton', retryLimit: 0, expireInSeconds: 15 * 60 })
      await boss.createQueue(QUEUES.retention, { policy: 'singleton', retryLimit: 0, expireInSeconds: 60 * 60 })
      await boss.createQueue(QUEUES.accountTick, { policy: 'singleton', retryLimit: 1, expireInSeconds: 30 * 60 })
      // Not retried: the next run is ten minutes away, and the messages that went out are on record.
      await boss.createQueue(QUEUES.updates, { policy: 'singleton', retryLimit: 0, expireInSeconds: 30 * 60 })
      // One runs and one waits per person: whatever changes meanwhile is seen by the one that waits.
      await ensureQueue(QUEUES.lead, { policy: 'stately', retryLimit: 2, retryDelay: 30, expireInSeconds: 30 * 60, heartbeatSeconds: HEARTBEAT_SECONDS })
      // Only nudges: what is to be done, and by whom, is in the case. A lost one is made up for by the tick.
      await ensureQueue(QUEUES.caseWork, { policy: 'standard', retryLimit: 0, retryDelay: 1, expireInSeconds: 3 * 3600, heartbeatSeconds: HEARTBEAT_SECONDS })
      await boss.createQueue(QUEUES.caseTick, { policy: 'singleton', retryLimit: 0, expireInSeconds: 10 * 60 })
      // Not retried: a company that still has a reason to be looked at is found again by the daily run.
      await boss.createQueue(QUEUES.study, { policy: 'short', retryLimit: 0, expireInSeconds: 10 * 60 })
      await boss.createQueue(QUEUES.sweep, { policy: 'standard', retryLimit: 2, retryDelay: 300 })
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
      if (handlers.runScan) {
        const runScan = handlers.runScan
        // One scan at a time per instance: gentle on the sites and on the browser service's queue.
        await boss.work<ScanJobData>(QUEUES.scan, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 5 }, async ([job]) => {
          if (job) await runScan(job.data)
        })
      }
      if (handlers.peopleSearchTick) {
        const tick = handlers.peopleSearchTick
        await boss.work(QUEUES.psTick, async () => tick())
      }
      if (handlers.reconcileBilling) {
        const reconcile = handlers.reconcileBilling
        await boss.work<{ userId: string }>(QUEUES.billing, { batchSize: 1, localConcurrency: 2, pollingIntervalSeconds: 5 }, async ([job]) => {
          if (job) await reconcile(job.data.userId)
        })
      }
      if (handlers.billingTick) {
        const tick = handlers.billingTick
        await boss.work(QUEUES.billingTick, async () => tick())
      }
      if (handlers.marketingTick) {
        const tick = handlers.marketingTick
        await boss.work(QUEUES.marketing, async () => tick())
      }
      if (handlers.opsCheck) {
        const check = handlers.opsCheck
        await boss.work(QUEUES.ops, async () => check())
      }
      if (handlers.siteCheck) {
        const check = handlers.siteCheck
        await boss.work(QUEUES.siteCheck, async () => check())
      }
      if (handlers.retention) {
        const retain = handlers.retention
        await boss.work(QUEUES.retention, async () => retain())
      }
      if (handlers.accountTick) {
        const tick = handlers.accountTick
        await boss.work(QUEUES.accountTick, async () => tick())
      }
      if (handlers.updatesTick) {
        const tick = handlers.updatesTick
        await boss.work(QUEUES.updates, { pollingIntervalSeconds: 15 }, async () => tick())
      }
      if (handlers.runLead) {
        const lead = handlers.runLead
        await boss.work<LeadJobData>(QUEUES.lead, { batchSize: 1, localConcurrency: 2, pollingIntervalSeconds: 2 }, async ([job]) => {
          if (job) await lead(job.data)
        })
      }
      if (handlers.caseWork) {
        const work = handlers.caseWork
        await boss.work(QUEUES.caseWork, { batchSize: 1, localConcurrency: handlers.caseWorkers ?? 2, pollingIntervalSeconds: 2 }, async () => work())
      }
      if (handlers.caseTick) {
        const tick = handlers.caseTick
        await boss.work(QUEUES.caseTick, { pollingIntervalSeconds: 10 }, async () => tick())
      }
      if (handlers.study) {
        const study = handlers.study
        await boss.work<{ subject: string }>(QUEUES.study, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 30 }, async ([job]) => {
          if (job) await study(job.data.subject)
        })
      }
      if (handlers.sweepOrphans) {
        const sweep = handlers.sweepOrphans
        await boss.work(QUEUES.sweep, { pollingIntervalSeconds: 30 }, async () => sweep())
      }
      if (opts.pollMail && handlers.pollMail) {
        const poll = handlers.pollMail
        await boss.work(QUEUES.poll, { pollingIntervalSeconds: 5 }, async () => poll())
      }
      if (opts.schedules !== false) {
        await boss.schedule(QUEUES.tick, TICK_CRON, null, { tz: 'UTC' })
        if (handlers.peopleSearchTick) await boss.schedule(QUEUES.psTick, PS_TICK_CRON, null, { tz: 'UTC' })
        if (handlers.billingTick) await boss.schedule(QUEUES.billingTick, BILLING_TICK_CRON, null, { tz: 'UTC' })
        if (handlers.updatesTick) await boss.schedule(QUEUES.updates, UPDATES_CRON, null, { tz: 'UTC' })
        if (handlers.accountTick) await boss.schedule(QUEUES.accountTick, ACCOUNT_TICK_CRON, null, { tz: 'UTC' })
        // Switching MARKETING_AUTOMATIONS off removes the schedule on the next start.
        if (handlers.marketingTick) await boss.schedule(QUEUES.marketing, MARKETING_TICK_CRON, null, { tz: 'UTC' })
        else await boss.unschedule(QUEUES.marketing).catch(() => {})
        if (handlers.opsCheck) await boss.schedule(QUEUES.ops, OPS_CHECK_CRON, null, { tz: 'UTC' })
        // Switching SITE_CHECKS off removes the schedule on the next start.
        if (handlers.siteCheck) await boss.schedule(QUEUES.siteCheck, SITE_CHECK_CRON, null, { tz: 'UTC' })
        else await boss.unschedule(QUEUES.siteCheck).catch(() => {})
        // Switching the investigator off removes the schedule on the next start.
        if (handlers.caseTick) await boss.schedule(QUEUES.caseTick, CASE_TICK_CRON, null, { tz: 'UTC' })
        else await boss.unschedule(QUEUES.caseTick).catch(() => {})
        if (handlers.retention) await boss.schedule(QUEUES.retention, RETENTION_CRON, null, { tz: 'UTC' })
        if (opts.pollMail) await boss.schedule(QUEUES.poll, POLL_CRON)
        else await boss.unschedule(QUEUES.poll).catch(() => {})
      }
    },

    async enqueueTurn(userId, trigger, startAfter) {
      const id = await boss.send(QUEUES.turn, { userId, trigger } satisfies TurnJob, { singletonKey: userId, ...(startAfter ? { startAfter } : {}) })
      log.debug('turn enqueued', { userId, trigger: trigger.type, jobId: id })
      return id
    },

    async enqueueScan(data, afterSeconds) {
      return boss.send(QUEUES.scan, data satisfies ScanJobData, { singletonKey: data.userId, ...(afterSeconds ? { startAfter: afterSeconds } : {}) })
    },

    async enqueueLead(userId, shadow) {
      return boss.send(QUEUES.lead, { userId, ...(shadow ? { shadow } : {}) } satisfies LeadJobData, { singletonKey: shadow ? `${userId}|shadow` : userId })
    },

    async nudgeCaseWork(n = 1) {
      for (let i = 0; i < n; i++) await boss.send(QUEUES.caseWork, {})
    },

    async enqueueReconcile(userId) {
      return boss.send(QUEUES.billing, { userId }, { singletonKey: userId })
    },

    async enqueueStudy(subject) {
      return boss.send(QUEUES.study, { subject }, { singletonKey: subject })
    },

    async scheduleWake(userId, at, trigger) {
      await boss.send(QUEUES.wake, { userId, trigger } satisfies TurnJob, { startAfter: new Date(Math.max(at, Date.now())) })
    },

    async scheduleSweep(delaySeconds) {
      await boss.send(QUEUES.sweep, {}, { startAfter: new Date(Date.now() + delaySeconds * 1000) })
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
      for (const queue of [QUEUES.turn, QUEUES.wake, QUEUES.scan, QUEUES.billing, QUEUES.lead]) {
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
