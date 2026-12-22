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
  /** The whole environment, handed to other packages' factories (createMailDriver(env) etc). */
  raw: NodeJS.ProcessEnv
}

/** Load the repo-root `.env` (docs/CONVENTIONS.md) if present. Variables already set win. */
export function loadDotEnv(path = resolve(import.meta.dirname, '../../../.env')): void {
  if (existsSync(path)) process.loadEnvFile(path)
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
