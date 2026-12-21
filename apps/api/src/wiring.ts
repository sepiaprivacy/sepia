// Builds everything the API runs on from the environment. The only place that chooses implementations.

import type { AgentRunner, BrowserClient, MailDriver } from '@brokerhub/contracts'
import { closeDb, createCipher, createDb, createStore, type AppStore, type Db, type FileStore } from '@brokerhub/db'
import { createAuth, type Auth } from './auth.ts'
import { loadEnv, type Env } from './env.ts'
import { createLocalFiles } from './files.ts'
import { createJobs, type Jobs } from './jobs.ts'
import { createLogger, type Logger } from './log.ts'
import { createPush, type Push } from './push.ts'
import { StubAgentRunner, StubBrowserClient, StubMailDriver } from './stubs.ts'

export interface Deps {
  env: Env
  log: Logger
  db: Db
  store: AppStore
  files: FileStore
  mail: MailDriver
  browser: BrowserClient
  agent: AgentRunner
  jobs: Jobs
  push: Push
  /** null in self mode. */
  auth: Auth | null
  close(): Promise<void>
}

export interface DepsOverrides {
  mail?: MailDriver
  browser?: BrowserClient
  agent?: (deps: { store: AppStore; mail: MailDriver; browser: BrowserClient; env: NodeJS.ProcessEnv }) => AgentRunner
  log?: Logger
  fetch?: typeof fetch
}

export const LOCAL_USER_ID = 'local'

export function createDeps(rawEnv: NodeJS.ProcessEnv = process.env, overrides: DepsOverrides = {}): Deps {
  const env = loadEnv(rawEnv)
  const log = overrides.log ?? createLogger({ service: 'api', mode: env.mode })
  const db = createDb(env.databaseUrl)
  const files = createLocalFiles(env.filesDir)
  const jobs = createJobs(env.databaseUrl, log.child({ component: 'jobs' }))

  let store: AppStore | undefined
  const push = createPush({ store: () => store!, log: log.child({ component: 'push' }), ...(overrides.fetch ? { fetch: overrides.fetch } : {}) })
  store = createStore(db, {
    cipher: createCipher(env.encryptionKey),
    files,
    scheduleWake: (userId, at, trigger) => jobs.scheduleWake(userId, at, trigger),
    onTaskCreated: (userId, task) => void push.notifyTask(userId, task),
  })

  // INTEGRATION: replace with @brokerhub/mail createMailDriver(env.raw)
  const mail: MailDriver = overrides.mail ?? new StubMailDriver({ domain: env.mailDomain, selfMailbox: env.mode === 'self' ? env.selfMailbox : null, log: log.child({ component: 'mail-stub' }) })
  // INTEGRATION: replace with @brokerhub/agent createBrowserClient(env.raw)
  const browser: BrowserClient = overrides.browser ?? new StubBrowserClient()
  // INTEGRATION: replace with @brokerhub/agent createAgentRunner({ store, mail, browser, env: env.raw })
  const agent: AgentRunner = overrides.agent
    ? overrides.agent({ store, mail, browser, env: env.raw })
    : new StubAgentRunner({ store, log: log.child({ component: 'agent-stub' }) })

  const auth = env.mode === 'self' ? null : createAuth({ db, mail, env, log: log.child({ component: 'auth' }) })

  return {
    env,
    log,
    db,
    store,
    files,
    mail,
    browser,
    agent,
    jobs,
    push,
    auth,
    async close() {
      await jobs.stop().catch((err) => log.warn('jobs stop failed', { err }))
      await closeDb(db).catch((err) => log.warn('db close failed', { err }))
    },
  }
}

/** self mode: the one implicit local user (and its customer row), created on first boot. */
export async function ensureLocalUser(deps: Deps): Promise<void> {
  if (deps.env.mode !== 'self') return
  await deps.store.ensureUser({ id: LOCAL_USER_ID, email: deps.env.selfMailbox ?? 'me@localhost', name: null })
  await deps.store.ensureCustomer(LOCAL_USER_ID)
}
