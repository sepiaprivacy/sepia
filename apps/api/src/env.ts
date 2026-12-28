// Reads the variables docs/CONVENTIONS.md defines. Everything else in the API reads `Env`, never process.env.

import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { InvestigatorMode, Mode, PORTS, WEB_ENGINES, type WebEngine } from '@sepia/contracts'
import { weakKey } from './review-key.ts'
import { parseStripeProducts, type StripeProducts } from './stripe.ts'

export interface Env {
  mode: Mode
  port: number
  /**
   * The interface the API listens on. HOST wins when set. Unset: 127.0.0.1 in self mode (there is no sign-in, so
   * the default must not be reachable from the network), 0.0.0.0 otherwise. In Docker the image sets HOST=0.0.0.0,
   * because a container's own loopback cannot be reached through a published port; docker-compose.yml then
   * publishes that port on the host's 127.0.0.1 only.
   */
  hostname: string
  /**
   * Self mode only, null otherwise: the secret every request must carry (Authorization: Bearer), because self mode
   * has no sign-in. SELF_API_TOKEN, or generated on first boot and kept next to the data (local-guard.ts).
   */
  selfApiToken: string | null
  /**
   * AUDIT_ONLY=1, self mode only: search and show, nothing else. No mailbox and no model are needed or used, and
   * nothing can be sent or submitted (audit-only.ts says how that is enforced).
   */
  auditOnly: boolean
  databaseUrl: string
  publicUrl: string
  appUrl: string
  betterAuthSecret: string
  encryptionKey: string
  filesDir: string
  mailDomain: string
  /** Sender domain for customer email (sign-in links, invites). Kept apart from broker letters' reputation. */
  notifyDomain: string
  selfMailbox: string | null
  googleClientId: string | null
  googleClientSecret: string | null
  sesTopicArn: string | null
  /** Households get as many seats as a plan can have, without billing. FAMILY_BETA=1; on by default in dev, off elsewhere. */
  familyBeta: boolean
  /** Billing (docs/billing.md). beta (default): every account is treated as paid. live: the API enforces plans. */
  billingMode: 'beta' | 'live'
  revenuecatSecretKey: string | null
  revenuecatWebhookAuth: string | null
  /** STRIPE_PRODUCTS: Stripe's own product or price ids, and for how many people each is (stripe.ts). */
  stripeProducts: StripeProducts
  /** STRIPE_CHECK_KEY: a restricted Stripe key that can read subscriptions, to see who sold each of them (stripe.ts). */
  stripeCheckKey: string | null
  /**
   * BILLING_SANDBOX: do test purchases (a store's sandbox, Stripe test mode) count as a plan? `off` in cloud unless
   * set (a test purchase never unlocks the production service), `on` elsewhere.
   */
  billingSandbox: boolean
  /** BILLING_SANDBOX_ALLOW: emails or domains whose test purchases count even when it is off (the team, testers). */
  billingSandboxAllow: string[]
  /** Opt-in product email (docs/marketing.md). */
  marketing: {
    /** COMPANY_POSTAL_ADDRESS: printed in every marketing email (CAN-SPAM). Empty: nothing is sent. */
    postalAddress: string
    /** MARKETING_AUTOMATIONS=on: the lifecycle email runs on the schedule. Default off. */
    automations: boolean
    /** MARKETING_BETA_FREE_SEGMENT=1: while BILLING_MODE=beta, count accounts without a paid plan as free (testing). */
    betaFreeSegment: boolean
    /** POSTMARK_BROADCAST_STREAM: webhook events from this stream are marketing events. */
    broadcastStream: string
  }
  /**
   * Waitlist (docs/deploy.md "Waitlist"). on: no new accounts, POST /api/waitlist collects emails. WAITLIST_MODE; on in
   * cloud, off elsewhere. In cloud, off is refused at startup until COMPANY_POSTAL_ADDRESS names the company.
   */
  waitlistMode: 'on' | 'off'
  /** WAITLIST_ALLOW: emails or domains that may still create an account while the waitlist is on (the team, testers). */
  waitlistAllow: string[]
  /** Marketing site origins allowed to call /api/waitlist (SITE_ORIGIN, comma-separated; plus localhost outside cloud). */
  siteOrigins: string[]
  /** OPERATOR_EMAIL: where the health check sends alerts (ops.ts). Unset: alerts only reach the log. */
  operatorEmail: string | null
  /**
   * ADMIN_EMAILS: who may use the admin panel (docs/admin.md), whole addresses. Empty, the default: there is no panel. Never
   * in self mode.
   */
  adminEmails: string[]
  /** ADMIN_COST_…: what the operator says the service costs, for the panel's estimate. null: not set. */
  adminCosts: { fixedMonthUsd: number | null; perSaleUsd: number | null; perSalePercent: number | null }
  /** SITE_CHECKS: look at each people-search site's own search page once a day (site-checks.ts). Hosted service only. */
  siteChecks: boolean
  /** MAIL_PLAN_PER_MONTH: emails the provider's plan includes a month. 0: not set, so nothing is held back for it (mail-watch.ts). */
  mailPlanPerMonth: number
  /**
   * CUSTOMER_UPDATES: progress email (notices.ts). On outside cloud; in cloud off until the operator turns it on, and
   * then only what needs the person is written. UPDATES_ALLOW: addresses or domains that get it before that.
   */
  updates: { on: boolean; allow: string[] }
  /** INVESTIGATOR and WEB_SEARCH: the lead that works a case step by step, and its searches on the web (investigator.ts). */
  investigator: InvestigatorEnv
  /** PLAYBOOK: agents read what is known about each company. PLAYBOOK_LEARN: customers' cases add to it (playbook.ts). */
  playbook: { on: boolean; learn: boolean }
  /** OUTBOUND_PAUSED=1: hold every outgoing letter and form while inbound mail keeps arriving (ops.ts). */
  outboundPaused: boolean
  /** Retention periods in days (retention.ts, docs/retention.md). */
  retention: {
    /** RETENTION_REJECTED_LISTING_DAYS: a listing the person said is not them keeps its details this long. */
    rejectedListingDays: number
    /** RETENTION_RESULTS_SCREENSHOT_DAYS: screenshots of search results pages (they show other people too). */
    resultsScreenshotDays: number
  }
  /**
   * REVIEW_EMAIL and REVIEW_KEY: the store reviewers' demo account can be signed in to with this address and key
   * (review.ts). Null, the default: it cannot, and there is none.
   */
  review: { email: string; key: string } | null
  /** The oldest iPhone and Android app the API still answers (app-version.ts). Null: every version. */
  appMinVersion: { ios: string | null; android: string | null }
  /** The app's page in each store, for "update the app". APP_STORE_URL, PLAY_STORE_URL. */
  appStoreUrl: { ios: string | null; android: string | null }
  /** The whole environment, handed to other packages' factories (createMailDriver(env) etc). */
  raw: NodeJS.ProcessEnv
}

