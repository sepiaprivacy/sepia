// The HTTP API: every route in contracts ROUTES. Stateless — sessions live in Postgres (Better Auth), work in pg-boss —
// so any number of instances can run behind a load balancer.

import { randomUUID } from 'node:crypto'
import { getConnInfo } from '@hono/node-server/conninfo'
import { AddEmailInput, AuthorizeInput, DevReplyInput, EmailLettersInput, PROFILE_HEADER, ProfileInput, PushTokenInput, ResolveTaskInput } from '@sepia/contracts'
import type { Authorization } from '@sepia/db'
import { LAWS } from '@sepia/core'
import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { accountRoutes } from './account.ts'
import { billingRoutes, billingWebhookRoute } from './billing.ts'
import { EXPO_DEV_ORIGINS } from './auth.ts'
import { buildDevReply, handleInbound } from './inbound.ts'
import { handleMailEvent } from './mail-events.ts'
import { handleMarketingMailEvent, isMarketingStream, marketingPublicRoutes, marketingRoutes } from './marketing.ts'
import { WebhookError } from '@sepia/mail'
import { householdErrorResponse, householdRoutes } from './household.ts'
import { applyListingTaskAnswer, peopleSearchRoutes } from './people-search.ts'
import { profileScope, type Vars } from './tenancy.ts'
import { waitlistRoutes } from './waitlist.ts'
import { applyTaskAnswer } from './answers.ts'
import { complaintRoutes } from './complaints.ts'
import { mailboxRoutes } from './mailbox.ts'
import { advance, approveFirstLetters, AUTHORIZATION_VERSION, letterPreview, OnboardingError, sendEmailConfirmation } from './onboarding.ts'
import { buildDashboard, buildMe, buildRequestDetail } from './views.ts'
import { ensureLocalUser, LOCAL_USER_ID, type Deps } from './wiring.ts'

interface Parser<T> {
  safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } }
}

async function input<T>(c: Context, schema: Parser<T>): Promise<T> {
  const text = await c.req.text()
  let json: unknown = {}
  if (text.trim()) {
    try {
      json = JSON.parse(text)
    } catch {
      throw new HTTPException(400, { res: c.json({ error: 'invalid_json' }, 400) })
    }
  }
  const r = schema.safeParse(json)
  if (!r.success) throw new HTTPException(400, { res: c.json({ error: 'invalid_input', issues: r.error.issues }, 400) })
  return r.data
}

const MAX_KNOWN_EMAILS = 10
const normName = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

export function clientIp(c: Context): string | null {
  const xff = c.req.header('x-forwarded-for')
  if (xff) return xff.split(',')[0]!.trim() || null
  try {
    return getConnInfo(c).remote.address ?? null
  } catch {
    return null
  }
}

export function allowedOrigin(deps: Deps, origin: string): boolean {
  if (!origin) return false
  if (origin === deps.env.appUrl) return true
  if (deps.env.mode === 'cloud') return false
  return EXPO_DEV_ORIGINS.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+):(8081|19000|19006)$/.test(origin)
}

