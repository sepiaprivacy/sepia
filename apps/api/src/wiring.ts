// Builds everything the API runs on from the environment. The only place that chooses implementations.

import type { AgentRunner, BrowserClient, MailDriver } from '@sepia/contracts'
import { closeDb, createCipher, createDb, createSiteCheckStore, createStore, type AppStore, type Db, type FileStore, type PlaybookStore } from '@sepia/db'
import { createAuth, type Auth } from './auth.ts'
import { noMail, searchOnly } from './audit-only.ts'
import { mayAct } from './authorization.ts'
import { createRevenueCatClient, removalAccess, sharedLimitOf, type RevenueCatClient } from './billing.ts'
import { createSiteChecks, type SiteChecks } from './site-checks.ts'
import { createStripeClient, type StripeClient } from './stripe.ts'
import { loadEnv, type Env } from './env.ts'
import { createLocalFiles, createS3Files } from './files.ts'
import { createJobs, type Jobs } from './jobs.ts'
import { createInboundCopies, type InboundCopies } from './inbound-copy.ts'
import { createLimits, type Limits } from './limits.ts'
import { createLogger, type Logger } from './log.ts'
import { watchMail } from './mail-watch.ts'
import { createOutboundHold, holdForms, holdLetters, type OutboundHold } from './ops.ts'
import { investigatorFor, investigatorPossible } from './investigator.ts'
import { noticeSignIn } from './notices.ts'
import { createPlaybook } from './playbook.ts'
import { teach } from './playbook-learn.ts'
import { checkWhenFree, oneVisitPerSite, readyFirst } from './one-visit.ts'
import { createPush, type Push } from './push.ts'
import { createReviewSignIn, noReviewForms, noReviewMail, noReviewTurns, type ReviewSignIn } from './review.ts'
import { buildReviewAccount } from './review-data.ts'
import { isReviewProfile } from './review-ids.ts'
import { createAgentRunner, createBrowserClient, createRemovalWork, createPiHarness, createSiteVisitor, envPeopleSearchMode, modelConfigured, modelSettings, providerPreferences, readConfig, type AgentHarness, type PlanStanding, type RemovalWork, type SharedLimit, type VisitSite } from '@sepia/agent'
import { createMailCheck, createMailDriver, createMailEvents, createMarketingSender, type MailEventSource, type MailProblem, type MarketingSender } from '@sepia/mail'
import { newMailHealth, type MailHealth } from './mail-health.ts'

export interface Deps {
  env: Env
  log: Logger
  db: Db
  store: AppStore
  files: FileStore
  mail: MailDriver
  /** Opt-in product email on its own stream and domain (marketing.ts); null when not configured or in self mode. */
  marketingMail: MarketingSender | null
  /** Bounce/complaint/delivery webhooks of the outbound provider (Postmark); null when it has none. */
  mailEvents: MailEventSource | null
  /** Amazon's originals of inbound mail, deleted once handled (inbound-copy.ts); null unless mail arrives through SES. */
  inboundCopies: InboundCopies | null
  /** Whether the person's own mailbox works (self mode; mail-health.ts). */
  mailHealth: MailHealth
  browser: BrowserClient
  agent: AgentRunner
  /** The steps of a removal that act in the person's name, for the workers of a case (case-removal.ts). */
  removal: RemovalWork
  /** The model loop for listing research; null without a model (no OPENROUTER_API_KEY and no MODEL_BASE_URL). */
  harness: AgentHarness | null
  jobs: Jobs
  push: Push
  /** Rate limits on the routes that send email or start paid work (limits.ts). */
  limits: Limits
  /** The operator's "hold outgoing letters" switch (ops.ts). `mail` and `browser` already refuse letters and forms while it is on. */
  outbound: OutboundHold
  /** null in self mode. */
  auth: Auth | null
  /** Signing in to the store reviewers' demo account; refuses everything unless REVIEW_EMAIL and REVIEW_KEY are set. */
  review: ReviewSignIn
  /** RevenueCat REST client; null without REVENUECAT_SECRET_KEY (then the webhook alone keeps entitlements). */
  revenuecat: RevenueCatClient | null
  /** Reads who sold each web subscription; null without STRIPE_CHECK_KEY. */
  stripe: StripeClient | null
  /** The scheduled look at each people-search site's own page (site-checks.ts). null without SITE_CHECKS. */
  siteChecks?: SiteChecks | null
  /** What all agents know about each company (docs/playbook.md). Reads nothing and writes nothing with PLAYBOOK=off. */
  playbook: PlaybookStore
  close(): Promise<void>
}

