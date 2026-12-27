// @sepia/mail: one mailbox per customer, behind MAIL_DRIVER.
//   mailpit  local development (SMTP to Mailpit, poll its REST API)
//   smtp     self-hosted: the person's own mailbox (SMTP out, IMAP in)
//   ses      cloud: SES out, SES receipt rule -> S3 + SNS webhook in
// MAIL_OUTBOUND_DRIVER=postmark replaces only the sending side (Postmark HTTP API); MAIL_DRIVER still receives, so
// cloud runs MAIL_DRIVER=ses (inbound) + MAIL_OUTBOUND_DRIVER=postmark. createMailEvents() reads Postmark's webhooks.
// All drivers send letters in plain text only (email to our own customers may carry HTML, common.ts), with our own Message-ID and proper threading headers, honour
// MAIL_REDIRECT_TO (staging), and rate-limit sends per process (MAIL_MAX_PER_SECOND, default 5).

import type { MailDriver } from '@sepia/contracts'
import { addressOf, createRateLimiter, domainOf, intEnv, outboundDriverOf, required } from './common.ts'
import { createMailpitDriver } from './mailpit.ts'
import { createPostmarkEvents, createPostmarkSender, type PostmarkConfig } from './postmark.ts'
import { createSesDriver } from './ses.ts'
import { checkMailbox, createSmtpDriver, defaultStateFile, type MailProblem, type SmtpConfig } from './smtp.ts'
import type { DriverDeps, Limiter, MailEventSource } from './types.ts'

function bool(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined || v === '') return fallback
  return /^(1|true|yes|on)$/i.test(v.trim())
}

export { outboundDriverOf }

export function postmarkConfigFrom(env: NodeJS.ProcessEnv): PostmarkConfig {
  const token = env.POSTMARK_SERVER_TOKEN?.trim()
  if (!token) throw new Error('mail: POSTMARK_SERVER_TOKEN is required for MAIL_OUTBOUND_DRIVER=postmark')
  const letters = env.POSTMARK_LETTERS_STREAM?.trim() || 'broker-letters'
  const updates = env.POSTMARK_UPDATES_STREAM?.trim()
  if (updates && updates === letters) throw new Error('mail: POSTMARK_UPDATES_STREAM must not be the letters stream')
  const notifyToken = env.POSTMARK_NOTIFY_SERVER_TOKEN?.trim() || token
  return {
    domain: required(env, 'MAIL_DOMAIN'),
    notifyDomain: env.NOTIFY_DOMAIN?.trim() || undefined,
    letters: { token, stream: letters },
    ...(updates ? { updates: { token: notifyToken, stream: updates } } : {}),
    notify: { token: notifyToken, stream: env.POSTMARK_NOTIFY_STREAM?.trim() || 'outbound' },
    redirectTo: env.MAIL_REDIRECT_TO?.trim() || undefined,
  }
}

export function createMailDriver(env: NodeJS.ProcessEnv, deps: DriverDeps = {}): MailDriver {
  const limiter = createRateLimiter(intEnv(env.MAIL_MAX_PER_SECOND, 5))
  const inbound = createInboundDriver(env, limiter, deps)
  if (outboundDriverOf(env) !== 'postmark') return inbound
  const postmark = createPostmarkSender(postmarkConfigFrom(env), limiter, deps)
  // `kind` stays the inbound driver's: it decides polling vs webhooks (runtime.ts) and mailbox provisioning.
  return {
    kind: inbound.kind,
    send: (mail) => postmark.send(mail),
    provisionMailbox: (hint) => inbound.provisionMailbox(hint),
    poll: () => inbound.poll(),
    ...(inbound.parseWebhook ? { parseWebhook: (body: unknown, headers: Record<string, string>) => inbound.parseWebhook!(body, headers) } : {}),
  }
}

/** Delivery events (bounces, complaints, deliveries) of the outbound provider; null when it has no webhooks. */
export function createMailEvents(env: NodeJS.ProcessEnv, deps: DriverDeps = {}): MailEventSource | null {
  if (outboundDriverOf(env) !== 'postmark') return null
  return createPostmarkEvents({ webhookSecret: env.POSTMARK_WEBHOOK_SECRET?.trim() || undefined }, deps)
}

