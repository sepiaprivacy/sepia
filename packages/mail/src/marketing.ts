// Marketing email (opt-in product updates): a sending path of its own, never the letters' or customer email's.
//
//   - Postmark: the Broadcast message stream POSTMARK_BROADCAST_STREAM (default `product-updates`) on the same server,
//     From MARKETING_FROM on MARKETING_DOMAIN (`news.sepiaprivacy.com`, its own DKIM and Return-Path). Postmark keeps
//     a broadcast stream's suppressions, bounces and reputation apart from the transactional streams, and adds its own
//     unsubscribe link and the RFC 8058 List-Unsubscribe / List-Unsubscribe-Post headers to every broadcast message
//     (the `{{{ pm:unsubscribe }}}` placeholder decides where the link goes). HTML plus a text part; TrackOpens false and
//     TrackLinks None: no pixel, no rewritten links.
//   - Mailpit (dev): the same message over SMTP to Mailpit, with our own List-Unsubscribe headers (there is no
//     Postmark to add them), so the whole flow can be clicked through locally.
//
// The guards are construction-time: the stream must not be the letters or notify stream, the From domain must be
// MARKETING_DOMAIN and must not be MAIL_DOMAIN or NOTIFY_DOMAIN. Anything else (SES or SMTP outbound) refuses to
// build: marketing never goes out through a customer's or the letters' sending path.

import nodemailer from 'nodemailer'
import { addressOf, domainOf, intEnv, outboundDriverOf } from './common.ts'
import { createPostmarkPoster, MailSendError, POSTMARK_API_URL } from './postmark.ts'
import type { DriverDeps } from './types.ts'

export const DEFAULT_MARKETING_DOMAIN = 'news.sepiaprivacy.com'
export const DEFAULT_BROADCAST_STREAM = 'product-updates'
/** Postmark replaces this with the recipient's own unsubscribe link (broadcast streams). */
export const POSTMARK_UNSUBSCRIBE_PLACEHOLDER = '{{{ pm:unsubscribe }}}'

export interface MarketingMail {
  to: string
  subject: string
  html: string
  text: string
  /** Our own one-click unsubscribe URL (also in the body). Mailpit gets it as List-Unsubscribe; Postmark adds its own. */
  listUnsubscribeUrl: string
  /** Postmark Tag (one per campaign), for its per-campaign statistics. */
  tag?: string
  /** Postmark Metadata (keys up to 20 chars, values up to 80): ids only, never personal data. */
  metadata?: Record<string, string>
  /** Inline images referenced as `cid:<contentId>` (the logo): nothing is loaded from a server when the email opens. */
  inline?: { contentId: string; filename: string; contentType: string; content: Buffer }[]
}

export interface MarketingConfig {
  from: string
  domain: string
  /** Postmark broadcast stream id; null in Mailpit mode. */
  stream: string | null
  provider: 'postmark' | 'mailpit'
  redirectTo: string | undefined
}

export interface MarketingSender {
  readonly config: MarketingConfig
  send(mail: MarketingMail): Promise<{ messageId: string }>
  /** Keep Postmark's suppression list in step with our consent (no-op in Mailpit mode). Best effort: throws on failure. */
  suppress(email: string): Promise<void>
  unsuppress(email: string): Promise<void>
}

export class MarketingConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MarketingConfigError'
  }
}