export interface DepsOverrides {
  mail?: MailDriver
  mailEvents?: MailEventSource | null
  inboundCopies?: InboundCopies | null
  /** Replaces the mailbox login check (tests). */
  mailCheck?: (() => Promise<MailProblem[]>) | null
  marketingMail?: MarketingSender | null
  browser?: BrowserClient
  agent?: (deps: { store: AppStore; mail: MailDriver; browser: BrowserClient; env: NodeJS.ProcessEnv; removal: (profileId: string) => Promise<boolean>; plan: (profileId: string) => Promise<PlanStanding>; shared: (profileId: string) => Promise<SharedLimit | null>; held: () => Promise<boolean>; lettersWait: () => Promise<boolean>; active: (profileId: string) => Promise<boolean> }) => AgentRunner
  /** null: no model loop, whatever the settings say (tests, which must never reach a model provider). */
  harness?: AgentHarness | null
  /** Replaces the browser service for site checks (tests). */
  visitSite?: VisitSite
  log?: Logger
  fetch?: typeof fetch
}

export const LOCAL_USER_ID = 'local'

/**
 * Asked by the agent before every tool that sends or submits: the profile still exists, is not paused, and (hosted)
 * has an authorization in force. So "pause", "withdraw" and "delete my account" stop a turn that is already running.
 */
export function agentMayAct(deps: { env: Pick<Env, 'mode'>; store: Pick<AppStore, 'getCustomer'> }) {
  return async (profileId: string): Promise<boolean> => {
    const c = await deps.store.getCustomer(profileId)
    return !!c && c.status !== 'paused' && mayAct({ env: deps.env as Env }, c)
  }
}

