// The HTTP API: every route in contracts ROUTES. Stateless — sessions live in Postgres (Better Auth), work in pg-boss —
// so any number of instances can run behind a load balancer.

import { randomUUID } from 'node:crypto'
import { getConnInfo } from '@hono/node-server/conninfo'
import { AddEmailInput, AuthorizeInput, DevReplyInput, ProfileInput, PushTokenInput, ResolveTaskInput } from '@brokerhub/contracts'
import { LAWS } from '@brokerhub/core'
import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { EXPO_DEV_ORIGINS } from './auth.ts'
import { buildDevReply, handleInbound } from './inbound.ts'
import { applyTaskAnswer } from './answers.ts'
import { advance, approveFirstLetters, AUTHORIZATION_VERSION, OnboardingError, sendEmailConfirmation } from './onboarding.ts'
import { buildDashboard, buildMe, buildRequestDetail } from './views.ts'
import { ensureLocalUser, LOCAL_USER_ID, type Deps } from './wiring.ts'

type Vars = { Variables: { userId: string; reqId: string } }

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

function clientIp(c: Context): string | null {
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

  // ── cross-cutting ──
  app.use('*', async (c, next) => {
    const reqId = c.req.header('x-request-id') ?? randomUUID()
    c.set('reqId', reqId)
    const t0 = performance.now()
    await next()
    c.header('x-request-id', reqId)
    const path = c.req.path.startsWith('/api/emails/confirm') ? '/api/emails/confirm' : c.req.path
    log.info('http', { reqId, method: c.req.method, path, status: c.res.status, ms: Math.round(performance.now() - t0) })
  })
  app.use(
    '/api/*',
    cors({
      origin: (origin) => (allowedOrigin(deps, origin) ? origin : null),
      credentials: true,
      allowHeaders: ['Content-Type', 'Authorization', 'expo-origin', 'x-request-id'],
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      exposeHeaders: ['set-auth-token', 'x-request-id'],
      maxAge: 600,
    }),
  )
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse()
    if (err instanceof OnboardingError) return c.json({ error: err.message }, err.status)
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

  // ── signed in (self: the implicit local user) ──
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

  app.get('/api/me', async (c) => {
    const userId = c.get('userId')
    await advance(deps, userId)
    return c.json(await buildMe(deps, userId))
  })

  app.post('/api/onboarding/profile', async (c) => {
    const userId = c.get('userId')
    const p = await input(c, ProfileInput)
    if (!(p.jurisdiction in LAWS)) return c.json({ error: 'invalid_input', issues: [{ path: ['jurisdiction'], message: 'Unknown jurisdiction' }] }, 400)
    await store.ensureCustomer(userId)
    await store.updateCustomer(userId, {
      legalName: p.legalName.trim(),
      jurisdiction: p.jurisdiction,
      city: p.city ?? null,
      region: p.region ?? null,
      country: p.country ?? null,
      phone: p.phone ?? null,
    })
    await store.addEvent(userId, { actor: 'user', kind: 'profile_saved', ref: null, summary: 'You saved your profile.' })
    // The sign-in email is already proven (the magic link was opened), so it is the first known email, confirmed.
    const user = deps.env.mode === 'self' ? null : await store.getUser(userId)
    if (user?.email) {
      const { token } = await store.addKnownEmail(userId, user.email)
      if (token) await store.confirmEmailToken(token)
    }
    await advance(deps, userId)
    return c.json(await buildMe(deps, userId))
  })

  app.post('/api/onboarding/emails', async (c) => {
    const userId = c.get('userId')
    const { address } = await input(c, AddEmailInput)
    const customer = await store.ensureCustomer(userId)
    const exists = customer.knownEmails.some((e) => e.address.toLowerCase() === address.toLowerCase())
    if (!exists && customer.knownEmails.length >= MAX_KNOWN_EMAILS) return c.json({ error: `At most ${MAX_KNOWN_EMAILS} addresses` }, 400)
    await sendEmailConfirmation(deps, userId, address)
    await advance(deps, userId)
    return c.json(await buildMe(deps, userId))
  })

  app.post('/api/onboarding/authorize', async (c) => {
    const userId = c.get('userId')
    if (env.mode === 'self') return c.json({ error: 'No authorization is needed when you run Broker Hub yourself' }, 409)
    const { signedName } = await input(c, AuthorizeInput)
    const customer = await store.ensureCustomer(userId)
    if (!customer.legalName) throw new OnboardingError('Finish the "profile" step first')
    if (normName(signedName) !== normName(customer.legalName)) throw new OnboardingError('Sign with your legal name as it appears on your profile', 400)
    await store.updateCustomer(userId, {
      authorization: { signedName: signedName.trim(), signedAt: Date.now(), ip: clientIp(c), userAgent: c.req.header('user-agent') ?? null, version: AUTHORIZATION_VERSION },
    })
    await store.addEvent(userId, { actor: 'user', kind: 'authorized', ref: null, summary: `You signed the authorization (version ${AUTHORIZATION_VERSION}).` })
    await advance(deps, userId)
    return c.json(await buildMe(deps, userId))
  })

  app.post('/api/onboarding/approve', async (c) => {
    const userId = c.get('userId')
    await advance(deps, userId)
    await approveFirstLetters(deps, userId)
    return c.json(await buildMe(deps, userId))
  })

  app.get('/api/dashboard', async (c) => c.json(await buildDashboard(deps, c.get('userId'))))

  app.get('/api/requests/:ref', async (c) => {
    const detail = await buildRequestDetail(deps, c.get('userId'), c.req.param('ref'))
    return detail ? c.json(detail) : c.json({ error: 'not_found' }, 404)
  })

  app.get('/api/requests/:ref/form-runs/:id/screenshot', async (c) => {
    const run = await store.getFormRun(c.get('userId'), c.req.param('id'))
    if (!run || run.ref !== c.req.param('ref') || !run.screenshotKey) return c.json({ error: 'not_found' }, 404)
    const png = await store.readFile(run.screenshotKey)
    if (!png) return c.json({ error: 'not_found' }, 404)
    return c.body(new Uint8Array(png), 200, { 'content-type': 'image/png', 'cache-control': 'private, max-age=3600' })
  })

  app.post('/api/tasks/:id/resolve', async (c) => {
    const userId = c.get('userId')
    const { answer } = await input(c, ResolveTaskInput)
    const task = await store.getTask(userId, c.req.param('id'))
    if (!task) return c.json({ error: 'not_found' }, 404)
    if (task.status !== 'open') return c.json(task)
    if (task.kind === 'approve_first_letters') {
      await approveFirstLetters(deps, userId)
      return c.json((await store.getTask(userId, task.id))!)
    }
    const done = (await store.resolveTask(userId, task.id, answer ?? null))!
    await store.addEvent(userId, { actor: 'user', kind: 'task_resolved', ref: task.ref, summary: `You answered: ${task.title}`, data: { taskId: task.id, answer: answer ?? null } })
    await applyTaskAnswer(deps, userId, done, answer ?? null)
    await deps.jobs.enqueueTurn(userId, { type: 'task_resolved', taskId: task.id })
    return c.json(done)
  })

  app.post('/api/agent/pause', async (c) => {
    const userId = c.get('userId')
    const customer = await store.ensureCustomer(userId)
    if (customer.status !== 'paused') {
      await store.updateCustomer(userId, { status: 'paused' })
      await store.addEvent(userId, { actor: 'user', kind: 'paused', ref: null, summary: 'You paused your agent.' })
    }
    return c.json(await buildMe(deps, userId))
  })

  app.post('/api/agent/resume', async (c) => {
    const userId = c.get('userId')
    const customer = await store.ensureCustomer(userId)
    if (customer.status === 'paused') {
      await store.updateCustomer(userId, { status: customer.firstLettersApprovedAt ? 'active' : 'onboarding' })
      await store.addEvent(userId, { actor: 'user', kind: 'resumed', ref: null, summary: 'You resumed your agent.' })
      if (customer.firstLettersApprovedAt) await deps.jobs.enqueueTurn(userId, { type: 'user', note: 'resumed' })
    }
    return c.json(await buildMe(deps, userId))
  })

  app.post('/api/agent/run', async (c) => {
    if (env.mode === 'cloud') return c.json({ error: 'forbidden' }, 403)
    const userId = c.get('userId')
    const jobId = await deps.jobs.enqueueTurn(userId, { type: 'user', note: 'run now' })
    return c.json({ queued: true, jobId })
  })

  app.post('/api/push-token', async (c) => {
    const { token, platform } = await input(c, PushTokenInput)
    await store.addPushToken(c.get('userId'), token, platform)
    return c.json({ ok: true })
  })

  app.post('/api/dev/reply', async (c) => {
    if (env.mode !== 'dev') return c.json({ error: 'not_found' }, 404)
    const userId = c.get('userId')
    const body = await input(c, DevReplyInput)
    const mail = await buildDevReply(deps, userId, { ref: body.ref, text: body.text, ...(body.from ? { from: body.from } : {}) })
    if (!mail) return c.json({ error: 'not_found' }, 404)
    return c.json(await handleInbound(deps, mail))
  })

  return app
}

export type App = ReturnType<typeof createApp>
