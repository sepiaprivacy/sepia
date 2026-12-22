// Builds everything the API runs on from the environment. The only place that chooses implementations.

import type { AgentRunner, BrowserClient, MailDriver } from '@sepia/contracts'
import { closeDb, createCipher, createDb, createStore, type AppStore, type Db, type FileStore } from '@sepia/db'
import { createAuth, type Auth } from './auth.ts'
import { createRevenueCatClient, removalAccess, type RevenueCatClient } from './billing.ts'
import { loadEnv, type Env } from './env.ts'
import { createLocalFiles, createS3Files } from './files.ts'
import { createJobs, type Jobs } from './jobs.ts'
import { createLogger, type Logger } from './log.ts'
import { createPush, type Push } from './push.ts'
import { createAgentRunner, createBrowserClient, createPiHarness, envPeopleSearchMode, modelConfigured, modelSettings, type AgentHarness } from '@sepia/agent'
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
  /** Whether the person's own mailbox works (self mode; mail-health.ts). */
  mailHealth: MailHealth
  browser: BrowserClient
  agent: AgentRunner
  /** The model loop for listing research; null without a model (no OPENROUTER_API_KEY and no MODEL_BASE_URL). */
  harness: AgentHarness | null
  jobs: Jobs
  push: Push
  /** null in self mode. */
  auth: Auth | null
  /** RevenueCat REST client; null without REVENUECAT_SECRET_KEY (then the webhook alone keeps entitlements). */
  revenuecat: RevenueCatClient | null
  close(): Promise<void>
}

export interface DepsOverrides {
  mail?: MailDriver
  mailEvents?: MailEventSource | null
  /** Replaces the mailbox login check (tests). */
  mailCheck?: (() => Promise<MailProblem[]>) | null
  marketingMail?: MarketingSender | null
  browser?: BrowserClient
  agent?: (deps: { store: AppStore; mail: MailDriver; browser: BrowserClient; env: NodeJS.ProcessEnv; removal: (profileId: string) => Promise<boolean> }) => AgentRunner
  harness?: AgentHarness
  log?: Logger
  fetch?: typeof fetch
}

export const LOCAL_USER_ID = 'local'

export function createDeps(rawEnv: NodeJS.ProcessEnv = process.env, overrides: DepsOverrides = {}): Deps {
  const env = loadEnv(rawEnv)
  const log = overrides.log ?? createLogger({ service: 'api', mode: env.mode })
  const db = createDb(env.databaseUrl)
  const files = env.raw.S3_BUCKET ? createS3Files(env.raw.S3_BUCKET, env.raw.AWS_REGION || 'us-east-1') : createLocalFiles(env.filesDir)
  const jobs = createJobs(env.databaseUrl, log.child({ component: 'jobs' }))

  let store: AppStore | undefined
  const push = createPush({ store: () => store!, log: log.child({ component: 'push' }), ...(overrides.fetch ? { fetch: overrides.fetch } : {}) })
  store = createStore(db, {
    cipher: createCipher(env.encryptionKey),
    files,
    scheduleWake: (userId, at, trigger) => jobs.scheduleWake(userId, at, trigger),
    onTaskCreated: (userId, task) => void push.notifyTask(userId, task),
    peopleSearchMode: envPeopleSearchMode(env.raw),
  })

  const mail: MailDriver = overrides.mail ?? createMailDriver(env.raw)
  const mailEvents = overrides.mailEvents !== undefined ? overrides.mailEvents : createMailEvents(env.raw)
  const marketingMail = overrides.marketingMail !== undefined ? overrides.marketingMail : env.mode === 'self' ? null : marketingSenderFrom(env, log)
  const browser: BrowserClient = overrides.browser ?? createBrowserClient(env.raw)
  // Billing is enforced inside the agent too: without a plan its removal tools refuse (apps/api/src/billing.ts).
  const removal = async (profileId: string) => (await removalAccess({ env, store: store! }, profileId)).removal
  const agent: AgentRunner = overrides.agent
    ? overrides.agent({ store, mail, browser, env: env.raw, removal })
    : createAgentRunner({ store, mail, browser, env: env.raw, removal })
  const revenuecat = env.revenuecatSecretKey && env.mode !== 'self' ? createRevenueCatClient(env.revenuecatSecretKey, overrides.fetch) : null

  const auth = env.mode === 'self' ? null : createAuth({ db, mail, env, log: log.child({ component: 'auth' }), onUserCreated: (userId) => store!.ensureCustomer(userId) })

  return {
    env,
    log,
    db,
    store,
    files,
    mail,
    mailEvents,
    // A replaced mail driver (tests) has no settings to check, unless the test brings its own check.
    mailHealth: newMailHealth(overrides.mailCheck !== undefined ? overrides.mailCheck : overrides.mail ? null : createMailCheck(env.raw)),
    marketingMail,
    browser,
    agent,
    harness: overrides.harness ?? (modelConfigured(env.raw) ? createPiHarness(modelSettings(env.raw)) : null),
    jobs,
    push,
    auth,
    revenuecat,
    async close() {
      await jobs.stop().catch((err) => log.warn('jobs stop failed', { err }))
      await closeDb(db).catch((err) => log.warn('db close failed', { err }))
    },
  }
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
