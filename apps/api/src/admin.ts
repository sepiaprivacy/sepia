// The admin panel's API (docs/admin.md): who may use it, and its routes. For the people who run a hosted service.
//
// - Every call is checked here, on the server: the session is real, its address is verified and on ADMIN_EMAILS, and the
//   person signed in within the last 12 hours. The list is read from the environment, so taking an address off it and
//   restarting ends access, whatever sessions there are.
// - Everybody else gets the answer of a path that does not exist, so nobody can tell from it whether there is a panel or who
//   is on the list. One exception: somebody on the list with an older sign-in is asked to sign in again.
// - It only reads, except for two things: the hold on letters and "check this site now".
// - Opening a customer, asking for an address and both actions are written to the permanent admin log. For the first two the
//   line is written before the answer leaves; when it cannot be written there is no answer.

import { ADMIN_LOG_KINDS, ADMIN_SESSION_HOURS, ADMIN_SIGN_IN_AGAIN, AdminCustomerNumber, AdminCustomersQuery, AdminLettersInput, AdminLogQuery, AdminLogsQuery, AdminReasonInput, AdminSitesQuery, type AdminAccess, type AdminAction, type AdminActionRow, type AdminActions, type AdminCustomerEmail, type AdminLetters, type AdminLogs, type AdminOverview, type AdminSiteCheckStarted } from '@sepia/contracts'
import { readConfig } from '@sepia/agent'
import { createAdminStore, createCipher, heartbeatKey, type AdminStore } from '@sepia/db'
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { adminCases } from './admin-cases.ts'
import { adminCustomer, adminCustomers, adminMoney, toLogRow } from './admin-customers.ts'
import { adminSite, adminSites, isSiteKey } from './admin-sites.ts'
import { errorsSince } from './log.ts'
import { mailRefused } from './mail-watch.ts'
import { checkOps, HEARTBEAT, OUTBOUND_PAUSED_KEY, setOutboundPaused, type OpsAlert } from './ops.ts'
import { isReviewLogin } from './review-ids.ts'
import type { Vars } from './tenancy.ts'
import type { Deps } from './wiring.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const SESSION_MS = ADMIN_SESSION_HOURS * HOUR
/** Lines on a page of either log. */
const LINES = 100
/** Without a day, the log goes back this far. */
const LOG_DAYS = 90
/** The health check asks other services, so one answer serves everybody for a minute. */
const ALERTS_FOR_MS = 60_000

const notFound = (c: Context) => c.json({ error: 'not_found' }, 404)

/** Lets through a signed-in admin, and sets `userId`, `adminEmail` and `signInAgainAt`. */
function adminOnly(deps: Deps, originAllowed: (origin: string) => boolean): MiddlewareHandler<Vars> {
  const { env } = deps
  return async (c, next) => {
    c.header('cache-control', 'no-store')
    if (!env.adminEmails.length || env.mode === 'self' || !deps.auth) return notFound(c)
    // As everywhere behind the sign-in: a page that is not the app cannot use somebody's session.
    const origin = c.req.header('origin')
    if (origin && !originAllowed(origin)) return notFound(c)
    const found = await deps.auth.api.getSession({ headers: c.req.raw.headers }).catch(() => null)
    if (!found?.user.emailVerified || isReviewLogin(found.user.id) || !env.adminEmails.includes(found.user.email.trim().toLowerCase())) return notFound(c)
    const signInAgainAt = new Date(found.session.createdAt).getTime() + SESSION_MS
    if (!(Date.now() < signInAgainAt)) return c.json({ error: ADMIN_SIGN_IN_AGAIN, message: `Sign in again. The panel can be used for ${ADMIN_SESSION_HOURS} hours after signing in.` }, 401)
    c.set('userId', found.user.id)
    c.set('admin', { email: found.user.email, signInAgainAt })
    return next()
  }
}

