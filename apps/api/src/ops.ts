// Operations: what the operator must learn without a customer telling them, and the one switch for an incident.
//
// The health check (pg-boss `ops-check`, every 10 minutes) looks at the job queue, the model, spend, the API's own
// error log, the mail webhooks, the nightly backup, the browser service, the disk and the work that waits on the
// operator (stuck requests, sender domains to decide, people-search listings given up on), and emails OPERATOR_EMAIL
// when something is wrong: one email when a problem starts, a reminder every OPS_ALERT_REPEAT_HOURS while it lasts, and
// one when everything is fine again.
// Alerts name queues, counts, times and people-search sites. Never a customer.
//
// The switch ("hold outgoing letters"): OUTBOUND_PAUSED=1 in the environment, or `pnpm --filter @sepia/api ops
// hold-letters on` (no restart). While it is on:
//   - no agent turn starts, and each one that would have is remembered (who, and what woke it);
//   - a turn already running stops before its next step. The mail driver refuses every letter and the browser
//     client refuses every form, whoever asks. A refused letter is not recorded as failed: the request goes back to
//     where it was, so the reminder, final notice or answer is due again (packages/agent effects.ts);
//   - inbound mail is still received, checked and stored, and sign-in and alert email still goes out.
// What it cannot stop: a letter already handed to the mail provider, and a form the browser is already filling
// (one form, a few minutes at most). People-search scans still run: they search, they submit nothing.
// When it is cleared, the remembered turns are queued again, by `hold-letters off` at once and otherwise by the
// next health check (which also covers OUTBOUND_PAUSED removed from the environment and the API restarted).
//
// What this cannot see is the server being down altogether. That needs a monitor outside it (docs/deploy.md).

import { statfs } from 'node:fs/promises'
import { PUSH_CHANNEL, type BrowserClient, type MailDriver } from '@sepia/contracts'
import { heartbeatKey } from '@sepia/db'
import { QUEUES } from './jobs.ts'
import { looks } from './audit-only.ts'
import { errorsSince } from './log.ts'
import { mailRefused, mailRoom, MAIL_SHARE } from './mail-watch.ts'
import { PUSH_TEXT } from './push.ts'
import { webSales } from './stripe.ts'
import type { Deps } from './wiring.ts'

const MINUTE = 60_000
/** Work that waits on the operator is said once it has waited this long (a day or two is ordinary). */
export const WAITING_ALERT_AFTER_MS = 3 * 24 * 60 * MINUTE
/** An opt-out that was sent and is still not proven gone after this long is worth a look. */
export const OPT_OUT_UNPROVEN_ALERT_MS = 30 * 24 * 60 * MINUTE
const HOUR = 60 * MINUTE
/** RevenueCat can take two hours to see that a web subscription was canceled in Stripe. */
export const REFUND_RENEWS_ALERT_MS = 3 * HOUR

export const OUTBOUND_PAUSED_KEY = 'outbound_paused'
const ALERTS_KEY = 'alerts'
const WATCH_START_KEY = 'ops_watch_started'
/** When the operator's phone was last told that email is down: at most once per OPS_ALERT_REPEAT_HOURS. */
const OPERATOR_PUSH_KEY = 'operator_push'

/** Heartbeat names (packages/db ops.ts `touchHeartbeat`). The backup container writes `backup` itself (backup.sh). */
export const HEARTBEAT = { inbound: 'inbound-webhook', delivery: 'delivery-webhook', backup: 'backup' } as const

/**
 * Event kinds the check counts.
 *   turnBudget  one turn reached its own cost or step limit (the agent writes `agent_budget`). Normal now and then;
 *               many in a day means a customer is burning money hour after hour.
 *   spendCap    a profile reached its monthly or yearly AI spend cap and its AI work was stopped. Whatever enforces
 *               the cap writes one `spend_cap` event for the profile when it stops it, so the operator sees it here.
 */