/** Load the repo-root `.env` (docs/CONVENTIONS.md) if present. Variables already set win. */
export function loadDotEnv(path = resolve(import.meta.dirname, '../../../.env')): void {
  if (existsSync(path)) process.loadEnvFile(path)
}

const on = (v: string | undefined) => /^(on|1|true|yes)$/i.test(v?.trim() ?? '')
/** A comma-separated list of emails or domains (`@example.com` and `example.com` both mean the domain). */
const list = (v: string | undefined) => (v ?? '').split(',').map((x) => x.trim().toLowerCase().replace(/^@/, '')).filter(Boolean)
/** Is this address on such a list? */
export const listed = (email: string, allow: readonly string[]): boolean => {
  const e = email.trim().toLowerCase()
  return allow.some((a) => (a.includes('@') ? a === e : e.endsWith(`@${a}`)))
}

/** Are updates about the work switched on for this login? Questions only the person can answer go out either way. */
export const updatesOnFor = (env: Pick<Env, 'updates'>, email: string | null): boolean => env.updates.on || (!!email && listed(email, env.updates.allow))

const DEV_SECRET ='sepia-dev-only-secret-change-me-0000000000'

export interface InvestigatorEnv {
  /** INVESTIGATOR: `off`, `shadow` (its choices are written down and compared, nothing is done with them) or `on`. */
  mode: InvestigatorMode
  /** INVESTIGATOR_ALLOW: addresses or domains it is on for whatever the switch says. */
  allow: string[]
  /** INVESTIGATOR_LEAD_USD: what the lead and the checker may cost in one round. */
  leadUsd: number
  /** INVESTIGATOR_ROUND_USD: what one round may cost with its site searches. */
  roundUsd: number
  /** INVESTIGATOR_MAX_JOBS, INVESTIGATOR_MAX_WAKES, INVESTIGATOR_ROUND_HOURS: where one round stops. */
  maxJobs: number
  maxWakes: number
  roundHours: number
  /** INVESTIGATOR_WORKERS: jobs at once, over all customers. */
  workers: number
  /** INVESTIGATOR_OPEN_ROUNDS: rounds under way at once. The others wait in line, and their hours have not begun. */
  openRounds: number
  web: {
    /** WEB_SEARCH: ask search engines too. */
    on: boolean
    /** WEB_SEARCH_ENGINES: in the order they are asked. */
    engines: WebEngine[]
    /** WEB_SEARCHES_PER_ROUND: queries sent to engines for one person in one round. */
    perRound: number
    /** WEB_SEARCH_GAP_SECONDS: at least this long between two queries to one engine, over all customers. */
    gapSeconds: number
  }
}

