// The admin panel's API (docs/admin.md): who may use it, and its routes. For the people who run a hosted service.
//
// - Every call is checked here, on the server: the session is real, its address is verified and on ADMIN_EMAILS, and the
//   person signed in within the last 12 hours. The list is read from the environment, so taking an address off it and
//   restarting ends access, whatever sessions there are.
// - Everybody else gets the answer of a path that does not exist, so nobody can tell from it whether there is a panel or who
//   is on the list. One exception: somebody on the list with an older sign-in is asked to sign in again.
// - It only reads, except for three things: the hold on letters, "check this site now", and what counts in the playbook.
// - Opening a customer, asking for an address and all three actions are written to the permanent admin log. For the first two the
//   line is written before the answer leaves; when it cannot be written there is no answer.

import { ADMIN_ACTIONS, ADMIN_LOG_KINDS, ADMIN_SESSION_HOURS, ADMIN_SIGN_IN_AGAIN, AdminActivityQuery, AdminCustomerNumber, AdminCustomersQuery, AdminLettersInput, AdminOverviewQuery, AdminPlaybookDecideInput, AdminPlaybookTellInput, AdminReasonInput, AdminSitesQuery, type AdminAccess, type AdminAction, type AdminActionRow, type AdminActivity, type AdminCustomerEmail, type AdminLetters, type AdminOverview, type AdminPlaybookTold, type AdminSiteCheckStarted } from '@sepia/contracts'
import { readConfig } from '@sepia/agent'
import { createAdminStore, createCipher, heartbeatKey, type AdminStore } from '@sepia/db'
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { adminCustomer, adminCustomers, adminMoney, toLogRow } from './admin-customers.ts'
import { adminPlaybook, adminPlaybookCompany, companyName, decidePlaybook, isCompanyKey } from './admin-playbook.ts'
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
/** Lines on a page of the activity. */
const LINES = 100
/** What went wrong is shown this far back, unless a day was asked for. The admin log goes back to its first line. */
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
    const q = read(c, AdminOverviewQuery, c.req.query())
    if (!q.ok) return q.res
    const now = Date.now()
    const start = now - (now % DAY)
    // The reader's own day, wherever they are. Older than that is no "today".
    const since = q.data.since !== undefined && q.data.since <= now && q.data.since > now - 26 * HOUR ? q.data.since : start
    const [state, today, mailed, list, backup, todayUsd, waits, waiting] = await Promise.all([letters(), admin.today(since), store.mailSent(), alerts(now), store.getOpsState(heartbeatKey(HEARTBEAT.backup)), store.spentByAllSince(start), store.waitingOnOperator(), deps.playbook.waiting()])
    const { letters: sent, lettersFailed, lastLetterAt, ...counts } = today
    const stop = readConfig(env.raw).caps.globalDayUsd
    return c.json({
      now,
      letters: { ...state, today: sent, failedToday: lettersFailed, lastSentAt: lastLetterAt },
      email: { month: mailed.n, plan: env.mailPlanPerMonth || null },
      alerts: list,
      backup: { lastGoodAt: typeof backup?.value.okAt === 'number' ? backup.value.okAt : null, failed: backup?.value.ok === false },
      waits: { stuck: waits.stuck, gaveUp: waits.failedListings },
      today: counts,
      playbook: { waiting },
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

  // ── the playbook: what is known about companies ──
  app.get('/api/admin/playbook', async (c) => c.json(await adminPlaybook(deps)))
  app.get('/api/admin/playbook/:key', async (c) => {
    const company = await adminPlaybookCompany(deps, c.req.param('key'))
    return company ? c.json(company) : notFound(c)
  })
  const CONFIRM = { error: 'confirm_needed', message: 'Every new letter to this company would go there. Say that you are sure.' }
  // The words themselves are in the playbook's own history, where they can be erased. This log is for good, so it names the company only.
  app.post('/api/admin/playbook/:key/facts', async (c) => {
    const key = c.req.param('key')
    if (!isCompanyKey(key) || !env.playbook.on) return notFound(c)
    const about = { site: key }
    const r = read(c, AdminPlaybookTellInput, await body(c))
    const sure = r.ok && (r.data.confirm || !r.data.facts.some((f) => f.kind === 'contact_email'))
    if (!r.ok || !sure) {
      await note(c, 'playbook_told', 'refused', about)
      return r.ok ? c.json(CONFIRM, 409) : r.res
    }
    await note(c, 'playbook_told', 'asked', about)
    const refused = await noted(c, 'playbook_told', about, async () => {
      const value: AdminPlaybookTold['refused'] = []
      for (const [index, fact] of r.data.facts.entries()) {
        const told = await deps.playbook.add({ subject: key, ...fact }, { who: c.get('admin')!.email })
        if (!told.ok) value.push({ index, say: told.say })
      }
      return { value, outcome: value.length === r.data.facts.length ? 'refused' : 'done' }
    })
    return c.json({ company: (await adminPlaybookCompany(deps, key))!, refused } satisfies AdminPlaybookTold)
  })
  app.post('/api/admin/playbook/:key/decisions', async (c) => {
    const key = c.req.param('key')
    if (!isCompanyKey(key) || !env.playbook.on) return notFound(c)
    const given = await body(c)
    const action = (given as { decision?: unknown } | null)?.decision === 'approve' ? 'playbook_approved' : 'playbook_declined'
    const about = { site: key }
    const r = read(c, AdminPlaybookDecideInput, given)
    if (!r.ok) {
      await note(c, action, 'refused', about)
      return r.res
    }
    await note(c, action, 'asked', about)
    const how = await noted(c, action, about, async () => {
      const value = await decidePlaybook(deps, key, r.data, c.get('admin')!.email)
      return { value, outcome: value === 'confirm' ? 'refused' : value }
    })
    return how === 'done' ? c.json(await adminPlaybookCompany(deps, key)) : how === 'confirm' ? c.json(CONFIRM, 409) : c.json({ error: 'gone', message: 'That is not there any more. Load the page again.' }, 409)
  })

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

  // ── what happened: the logs and the admin log as one list ──
  app.get('/api/admin/activity', async (c) => {
    const q = read(c, AdminActivityQuery, c.req.query())
    if (!q.ok) return q.res
    const { kind, site, customer, from, until, cursor } = q.data
    const [shown, tried = '', did = ''] = cursor?.split('~') ?? []
    const dot = tried.indexOf('.')
    const about = { ...(site === undefined ? {} : { sites: site }), ...(customer === undefined ? {} : { customer }), limit: LINES + 1 }
    // Nothing newer than the page before: a line written since then would land in the middle of the list.
    const end = Math.min(until ?? Infinity, shown === undefined ? Infinity : Number(shown) + 1)
    const before = end === Infinity ? {} : { until: end }
    const actions = ADMIN_ACTIONS.filter((k) => !kind || kind.includes(k))
    const [trouble, own] = await Promise.all([
      admin.trouble({ ...about, ...before, kinds: ADMIN_LOG_KINDS.filter((k) => !kind || kind.includes(k)), since: from ?? Date.now() - LOG_DAYS * DAY, ...(tried ? { before: { at: Number(tried.slice(0, dot)), id: tried.slice(dot + 1) } } : {}) }),
      actions.length ? admin.listAdminLog({ ...about, ...before, actions, ...(from === undefined ? {} : { since: from }), ...(did ? { before: Number(did) } : {}) }) : [],
    ])
    const rows: AdminActivity['rows'] = []
    let [t, a] = [0, 0]
    while (rows.length < LINES && (t < trouble.length || a < own.length)) {
      if (a >= own.length || (t < trouble.length && trouble[t]!.at >= own[a]!.at)) rows.push({ log: 'trouble', ...toLogRow(trouble[t++]!) })
      else {
        const row = own[a++] as AdminActionRow
        rows.push({ log: 'admin', ...row, ...(row.site && row.action.startsWith('playbook_') ? { siteName: companyName(row.site) } : {}) })
      }
    }
    const more = t < trouble.length || a < own.length
    const [lastTrouble, lastOwn] = [trouble[t - 1], own[a - 1]]
    const errors = Object.entries(errorsSince(Date.now() - HOUR)).map(([message, n]) => ({ message, n })).sort((x, y) => y.n - x.n)
    return c.json({ rows, next: more ? `${rows.at(-1)!.at}~${lastTrouble ? `${lastTrouble.at}.${lastTrouble.id}` : tried}~${lastOwn?.id ?? did}` : null, errors } satisfies AdminActivity)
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