export function createDeps(rawEnv: NodeJS.ProcessEnv = process.env, overrides: DepsOverrides = {}): Deps {
  const env = loadEnv(rawEnv)
  const log = overrides.log ?? createLogger({ service: 'api', mode: env.mode })
  const db = createDb(env.databaseUrl)
  const files = env.raw.S3_BUCKET ? createS3Files(env.raw.S3_BUCKET, env.raw.AWS_REGION || 'us-east-1') : createLocalFiles(env.filesDir)
  const jobs = createJobs(env.databaseUrl, log.child({ component: 'jobs' }))

  let store: AppStore | undefined
  // Who shares a limit on AI work, asked fresh each time: when a run's cost is written down and before each next one.
  const shared = (profileId: string) => sharedLimitOf({ env, store: store! }, profileId)
  let deps: Deps | undefined
  const review = createReviewSignIn(() => deps!, buildReviewAccount)
  const limits = createLimits(env)
  const outbound = createOutboundHold({ env, store: () => store! })
  // Every letter passes the hold switch, whoever sends it (the agent, code effects, a turn already running).
  // Behind it every send is watched: counted against the email plan, and the operator told when the provider refuses.
  const watched = (driver: MailDriver) => watchMail(driver, { env, store: () => store!, log })
  const mail: MailDriver = env.auditOnly ? noMail() : noReviewMail(holdLetters(watched(overrides.mail ?? createMailDriver(env.raw)), outbound, env.notifyDomain), review.isDemo)
  // Sign-in links on the hosted service never follow the staging redirect (MAIL_REDIRECT_TO): a link opens an account,
  // so it goes to the address of that account or nowhere. (With sign-ups open the redirect is refused at startup.)
  const signInMail: MailDriver = env.mode === 'cloud' && env.raw.MAIL_REDIRECT_TO?.trim() && !overrides.mail ? noReviewMail(watched(createMailDriver({ ...env.raw, MAIL_REDIRECT_TO: '' })), review.isDemo) : mail
  const push = createPush({ store: () => store!, log: log.child({ component: 'push' }), ...(overrides.fetch ? { fetch: overrides.fetch } : {}) })
  store = createStore(db, {
    cipher: createCipher(env.encryptionKey),
    files,
    scheduleWake: (userId, at, trigger) => jobs.scheduleWake(userId, at, trigger),
    peopleSearchMode: envPeopleSearchMode(env.raw),
    browserStepUsd: readConfig(env.raw).browserStepUsd,
    signatureNeeded: env.mode !== 'self',
    payerOf: async (profileId) => (await shared(profileId))?.payerId ?? null,
  })
  const playbook = createPlaybook(env, db)
  // Replies, bounces, form runs, opt-outs and the ends of requests teach the playbook, whoever records them.
  if (env.playbook.learn) {
    store = teach(store, {
      playbook,
      log: log.child({ component: 'playbook' }),
      // Looked at soon where a model is there to do it. A lost waking is made up for by the daily run.
      ended: async (subject) => {
        if (deps?.harness && (await playbook.toStudy(1000)).includes(subject)) await jobs.enqueueStudy(subject)
      },
    })
  }

  const mailEvents = overrides.mailEvents !== undefined ? overrides.mailEvents : createMailEvents(env.raw)
  const marketingMail = overrides.marketingMail !== undefined ? overrides.marketingMail : env.mode === 'self' ? null : marketingSenderFrom(env, log)
  // Every form too. A scan only searches, so it is not held.
  const service = overrides.browser ?? createBrowserClient(env.raw)
  const oneByOne = investigatorPossible(env)
  const visits = oneByOne ? oneVisitPerSite(service, () => ({ db, env, log })) : readyFirst(service)
  const browser: BrowserClient = env.auditOnly ? searchOnly(visits) : noReviewForms(holdForms(visits, outbound))
  // Billing is enforced inside the agent too: without a plan its removal tools refuse, and a plan paid by the month
  // works at the monthly pace (apps/api/src/billing.ts).
  const plan = async (profileId: string): Promise<PlanStanding> => {
    if (isReviewProfile(profileId)) return { removal: false, period: null }
    const { removal, period } = await removalAccess({ env, store: store! }, profileId)
    return { removal, period }
  }
  const removal = async (profileId: string) => (await plan(profileId)).removal
  // A turn already running asks `held` before each step, so it stops at the next one when the switch is thrown.
  const held = () => outbound.paused()
  // Letters alone wait when the email plan is nearly used up: the turn goes on without them.
  const lettersWait = () => outbound.lettersWait()
  // And asks `active` before each letter and form try: the person may pause, withdraw or delete meanwhile.
  const active = agentMayAct({ env, store })
  // Where the investigator is on, people-search listings are worked by the person's case, and turns leave them alone.
  const caseWork = async (profileId: string) => (await investigatorFor({ env, store: store! }, profileId)) === 'on'
  const agent: AgentRunner = noReviewTurns(
    overrides.agent
      ? overrides.agent({ store, mail, browser, env: env.raw, removal, plan, shared, held, lettersWait, active })
      : createAgentRunner({ store, mail, browser, env: env.raw, removal, plan, shared, held, lettersWait, active, caseWork, ...(env.playbook.on ? { playbook } : {}), log: log.child({ component: 'agent' }) }),
  )
  const harness = env.auditOnly ? null : overrides.harness !== undefined ? overrides.harness : modelConfigured(env.raw) ? createPiHarness({ ...modelSettings(env.raw), routing: providerPreferences(env.raw) }) : null
  const revenuecat = env.revenuecatSecretKey && env.mode !== 'self' ? createRevenueCatClient(env.revenuecatSecretKey, overrides.fetch) : null

  const visitSite = overrides.visitSite ?? createSiteVisitor(env.raw)
  const stripe = env.stripeCheckKey && env.mode !== 'self' ? createStripeClient(env.stripeCheckKey, overrides.fetch) : null

  const auth =
    env.mode === 'self'
      ? null
      : createAuth({
          db,
          mail: signInMail,
          env,
          limits,
          review,
          log: log.child({ component: 'auth' }),
          onUserCreated: (userId) => store!.ensureCustomer(userId),
          // A sign-in from a device not already signed in is mailed to the account (notices.ts).
          onSessionCreated: (s) => noticeSignIn({ env, store: store!, mail, log }, s),
        })

  deps = {
    env,
    log,
    db,
    store,
    files,
    mail,
    mailEvents,
    inboundCopies: overrides.inboundCopies !== undefined ? overrides.inboundCopies : createInboundCopies(env.raw),
    // A replaced mail driver (tests) has no settings to check, unless the test brings its own check.
    mailHealth: newMailHealth(env.auditOnly ? null : overrides.mailCheck !== undefined ? overrides.mailCheck : overrides.mail ? null : createMailCheck(env.raw)),
    marketingMail,
    browser,
    agent,
    removal: createRemovalWork({ store, mail, browser, env: env.raw, plan, shared, held, lettersWait, active, harness, ...(env.playbook.on ? { playbook } : {}), log: log.child({ component: 'removal' }) }),
    harness,
    jobs,
    push,
    limits,
    outbound,
    auth,
    review,
    revenuecat,
    stripe,
    siteChecks: env.siteChecks ? createSiteChecks({ db, env, log: log.child({ component: 'site-checks' }) }, createSiteCheckStore(db, createCipher(env.encryptionKey), files), oneByOne ? checkWhenFree(visitSite, () => ({ db, env, log })) : visitSite) : null,
    playbook,
    async close() {
      await jobs.stop().catch((err) => log.warn('jobs stop failed', { err }))
      await closeDb(db).catch((err) => log.warn('db close failed', { err }))
    },
  }
  return deps
}

/**
 * The marketing sender, or null when this deployment cannot send marketing email (SES or SMTP outbound): consent
 * still works, nothing is sent. With MARKETING_AUTOMATIONS=on a configuration error stops the API from starting.
 */
function marketingSenderFrom(env: Env, log: Logger): MarketingSender | null {
  try {
    return createMarketingSender(env.raw)
  } catch (err) {
    if (env.marketing.automations) throw err
    log.info('marketing email not configured', { reason: err instanceof Error ? err.message : String(err) })
    return null
  }
}

/** self mode: the one implicit local user (and its own profile), created on first boot. Households are off in self mode. */
export async function ensureLocalUser(deps: Deps): Promise<void> {
  if (deps.env.mode !== 'self') return
  await deps.store.ensureUser({ id: LOCAL_USER_ID, email: deps.env.selfMailbox ?? 'me@localhost', name: null })
  await deps.store.ensureCustomer(LOCAL_USER_ID)
}