export const WATCHED_EVENTS = { ai: ['agent_error'], turnBudget: ['agent_budget'], spendCap: ['spend_cap'], letters: ['letter_failed'] } as const
/** Turns stopped by their own limit in 24 hours before it is worth an email. */
const TURN_BUDGET_STOPS = 5
/** The alert's own log line, and the line about a missing OPERATOR_EMAIL: not errors to alert about again. */
const OWN_ERRORS = new Set(['ops alert', 'ops alerts cannot be emailed: OPERATOR_EMAIL is not set', 'ops alert email failed', 'the mail provider refuses to send'])

/** Sites that stopped working or came back (site-checks.ts). News, not a state: mailed when there is something new, all sites together, at most once a day. */
const SITES_ALERT = 'sites_changed'
const SITES_NEWS_EVERY_MS = 24 * HOUR
/** News stays among the alerts a little longer than that, so that none falls between two emails. */
const SITES_NEWS_FOR_MS = 25 * HOUR
const SITE_DOES = { works: 'works', unreadable: 'its search form cannot be read', human_check: 'asks for a human check', turned_away: 'turns us away' } as const

export class OutboundPausedError extends Error {
  /** How the agent recognises it (packages/agent `isHeld`): the work stays due and is never recorded as failed. */
  readonly held = true
  constructor() {
    super('Outgoing letters are on hold (operator switch). Nothing was sent; it stays due.')
    this.name = 'OutboundPausedError'
  }
}

/** The email plan is nearly used up. Letters alone wait: replies are read, and forms and opt-outs go on. */
export class LettersWaitError extends Error {
  /** How the agent recognises it (packages/agent `isLettersWait`): the letter stays due and the turn goes on. */
  readonly lettersWait = true
  constructor() {
    super('Letters wait: the email plan is nearly used up, and the rest is for sign-in links. Nothing was sent; it stays due.')
    this.name = 'LettersWaitError'
  }
}

export interface OutboundHold {
  /** True while the operator holds everything that goes out: letters, forms, opt-outs and agent turns. Re-read at most every 5 seconds. */
  paused(): Promise<boolean>
  /** True while no letter goes out: the hold above, or the email plan has no room for letters this month. */
  lettersWait(): Promise<boolean>
  /** Read the flag afresh on the next call (after this process changed it). */
  forget(): void
}

export function createOutboundHold(deps: { env: Pick<Deps['env'], 'outboundPaused'> & Partial<Pick<Deps['env'], 'mailPlanPerMonth'>>; store: () => Pick<Deps['store'], 'getOpsState'> & Partial<Pick<Deps['store'], 'mailSent'>>; now?: () => number }): OutboundHold {
  const now = deps.now ?? Date.now
  let cached: { on: boolean; full: boolean; at: number } | null = null
  const read = async () => {
    const t = now()
    if (!cached || t - cached.at > 5_000) {
      const { mailPlanPerMonth = 0 } = deps.env
      const store = deps.store()
      // The last tenth of the mail plan is for sign-in links: letters wait for next month, or for a bigger plan.
      const full = mailPlanPerMonth > 0 && !!store.mailSent && !(await mailRoom({ env: { mailPlanPerMonth }, store: { mailSent: () => store.mailSent!() } })).letters
      cached = { on: (await store.getOpsState(OUTBOUND_PAUSED_KEY))?.value.on === true, full, at: t }
    }
    return cached
  }
  return {
    paused: async () => deps.env.outboundPaused || (await read()).on,
    async lettersWait() {
      if (deps.env.outboundPaused) return true
      const { on, full } = await read()
      return on || full
    },
    forget() {
      cached = null
    },
  }
}

const addressOf = (from: string) => (from.match(/<([^<>]+)>\s*$/)?.[1] ?? from).trim().toLowerCase()

/**
 * The mail driver with the hold switch in front of every letter. Mail to our own customers (sign-in links, address
 * confirmations, invites) and alerts to the operator come from no-reply@NOTIFY_DOMAIN and are never held.
 */