export function adminRoutes(app: Hono<Vars>, deps: Deps, opts: { originAllowed: (origin: string) => boolean }): void {
  const { env, store, log } = deps
  const admin = createAdminStore(deps.db, createCipher(env.encryptionKey))
  const only = adminOnly(deps, opts.originAllowed)
  app.use('/api/admin', only)
  app.use('/api/admin/*', only)

  /** Query or body as the schema wants it, or the 400 to answer with. */
  const read = <T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } } }, value: unknown): { ok: true; data: T } | { ok: false; res: Response } => {
    const r = schema.safeParse(value)
    return r.success ? { ok: true, data: r.data } : { ok: false, res: c.json({ error: 'invalid_input', issues: r.error.issues }, 400) }
  }
  const body = (c: Context): Promise<unknown> => c.req.json().catch(() => null)
  /** The reason as it was typed, without invisible characters, also when it is not good enough: a refused try is logged with it. */
  const typed = (b: unknown): string | null => {
    const r = (b as { reason?: unknown } | null)?.reason
    return typeof r === 'string' ? r.replace(/\p{C}+/gu, ' ').trim().slice(0, 200) || null : null
  }
  const note = (c: Context<Vars>, action: AdminAction, outcome: AdminActionRow['outcome'], about: { customerNumber?: number | null; site?: string; reason?: string | null } = {}) =>
    admin.addAdminLog({ who: c.get('admin')!.email, action, outcome, ...about })
  /** Do it, write down how it ended, and only then give the result. */
  const noted = async <T>(c: Context<Vars>, action: AdminAction, about: Parameters<typeof note>[3], run: () => Promise<{ outcome: AdminActionRow['outcome']; value: T }>): Promise<T> => {
    let r: Awaited<ReturnType<typeof run>>
    try {
      r = await run()
    } catch (err) {
      await note(c, action, 'failed', about)
      throw err
    }
    await note(c, action, r.outcome, about)
    return r.value
  }
  const customerNumber = (c: Context): number | null => {
    const r = AdminCustomerNumber.safeParse(c.req.param('number'))
    return r.success ? r.data : null
  }

  app.get('/api/admin/access', (c) => c.json({ ok: true, signInAgainAt: c.get('admin')!.signInAgainAt } satisfies AdminAccess))

  // ── overview ──
  async function letters(): Promise<AdminLetters> {
    const [held, wait, refused] = await Promise.all([deps.outbound.paused(), deps.outbound.lettersWait(), mailRefused(store)])
    if (!held) return { state: refused ? 'refused' : wait ? 'waiting' : 'going', hold: null }
    const v = (await store.getOpsState(OUTBOUND_PAUSED_KEY))?.value
    const ours = v?.on === true
    return { state: 'held', hold: { since: ours && typeof v.at === 'number' ? v.at : null, reason: ours && typeof v.reason === 'string' && v.reason ? v.reason : null, environment: env.outboundPaused } }
  }
  let checked: { at: number; list: Promise<OpsAlert[] | null> } | null = null
  const alerts = async (now: number) => {
    if (!checked || now - checked.at > ALERTS_FOR_MS) {
      checked = {
        at: now,
        list: checkOps(deps, now).catch((err) => {
          log.error('the admin panel could not run the health check', { err })
          return null
        }),
      }
    }
    const { at, list } = checked
    return { checkedAt: at, list: await list }
  }

  app.get('/api/admin/overview', async (c) => {
    const now = Date.now()
    const start = now - (now % DAY)
    const [state, today, mailed, list, backup, todayUsd] = await Promise.all([letters(), admin.today(start), store.mailSent(), alerts(now), store.getOpsState(heartbeatKey(HEARTBEAT.backup)), store.spentByAllSince(start)])
    const { letters: sent, lettersFailed, lastLetterAt, ...counts } = today
    const stop = readConfig(env.raw).caps.globalDayUsd
    return c.json({
      now,
      letters: { ...state, today: sent, failedToday: lettersFailed, lastSentAt: lastLetterAt },
      email: { month: mailed.n, plan: env.mailPlanPerMonth || null },
      alerts: list,
      backup: { lastGoodAt: typeof backup?.value.okAt === 'number' ? backup.value.okAt : null, failed: backup?.value.ok === false },
      today: counts,
      ai: { todayUsd, stopUsd: stop > 0 ? stop : null },
    } satisfies AdminOverview)
  })

  // ── sites ──
  app.get('/api/admin/sites', async (c) => {
    const q = read(c, AdminSitesQuery, c.req.query())
    return q.ok ? c.json(await adminSites(admin, deps.siteChecks, q.data, Date.now(), await deps.store.unknownSites())) : q.res
  })
  app.get('/api/admin/sites/:key', async (c) => {
    const site = await adminSite(admin, deps.siteChecks, c.req.param('key'), Date.now())
    return site ? c.json(site) : notFound(c)
  })
  app.get('/api/admin/sites/:key/check.png', async (c) => {
    const key = c.req.param('key')
    const png = isSiteKey(key) ? await deps.siteChecks?.screenshot(key) : null
    return png ? c.body(new Uint8Array(png), 200, { 'content-type': 'image/png' }) : notFound(c)
  })
  app.post('/api/admin/sites/:key/check', async (c) => {
    const key = c.req.param('key')
    if (!isSiteKey(key)) return notFound(c)
    const checks = deps.siteChecks
    if (!checks) {
      await note(c, 'site_check', 'refused', { site: key })
      return c.json({ error: 'site_checks_off', message: 'Site checks are off here (SITE_CHECKS).' }, 409)
    }
    await note(c, 'site_check', 'asked', { site: key })
    const how = await noted(c, 'site_check', { site: key }, async () => {
      const value = await checks.checkNow(key)
      return { value, outcome: value === 'started' ? 'done' : value === 'unknown' ? 'not_found' : 'refused' }
    })
    if (how === 'busy') return c.json({ error: 'site_check_busy', message: 'Another site is being checked. Try again in a minute.' }, 409)
    if (how === 'browsers_busy') return c.json({ error: 'browsers_busy', message: 'The browsers are at work for customers, so the site was not visited. Try again in a few minutes.' }, 409)
    return how === 'started' ? c.json({ started: true } satisfies AdminSiteCheckStarted, 202) : notFound(c)
  })

  // ── the investigator ──
  app.get('/api/admin/cases', async (c) => c.json(await adminCases(deps, Date.now())))

  // ── customers ──
  app.get('/api/admin/customers', async (c) => {
    const q = read(c, AdminCustomersQuery, c.req.query())
    return q.ok ? c.json(await adminCustomers(deps, admin, { ...q.data, sort: q.data.sort ?? 'newest', page: q.data.page ?? 1 }, Date.now())) : q.res
  })
  app.get('/api/admin/customers/:number', async (c) => {
    const n = customerNumber(c)
    if (n === null) return notFound(c)
    const detail = await noted(c, 'customer_opened', { customerNumber: n }, async () => {
      const row = await admin.customerByNumber(n)
      return row ? { outcome: 'done', value: await adminCustomer(deps, admin, row, Date.now()) } : { outcome: 'not_found', value: null }
    })
    return detail ? c.json(detail) : notFound(c)
  })
  // A POST: it takes a reason, and nothing opens it by following a link.
  app.post('/api/admin/customers/:number/email', async (c) => {
    const n = customerNumber(c)
    const given = await body(c)
    const about = { customerNumber: n, reason: typed(given) }
    const r = read(c, AdminReasonInput, given)
    if (!r.ok) {
      await note(c, 'email_revealed', 'refused', about)
      return r.res
    }
    const email = await noted(c, 'email_revealed', about, async () => {
      const row = n === null ? null : await admin.customerByNumber(n)
      const value = row ? await admin.loginEmail(row.userId) : null
      return { value, outcome: value === null ? 'not_found' : 'done' }
    })
    return email === null ? notFound(c) : c.json({ number: n!, email } satisfies AdminCustomerEmail)
  })

  app.get('/api/admin/money', async (c) => c.json(await adminMoney(deps, admin, Date.now())))

  // ── logs ──
  app.get('/api/admin/logs', async (c) => {
    const q = read(c, AdminLogsQuery, c.req.query())
    if (!q.ok) return q.res
    const { kind, site, customer, day: from, cursor } = q.data
    const dot = cursor?.indexOf('.') ?? -1
    const rows = await admin.trouble({
      kinds: kind ? [kind] : ADMIN_LOG_KINDS,
      since: from ?? Date.now() - LOG_DAYS * DAY,
      ...(from === undefined ? {} : { until: from + DAY }),
      ...(site === undefined ? {} : { site }),
      ...(customer === undefined ? {} : { customer }),
      ...(cursor === undefined ? {} : { before: { at: Number(cursor.slice(0, dot)), id: cursor.slice(dot + 1) } }),
      limit: LINES + 1,
    })
    const page = rows.slice(0, LINES)
    const last = page.at(-1)
    const errors = Object.entries(errorsSince(Date.now() - HOUR)).map(([message, n]) => ({ message, n })).sort((a, b) => b.n - a.n)
    return c.json({ rows: page.map(toLogRow), next: rows.length > LINES && last ? `${last.at}.${last.id}` : null, errors } satisfies AdminLogs)
  })
  app.get('/api/admin/admin-log', async (c) => {
    const q = read(c, AdminLogQuery, c.req.query())
    if (!q.ok) return q.res
    const rows = await admin.listAdminLog({ limit: LINES + 1, ...(q.data.cursor === undefined ? {} : { before: q.data.cursor }) })
    const page = rows.slice(0, LINES) as AdminActionRow[]
    return c.json({ rows: page, next: rows.length > LINES ? String(page.at(-1)!.id) : null } satisfies AdminActions)
  })

  // ── the hold on letters ──
  app.post('/api/admin/letters', async (c) => {
    const given = await body(c)
    const r = read(c, AdminLettersInput, given)
    const action = (given as { hold?: unknown } | null)?.hold === false ? 'letters_resumed' : 'letters_held'
    const about = { reason: typed(given) }
    if (!r.ok) {
      await note(c, action, 'refused', about)
      return r.res
    }
    const { hold, reason } = r.data
    const already = (await store.getOpsState(OUTBOUND_PAUSED_KEY))?.value.on === true
    // Resuming wakes every customer's agent, so it is done once and not on every press of the button.
    const no = !hold && env.outboundPaused ? { error: 'held_by_environment', message: 'OUTBOUND_PAUSED is set in the environment. Take it out there and restart.' } : hold === already ? { error: hold ? 'already_held' : 'not_held', message: hold ? 'Letters are on hold already.' : 'Letters are not on hold.' } : null
    if (no) {
      await note(c, action, 'refused', about)
      return c.json(no, 409)
    }
    await note(c, action, 'asked', about)
    await noted(c, action, about, async () => ({ value: await setOutboundPaused(deps, hold, reason), outcome: 'done' }))
    return c.json(await letters())
  })

  // Nothing under this path reaches the customers' routes below.
  app.all('/api/admin', notFound)
  app.all('/api/admin/*', notFound)
}