function smtpConfigFrom(env: NodeJS.ProcessEnv): SmtpConfig {
  const selfMailbox = addressOf(required(env, 'SELF_MAILBOX'))
  const smtpPort = intEnv(env.SMTP_PORT, 587)
  const imapPort = intEnv(env.IMAP_PORT, 993)
  return {
    smtp: { host: required(env, 'SMTP_HOST'), port: smtpPort, secure: bool(env.SMTP_SECURE, smtpPort === 465), user: env.SMTP_USER || selfMailbox, pass: env.SMTP_PASS },
    imap: {
      host: env.IMAP_HOST || required(env, 'SMTP_HOST').replace(/^smtp\./, 'imap.'),
      port: imapPort,
      secure: bool(env.IMAP_SECURE, imapPort === 993),
      user: env.IMAP_USER || env.SMTP_USER || selfMailbox,
      pass: env.IMAP_PASS || env.SMTP_PASS || '',
    },
    selfMailbox,
    messageIdDomain: env.MAIL_DOMAIN || domainOf(selfMailbox),
    redirectTo: env.MAIL_REDIRECT_TO?.trim() || undefined,
    backfillDays: Number(env.IMAP_BACKFILL_DAYS) > 0 ? Number(env.IMAP_BACKFILL_DAYS) : 0,
    stateFile: env.IMAP_STATE_FILE || defaultStateFile(env.FILES_DIR),
  }
}

/**
 * A one-off login check of the person's own mailbox (MAIL_DRIVER=smtp): SMTP and IMAP, nothing sent or read. Null
 * for every other driver, which have no settings a person could get wrong this way.
 */
export function createMailCheck(env: NodeJS.ProcessEnv): (() => Promise<MailProblem[]>) | null {
  if ((env.MAIL_DRIVER ?? 'mailpit').trim().toLowerCase() !== 'smtp') return null
  const cfg = smtpConfigFrom(env)
  return () => checkMailbox(cfg)
}

function createInboundDriver(env: NodeJS.ProcessEnv, limiter: Limiter, deps: DriverDeps): MailDriver {
  const driver = (env.MAIL_DRIVER ?? 'mailpit').trim().toLowerCase()
  const redirectTo = env.MAIL_REDIRECT_TO?.trim() || undefined
  switch (driver) {
    case 'mailpit':
      return createMailpitDriver(
        {
          smtpHost: env.MAILPIT_SMTP_HOST || 'localhost',
          smtpPort: intEnv(env.MAILPIT_SMTP_PORT, 1025),
          apiUrl: env.MAILPIT_API_URL || 'http://localhost:8025',
          domain: env.MAIL_DOMAIN || 'mail.localhost',
          notifyDomain: env.NOTIFY_DOMAIN || undefined,
          redirectTo,
        },
        limiter,
        deps,
      )
    case 'smtp':
      return createSmtpDriver(smtpConfigFrom(env), limiter, deps)
    case 'ses':
      return createSesDriver(
        {
          region: required(env, 'AWS_REGION'),
          domain: required(env, 'MAIL_DOMAIN'),
          notifyDomain: env.NOTIFY_DOMAIN || undefined,
          inboundBucket: required(env, 'SES_INBOUND_BUCKET'),
          topicArn: required(env, 'SES_SNS_TOPIC_ARN'),
          eventsTopicArn: env.SES_EVENTS_TOPIC_ARN || undefined,
          configurationSet: env.SES_CONFIGURATION_SET?.trim() || undefined,
          redirectTo,
        },
        limiter,
        deps,
      )
    case 'postmark':
      throw new Error('mail: Postmark only sends. Keep MAIL_DRIVER=ses (or smtp/mailpit) for receiving and set MAIL_OUTBOUND_DRIVER=postmark')
    default:
      throw new Error(`mail: unknown MAIL_DRIVER "${env.MAIL_DRIVER}" (expected mailpit, smtp or ses)`)
  }
}

export type { DriverDeps, PollStateStore, ImapPollState, MailEvent, MailEventSource } from './types.ts'
export { MailSendError, neverConnected, postmarkWebhookAuthorized, type MailSendErrorCode } from './postmark.ts'
export { WebhookError } from './sns.ts'
export { parseInbound } from './parse.ts'
export { parseBounce, type BounceReport } from './bounce.ts'
export type { MailProblem } from './smtp.ts'
export { verdictsFromAuthenticationResults, parseAuthenticationResults } from './auth-results.ts'
export { slug, newMessageId } from './common.ts'
export { MAILPIT_POLLED_TAG } from './mailpit.ts'
export {
  createMarketingSender,
  marketingConfigFrom,
  MarketingConfigError,
  DEFAULT_BROADCAST_STREAM,
  DEFAULT_MARKETING_DOMAIN,
  POSTMARK_UNSUBSCRIBE_PLACEHOLDER,
  type MarketingConfig,
  type MarketingMail,
  type MarketingSender,
} from './marketing.ts'