export function holdLetters(mail: MailDriver, hold: OutboundHold, notifyDomain: string): MailDriver {
  const notice = `no-reply@${notifyDomain.toLowerCase()}`
  return {
    kind: mail.kind,
    async send(m) {
      if (addressOf(m.from) !== notice) {
        if (await hold.paused()) throw new OutboundPausedError()
        if (await hold.lettersWait()) throw new LettersWaitError()
      }
      return mail.send(m)
    },
    provisionMailbox: (hint) => mail.provisionMailbox(hint),
    poll: () => mail.poll(),
    ...(mail.parseWebhook ? { parseWebhook: (body: unknown, headers: Record<string, string>) => mail.parseWebhook!(body, headers) } : {}),
  }
}

/** The browser client with the hold switch in front of every form. Searching (a scan) submits nothing and is not held. */
export function holdForms(browser: BrowserClient, hold: OutboundHold): BrowserClient {
  return {
    async fill(req, o = {}) {
      const open = async () => {
        if (await hold.paused()) throw new OutboundPausedError()
        return true
      }
      await open()
      // Asked again after the wait for the site: the hold may have come on meanwhile.
      return browser.fill(req, { ready: async () => (await open()) && (!o.ready || (await o.ready())) })
    },
    ...looks(browser),
  }
}

/**
 * Queue again every turn that was skipped or stopped while the hold was on, with what woke it (new mail, a timer,
 * an answer). Does nothing while the hold is on. Spread out: this follows an incident. `delayMs`: how long the
 * first one waits (the CLI clears the switch from another process, and the API takes up to 5 seconds to see it).
 */
export async function releaseHeldTurns(deps: Pick<Deps, 'store' | 'jobs' | 'log' | 'outbound'>, delayMs = 0): Promise<number> {
  if (await deps.outbound.paused()) return 0
  const held = await deps.store.takeHeldTurns()
  for (const [i, t] of held.entries()) await deps.jobs.enqueueTurn(t.userId, t.trigger, new Date(Date.now() + delayMs + i * 2_000))
  if (held.length) deps.log.warn('turns held back by the hold switch are queued again', { turns: held.length })
  return held.length
}

/**
 * Turn the database switch on or off (the ops CLI). Clearing it queues every turn that was held back and wakes every
 * active customer, so held work goes out.
 */
export async function setOutboundPaused(deps: Pick<Deps, 'store' | 'jobs' | 'log' | 'outbound'>, on: boolean, reason = ''): Promise<{ woken: number; released: number }> {
  await deps.store.setOpsState(OUTBOUND_PAUSED_KEY, { on, reason: reason.slice(0, 200), at: Date.now() })
  deps.outbound.forget()
  deps.log.warn(on ? 'outgoing letters are now held' : 'outgoing letters are no longer held', { reason: reason.slice(0, 200) })
  if (on) return { woken: 0, released: 0 }
  const released = await releaseHeldTurns(deps, 6_000)
  const ids = await deps.store.listActiveUserIds()
  // Spread over a few minutes (the daily tick does the same job at once, but this follows an incident).
  for (const [i, userId] of ids.entries()) await deps.jobs.enqueueTurn(userId, { type: 'tick' }, new Date(Date.now() + 10_000 + i * 2_000))
  return { woken: ids.length, released }
}

export interface OpsAlert {
  /** Stable id: the same problem keeps the same id from one check to the next. */
  id: string
  title: string
  detail: string
}

export interface OpsProbes {
  fetch?: typeof fetch
  /** Percent of the data disk in use, or null when it cannot be read. */
  diskPercent?: () => Promise<number | null>
  /** Error lines logged in the last hour, by message. Defaults to this process's own (log.ts). */
  errors?: () => Record<string, number>
}