/** Reads and checks MARKETING_FROM, MARKETING_DOMAIN and POSTMARK_BROADCAST_STREAM. Throws MarketingConfigError. */
export function marketingConfigFrom(env: NodeJS.ProcessEnv): MarketingConfig {
  const domain = (env.MARKETING_DOMAIN?.trim() || DEFAULT_MARKETING_DOMAIN).toLowerCase()
  const from = env.MARKETING_FROM?.trim() || `Sepia Privacy <updates@${domain}>`
  const fromDomain = domainOf(from)
  if (!/^[^@\s<>]+@[^@\s<>]+$/.test(addressOf(from))) throw new MarketingConfigError(`MARKETING_FROM is not an address: ${from}`)
  if (fromDomain !== domain) throw new MarketingConfigError(`MARKETING_FROM must be on MARKETING_DOMAIN (${domain}), got ${fromDomain}`)
  const mailDomain = (env.MAIL_DOMAIN?.trim() || 'mail.localhost').toLowerCase()
  const notifyDomain = (env.NOTIFY_DOMAIN?.trim() || mailDomain).toLowerCase()
  if (domain === mailDomain || domain === notifyDomain) throw new MarketingConfigError(`MARKETING_DOMAIN (${domain}) must differ from MAIL_DOMAIN and NOTIFY_DOMAIN: marketing never shares the letters' or customer email's domain`)

  const outbound = outboundDriverOf(env)
  const inbound = (env.MAIL_DRIVER ?? 'mailpit').trim().toLowerCase()
  const redirectTo = env.MAIL_REDIRECT_TO?.trim() || undefined
  if (outbound === 'postmark') {
    const stream = env.POSTMARK_BROADCAST_STREAM?.trim() || DEFAULT_BROADCAST_STREAM
    const letters = env.POSTMARK_LETTERS_STREAM?.trim() || 'broker-letters'
    const notify = env.POSTMARK_NOTIFY_STREAM?.trim() || 'outbound'
    if (stream === letters || stream === notify) throw new MarketingConfigError(`POSTMARK_BROADCAST_STREAM (${stream}) must not be the letters (${letters}) or notify (${notify}) stream`)
    if (!env.POSTMARK_SERVER_TOKEN?.trim()) throw new MarketingConfigError('POSTMARK_SERVER_TOKEN is required to send marketing email')
    return { from, domain, stream, provider: 'postmark', redirectTo }
  }
  if (inbound === 'mailpit') return { from, domain, stream: null, provider: 'mailpit', redirectTo }
  throw new MarketingConfigError('marketing email is sent only through Postmark (MAIL_OUTBOUND_DRIVER=postmark) or, in development, Mailpit')
}

export function createMarketingSender(env: NodeJS.ProcessEnv, deps: DriverDeps = {}): MarketingSender {
  const config = marketingConfigFrom(env)
  const target = (to: string) => config.redirectTo || to

  if (config.provider === 'postmark') {
    const token = env.POSTMARK_SERVER_TOKEN!.trim()
    const apiUrl = POSTMARK_API_URL
    const post = createPostmarkPoster({ apiUrl, redirectTo: config.redirectTo }, deps)
    const fetchFn = deps.fetch ?? fetch
    const stream = config.stream!
    async function suppressions(path: string, email: string) {
      const res = await fetchFn(`${apiUrl}/message-streams/${encodeURIComponent(stream)}/${path}`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json', 'x-postmark-server-token': token },
        body: JSON.stringify({ Suppressions: [{ EmailAddress: addressOf(email) }] }),
        redirect: 'error',
      })
      const json = (await res.json().catch(() => ({}))) as { Suppressions?: { Status?: string; Message?: string | null }[] }
      const first = json.Suppressions?.[0]
      if (!res.ok || first?.Status === 'Failed') throw new Error(`Postmark ${path}: ${first?.Message ?? `HTTP ${res.status}`}`)
    }
    return {
      config,
      async send(mail) {
        const body = {
          From: config.from,
          To: target(mail.to),
          Subject: mail.subject,
          HtmlBody: mail.html,
          TextBody: mail.text,
          MessageStream: stream,
          TrackOpens: false,
          TrackLinks: 'None',
          ...(mail.tag ? { Tag: mail.tag.slice(0, 1000) } : {}),
          ...(mail.metadata ? { Metadata: mail.metadata } : {}),
          ...(config.redirectTo ? { Headers: [{ Name: 'X-Original-To', Value: mail.to }] } : {}),
          ...(mail.inline?.length
            ? { Attachments: mail.inline.map((a) => ({ Name: a.filename, Content: a.content.toString('base64'), ContentType: a.contentType, ContentID: `cid:${a.contentId}` })) }
            : {}),
        }
        const id = await post(token, body)
        if (!id) throw new MailSendError('mail: Postmark accepted the message without a MessageID', 'rejected', addressOf(mail.to))
        return { messageId: id }
      },
      suppress: (email) => suppressions('suppressions', email),
      unsuppress: (email) => suppressions('suppressions/delete', email),
    }
  }

  const transport = nodemailer.createTransport({ host: env.MAILPIT_SMTP_HOST || 'localhost', port: intEnv(env.MAILPIT_SMTP_PORT, 1025), secure: false, ignoreTLS: true })
  return {
    config,
    async send(mail) {
      const info = await transport.sendMail({
        from: config.from,
        to: target(mail.to),
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        headers: {
          'List-Unsubscribe': `<${mail.listUnsubscribeUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          ...(config.redirectTo ? { 'X-Original-To': mail.to } : {}),
        },
        attachments: (mail.inline ?? []).map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType, cid: a.contentId })),
        disableFileAccess: true,
        disableUrlAccess: true,
      })
      return { messageId: String(info.messageId) }
    },
    async suppress() {},
    async unsuppress() {},
  }
}