/** The investigator's settings. A word that is not known is refused: a typo must not switch it on, or off, unseen. */
export function investigatorEnv(raw: NodeJS.ProcessEnv): InvestigatorEnv {
  const mode = InvestigatorMode.safeParse(raw.INVESTIGATOR?.trim().toLowerCase() || 'off')
  if (!mode.success) throw new Error(`INVESTIGATOR must be off, shadow or on (got ${raw.INVESTIGATOR})`)
  const web = raw.WEB_SEARCH?.trim().toLowerCase() || 'off'
  if (web !== 'on' && web !== 'off') throw new Error(`WEB_SEARCH must be on or off (got ${raw.WEB_SEARCH})`)
  const engines = (raw.WEB_SEARCH_ENGINES?.trim() || 'google,startpage').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)
  const unknown = engines.find((e) => !(WEB_ENGINES as readonly string[]).includes(e))
  if (unknown) throw new Error(`WEB_SEARCH_ENGINES may only name ${WEB_ENGINES.join(', ')} (got ${unknown})`)
  const amount = (value: string | undefined, fallback: number, min: number, max: number) => {
    const v = value?.trim()
    const n = Number(v)
    return v && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
  }
  const whole = (value: string | undefined, fallback: number, min: number, max: number) => Math.floor(amount(value, fallback, min, max))
  return {
    mode: mode.data,
    allow: list(raw.INVESTIGATOR_ALLOW),
    leadUsd: amount(raw.INVESTIGATOR_LEAD_USD, 0.25, 0, 20),
    roundUsd: amount(raw.INVESTIGATOR_ROUND_USD, 1, 0, 100),
    maxJobs: whole(raw.INVESTIGATOR_MAX_JOBS, 150, 1, 1000),
    maxWakes: whole(raw.INVESTIGATOR_MAX_WAKES, 40, 0, 500),
    roundHours: amount(raw.INVESTIGATOR_ROUND_HOURS, 6, 0.1, 72),
    workers: whole(raw.INVESTIGATOR_WORKERS, 2, 1, 8),
    openRounds: whole(raw.INVESTIGATOR_OPEN_ROUNDS, 3, 1, 100),
    web: {
      on: web === 'on',
      engines: [...new Set(engines)] as WebEngine[],
      perRound: whole(raw.WEB_SEARCHES_PER_ROUND, 8, 0, 50),
      gapSeconds: whole(raw.WEB_SEARCH_GAP_SECONDS, 45, 0, 3600),
    },
  }
}