const num = (raw: string | undefined, fallback: number, min: number, max: number) => {
  const n = Number(raw?.trim())
  return raw?.trim() && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

const ago = (at: number, now: number) => {
  const h = (now - at) / HOUR
  const some = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'} ago`
  return h < 1 ? some(Math.max(1, Math.round((now - at) / MINUTE)), 'minute') : h < 48 ? some(Math.round(h), 'hour') : some(Math.round(h / 24), 'day')
}

async function diskPercentOf(path: string): Promise<number | null> {
  try {
    const s = await statfs(path)
    return s.blocks > 0 ? Math.round((1 - s.bavail / s.blocks) * 100) : null
  } catch {
    return null
  }
}

/** Rounds of the investigator that should have ended long ago (INVESTIGATOR_ROUND_HOURS). The lead looks at each every quarter of an hour. */
export const stuckRounds = <R extends { startedAt: number }>(env: Pick<Deps['env'], 'investigator'>, rounds: readonly R[], now: number): R[] => rounds.filter((r) => now - r.startedAt > (env.investigator.roundHours + 2) * HOUR)

/** Everything that is wrong right now. An empty list means the service is doing its work. */
export async function checkOps(deps: Pick<Deps, 'env' | 'store' | 'mail' | 'outbound' | 'log'> & Partial<Pick<Deps, 'siteChecks'>>, now = Date.now(), probes: OpsProbes = {}): Promise<OpsAlert[]> {
  const { env, store } = deps
  const alerts: OpsAlert[] = []
  const add = (id: string, title: string, detail: string) => alerts.push({ id, title, detail })
  const counts = await store.opsCounts({ since: now - 24 * HOUR, eventKinds: [...WATCHED_EVENTS.ai, ...WATCHED_EVENTS.turnBudget, ...WATCHED_EVENTS.spendCap, ...WATCHED_EVENTS.letters] })
  const lastHour = await store.opsCounts({ since: now - HOUR, eventKinds: WATCHED_EVENTS.ai })
  const sum = (c: typeof counts, kinds: readonly string[], field: 'n' | 'profiles') => kinds.reduce((t, k) => t + (c.events[k]?.[field] ?? 0), 0)
  // How long this check has been watching: a fresh install has no "last daily run" yet, which is not a failure.
  const watching = (await store.getOpsState(WATCH_START_KEY))?.value.at
  const watchedSince = typeof watching === 'number' ? watching : now
  if (typeof watching !== 'number') await store.setOpsState(WATCH_START_KEY, { at: now })

  // ── the job queue ──
  const failed = counts.queues.filter((q) => q.failed > 0)
  if (failed.length) add('jobs_failed', 'Background jobs failed', `Failed after every retry in the last 24 hours: ${failed.map((q) => `${q.queue} ${q.failed}`).join(', ')}. See the API log for "failed" lines.`)
  const queue = (name: string) => counts.queues.find((q) => q.queue === name)
  for (const [name, limitHours] of [[QUEUES.turn, 3], [QUEUES.scan, 4]] as const) {
    const q = queue(name)
    if (q?.oldestActiveAt && now - q.oldestActiveAt > limitHours * HOUR) add(`stuck_${name}`, 'A job has been running for hours', `The oldest running ${name} job started ${ago(q.oldestActiveAt, now)}. It is probably hung. Restarting the API lets the queue retry it.`)
    if (q?.oldestReadyAt && now - q.oldestReadyAt > (name === QUEUES.turn ? 1 : 6) * HOUR) add(`waiting_${name}`, 'Jobs are waiting and nothing picks them up', `The oldest ${name} job has been ready since ${ago(q.oldestReadyAt, now)}.`)
  }
  const tick = queue(QUEUES.tick)?.lastCompletedAt ?? null
  if (now - (tick ?? watchedSince) > 26 * HOUR) add('tick_missed', 'The daily run did not happen', `The daily agent run last finished ${tick ? ago(tick, now) : 'never'}. No customer is being woken for letters or deadlines.`)

  // ── the investigator: a round ends by itself at its time limit, unless nothing wakes it ──
  const stuck = stuckRounds(env, await store.runningRounds(), now)
  if (stuck.length) add('cases_stuck', 'The investigator does not get on with its cases', `${stuck.length} ${stuck.length === 1 ? 'round of searching is' : 'rounds of searching are'} past the limit of ${env.investigator.roundHours} hours, the oldest started ${ago(Math.min(...stuck.map((r) => r.startedAt)), now)}. Nothing wakes them. See the API log for "case-lead" and "case-tick", then restart the API.`)

  // ── the model, letters, spend ──
  if (sum(lastHour, WATCHED_EVENTS.ai, 'n') >= 3) add('ai_failing', 'AI calls are failing', `${sum(lastHour, WATCHED_EVENTS.ai, 'n')} agent turns stopped on a model error in the last hour (${sum(lastHour, WATCHED_EVENTS.ai, 'profiles')} profiles). Check the OpenRouter key, credit and provider settings.`)
  if (sum(counts, WATCHED_EVENTS.letters, 'n') > 0) add('letters_failing', 'Letters failed to send', `${sum(counts, WATCHED_EVENTS.letters, 'n')} letters could not be sent in the last 24 hours (${sum(counts, WATCHED_EVENTS.letters, 'profiles')} profiles). Check the mail provider.`)
  if (sum(counts, WATCHED_EVENTS.spendCap, 'n') > 0) add('spend_stop', 'An AI spend cap was reached', `AI work was stopped for ${sum(counts, WATCHED_EVENTS.spendCap, 'profiles')} profiles that reached their spend cap in the last 24 hours. Work that needs no model continues for them.`)
  if (sum(counts, WATCHED_EVENTS.turnBudget, 'n') >= TURN_BUDGET_STOPS) add('turn_budget', 'Turns keep hitting their cost limit', `${sum(counts, WATCHED_EVENTS.turnBudget, 'n')} agent turns stopped at their cost or step limit in the last 24 hours (${sum(counts, WATCHED_EVENTS.turnBudget, 'profiles')} profiles). Each is tried again an hour later, so this costs money until it is fixed.`)

  // ── errors in the log: nobody reads the log, so a run of them becomes an alert ──
  const logged = Object.entries(probes.errors ? probes.errors() : errorsSince(now - HOUR)).filter(([msg]) => !OWN_ERRORS.has(msg))
  const loggedTotal = logged.reduce((t, [, n]) => t + n, 0)
  if (loggedTotal >= num(env.raw.OPS_ERRORS_PER_HOUR, 3, 1, 10_000)) add('errors_logged', 'The API is logging errors', `${loggedTotal} errors in the last hour: ${logged.sort((a, b) => b[1] - a[1]).slice(0, 5).map(([msg, n]) => `"${msg}" ${n}`).join(', ')}. See the API container's log.`)

  // ── our own email: without it nobody can sign in ──
  const mailed = await store.mailSent()
  const refused = await mailRefused(store)
  if (refused) {
    const why = refused.why === 'limit' ? "the plan's sending limit is reached" : 'the account may not send (not approved yet, blocked, or a wrong token)'
    add('mail_refused', 'The mail provider refuses to send our email', `Our email to other people is refused, last ${ago(refused.at, now)}: ${why}. Sign-in links do not arrive, so nobody new can come in. Raise the plan or fix the account at the provider. An email to you or to our own domains may still arrive. This clears by itself with the next email that goes out to anybody else.`)
  }
  const plan = env.mailPlanPerMonth
  if (plan > 0 && mailed.n >= plan * MAIL_SHARE.updates) add('mail_plan', 'The email plan is nearly used up', `${mailed.n} of ${plan} emails (MAIL_PLAN_PER_MONTH) went out this month. Progress email to customers waits from here, and letters to brokers wait from ${Math.floor(plan * MAIL_SHARE.letters)}, so that sign-in links keep going out. At the limit the provider stops those too. Raise the plan now, and MAIL_PLAN_PER_MONTH with it.`)

  // ── mail webhooks: silence is the failure ──
  const beat = async (name: string) => {
    const at = (await store.getOpsState(heartbeatKey(name)))?.value.at
    return typeof at === 'number' ? at : null
  }
  const fortnight = await store.opsCounts({ since: now - 14 * 24 * HOUR, eventKinds: [] })
  if (deps.mail.kind === 'ses') {
    const silentHours = num(env.raw.OPS_INBOUND_SILENT_HOURS, 72, 1, 24 * 30)
    const last = await beat(HEARTBEAT.inbound)
    // Only once enough letters are out that replies are certain, and they have had time to arrive.
    if (fortnight.letters.n >= 20 && fortnight.letters.oldestAt !== null && now - fortnight.letters.oldestAt > silentHours * HOUR && now - (last ?? watchedSince) > silentHours * HOUR)
      add('inbound_silent', 'No inbound mail is arriving', `${fortnight.letters.n} letters went out in the last 14 days, and the inbound mail webhook last delivered ${last ? ago(last, now) : 'never'}. Check the SNS subscription and the MX record.`)
  }
  if ((env.raw.MAIL_OUTBOUND_DRIVER ?? '').trim().toLowerCase() === 'postmark') {
    const last = await beat(HEARTBEAT.delivery)
    // Postmark reports every delivery and bounce. Letters sent hours ago with no report at all: the webhook is broken.
    const waiting = counts.letters.n > 0 && counts.letters.oldestAt !== null && now - counts.letters.oldestAt > 6 * HOUR
    if (waiting && (last ?? 0) < counts.letters.oldestAt!) add('delivery_silent', 'No delivery reports are arriving', `${counts.letters.n} letters went out in the last 24 hours, and Postmark's webhook last reported ${last ? ago(last, now) : 'never'}. Bounces are not being seen. Check the webhook URL and its password.`)
  }

  // ── the nightly backup (the hosted service; set OPS_EXPECT_BACKUP=1 to check it elsewhere) ──
  const expectBackup = env.raw.OPS_EXPECT_BACKUP?.trim() ? /^(on|1|true|yes)$/i.test(env.raw.OPS_EXPECT_BACKUP.trim()) : env.mode === 'cloud'
  if (expectBackup) {
    const maxAge = num(env.raw.OPS_BACKUP_MAX_AGE_HOURS, 26, 1, 24 * 14) * HOUR
    const state = (await store.getOpsState(heartbeatKey(HEARTBEAT.backup)))?.value
    const okAt = typeof state?.okAt === 'number' ? state.okAt : null
    if (state?.ok === false) add('backup_failed', 'The last database backup failed', `The backup that started ${typeof state.at === 'number' ? ago(state.at, now) : 'recently'} did not finish. The last good one was ${okAt ? ago(okAt, now) : 'never'}. See the backup container's log.`)
    else if (now - (okAt ?? watchedSince) > maxAge) add('backup_stale', 'No recent database backup', `The last good backup was ${okAt ? ago(okAt, now) : 'never'}. One is expected every night.`)
  }

  // ── the browser service and the disk ──
  const browserUrl = env.raw.BROWSER_URL?.trim().replace(/\/+$/, '')
  if (browserUrl) {
    const ok = await (probes.fetch ?? fetch)(`${browserUrl}/health`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.ok, () => false)
    if (!ok) add('browser_down', 'The browser service does not answer', 'Web forms and people-search opt-outs cannot run. Restart the browser container.')
  }
  const disk = await (probes.diskPercent ?? (() => diskPercentOf(env.filesDir)))()
  const diskMax = num(env.raw.OPS_DISK_MAX_PERCENT, 85, 50, 99)
  if (disk !== null && disk >= diskMax) add('disk_full', 'The disk is filling up', `${disk}% of the data disk is used. The database stops when it is full. Remove old images (docker image prune -af) or grow the disk.`)

  // ── what waits on the operator: nothing else moves these, so they are said until they are dealt with ──
  const waits = await store.waitingOnOperator()
  const since = (at: number | null) => (at === null ? 'recently' : ago(at, now))
  const old = (w: { n: number; oldestAt: number | null }, ms: number) => w.n > 0 && w.oldestAt !== null && now - w.oldestAt > ms
  const some = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  if (old(waits.stuck, WAITING_ALERT_AFTER_MS))
    add('requests_stuck', 'Requests are waiting on the stuck list', `${some(waits.stuck.n, 'request is', 'requests are')} stuck, the oldest since ${since(waits.stuck.oldestAt)}. A stuck request has no deadline and no retry: it stays there until someone looks. Customers were told it is on our list. See them with: pnpm --filter @sepia/api removals stuck`)
  if (old(waits.heldReplies, WAITING_ALERT_AFTER_MS))
    add('senders_waiting', 'Broker replies are held until you decide about their sender', `${some(waits.heldReplies.n, 'reply is', 'replies are')} held because the sender's domain is not on the broker's list, the oldest since ${since(waits.heldReplies.oldestAt)}. Their requests stand still meanwhile: no reminder, no complaint. Approve or reject the domains with: pnpm --filter @sepia/api removals senders`)
  const longUnproven = old(waits.unprovenOptOuts, OPT_OUT_UNPROVEN_ALERT_MS)
  if (old(waits.failedListings, WAITING_ALERT_AFTER_MS) || longUnproven) {
    const parts = [
      ...(waits.failedListings.n ? [`${some(waits.failedListings.n, 'listing was', 'listings were')} given up on (the opt-out kept failing or was never confirmed), the oldest ${since(waits.failedListings.oldestAt)}`] : []),
      ...(longUnproven ? [`the oldest opt-out that was sent and is not proven gone went out ${since(waits.unprovenOptOuts.oldestAt)}`] : []),
    ]
    add('listings_failed', 'People-search opt-outs need a look', `${parts.join('; ').replace(/^./, (c) => c.toUpperCase())}. Customers were told it is on our list. See which sites with: pnpm --filter @sepia/api removals. After a fix: pnpm --filter @sepia/api people-search retry <site id>`)
  }

  // ── people-search sites whose own page changed (only with SITE_CHECKS) ──
  const news = (await deps.siteChecks?.news(now - SITES_NEWS_FOR_MS)) ?? []
  if (news.length) {
    const stopped = news.filter((s) => s.stopped)
    const back = news.filter((s) => !s.stopped)
    add(
      SITES_ALERT,
      stopped.length ? `${some(stopped.length, 'people-search site', 'people-search sites')} stopped working` : `${some(back.length, 'people-search site works', 'people-search sites work')} again`,
      [
        ...(stopped.length ? [`Failed two checks in a row: ${stopped.map((s) => `${s.name} (${SITE_DOES[s.result]})`).join(', ')}.`] : []),
        ...(back.length ? [`Works again: ${back.map((s) => s.name).join(', ')}.`] : []),
        ...(stopped.length >= 5 ? ['So many at once can also be our browser or our network.'] : []),
        'The admin panel shows each site with a picture.',
      ].join(' '),
    )
  }

  // ── web sales: who sold them, and refunds that left the subscription running ──
  const web = await webSales(deps)
  if (web.closedAt !== null)
    add('web_sale_not_managed', 'A web sale was not sold by Stripe, and the web sells nothing now', `${some(web.ordinary.length, 'subscription was', 'subscriptions were')} sold as an ordinary Stripe sale and not through Managed Payments, the newest ${since(web.ordinary.at(-1)?.at ?? null)}. The sales tax on ${web.ordinary.length === 1 ? 'it' : 'them'} is ours. Nobody can start a purchase on the web until this is put right; the phone stores are not concerned. See which with: pnpm --filter @sepia/api ops web-sales. Then docs/billing.md "Who sold it".`)
  if (web.failingSince !== null && now - web.failingSince > HOUR) add('web_sales_unchecked', 'Web sales cannot be checked', `Stripe has not answered since ${ago(web.failingSince, now)}, so nobody sees whether a web sale was sold by Stripe or by us. Check STRIPE_CHECK_KEY: a restricted key with "Subscriptions: Read".`)
  const refunds = await store.refundedStillRenewing(env.billingSandbox)
  if (old(refunds, REFUND_RENEWS_ALERT_MS)) add('refund_still_renews', 'A refunded web plan still renews', `${some(refunds.n, 'plan was', 'plans were')} refunded in Stripe, and the subscription was not canceled: the card is charged again at the renewal, whatever plan the person has now. In Stripe, cancel the subscription of every refunded payment. This clears within a day.`)

  // ── the switch itself: easy to forget once the incident is over ──
  if (await deps.outbound.paused()) {
    const state = (await store.getOpsState(OUTBOUND_PAUSED_KEY))?.value
    add('outbound_paused', 'Outgoing letters are on hold', `The hold switch is on${typeof state?.at === 'number' && state.on === true ? ` since ${ago(state.at, now)}` : ' (OUTBOUND_PAUSED in the environment)'}. No letter or form goes out until it is cleared.`)
  }
  return alerts
}

/**
 * Run the check and tell the operator what changed: a new problem at once, a lasting one again every
 * OPS_ALERT_REPEAT_HOURS (default 12), and "all clear" once when the last problem is gone.
 */
export async function runOpsCheck(deps: Pick<Deps, 'env' | 'store' | 'mail' | 'outbound' | 'log'> & Partial<Pick<Deps, 'push' | 'siteChecks'>>, now = Date.now(), probes: OpsProbes = {}): Promise<{ alerts: OpsAlert[]; emailed: boolean }> {
  const { env, store, log } = deps
  const alerts = await checkOps(deps, now, probes)
  const repeatMs = num(env.raw.OPS_ALERT_REPEAT_HOURS, 12, 1, 24 * 7) * HOUR
  const sent = ((await store.getOpsState(ALERTS_KEY))?.value ?? {}) as Record<string, number>
  // The hold is something the operator did, sometimes for weeks: a reminder a day is enough to not forget it.
  const sitesTold = sent[SITES_ALERT] ?? 0
  const sitesDue = now - sitesTold >= SITES_NEWS_EVERY_MS && !!(await deps.siteChecks?.news(Math.max(sitesTold, now - SITES_NEWS_FOR_MS)))?.length
  const due = alerts.filter((a) => (a.id === SITES_ALERT ? sitesDue : now - (sent[a.id] ?? 0) >= (a.id === 'outbound_paused' ? Math.max(repeatMs, 24 * HOUR) : repeatMs)))
  // News about sites passes by itself. It is not a problem that is over, so it never leads to an "all clear".
  const cleared = Object.keys(sent).some((id) => id !== SITES_ALERT) && !alerts.some((a) => a.id !== SITES_ALERT)
  for (const a of alerts) log.error('ops alert', { alert: a.id, title: a.title, detail: a.detail })
  const next = Object.fromEntries(alerts.map((a) => [a.id, due.includes(a) ? now : sent[a.id]!]))
  if (!due.length && !cleared) {
    // Nothing to email, but a problem that went away while another lasts must be forgotten now. Otherwise, when it
    // comes back, it would count as already reported and stay unannounced for up to OPS_ALERT_REPEAT_HOURS.
    if (Object.keys(sent).some((id) => !(id in next))) await store.setOpsState(ALERTS_KEY, next)
    return { alerts, emailed: false }
  }

  if (!env.operatorEmail) {
    log.error('ops alerts cannot be emailed: OPERATOR_EMAIL is not set', { alerts: alerts.length })
    await store.setOpsState(ALERTS_KEY, next)
    return { alerts, emailed: false }
  }
  const lines = due.length
    ? alerts.map((a) => `${due.includes(a) ? '' : '(still) '}${a.title}\n${a.detail}`).join('\n\n')
    : 'Every check passes again. Nothing needs you.'
  try {
    await deps.mail.send({
      from: `Sepia alerts <no-reply@${env.notifyDomain}>`,
      to: env.operatorEmail,
      subject: due.length ? `Sepia needs attention: ${due[0]!.title}${alerts.length > 1 ? ` (and ${alerts.length - 1} more)` : ''}` : 'Sepia: all clear',
      text: `${lines}\n\nChecked ${new Date(now).toISOString()} on ${env.publicUrl}. Details: pnpm --filter @sepia/api ops status`,
    })
    await store.setOpsState(ALERTS_KEY, next)
    return { alerts, emailed: true }
  } catch (err) {
    // The mail provider being down may be the incident itself. The alert stays due, so the next check tries again.
    log.error('ops alert email failed', { err })
    // Email is how alerts travel, so when email is what broke, the operator's phone is told instead (if the app on it
    // is signed in with OPERATOR_EMAIL and has notifications on).
    const told = (await store.getOpsState(OPERATOR_PUSH_KEY))?.value.at
    const login = typeof told === 'number' && now - told < repeatMs ? null : await store.loginByEmail(env.operatorEmail)
    if (login && deps.push && (await deps.push.notify(login, { body: PUSH_TEXT.operator, channel: PUSH_CHANNEL })).sent) await store.setOpsState(OPERATOR_PUSH_KEY, { at: now })
    return { alerts, emailed: false }
  }
}