export function createApp(deps: Deps) {
  const { env, store, log } = deps
  const app = new Hono<Vars>()
  let localReady: Promise<void> | null = null
  /** Me for the acting profile; `user` is always the signed-in login. */
  const me = (c: Context<Vars>) => buildMe(deps, c.get('userId'), c.get('profileId'))

  // ── cross-cutting ──
  app.use('*', async (c, next) => {
    const reqId = c.req.header('x-request-id') ?? randomUUID()
    c.set('reqId', reqId)
    const t0 = performance.now()
    await next()
    c.header('x-request-id', reqId)
    // Paths only, and no profile ids in them (a deleted dependent's id must not live on in logs).
    const path = c.req.path.startsWith('/api/emails/confirm') ? '/api/emails/confirm' : c.req.path.replace(/^(\/api\/household\/(?:members|invites)\/)(?!accept$)[^/]+/, '$1:profileId')
    log.info('http', { reqId, method: c.req.method, path, status: c.res.status, ms: Math.round(performance.now() - t0) })
  })
  const appCors = cors({
    origin: (origin) => (allowedOrigin(deps, origin) ? origin : null),
    credentials: true,
    allowHeaders: ['Content-Type', 'Authorization', 'expo-origin', 'x-request-id', PROFILE_HEADER],
    allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    exposeHeaders: ['set-auth-token', 'x-request-id', 'content-disposition'],
    maxAge: 600,
  })
  // The waitlist is called from the marketing site (SITE_ORIGIN) as well as the app, without credentials.
  const waitlistOrigin = (origin: string) => env.siteOrigins.includes(origin) || allowedOrigin(deps, origin)
  const waitlistCors = cors({ origin: (origin) => (waitlistOrigin(origin) ? origin : null), allowHeaders: ['Content-Type'], allowMethods: ['GET', 'POST', 'OPTIONS'], maxAge: 600 })
  app.use('/api/*', (c, next) => (c.req.path === '/api/waitlist' || c.req.path.startsWith('/api/waitlist/') ? waitlistCors(c, next) : appCors(c, next)))
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse()
    if (err instanceof OnboardingError) return c.json({ error: err.message }, err.status)
    const household = householdErrorResponse(c, err)
    if (household) return household
    log.error('unhandled', { reqId: c.get('reqId'), err })
    return c.json({ error: 'internal_error' }, 500)
  })
  app.notFound((c) => c.json({ error: 'not_found' }, 404))

  // ── public ──
  app.get('/api/health', async (c) => {
    let db = false
    try {
      await deps.db.$client`select 1`
      db = true
    } catch {
      // reported below
    }
    return c.json({ ok: db, mode: env.mode, db, time: Date.now() }, db ? 200 : 503)
  })

  if (deps.auth) {
    const auth = deps.auth
    app.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw))
  }

  app.get('/api/emails/confirm', async (c) => {
    const confirmed = await store.confirmEmailToken(c.req.query('token') ?? '')
    if (!confirmed) return c.redirect(`${env.appUrl}/onboarding?email=invalid`)
    await store.addEvent(confirmed.userId, { actor: 'user', kind: 'email_confirmed', ref: null, summary: 'You confirmed an email address.' })
    await advance(deps, confirmed.userId)
    return c.redirect(`${env.appUrl}/onboarding?email=confirmed`)
  })

  app.post('/api/inbound/ses', async (c) => {
    if (!deps.mail.parseWebhook) return c.json({ error: 'not_found' }, 404)
    const text = await c.req.text()
    let body: unknown = text
    try {
      body = JSON.parse(text)
    } catch {
      // drivers may accept raw bodies
    }
    const sns = body as { Type?: string; SubscribeURL?: string; TopicArn?: string } | null
    if (sns?.Type === 'SubscriptionConfirmation') {
      const url = sns.SubscribeURL ? new URL(sns.SubscribeURL) : null
      const topicOk = env.sesTopicArn ? sns.TopicArn === env.sesTopicArn : env.mode !== 'cloud'
      if (!url || url.protocol !== 'https:' || !/^sns\.[a-z0-9-]+\.amazonaws\.com$/.test(url.hostname) || !topicOk) return c.json({ error: 'rejected' }, 400)
      await fetch(url)
      log.info('sns subscription confirmed', { topic: sns.TopicArn })
      return c.json({ ok: true })
    }
    const headers: Record<string, string> = {}
    c.req.raw.headers.forEach((v, k) => (headers[k] = v))
    const mails = await deps.mail.parseWebhook(body, headers)
    let stored = 0
    for (const mail of mails) if ((await handleInbound(deps, mail)).status === 'stored') stored++
    return c.json({ ok: true, received: mails.length, stored })
  })

  // Postmark bounce / complaint / delivery webhooks. Authenticated by the event source (Basic auth or token header
  // against POSTMARK_WEBHOOK_SECRET); events are matched to letters in mail-events.ts. 200 for anything handled or
  // deliberately ignored, so Postmark retries only real failures.
  app.post('/api/mail/postmark', async (c) => {
    if (!deps.mailEvents) return c.json({ error: 'not_found' }, 404)
    const headers: Record<string, string> = {}
    c.req.raw.headers.forEach((v, k) => (headers[k] = v))
    let events
    try {
      events = deps.mailEvents.parse(await c.req.text(), headers)
    } catch (err) {
      if (err instanceof WebhookError) {
        if (err.status === 401) log.warn('postmark webhook rejected: not authenticated', { reqId: c.get('reqId') })
        return c.json({ error: err.status === 401 ? 'unauthorized' : 'invalid_webhook' }, err.status)
      }
      throw err
    }
    const outcomes = []
    // The broadcast stream (marketing) is handled apart: it never touches letters or requests, and SubscriptionChange
    // from any other stream changes nothing.
    for (const event of events) {
      if (isMarketingStream(deps, event.stream)) outcomes.push((await handleMarketingMailEvent(deps, event)).status)
      else if (event.type === 'subscription') outcomes.push('ignored')
      else outcomes.push((await handleMailEvent(deps, event)).status)
    }
    return c.json({ ok: true, received: events.length, outcomes })
  })

  billingWebhookRoute(app, deps)
  marketingPublicRoutes(app, deps)
  waitlistRoutes(app, deps, { originAllowed: waitlistOrigin, clientIp })

  // ── signed in (self: the implicit local user), then scoped to exactly one profile (tenancy.ts) ──
  app.use('/api/*', async (c, next) => {
    if (env.mode === 'self') {
      localReady ??= ensureLocalUser(deps)
      await localReady
      c.set('userId', LOCAL_USER_ID)
      return next()
    }
    const session = await deps.auth!.api.getSession({ headers: c.req.raw.headers })
    if (!session) return c.json({ error: 'unauthorized' }, 401)
    c.set('userId', session.user.id)
    return next()
  })
  app.use('/api/*', profileScope(store))

  householdRoutes(app, deps, input)
  accountRoutes(app, deps, input, { onLocalUserDeleted: () => (localReady = null) })
  peopleSearchRoutes(app, deps, input)
  billingRoutes(app, deps)
  marketingRoutes(app, deps, input)
  complaintRoutes(app, deps)
  mailboxRoutes(app, deps)

  // Customer routes below act on c.get('profileId') only: the caller's own profile or a dependent they manage.

  app.get('/api/me', async (c) => {
    const profileId = c.get('profileId')
    await advance(deps, profileId)
    return c.json(await me(c))
  })

  app.post('/api/onboarding/profile', async (c) => {
    const profileId = c.get('profileId')
    const p = await input(c, ProfileInput)
    if (!(p.jurisdiction in LAWS)) return c.json({ error: 'invalid_input', issues: [{ path: ['jurisdiction'], message: 'Unknown jurisdiction' }] }, 400)
    await store.ensureCustomer(profileId)
    await store.updateCustomer(profileId, {
      legalName: p.legalName.trim(),
      jurisdiction: p.jurisdiction,
      city: p.city ?? null,
      region: p.region ?? null,
      country: p.country ?? null,
      phone: p.phone ?? null,
    })
    await store.addEvent(profileId, { actor: 'user', kind: 'profile_saved', ref: null, summary: 'You saved your profile.' })
    // The sign-in email is already proven (the magic link was opened), so it is the first known email, confirmed.
    // It is not put into letters: no broker is told it unless the person switches that on for this address.
    const user = deps.env.mode === 'self' ? null : await store.getUser(profileId)
    if (user?.email) {
      const { token } = await store.addKnownEmail(profileId, user.email, { letters: false })
      if (token) await store.confirmEmailToken(token)
    }
    await advance(deps, profileId)
    return c.json(await me(c))
  })

  app.post('/api/onboarding/emails', async (c) => {
    const profileId = c.get('profileId')
    const { address, letters } = await input(c, AddEmailInput)
    const customer = await store.ensureCustomer(profileId)
    const exists = customer.knownEmails.some((e) => e.address.toLowerCase() === address.toLowerCase())
    if (!exists && customer.knownEmails.length >= MAX_KNOWN_EMAILS) return c.json({ error: `At most ${MAX_KNOWN_EMAILS} addresses` }, 400)
    // An address added here is one brokers may hold: it goes into letters unless the person says otherwise.
    if (exists && letters !== undefined) await store.setEmailLetters(profileId, address, letters)
    await sendEmailConfirmation(deps, profileId, address, { letters: letters ?? true })
    await advance(deps, profileId)
    return c.json(await me(c))
  })

  // Which addresses letters list. The sign-in address starts off; any address can be switched either way.
  app.post('/api/onboarding/emails/letters', async (c) => {
    const profileId = c.get('profileId')
    const { address, letters } = await input(c, EmailLettersInput)
    if (!(await store.setEmailLetters(profileId, address, letters))) return c.json({ error: 'not_found' }, 404)
    await store.addEvent(profileId, { actor: 'user', kind: 'email_letters_set', ref: null, summary: letters ? 'You chose to list an email address in letters to brokers.' : 'You took an email address out of letters to brokers. Letters already sent cannot be recalled.' })
    return c.json(await me(c))
  })

  app.post('/api/onboarding/authorize', async (c) => {
    const userId = c.get('userId')
    const profileId = c.get('profileId')
    if (env.mode === 'self') return c.json({ error: 'No authorization is needed when you run Sepia yourself' }, 409)
    const { signedName } = await input(c, AuthorizeInput)
    const customer = await store.ensureCustomer(profileId)
    if (!customer.legalName) throw new OnboardingError('Finish the "profile" step first')
    const base = { signedName: signedName.trim(), signedAt: Date.now(), ip: clientIp(c), userAgent: c.req.header('user-agent') ?? null, version: AUTHORIZATION_VERSION }
    let authorization: Authorization
    if (profileId === userId) {
      // An adult signs their own authorization, with their own legal name.
      if (normName(signedName) !== normName(customer.legalName)) throw new OnboardingError('Sign with your legal name as it appears on your profile', 400)
      authorization = base
    } else {
      // A dependent (profileScope already proved the caller manages it): the guardian signs with their own legal name.
      const guardian = await store.getCustomer(userId)
      if (!guardian?.legalName) throw new OnboardingError('Add your own legal name (your "profile" step) first: you sign as their guardian')
      if (normName(signedName) !== normName(guardian.legalName)) throw new OnboardingError('Sign with your own legal name: you sign on their behalf', 400)
      const relationship = (await store.membershipOf(profileId))?.relationship
      authorization = { ...base, onBehalfOf: customer.legalName, signedByUserId: userId, ...(relationship ? { relationship } : {}) }
    }
    await store.updateCustomer(profileId, { authorization })
    await store.addEvent(profileId, {
      actor: 'user',
      kind: 'authorized',
      ref: null,
      summary: profileId === userId ? `You signed the authorization (version ${AUTHORIZATION_VERSION}).` : `Signed by a guardian on this person's behalf (version ${AUTHORIZATION_VERSION}).`,
      ...(profileId === userId ? {} : { data: { signedByUserId: userId } }),
    })
    await advance(deps, profileId)
    return c.json(await me(c))
  })

  // The first letter as it will be sent, and who the first day's letters go to: what the approval screen shows.
  app.get('/api/onboarding/letter-preview', async (c) => {
    return c.json(await letterPreview(deps, c.get('profileId')))
  })

  app.post('/api/onboarding/approve', async (c) => {
    const profileId = c.get('profileId')
    await advance(deps, profileId)
    await approveFirstLetters(deps, profileId)
    return c.json(await me(c))
  })

  app.get('/api/dashboard', async (c) => c.json(await buildDashboard(deps, c.get('profileId'))))

  app.get('/api/requests/:ref', async (c) => {
    const detail = await buildRequestDetail(deps, c.get('profileId'), c.req.param('ref'))
    return detail ? c.json(detail) : c.json({ error: 'not_found' }, 404)
  })

  app.get('/api/requests/:ref/form-runs/:id/screenshot', async (c) => {
    const run = await store.getFormRun(c.get('profileId'), c.req.param('id'))
    if (!run || run.ref !== c.req.param('ref') || !run.screenshotKey) return c.json({ error: 'not_found' }, 404)
    const png = await store.readFile(run.screenshotKey)
    if (!png) return c.json({ error: 'not_found' }, 404)
    return c.body(new Uint8Array(png), 200, { 'content-type': 'image/png', 'cache-control': 'private, max-age=3600' })
  })

  app.post('/api/tasks/:id/resolve', async (c) => {
    const profileId = c.get('profileId')
    const { answer } = await input(c, ResolveTaskInput)
    const task = await store.getTask(profileId, c.req.param('id'))
    if (!task) return c.json({ error: 'not_found' }, 404)
    if (task.status !== 'open') return c.json(task)
    if (task.kind === 'approve_first_letters') {
      await approveFirstLetters(deps, profileId)
      return c.json((await store.getTask(profileId, task.id))!)
    }
    const done = (await store.resolveTask(profileId, task.id, answer ?? null))!
    await store.addEvent(profileId, { actor: 'user', kind: 'task_resolved', ref: task.ref, summary: `You answered: ${task.title}`, data: { taskId: task.id, answer: answer ?? null } })
    // People-search tasks belong to a listing ("Is this you?", a hand-off): applied there. Others: letters' answers.
    if (!(await applyListingTaskAnswer(deps, profileId, done.id, answer ?? null))) await applyTaskAnswer(deps, profileId, done, answer ?? null)
    await deps.jobs.enqueueTurn(profileId, { type: 'task_resolved', taskId: task.id })
    return c.json(done)
  })

  app.post('/api/agent/pause', async (c) => {
    const profileId = c.get('profileId')
    const customer = await store.ensureCustomer(profileId)
    if (customer.status !== 'paused') {
      await store.updateCustomer(profileId, { status: 'paused' })
      await store.addEvent(profileId, { actor: 'user', kind: 'paused', ref: null, summary: 'You paused your agent.' })
    }
    return c.json(await me(c))
  })

  app.post('/api/agent/resume', async (c) => {
    const profileId = c.get('profileId')
    const customer = await store.ensureCustomer(profileId)
    if (customer.status === 'paused') {
      await store.updateCustomer(profileId, { status: customer.firstLettersApprovedAt ? 'active' : 'onboarding' })
      await store.addEvent(profileId, { actor: 'user', kind: 'resumed', ref: null, summary: 'You resumed your agent.' })
      if (customer.firstLettersApprovedAt) await deps.jobs.enqueueTurn(profileId, { type: 'user', note: 'resumed' })
    }
    return c.json(await me(c))
  })

  app.post('/api/agent/run', async (c) => {
    if (env.mode === 'cloud') return c.json({ error: 'forbidden' }, 403)
    const profileId = c.get('profileId')
    const jobId = await deps.jobs.enqueueTurn(profileId, { type: 'user', note: 'run now' })
    return c.json({ queued: true, jobId })
  })

  app.post('/api/push-token', async (c) => {
    const { token, platform } = await input(c, PushTokenInput)
    await store.addPushToken(c.get('profileId'), token, platform)
    return c.json({ ok: true })
  })

  app.post('/api/dev/reply', async (c) => {
    if (env.mode !== 'dev') return c.json({ error: 'not_found' }, 404)
    const profileId = c.get('profileId')
    const body = await input(c, DevReplyInput)
    const mail = await buildDevReply(deps, profileId, { ref: body.ref, text: body.text, ...(body.from ? { from: body.from } : {}) })
    if (!mail) return c.json({ error: 'not_found' }, 404)
    return c.json(await handleInbound(deps, mail))
  })

  return app
}

export type App = ReturnType<typeof createApp>
