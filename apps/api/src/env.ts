// Reads the variables docs/CONVENTIONS.md defines. Everything else in the API reads `Env`, never process.env.

import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Mode, PORTS } from '@sepia/contracts'

export interface Env {
  mode: Mode
  port: number
  /** 127.0.0.1 in self mode (no auth, so never reachable from the network); 0.0.0.0 otherwise. */
  hostname: string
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
  /** Households get the Family plan (4 seats) without billing. FAMILY_BETA=1; on by default in dev, off elsewhere. */
  familyBeta: boolean
  /** Billing (docs/billing.md). beta (default): every account is treated as paid. live: the API enforces plans. */
  billingMode: 'beta' | 'live'
  revenuecatSecretKey: string | null
  revenuecatWebhookAuth: string | null
  /**
   * BILLING_SANDBOX: do test purchases (a store's sandbox, Stripe test mode) count as a plan? `off` in cloud unless
   * set (a test purchase never unlocks the production service), `on` elsewhere.
   */
  billingSandbox: boolean
  /** BILLING_SANDBOX_ALLOW: emails or domains whose test purchases count even when it is off (the App Review account, the team). */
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
  /** Waitlist (docs/deploy.md "Waitlist"). on: no new accounts, POST /api/waitlist collects emails. WAITLIST_MODE; on in cloud, off elsewhere. */
  waitlistMode: 'on' | 'off'
  /** WAITLIST_ALLOW: emails or domains that may still create an account while the waitlist is on (the team, testers). */
  waitlistAllow: string[]
  /** Marketing site origins allowed to call /api/waitlist (SITE_ORIGIN, comma-separated; plus localhost outside cloud). */
  siteOrigins: string[]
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

const DEV_SECRET ='sepia-dev-only-secret-change-me-0000000000'

export function loadEnv(raw: NodeJS.ProcessEnv = process.env): Env {
  const parsed = Mode.safeParse(raw.MODE ?? 'dev')
  if (!parsed.success) throw new Error(`MODE must be dev, self or cloud (got ${raw.MODE})`)
  const mode = parsed.data
  const need = (name: string) => {
    const v = raw[name]
    if (!v) throw new Error(`${name} is required in ${mode} mode`)
    return v
  }
  const filesDir = resolve(raw.FILES_DIR || '.data/files')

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
  const billingMode = raw.BILLING_MODE?.trim() || 'beta'
  if (billingMode !== 'beta' && billingMode !== 'live') throw new Error(`BILLING_MODE must be beta or live (got ${raw.BILLING_MODE})`)
  if (mode === 'cloud' && billingMode === 'live') {
    need('REVENUECAT_SECRET_KEY')
    need('REVENUECAT_WEBHOOK_AUTH')
  }
  const postalAddress = (raw.COMPANY_POSTAL_ADDRESS ?? '').trim()
  const automations = /^(on|1|true|yes)$/i.test(raw.MARKETING_AUTOMATIONS?.trim() ?? '')
  if (automations && mode === 'self') throw new Error('MARKETING_AUTOMATIONS is for the hosted service only (there is no marketing email in self mode)')
  if (automations && !postalAddress) throw new Error('MARKETING_AUTOMATIONS=on needs COMPANY_POSTAL_ADDRESS: every marketing email must carry the postal address')
  const waitlistMode = raw.WAITLIST_MODE?.trim().toLowerCase() || (mode === 'cloud' ? 'on' : 'off')
  if (waitlistMode !== 'on' && waitlistMode !== 'off') throw new Error(`WAITLIST_MODE must be on or off (got ${raw.WAITLIST_MODE})`)
  // Open sign-ups while nothing is charged would give every new account the whole paid service at our cost.
  if (mode === 'cloud' && waitlistMode === 'off' && billingMode === 'beta' && !on(raw.ALLOW_OPEN_BETA)) {
    throw new Error('WAITLIST_MODE=off with BILLING_MODE=beta opens sign-ups while every account is treated as paid. Set BILLING_MODE=live, keep the waitlist on (WAITLIST_ALLOW lets testers in), or set ALLOW_OPEN_BETA=1 to accept the cost.')
  }
  const billingSandbox = raw.BILLING_SANDBOX?.trim().toLowerCase() || (mode === 'cloud' ? 'off' : 'on')
  if (billingSandbox !== 'on' && billingSandbox !== 'off') throw new Error(`BILLING_SANDBOX must be on or off (got ${raw.BILLING_SANDBOX})`)
  const siteOrigins = (raw.SITE_ORIGIN?.trim() || 'https://sepiaprivacy.com').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean)
  if (mode !== 'cloud') siteOrigins.push('http://localhost:4321', 'http://127.0.0.1:4321')
  if (!betterAuthSecret) betterAuthSecret = DEV_SECRET
  if (!encryptionKey) {
    // dev: a fixed throwaway key. self: generate one on first boot and keep it next to the data it protects.
    encryptionKey = mode === 'self' ? selfKey(filesDir) : createHash('sha256').update('sepia-dev-encryption-key').digest('base64')
  }

  return {
    mode,
    port: Number(raw.PORT) || PORTS.api,
    hostname: mode === 'self' ? '127.0.0.1' : raw.HOST || '0.0.0.0',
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
    raw,
  }
}

function selfKey(filesDir: string): string {
  const path = join(filesDir, '.encryption-key')
  if (existsSync(path)) return readFileSync(path, 'utf8').trim()
  mkdirSync(filesDir, { recursive: true })
  const key = randomBytes(32).toString('base64')
  writeFileSync(path, key + '\n', { mode: 0o600 })
  return key
}
