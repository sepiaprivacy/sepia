// The HTTP API: every route in contracts ROUTES. Stateless — sessions live in Postgres (Better Auth), work in pg-boss —
// so any number of instances can run behind a load balancer.

import { randomUUID } from 'node:crypto'
import { getConnInfo } from '@hono/node-server/conninfo'
import { AddEmailInput, AuthorizeInput, DevReplyInput, LISTING_ANSWERS, PROFILE_HEADER, ProfileInput, PushTokenInput, RequestAnswerInput, ResolveTaskInput } from '@sepia/contracts'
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
import { applyListingTaskAnswer, peopleSearchRoutes, wakeAgentIfDue } from './people-search.ts'
import { profileScope, type Vars } from './tenancy.ts'
import { waitlistRoutes } from './waitlist.ts'
import { answerStartsWork, applyRequestAnswer, applyTaskAnswer, workRefusal } from './answers.ts'
import { advance, approveFirstLetters, OnboardingError } from './onboarding.ts'
import { AuthorizationError, signAuthorization, withdrawn, WITHDRAWN } from './authorization.ts'
import { acceptsAnswer, cardContext, cardRoutes, presentTask } from './cards.ts'
import { addEmail, profileRoutes, requireAuthorization, saveProfile } from './profile.ts'
import { sharedViewRoutes } from './shared-view.ts'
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

  // Lands on its own small page, signed in or not: the link is often opened on another device, and a customer who
  // finished setup long ago must not be dropped into onboarding.
  app.get('/api/emails/confirm', async (c) => {
    const confirmed = await store.confirmEmailToken(c.req.query('token') ?? '')
    if (!confirmed) return c.redirect(`${env.appUrl}/email-confirmed?status=invalid`)
    await store.addEvent(confirmed.userId, { actor: 'user', kind: 'email_confirmed', ref: null, summary: 'You confirmed an email address.' })
    await advance(deps, confirmed.userId)
    return c.redirect(`${env.appUrl}/email-confirmed?status=ok`)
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
  sharedViewRoutes(app, deps)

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
  // Withdrawn authorization: every route that would start work in the person's name refuses.
  app.use('/api/*', requireAuthorization(deps))

  profileRoutes(app, deps, input, { clientIp })
  cardRoutes(app, deps)
  householdRoutes(app, deps, input)
  accountRoutes(app, deps, input, { onLocalUserDeleted: () => (localReady = null) })
  peopleSearchRoutes(app, deps, input)
  billingRoutes(app, deps)
  marketingRoutes(app, deps, input)

  // Customer routes below act on c.get('profileId') only: the caller's own profile or a dependent they manage.

  app.get('/api/me', async (c) => {
    const profileId = c.get('profileId')
    await advance(deps, profileId)
    return c.json(await me(c))
  })

  app.post('/api/onboarding/profile', async (c) => {
    const profileId = c.get('profileId')
    await saveProfile(deps, profileId, await input(c, ProfileInput))
    await advance(deps, profileId)
    return c.json(await me(c))
  })

  app.post('/api/onboarding/emails', async (c) => {
    const profileId = c.get('profileId')
    const { address } = await input(c, AddEmailInput)
    await addEmail(deps, c.get('userId'), profileId, address)
    await advance(deps, profileId)
    return c.json(await me(c))
  })

  app.post('/api/onboarding/authorize', async (c) => {
    const userId = c.get('userId')
    const profileId = c.get('profileId')
    const { signedName, textHash } = await input(c, AuthorizeInput)
    try {
      await signAuthorization(deps, { userId, profileId, signedName, textHash, ip: clientIp(c), userAgent: c.req.header('user-agent') ?? null })
    } catch (err) {
      if (err instanceof AuthorizationError) return c.json(err.code === 'authorization_changed' ? { error: err.code, message: err.message } : { error: err.message }, err.status)
      throw err
    }
    await advance(deps, profileId)
    // Listings confirmed during the free audit were waiting for this signature.
    await wakeAgentIfDue(deps, profileId)
    return c.json(await me(c))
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
    const stored = await store.getTask(profileId, c.req.param('id'))
    if (!stored) return c.json({ error: 'not_found' }, 404)
    if (stored.status !== 'open') return c.json(stored)
    if (stored.kind === 'approve_first_letters') {
      await approveFirstLetters(deps, profileId)
      return c.json((await store.getTask(profileId, stored.id))!)
    }
    // The card as the person saw it: its choices (cards.ts) and the message it is about.
    const task = await presentTask(deps, profileId, stored, await cardContext(deps, profileId))
    if (!acceptsAnswer(task, answer ?? null) && !stored.options.includes(answer ?? '')) return c.json({ error: 'invalid_input', message: 'That is not one of the choices on this card.' }, 400)
    // Some answers start work in the person's name, here and now, outside an agent turn: a letter to the broker, or
    // an opt-out for a listing. They are refused while Sepia may not act, and the card stays open. Answers that only
    // close or record are always taken.
    if (stored.kind === 'confirm_listing' && answer === LISTING_ANSWERS.yes && withdrawn(deps, await store.getCustomer(profileId))) return c.json(WITHDRAWN, 409)
    if (await answerStartsWork(deps, profileId, task, answer ?? null)) {
      const refusal = await workRefusal(deps, profileId)
      if (refusal) return c.json(refusal, 409)
    }
    // Claimed in one statement: the same answer posted twice is applied once. Whoever loses gets the card as it is.
    const done = await store.resolveTask(profileId, task.id, answer ?? null)
    if (!done) return c.json((await store.getTask(profileId, stored.id)) ?? stored)
    await store.addEvent(profileId, { actor: 'user', kind: 'task_resolved', ref: task.ref, summary: `You answered: ${task.title}`, data: { taskId: task.id, answer: answer ?? null } })
    // People-search tasks belong to a listing ("Is this you?", a hand-off): applied there. Others: letters' answers.
    if (!(await applyListingTaskAnswer(deps, profileId, done.id, answer ?? null))) await applyTaskAnswer(deps, profileId, task, answer ?? null)
    await deps.jobs.enqueueTurn(profileId, { type: 'task_resolved', taskId: task.id })
    return c.json(done)
  })

  // From the request page: an answer that reached the person some other way, or a complaint they filed themselves.
  // Only what views.ts lists in RequestDetail.answers is accepted, and none of it sends anything.
  app.post('/api/requests/:ref/answer', async (c) => {
    const profileId = c.get('profileId')
    const ref = c.req.param('ref')
    const { answer } = await input(c, RequestAnswerInput)
    if (!(await store.getRequest(profileId, ref))) return c.json({ error: 'not_found' }, 404)
    if (!(await applyRequestAnswer(deps, profileId, ref, answer))) return c.json({ error: 'invalid_input', message: 'That cannot be recorded for this request now.' }, 400)
    return c.json((await buildRequestDetail(deps, profileId, ref))!)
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

  // A phone belongs to the login, not to whichever profile was open: it is told about every profile that login
  // manages (push.ts). Signing out takes the phone off again.
  app.post('/api/push-token', async (c) => {
    const { token, platform } = await input(c, PushTokenInput)
    await store.addPushToken(c.get('userId'), token, platform)
    return c.json({ ok: true })
  })

  app.post('/api/push-token/remove', async (c) => {
    const { token } = await input(c, PushTokenInput.pick({ token: true }))
    // Only the caller's own phone: a token is not a secret between accounts on one device.
    await store.removePushToken(c.get('userId'), token)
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
