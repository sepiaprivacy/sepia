// @sepia/mail: one mailbox per customer, behind MAIL_DRIVER.
//   mailpit  local development (SMTP to Mailpit, poll its REST API)
//   smtp     self-hosted: the person's own mailbox (SMTP out, IMAP in)
//   ses      cloud: SES out, SES receipt rule -> S3 + SNS webhook in
// All drivers send plain-text letters only, with our own Message-ID and proper threading headers, honour
// MAIL_REDIRECT_TO (staging), and rate-limit sends per process (MAIL_MAX_PER_SECOND, default 5).

import type { MailDriver } from '@sepia/contracts'
import { addressOf, createRateLimiter, domainOf, intEnv, required } from './common.ts'
import { createMailpitDriver } from './mailpit.ts'
import { createSesDriver } from './ses.ts'
import { createSmtpDriver, defaultStateFile } from './smtp.ts'
import type { DriverDeps } from './types.ts'

function bool(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined || v === '') return fallback
  return /^(1|true|yes|on)$/i.test(v.trim())
}

export function createMailDriver(env: NodeJS.ProcessEnv, deps: DriverDeps = {}): MailDriver {
  const driver = (env.MAIL_DRIVER ?? 'mailpit').trim().toLowerCase()
  const limiter = createRateLimiter(intEnv(env.MAIL_MAX_PER_SECOND, 5))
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
    case 'smtp': {
      const selfMailbox = addressOf(required(env, 'SELF_MAILBOX'))
      const smtpPort = intEnv(env.SMTP_PORT, 587)
      const imapPort = intEnv(env.IMAP_PORT, 993)
      return createSmtpDriver(
        {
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
          redirectTo,
          backfillDays: Number(env.IMAP_BACKFILL_DAYS) > 0 ? Number(env.IMAP_BACKFILL_DAYS) : 0,
          stateFile: env.IMAP_STATE_FILE || defaultStateFile(env.FILES_DIR),
        },
        limiter,
        deps,
      )
    }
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
    default:
      throw new Error(`mail: unknown MAIL_DRIVER "${env.MAIL_DRIVER}" (expected mailpit, smtp or ses)`)
  }
}

export type { DriverDeps, PollStateStore, ImapPollState } from './types.ts'
export { WebhookError } from './sns.ts'
export { parseInbound } from './parse.ts'
export { verdictsFromAuthenticationResults, parseAuthenticationResults } from './auth-results.ts'
export { slug, newMessageId } from './common.ts'
export { MAILPIT_POLLED_TAG } from './mailpit.ts'
