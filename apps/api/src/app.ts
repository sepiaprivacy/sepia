// The HTTP API: every route in contracts ROUTES. Stateless — sessions live in Postgres (Better Auth), work in pg-boss —
// so any number of instances can run behind a load balancer.

import { randomUUID } from 'node:crypto'
import { getConnInfo } from '@hono/node-server/conninfo'
import { AddEmailInput, AuthorizeInput, DevReplyInput, EmailLettersInput, LISTING_ANSWERS, PasteListingInput, PROFILE_HEADER, ProfileInput, PushTokenInput, RequestAnswerInput, ResolveTaskInput } from '@sepia/contracts'
import { ProfileGoneError } from '@sepia/db'
import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { accessCodeRoutes } from './access-codes.ts'
import { accountRoutes } from './account.ts'
import { adminRoutes } from './admin.ts'
import { billingRoutes, billingWebhookRoute } from './billing.ts'
import { appVersionRoutes, pictureCache } from './app-version.ts'
import { EXPO_DEV_ORIGINS } from './auth.ts'
import { buildDevReply, handleInbound } from './inbound.ts'
import { bodyLimits, tooMany, whenAgain } from './limits.ts'
import { HEARTBEAT } from './ops.ts'
import { localGuard } from './local-guard.ts'
import { handleMailEvent } from './mail-events.ts'
import { mailHealthView } from './mail-health.ts'
import { mailRefused } from './mail-watch.ts'
import { handleMarketingMailEvent, isMarketingStream, marketingPublicRoutes, marketingRoutes } from './marketing.ts'
import { signedInRoutes } from './signed-in.ts'
import { WebhookError } from '@sepia/mail'
import { householdErrorResponse, householdRoutes } from './household.ts'
import { identityRoutes } from './identity.ts'
import { caseChanged } from './case-work.ts'
import { applyWebAnswer } from './investigator.ts'
import { applySearchAnswer, pasteListing } from './case-removal.ts'
import { applyListingTaskAnswer, peopleSearchRoutes, wakeAgentIfDue } from './people-search.ts'
import { profileScope, type Vars } from './tenancy.ts'
import { waitlistRoutes } from './waitlist.ts'
import { AUDIT_ONLY_REFUSAL } from './audit-only.ts'
import { answerStartsWork, applyRequestAnswer, applyTaskAnswer, workRefusal } from './answers.ts'
import { complaintRoutes } from './complaints.ts'
import { mailboxRoutes } from './mailbox.ts'
import { progressRoutes, updatesPublicRoutes } from './progress.ts'
import { isTimeZone } from './time-zone.ts'
import { noticeMailEvent } from './notices.ts'
import { advance, approveFirstLetters, letterPreview, OnboardingError } from './onboarding.ts'
import { AuthorizationError, signAuthorization, startRefusal, STOPPED_BY_PERSON } from './authorization.ts'
import { acceptsAnswer, cardContext, cardRoutes, presentTask } from './cards.ts'
import { addEmail, profileRoutes, requireAuthorization, saveProfile } from './profile.ts'
import { reviewAuthGuard, reviewGuard } from './review.ts'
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
  // self: this computer only. There is no sign-in, so a page served by another device on the network is not the app,
  // and must never be able to drive the API through your browser.
  if (deps.env.mode === 'self') return /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):(8081|19000|19006)$/.test(origin)
  if (EXPO_DEV_ORIGINS.includes(origin)) return true
  // dev only: the app served to a phone from this computer's address on the local network.
  return deps.env.mode === 'dev' && /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+):(8081|19000|19006)$/.test(origin)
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
    const path = c.req.path.startsWith('/api/emails/confirm') ? '/api/emails/confirm' : c.req.path.replace(/^(\/api\/household\/(?:members|invites)\/)(?!accept$)[^/]+/, '$1:profileId').replace(/^(\/api\/admin\/customers\/)[^/]+/, '$1:number')
    log.info('http', { reqId, method: c.req.method, path, status: c.res.status, ms: Math.round(performance.now() - t0) })
  })
  // Nothing the API says is kept by a browser or a phone, unless the route says how long. Without this an iPhone writes
  // each answer, with the request's session cookie, to a plain file (Library/Caches/…/Cache.db) that no sign-out clears.
  // https://developer.apple.com/documentation/foundation/urlcache, https://www.rfc-editor.org/rfc/rfc9111#section-5.2.2.5
  app.use('/api/*', async (c, next) => {
    await next()
    if (!c.res.headers.has('cache-control')) c.header('cache-control', 'no-store')
  })
  app.use('*', bodyLimits)
  const appCors = cors({
    origin: (origin) => (allowedOrigin(deps, origin) ? origin : null),
    credentials: true,
    allowHeaders: ['Content-Type', 'Authorization', 'expo-origin', 'x-request-id', PROFILE_HEADER],
    allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    exposeHeaders: ['x-request-id', 'content-disposition'],
    maxAge: 600,
  })
  // The waitlist is called from the marketing site (SITE_ORIGIN) as well as the app, without credentials.
  const waitlistOrigin = (origin: string) => env.siteOrigins.includes(origin) || allowedOrigin(deps, origin)
  const waitlistCors = cors({ origin: (origin) => (waitlistOrigin(origin) ? origin : null), allowHeaders: ['Content-Type'], allowMethods: ['GET', 'POST', 'OPTIONS'], maxAge: 600 })
  app.use('/api/*', (c, next) => (c.req.path === '/api/waitlist' || c.req.path.startsWith('/api/waitlist/') ? waitlistCors(c, next) : appCors(c, next)))
  // self mode has no sign-in: only this computer's own app, carrying the local token, gets past here (local-guard.ts).
  app.use('/api/*', localGuard(env, (origin) => allowedOrigin(deps, origin)))
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse()
    if (err instanceof OnboardingError) return c.json({ error: err.message }, err.status)
    const household = householdErrorResponse(c, err)
    if (household) return household
    // A request that raced with the account's own deletion: there is nothing left to change.
    if (err instanceof ProfileGoneError) return c.json({ error: 'account_deleted', message: 'This account is being deleted.' }, 410)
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
    // The hosted service: whether our own email goes out. When it does not, the alert email cannot arrive either, so a
    // monitor outside the server is what notices (docs/deploy.md "When something is wrong").
    const email = env.mode === 'cloud' && db ? { email: (await mailRefused(store).catch(() => null)) ? 'refused' : 'ok' } : {}
    // self: also whether the person's own mailbox works, so the start script can say so. `ok` stays about the API.
    return c.json({ ok: db, mode: env.mode, db, time: Date.now(), ...email, ...(env.auditOnly ? { auditOnly: true } : env.mode === 'self' ? { mail: mailHealthView(deps.mailHealth) } : {}) }, db ? 200 : 503)
  })

  appVersionRoutes(app, env)

  if (deps.auth) {
    const auth = deps.auth
    // A sign-in link is an email to an address the caller chose: limited per address and per network address.
    app.post('/api/auth/sign-in/magic-link', async (c, next) => {
      const body = (await c.req.raw.clone().json().catch(() => null)) as { email?: unknown } | null
      if (typeof body?.email !== 'string') return next()
      // The store reviewers' demo account has a key, not a link (review.ts). No email goes out; the app asks for the key.
      if (deps.review.isDemo(body.email)) return c.json({ status: true, key: true })
      const rate = deps.limits.signIn(body.email, clientIp(c))
      if (rate.ok) return next()
      log.warn('sign-in link rate limited', { reqId: c.get('reqId') })
      return tooMany(c, rate, `Too many sign-in links were asked for. ${whenAgain(rate)}`)
    })
    // Signing out ends notifications on that device: what this sign-in registered goes before the session does.
    // (A session that only ran out keeps its devices: push.ts says why.)
    app.post('/api/auth/sign-out', async (c, next) => {
      const session = await auth.api.getSession({ headers: c.req.raw.headers }).catch(() => null)
      if (session) await store.removeSessionPushTokens(session.session.id)
      return next()
    })
    app.use('/api/auth/*', reviewAuthGuard(deps))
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
    const headers: Record<string, string> = {}
    c.req.raw.headers.forEach((v, k) => (headers[k] = v))
    // The driver verifies Amazon's signature on everything, the subscription request included, before acting on it.
    let mails
    try {
      mails = await deps.mail.parseWebhook(body, headers)
    } catch (err) {
      if (err instanceof WebhookError) {
        log.warn('inbound webhook rejected', { reqId: c.get('reqId'), status: err.status })
        return c.json({ error: 'rejected' }, err.status)
      }
      // Amazon now and then delivers a notification twice. The original of a message we handled is deleted (below),
      // so the repeat finds nothing to read. That is not a failure: answering 500 would have Amazon retry for an hour.
      if (deps.inboundCopies && (err as { name?: string } | null)?.name === 'NoSuchKey') {
        log.info('inbound notification repeated: its mail was already handled', { reqId: c.get('reqId') })
        return c.json({ ok: true, received: 0, stored: 0 })
      }
      throw err
    }
    await store.touchHeartbeat(HEARTBEAT.inbound)
    let stored = 0
    for (const mail of mails) if ((await handleInbound(deps, mail)).status === 'stored') stored++
    // Handled (kept under our own key, or deliberately dropped): Amazon's original of it goes now, not in 90 days.
    // A failure above answers 500 instead, Amazon delivers again, and the original is still there to read.
    if (deps.inboundCopies) {
      await deps.inboundCopies.remove(body).catch((err) => log.warn('inbound original not deleted; the bucket expiry will remove it', { reqId: c.get('reqId'), err }))
    }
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
    await store.touchHeartbeat(HEARTBEAT.delivery)
    const outcomes = []
    // The broadcast stream (marketing) is handled apart: it never touches letters or requests, and SubscriptionChange
    // from any other stream changes nothing.
    for (const event of events) {
      if (isMarketingStream(deps, event.stream)) outcomes.push((await handleMarketingMailEvent(deps, event)).status)
      else if (event.type === 'subscription') outcomes.push('ignored')
      else if (await noticeMailEvent(deps, event)) outcomes.push('recorded')
      else outcomes.push((await handleMailEvent(deps, event)).status)
    }
    return c.json({ ok: true, received: events.length, outcomes })
  })

  billingWebhookRoute(app, deps)
  marketingPublicRoutes(app, deps)
  updatesPublicRoutes(app, deps)
  waitlistRoutes(app, deps, { originAllowed: waitlistOrigin, clientIp })
  sharedViewRoutes(app, deps)

  // The admin panel has its own check of who asks, and answers everybody else like a path that does not exist.
  adminRoutes(app, deps, { originAllowed: (origin) => allowedOrigin(deps, origin) })

  // ── signed in (self: the implicit local user), then scoped to exactly one profile (tenancy.ts) ──
  app.use('/api/*', async (c, next) => {
    // A browser names the page a request comes from. One from a page that is not the app is refused, in every mode:
    // nothing but the app (and native clients, which send no Origin) has any business on these routes.
    const origin = c.req.header('origin')
    if (origin && !allowedOrigin(deps, origin)) return c.json({ error: 'forbidden_origin' }, 403)
    if (env.mode === 'self') {
      localReady ??= ensureLocalUser(deps)
      await localReady
      c.set('userId', LOCAL_USER_ID)
      return next()
    }
    const session = await deps.auth!.api.getSession({ headers: c.req.raw.headers })
    if (!session) return c.json({ error: 'unauthorized' }, 401)
    c.set('userId', session.user.id)
    c.set('sessionId', session.session.id)
    return next()
  })
  app.use('/api/*', reviewGuard(deps))
  app.use('/api/*', profileScope(store))
  // Scans per login per day, over every profile it manages (cloud only, like the per-profile limit in people-search.ts).
  app.post('/api/people-search/scan', async (c, next) => {
    if (env.mode !== 'cloud') return next()
    const rate = deps.limits.scan(c.get('userId'))
    return rate.ok ? next() : tooMany(c, rate, 'You have started several scans today. Try again tomorrow.')
  })
  // Withdrawn authorization: every route that would start work in the person's name refuses.
  app.use('/api/*', requireAuthorization(deps))

  profileRoutes(app, deps, input, { clientIp })
  cardRoutes(app, deps)
  householdRoutes(app, deps, input)
  accountRoutes(app, deps, input, { onLocalUserDeleted: () => (localReady = null) })
  peopleSearchRoutes(app, deps, input)
  identityRoutes(app, deps, input)
  billingRoutes(app, deps)
  accessCodeRoutes(app, deps, input, { clientIp })
  marketingRoutes(app, deps, input)
  complaintRoutes(app, deps)
  mailboxRoutes(app, deps)
  progressRoutes(app, deps)
  signedInRoutes(app, deps, input)

  // Customer routes below act on c.get('profileId') only: the caller's own profile or a dependent they manage.

  app.get('/api/me', async (c) => {
    const profileId = c.get('profileId')
    // The app says which time zone it is in, so email comes in the person's own morning. A query, not a header: an
    // older API ignores it, and no browser has to ask first.
    const tz = c.req.query('tz')
    if (tz && isTimeZone(tz)) await store.setTimeZone(c.get('userId'), tz)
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
    const { address, letters } = await input(c, AddEmailInput)
    const customer = await store.ensureCustomer(profileId)
    const known = customer.knownEmails.find((e) => e.address.toLowerCase() === address.toLowerCase())
    // An address added here is one brokers may hold: it goes into letters unless the person says otherwise.
    if (known && letters !== undefined) await store.setEmailLetters(profileId, address, letters)
    await addEmail(deps, c.get('userId'), profileId, address, { letters: letters ?? true, ip: clientIp(c) })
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
    const { signedName, textHash } = await input(c, AuthorizeInput)
    try {
      await signAuthorization(deps, { userId, profileId, signedName, textHash, ip: clientIp(c), userAgent: c.req.header('user-agent') ?? null })
    } catch (err) {
      if (err instanceof AuthorizationError) return c.json(err.code === 'authorization_changed' || err.code === 'stopped_by_person' ? { error: err.code, message: err.message } : { error: err.message }, err.status)
      throw err
    }
    await advance(deps, profileId)
    // Listings confirmed during the free audit were waiting for this signature.
    await wakeAgentIfDue(deps, profileId)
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
    return c.body(new Uint8Array(png), 200, { 'content-type': 'image/png', 'cache-control': pictureCache(c) })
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
    const stopped = stored.kind === 'confirm_listing' && answer === LISTING_ANSWERS.yes ? startRefusal(deps, await store.getCustomer(profileId)) : null
    if (stopped) return c.json(stopped, 409)
    if (await answerStartsWork(deps, profileId, task, answer ?? null)) {
      const refusal = await workRefusal(deps, profileId)
      if (refusal) return c.json(refusal, 409)
    }
    // Claimed in one statement: the same answer posted twice is applied once. Whoever loses gets the card as it is.
    const done = await store.resolveTask(profileId, task.id, answer ?? null)
    if (!done) return c.json((await store.getTask(profileId, stored.id)) ?? stored)
    await store.addEvent(profileId, { actor: 'user', kind: 'task_resolved', ref: task.ref, summary: `You answered: ${task.title}`, data: { taskId: task.id, answer: answer ?? null } })
    // People-search tasks belong to a listing ("Is this you?", a hand-off): applied there. Others: letters' answers.
    if (await applyWebAnswer(deps, profileId, stored, answer ?? null)) {
      await caseChanged(deps, profileId, 'answer')
      return c.json(done)
    }
    if (await applySearchAnswer(deps, profileId, stored, answer ?? null)) return c.json(done)
    if (!(await applyListingTaskAnswer(deps, profileId, done.id, answer ?? null))) await applyTaskAnswer(deps, profileId, task, answer ?? null)
    await deps.jobs.enqueueTurn(profileId, { type: 'task_resolved', taskId: task.id })
    return c.json(done)
  })

  // The address of a listing the person found on their own device, for the site their card is about (case-removal.ts).
  app.post('/api/tasks/:id/listing', async (c) => {
    const profileId = c.get('profileId')
    const { url } = await input(c, PasteListingInput)
    const task = await store.getTask(profileId, c.req.param('id'))
    if (!task) return c.json({ error: 'not_found' }, 404)
    const r = await pasteListing(deps, profileId, task, url)
    if (!r.ok) return c.json({ error: r.error, message: r.message }, r.error === 'not_found' ? 404 : r.error === 'said_not_you' ? 409 : 400)
    return c.json((await store.getTask(profileId, task.id))!)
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
    // A managed adult's own stop is not a pause the manager can undo.
    if (customer.stoppedByPersonAt != null) return c.json(STOPPED_BY_PERSON, 409)
    if (customer.status === 'paused') {
      // Pause and resume in a loop is a way to make the agent run again and again: a few times a day is plenty.
      if (env.mode === 'cloud' && (await store.countEvents(profileId, 'resumed', Date.now() - 86_400_000)) >= RESUMES_PER_DAY) {
        return c.json({ error: 'rate_limited', message: 'You resumed your agent several times today. Try again tomorrow.' }, 429)
      }
      await store.updateCustomer(profileId, { status: customer.firstLettersApprovedAt ? 'active' : 'onboarding' })
      await store.addEvent(profileId, { actor: 'user', kind: 'resumed', ref: null, summary: 'You resumed your agent.' })
      // An ordinary check, not a note from the person: the model runs only if something is due. The turn acts on
      // replies filed while paused before it runs any deadline.
      if (customer.firstLettersApprovedAt) await deps.jobs.enqueueTurn(profileId, { type: 'tick' })
    }
    return c.json(await me(c))
  })

  app.post('/api/agent/run', async (c) => {
    if (env.mode === 'cloud') return c.json({ error: 'forbidden' }, 403)
    if (env.auditOnly) return c.json(AUDIT_ONLY_REFUSAL, 409)
    const profileId = c.get('profileId')
    const jobId = await deps.jobs.enqueueTurn(profileId, { type: 'user', note: 'run now' })
    return c.json({ queued: true, jobId })
  })

  // A phone belongs to the login, not to whichever profile was open: it is told about every profile that login
  // manages (push.ts). Signing out takes the phone off again.
  app.post('/api/push-token', async (c) => {
    const { token, platform } = await input(c, PushTokenInput)
    // Registered to the login, so the adults who manage a dependent hear about that dependent's cards, and tied to
    // the sign-in that registered it, so signing out (or someone else signing in on the phone) ends it.
    await store.addPushToken(c.get('userId'), token, platform, c.get('sessionId') ?? null)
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

/** Resumes of a paused agent per profile per day on the hosted service. */
export const RESUMES_PER_DAY = 5

export type App = ReturnType<typeof createApp>