/** PLAYBOOK and PLAYBOOK_LEARN. A word that is not known is refused: learning must not start, or stop, by a typo. */
export function playbookEnv(raw: NodeJS.ProcessEnv, mode: Env['mode']): Env['playbook'] {
  const word = (name: string, value: string | undefined, fallback: boolean) => {
    const v = value?.trim().toLowerCase()
    if (v && v !== 'on' && v !== 'off') throw new Error(`${name} must be on or off (got ${value})`)
    return v ? v === 'on' : fallback
  }
  const on = word('PLAYBOOK', raw.PLAYBOOK, true)
  return { on, learn: word('PLAYBOOK_LEARN', raw.PLAYBOOK_LEARN, mode === 'cloud') && on }
}

export function loadEnv(raw: NodeJS.ProcessEnv = process.env): Env {
  // A production image with no MODE would otherwise start in dev mode, with the built-in secret and key below.
  if (!raw.MODE && raw.NODE_ENV === 'production') throw new Error('MODE must be set (dev, self or cloud): refusing to guess in a production image')
  const parsed = Mode.safeParse(raw.MODE ?? 'dev')
  if (!parsed.success) throw new Error(`MODE must be dev, self or cloud (got ${raw.MODE})`)
  const mode = parsed.data
  const need = (name: string) => {
    const v = raw[name]
    if (!v) throw new Error(`${name} is required in ${mode} mode`)
    return v
  }
  const filesDir = resolve(raw.FILES_DIR || '.data/files')
  // A typo here must not start the full program for someone who asked for the audit only.
  if (raw.AUDIT_ONLY?.trim() && !/^(on|1|true|yes|off|0|false|no)$/i.test(raw.AUDIT_ONLY.trim())) throw new Error(`AUDIT_ONLY must be 1 or empty (got ${raw.AUDIT_ONLY})`)
  const auditOnly = on(raw.AUDIT_ONLY)
  if (auditOnly && mode !== 'self') throw new Error('AUDIT_ONLY is for MODE=self')

  let betterAuthSecret = raw.BETTER_AUTH_SECRET ?? ''
  let encryptionKey = raw.ENCRYPTION_KEY ?? ''
  if (mode === 'cloud') {
    betterAuthSecret = need('BETTER_AUTH_SECRET')
    encryptionKey = need('ENCRYPTION_KEY')
    need('PUBLIC_URL')
    need('APP_URL')
    // Outbound via Postmark (inbound stays MAIL_DRIVER): a token to send, a secret for its bounce webhooks.
    if (raw.MAIL_OUTBOUND_DRIVER?.trim().toLowerCase() === 'postmark') {
      need('POSTMARK_SERVER_TOKEN')
      if ((raw.POSTMARK_WEBHOOK_SECRET ?? '').trim().length < 24) throw new Error('POSTMARK_WEBHOOK_SECRET (24+ characters) is required with MAIL_OUTBOUND_DRIVER=postmark')
    }
  }
  // A custom model endpoint (MODEL_BASE_URL, e.g. Ollama) knows only its own model names; the defaults are OpenRouter ids.
  if (raw.MODEL_BASE_URL?.trim() && !raw.AGENT_MODEL?.trim() && !auditOnly) {
    throw new Error('AGENT_MODEL is required with MODEL_BASE_URL: name a model your endpoint serves (for Ollama, one from "ollama list")')
  }
  const billingMode = raw.BILLING_MODE?.trim() || 'beta'
  if (billingMode !== 'beta' && billingMode !== 'live') throw new Error(`BILLING_MODE must be beta or live (got ${raw.BILLING_MODE})`)
  // Live needs no store: without one nobody can buy a plan, and only an access code gives one (docs/billing.md). Half a
  // store is a mistake: purchases would arrive and not be believed, or be believed and never read back.
  if (mode === 'cloud' && billingMode === 'live' && (raw.REVENUECAT_SECRET_KEY?.trim() || raw.REVENUECAT_WEBHOOK_AUTH?.trim())) {
    need('REVENUECAT_SECRET_KEY')
    need('REVENUECAT_WEBHOOK_AUTH')
  }
  if (raw.CUSTOMER_UPDATES?.trim() && !/^(on|1|true|yes|off|0|false|no)$/i.test(raw.CUSTOMER_UPDATES.trim())) throw new Error(`CUSTOMER_UPDATES must be on or off (got ${raw.CUSTOMER_UPDATES})`)
  const postalAddress = (raw.COMPANY_POSTAL_ADDRESS ?? '').trim()
  const automations = /^(on|1|true|yes)$/i.test(raw.MARKETING_AUTOMATIONS?.trim() ?? '')
  if (automations && mode === 'self') throw new Error('MARKETING_AUTOMATIONS is for the hosted service only (there is no marketing email in self mode)')
  if (automations && !postalAddress) throw new Error('MARKETING_AUTOMATIONS=on needs COMPANY_POSTAL_ADDRESS: every marketing email must carry the postal address')
  const waitlistMode = raw.WAITLIST_MODE?.trim().toLowerCase() || (mode === 'cloud' ? 'on' : 'off')
  if (waitlistMode !== 'on' && waitlistMode !== 'off') throw new Error(`WAITLIST_MODE must be on or off (got ${raw.WAITLIST_MODE})`)
  // What must be true before the hosted service opens sign-ups. All of it is checked, and one error names every
  // thing that is missing, so the operator fixes them in one go.
  const blocked: string[] = []
  // Open sign-ups while nothing is charged would give every new account the whole paid service at our cost.
  if (mode === 'cloud' && waitlistMode === 'off' && billingMode === 'beta' && !on(raw.ALLOW_OPEN_BETA)) {
    blocked.push('WAITLIST_MODE=off with BILLING_MODE=beta opens sign-ups while every account is treated as paid. Set BILLING_MODE=live, keep the waitlist on (WAITLIST_ALLOW lets testers in), or set ALLOW_OPEN_BETA=1 to accept the cost.')
  }
  const billingSandbox = raw.BILLING_SANDBOX?.trim().toLowerCase() || (mode === 'cloud' ? 'off' : 'on')
  if (billingSandbox !== 'on' && billingSandbox !== 'off') throw new Error(`BILLING_SANDBOX must be on or off (got ${raw.BILLING_SANDBOX})`)
  const stripeProducts = parseStripeProducts(raw.STRIPE_PRODUCTS)
  const stripeCheckKey = raw.STRIPE_CHECK_KEY?.trim() || null
  // A full key could refund, charge and read every customer, and this one lies on a server for one question. The error
  // never repeats the key. https://docs.stripe.com/keys/restricted-api-keys
  if (stripeCheckKey && !/^rk_(live|test)_/.test(stripeCheckKey)) throw new Error('STRIPE_CHECK_KEY must be a restricted Stripe key (rk_...) with only "Subscriptions: Read"')
  // A sandbox's key sees no real sale, so the check would always say that all is well.
  if (stripeCheckKey?.startsWith('rk_test_') && mode === 'cloud' && billingSandbox === 'off') throw new Error('STRIPE_CHECK_KEY is the key of a Stripe sandbox, and test purchases do not count here (BILLING_SANDBOX=off). Use the live key')
  // This switch, not the site's PUBLIC_WAITLIST, is what really lets people create accounts. The site build refuses to
  // open without a named company (apps/site/src/lib/legal.ts); the API holds the same line, so nobody can sign up
  // under terms that name no company because only one of the two switches was flipped.
  if (mode === 'cloud' && waitlistMode === 'off' && !postalAddress) {
    blocked.push('WAITLIST_MODE=off opens sign-ups, and that needs COMPANY_POSTAL_ADDRESS: the legal name and postal address of the company that runs this service. Nobody may sign up under terms that name no company.')
  }
  // The staging redirect sends every email to one address, sign-in links included: nobody else could get in, and the
  // person at that address could open other people's accounts.
  if (mode === 'cloud' && waitlistMode === 'off' && raw.MAIL_REDIRECT_TO?.trim()) {
    blocked.push('MAIL_REDIRECT_TO is set, so sign-in links for new people would go to that address and not to them. Empty it. To keep letters from going out, hold them instead: OUTBOUND_PAUSED=1, or "ops hold-letters on" (docs/deploy.md "Open sign-ups").')
  }
  // With `on` every account gets scans that call a model, whoever pays for them.
  if (mode === 'cloud' && waitlistMode === 'off' && billingMode === 'live' && raw.PEOPLE_SEARCH_AI?.trim().toLowerCase() === 'on') {
    blocked.push('PEOPLE_SEARCH_AI=on lets free accounts spend model money. Set it to paid (the default) or off before opening sign-ups.')
  }
  if (blocked.length) throw new Error(blocked.join(' '))
  // A typo would either lock out every phone or none, so it is refused.
  const minVersion = (name: string, value: string | undefined) => {
    const v = value?.trim()
    if (v && !/^\d+\.\d+\.\d+$/.test(v)) throw new Error(`${name} must be a version like 1.2.0 (got ${v})`)
    return v || null
  }
  // One without the other, a key somebody made up, or an address that may be a person's own account is a mistake.
  const reviewEmail = raw.REVIEW_EMAIL?.trim().toLowerCase() ?? ''
  const reviewKey = raw.REVIEW_KEY?.trim() ?? ''
  if (reviewEmail || reviewKey) {
    if (mode === 'self') throw new Error('REVIEW_EMAIL and REVIEW_KEY are for the hosted service only')
    if (!reviewEmail || !reviewKey) throw new Error('Set both REVIEW_EMAIL and REVIEW_KEY, or neither')
    if (!/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(reviewEmail)) throw new Error('REVIEW_EMAIL must be one email address')
    const weak = weakKey(reviewKey)
    if (weak) throw new Error(weak)
  }
  // The panel is behind the sign-in, and self mode has none. A whole domain is refused: everybody with an address there would
  // see every customer.
  const adminEmails = (raw.ADMIN_EMAILS ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)
  if (adminEmails.length && mode === 'self') throw new Error('ADMIN_EMAILS is for the hosted service only: self mode has no sign-in')
  if (adminEmails.some((e) => !/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(e))) throw new Error('ADMIN_EMAILS must be whole email addresses, separated by commas (not a domain)')
  if (reviewEmail && adminEmails.includes(reviewEmail)) throw new Error('REVIEW_EMAIL is the demo account of the store reviewers and cannot be in ADMIN_EMAILS')
  const siteChecks = on(raw.SITE_CHECKS)
  if (siteChecks && mode === 'self') throw new Error('SITE_CHECKS is for the hosted service only: what it finds is shown in the admin panel')
  const cost = (name: string, value: string | undefined, max: number) => {
    const v = value?.trim()
    if (!v) return null
    const n = Number(v)
    if (!Number.isFinite(n) || n < 0 || n > max) throw new Error(`${name} must be a number from 0 to ${max} (got ${v})`)
    return n
  }
  const siteOrigins = (raw.SITE_ORIGIN?.trim() || 'https://sepiaprivacy.com').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean)
  if (mode !== 'cloud') siteOrigins.push('http://localhost:4321', 'http://127.0.0.1:4321')
  if (!betterAuthSecret) betterAuthSecret = DEV_SECRET
  if (!encryptionKey) {
    // dev: a fixed throwaway key. self: generate one on first boot and keep it next to the data it protects.
    encryptionKey = mode === 'self' ? selfSecret(filesDir, '.encryption-key', 'base64') : createHash('sha256').update('sepia-dev-encryption-key').digest('base64')
  }

  return {
    mode,
    port: Number(raw.PORT) || PORTS.api,
    hostname: raw.HOST?.trim() || (mode === 'self' ? '127.0.0.1' : '0.0.0.0'),
    selfApiToken: mode === 'self' ? raw.SELF_API_TOKEN?.trim() || selfSecret(filesDir, '.api-token', 'hex') : null,
    auditOnly,
    databaseUrl: raw.DATABASE_URL || 'postgres://sepia:sepia@localhost:5432/sepia',
    publicUrl: (raw.PUBLIC_URL || `http://localhost:${PORTS.api}`).replace(/\/$/, ''),
    appUrl: (raw.APP_URL || `http://localhost:${PORTS.app}`).replace(/\/$/, ''),
    betterAuthSecret,
    encryptionKey,
    filesDir,
    mailDomain: raw.MAIL_DOMAIN || 'mail.localhost',
    notifyDomain: raw.NOTIFY_DOMAIN || raw.MAIL_DOMAIN || 'mail.localhost',
    selfMailbox: raw.SELF_MAILBOX || null,
    googleClientId: raw.GOOGLE_CLIENT_ID || null,
    googleClientSecret: raw.GOOGLE_CLIENT_SECRET || null,
    sesTopicArn: raw.SES_SNS_TOPIC_ARN || null,
    familyBeta: raw.FAMILY_BETA ? raw.FAMILY_BETA === '1' || raw.FAMILY_BETA === 'true' : mode === 'dev',
    billingMode: billingMode as Env['billingMode'],
    revenuecatSecretKey: raw.REVENUECAT_SECRET_KEY?.trim() || null,
    revenuecatWebhookAuth: raw.REVENUECAT_WEBHOOK_AUTH?.trim() || null,
    stripeProducts,
    stripeCheckKey,
    billingSandbox: billingSandbox === 'on',
    billingSandboxAllow: list(raw.BILLING_SANDBOX_ALLOW),
    marketing: {
      postalAddress,
      automations,
      betaFreeSegment: raw.MARKETING_BETA_FREE_SEGMENT === '1' || raw.MARKETING_BETA_FREE_SEGMENT === 'true',
      broadcastStream: raw.POSTMARK_BROADCAST_STREAM?.trim() || 'product-updates',
    },
    waitlistMode: waitlistMode as Env['waitlistMode'],
    waitlistAllow: list(raw.WAITLIST_ALLOW),
    siteOrigins,
    operatorEmail: raw.OPERATOR_EMAIL?.trim() || null,
    adminEmails,
    adminCosts: {
      fixedMonthUsd: cost('ADMIN_COST_FIXED_MONTH_USD', raw.ADMIN_COST_FIXED_MONTH_USD, 1_000_000),
      perSaleUsd: cost('ADMIN_COST_PER_SALE_USD', raw.ADMIN_COST_PER_SALE_USD, 1_000),
      perSalePercent: cost('ADMIN_COST_PER_SALE_PERCENT', raw.ADMIN_COST_PER_SALE_PERCENT, 100),
    },
    siteChecks,
    mailPlanPerMonth: Math.max(0, Math.floor(Number(raw.MAIL_PLAN_PER_MONTH?.trim()) || 0)),
    updates: { on: raw.CUSTOMER_UPDATES?.trim() ? on(raw.CUSTOMER_UPDATES) : mode !== 'cloud', allow: list(raw.UPDATES_ALLOW) },
    investigator: investigatorEnv(raw),
    playbook: playbookEnv(raw, mode),
    outboundPaused: /^(on|1|true|yes)$/i.test(raw.OUTBOUND_PAUSED?.trim() ?? ''),
    retention: { rejectedListingDays: days(raw.RETENTION_REJECTED_LISTING_DAYS, 7), resultsScreenshotDays: days(raw.RETENTION_RESULTS_SCREENSHOT_DAYS, 30) },
    review: reviewEmail ? { email: reviewEmail, key: reviewKey } : null,
    appMinVersion: { ios: minVersion('APP_MIN_VERSION_IOS', raw.APP_MIN_VERSION_IOS), android: minVersion('APP_MIN_VERSION_ANDROID', raw.APP_MIN_VERSION_ANDROID) },
    appStoreUrl: { ios: raw.APP_STORE_URL?.trim() || null, android: raw.PLAY_STORE_URL?.trim() || null },
    raw,
  }
}

/** A whole number of days, at least 1; anything else keeps the default (a typo must not keep data longer or forever). */
function days(value: string | undefined, fallback: number): number {
  const n = Number(value?.trim())
  return Number.isInteger(n) && n >= 1 && n <= 3650 ? n : fallback
}

/** A 32-byte secret kept in a file only the owner can read, created on first use. */
function selfSecret(filesDir: string, name: string, encoding: 'base64' | 'hex'): string {
  const path = join(filesDir, name)
  if (existsSync(path)) return readFileSync(path, 'utf8').trim()
  mkdirSync(filesDir, { recursive: true })
  const secret = randomBytes(32).toString(encoding)
  writeFileSync(path, secret + '\n', { mode: 0o600 })
  return secret
}
