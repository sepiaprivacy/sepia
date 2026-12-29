// Background work: what each pg-boss job does. Every agent turn goes through AgentRunner.runTurn here.

import { PEOPLE_SEARCH_TURN_NOTE, readConfig, TurnHalted } from '@sepia/agent'
import type { PlaybookSubject } from '@sepia/core'
import { createPinnedConnection, ProfileGoneError } from '@sepia/db'
import { mayAct } from './authorization.ts'
import { checkWebSales } from './stripe.ts'
import { endGrants, expireLapsed, reconcileBilling, removalAccess, scheduleReconciles } from './billing.ts'
import { refreshComplaints } from './complaints.ts'
import { sweepOrphans } from './account.ts'
import { runAccountTick } from './account-tick.ts'
import { handleInbound } from './inbound.ts'
import { collectUnhandled } from './inbound-copy.ts'
import { mailPolled } from './mail-health.ts'
import { runAuditLifecycle } from './marketing-campaigns.ts'
import { sendUpdates } from './notices.ts'
import { syncPlaybook } from './playbook.ts'
import { strategyTick, studyCompany } from './playbook-learn.ts'
import { releaseHeldTurns, runOpsCheck } from './ops.ts'
import { runRetention } from './retention.ts'
import { tidyReview } from './review.ts'
import { isReviewProfile } from './review-ids.ts'
import { awaitsApproval, runScan, scheduleScans } from './people-search.ts'
import { caseTick, endOpenRounds, runLeadJob, workCase } from './case-work.ts'
import { closeWebQuestions, investigatorPossible } from './investigator.ts'
import { QUEUES, type LeadJobData, type ScanJobData, type TurnJob } from './jobs.ts'
import type { Deps } from './wiring.ts'

/** How long a turn that found another one running for the same customer waits before it is tried again. */
export const BUSY_RETRY_MS = 5 * 60_000
/** A scan with no job left this long after it was queued is dead: nothing will ever finish it. */
const DEAD_SCAN_MS = 15 * 60_000

/** How often a held lock is checked to still be held. Half the queue's heartbeat, so a lost lock is seen before the retry starts. */
export const LOCK_CHECK_MS = 30_000

/** Locks this process holds, or held until their work really stopped. Per database, so tests do not share them. */
const working = new WeakMap<object, Set<string>>()

/**
 * One piece of work per key at a time (one turn per customer, one run per scan), held in the database itself: a
 * session-level advisory lock on a connection of its own, kept for the length of the work. The queue already runs
 * one job per customer, but it can lose track of work that is still going (its heartbeat was missed while the
 * database was unreachable, or it outlived the time limit) and hand the retry to another worker. Two turns at once
 * would send a letter or submit a form twice. If the API dies, its connection closes and Postgres frees the lock.
 *
 * The same outage that makes the queue retry can also drop this connection, and with it the lock. So:
 *   - the lock is checked every LOCK_CHECK_MS (is the same database session still there?). When it is gone,
 *     `signal` is aborted and the work stops before its next step: it can no longer know it is alone;
 *   - within this process the key stays taken until the work has really returned, lock or no lock, so the retry
 *     cannot start beside it here. (Production runs one API process. With several, a form already being filled when
 *     the lock is lost can still overlap the retry on another instance, for that one form.)
 * Returns false when the work was not started because the key is taken.
 */
export async function withLock(deps: Pick<Deps, 'db' | 'env' | 'log'>, key: string, run: (signal: AbortSignal) => Promise<void>, checkMs = LOCK_CHECK_MS): Promise<boolean> {
  let mine = working.get(deps.db)
  if (!mine) working.set(deps.db, (mine = new Set()))
  if (mine.has(key)) return false
  mine.add(key)
  const conn = createPinnedConnection(deps.env.databaseUrl)
  try {
    const [row] = await conn<{ locked: boolean; pid: number }[]>`select pg_try_advisory_lock(hashtextextended(${key}, 0)) as locked, pg_backend_pid() as pid`
    if (!row?.locked) return false
    const lost = new AbortController()
    let done = false
    let wake = () => {}
    const watch = (async () => {
      while (!done) {
        await new Promise<void>((r) => {
          const t = setTimeout(r, checkMs)
          wake = () => (clearTimeout(t), r())
        })
        if (done) return
        // A dropped connection comes back as a new session, which holds no lock: so compare the session, and count
        // no answer in time as lost too.
        const same = await Promise.race([
          conn<{ pid: number }[]>`select pg_backend_pid() as pid`.then(([r]) => r?.pid === row.pid, () => false),
          new Promise<boolean>((r) => setTimeout(() => r(false), checkMs).unref()),
        ])
        if (done || same) continue
        deps.log.error('lock lost while its work was running: stopping the work', { lock: key.split(':')[0] })
        lost.abort()
        return
      }
    })()
    try {
      await run(lost.signal)
    } finally {
      done = true
      wake()
      await watch
    }
    return true
  } finally {
    // Ending the session frees the lock.
    await conn.end({ timeout: 2 }).catch(() => {})
    mine.delete(key)
  }
}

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
  // The store reviewers' demo account: nothing is ever done for it, and no model is paid (review.ts).
  if (isReviewProfile(userId)) return deps.log.info('turn skipped: demo account', { trigger: trigger.type })
  // Being deleted: nothing runs for this profile any more.
  if (customer.status === 'deleting') return deps.log.info('turn skipped: deleting', { trigger: trigger.type })
  // Nothing to do in an audit-only install, and no model to do it with. What woke this turn is still in the database:
  // the first turn after removal is turned on finds it.
  if (deps.env.auditOnly) return deps.log.info('turn skipped: audit only', { trigger: trigger.type })
  // The operator's hold switch (ops.ts): nothing goes out, so no turn starts. Mail that arrived is already stored and
  // stays unhandled. Who was skipped and why they were woken is remembered, and queued again when the hold is cleared.
  const heldBack = async (how: string) => {
    await deps.store.holdTurn(userId, trigger)
    deps.log.info(`turn ${how}: outgoing letters are held`, { userId, trigger: trigger.type })
  }
  if (await deps.outbound.paused()) return heldBack('skipped')
  // Paused by the person: a full stop, as the app and the site say. Nothing runs and no model reads their mail; it
  // waits unread, and the turn that resuming queues reads it before any reminder goes out.
  if (customer.status === 'paused') return deps.log.info('turn skipped: paused', { userId, trigger: trigger.type })
  // No authorization in force (never signed, or withdrawn): nothing is done in the person's name, and no model run
  // is paid for. Withdrawing also pauses the profile; this is the second lock, should the status change some other way.
  if (!mayAct(deps, customer)) return deps.log.info('turn skipped: no authorization', { userId, trigger: trigger.type })
  // On hold (no plan covers removal with BILLING_MODE=live): requests keep their state and nothing is sent. Only new
  // mail still runs a turn, and that turn only files it: unverified mail is set aside for the person, a broker's
  // answer is recorded (the agent refuses every step that sends).
  if (trigger.type !== 'inbound' && !(await removalAccess(deps, userId)).removal) return deps.log.info('turn skipped: no plan', { userId, trigger: trigger.type })
  // Never a cent of model money for an account that is only on the free audit: no letter of its own is out, so no mail
  // can be a broker's answer. It stays stored, and the first turn with a plan reads it.
  if (trigger.type === 'inbound' && !(await removalAccess(deps, userId)).removal && !(await deps.store.listRequests(userId)).some((r) => r.sentAt != null)) return deps.log.info('turn skipped: free audit, nothing was sent', { userId })
  // Before first letters are approved, a turn runs only for mail or for people-search opt-outs (send_letters still
  // checks). Not for opt-outs in self mode: nothing was signed there, so they wait for the approval too.
  const peopleSearch = !awaitsApproval(deps, customer) && trigger.type === 'user' && trigger.note === PEOPLE_SEARCH_TURN_NOTE
  if (!customer.firstLettersApprovedAt && trigger.type !== 'inbound' && !peopleSearch) return deps.log.info('turn skipped: not approved', { userId, trigger: trigger.type })

  const ran = await withLock(deps, `sepia-turn:${userId}`, async (signal) => {
    const started = Date.now()
    await noteGlobalStop(deps, started).catch(() => {})
    await deps.store.setAgentRun(userId, { lastRunAt: started })
    try {
      const result = await deps.agent.runTurn(userId, trigger, { signal })
      if (result.nextWakeAt) await deps.store.setAgentRun(userId, { nextRunAt: result.nextWakeAt })
      // Requests that reached the end of the line go into one complaint packet per regulator, with one card.
      await refreshComplaints(deps, userId).catch((err) => deps.log.error('complaint packet refresh failed', { userId, err }))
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
      // The hold came on while the turn was running. It stopped before its next step; not a failure, not retried now.
      if (err instanceof TurnHalted && err.reason === 'held') return heldBack('stopped part-way')
      // The account was deleted while the turn ran: its writes were refused, and there is nothing to retry.
      if (err instanceof ProfileGoneError) return deps.log.info('agent turn ended: profile deleted', { trigger: trigger.type })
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

/**
 * One run per scan. The queue retries a scan whose worker died (jobs.ts), and can do so while the first run is in
 * fact still going, or after it finished. A retry that finds the scan locked, done or deleted does nothing. One
 * that finds it failed (the first run threw) runs it again, as before.
 */
export async function runScanOnce(deps: Deps, job: ScanJobData): Promise<void> {
  if (isReviewProfile(job.userId)) return deps.log.info('scan skipped: demo account')
  const ran = await withLock(deps, `sepia-scan:${job.scanId}`, async () => {
    const status = await deps.store.scanStatus(job.userId, job.scanId)
    if (status === null || status === 'done') return deps.log.warn('scan not run again: it is finished or gone', { scanId: job.scanId, status })
    await runScan(deps, job)
  })
  if (!ran) deps.log.warn('scan not started: it is already running', { scanId: job.scanId })
}

export async function pollMail(deps: Deps): Promise<void> {
  let mails
  try {
    mails = await deps.mail.poll()
  } catch (err) {
    // Not only a log line: repeated failures put a card on the person's dashboard (mail-health.ts).
    await mailPolled(deps, err)
    throw err
  }
  await mailPolled(deps)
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
  // Before anybody can be signed in to it: switched off, or a new key, and the reviewers' demo account goes.
  await tidyReview(deps).catch((err) => deps.log.error('the demo account could not be tidied up', { err }))
  await closeWebQuestions(deps).catch((err) => deps.log.error('old cards about search engines could not be closed', { err }))
  if (!investigatorPossible(deps.env)) await endOpenRounds(deps).catch((err) => deps.log.error('open rounds could not be ended', { err }))
  await deps.jobs.startWorkers(
    {
      runTurn: (job) => runAgentTurn(deps, job),
      activeUserIds: () => deps.store.listActiveUserIds(),
      pollMail: () => pollMail(deps),
      runScan: (job) => runScanOnce(deps, job),
      reconcileBilling: async (userId) => {
        await reconcileBilling(deps, userId)
      },
      billingTick: async () => {
        const n = await scheduleReconciles(deps)
        // After the reconciles are queued: with the REST key they settle most accounts; this catches the rest.
        const expired = await expireLapsed(deps)
        const codes = await endGrants(deps)
        deps.log.info('billing tick', { reconciles: n, expired, codes })
      },
      peopleSearchTick: async () => {
        const n = await scheduleScans(deps)
        deps.log.info('people-search tick', { scans: n })
      },
      opsCheck: async () => {
        await checkWebSales(deps).catch((err) => deps.log.error('checking web sales failed', { err }))
        // A scan whose job is gone would show as "running" for ever. Mark it failed so the report tells the truth.
        const dead = await deps.store.failStaleScans(Date.now() - DEAD_SCAN_MS, QUEUES.scan)
        if (dead) deps.log.error('people-search scans lost their job and were marked failed', { scans: dead })
        // Mail that arrived while the API was down for longer than Amazon retries (inbound-copy.ts).
        await collectUnhandled(deps).catch((err) => deps.log.error('collecting unhandled inbound mail failed', { err }))
        // Turns held back by the hold switch, once it is off (also when it was OUTBOUND_PAUSED and the API restarted).
        await releaseHeldTurns(deps).catch((err) => deps.log.error('queueing held turns again failed', { err }))
        await runOpsCheck(deps)
      },
      retention: async () => {
        await runRetention(deps)
      },
      accountTick: async () => {
        deps.log.info('account tick', await runAccountTick(deps))
        await syncPlaybook(deps).catch((err) => deps.log.error('the playbook could not be brought up to date', { err }))
        await strategyTick(deps).then((r) => deps.log.info('playbook strategy', r), (err) => deps.log.error('the approaches could not be reviewed', { err }))
      },
      updatesTick: async () => {
        const report = await sendUpdates(deps)
        if (Object.values(report).some((n) => n > 0)) deps.log.info('updates', { ...report })
      },
      sweepOrphans: async () => {
        await sweepOrphans(deps)
      },
      ...(investigatorPossible(deps.env)
        ? { runLead: (job: LeadJobData) => runLeadJob(deps, job), caseWork: () => workCase(deps), caseTick: () => caseTick(deps), caseWorkers: deps.env.investigator.workers }
        : {}),
      ...(deps.harness && deps.env.playbook.learn
        ? {
            study: async (subject: string) => {
              await withLock(deps, `sepia-study:${subject}`, async () => void (await studyCompany(deps, subject as PlaybookSubject)))
            },
          }
        : {}),
      ...(deps.siteChecks
        ? {
            siteCheck: async () => {
              await deps.siteChecks!.checkNext()
            },
          }
        : {}),
      ...(deps.env.marketing.automations
        ? {
            marketingTick: async () => {
              await runAuditLifecycle(deps)
            },
          }
        : {}),
    },
    { schedules: opts.schedules ?? true, pollMail: deps.mail.kind !== 'ses' && !deps.env.auditOnly },
  )
  // In the background: nothing waits for it, and after the first start it writes only what changed.
  if (opts.schedules ?? true) void syncPlaybook(deps).catch((err) => deps.log.error('the playbook could not be brought up to date', { err }))
}
