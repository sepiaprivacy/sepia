// Cloud outbound: Postmark's HTTP API (POST /email). Sends only: receiving stays with MAIL_DRIVER (SES in cloud).
// Chosen with MAIL_OUTBOUND_DRIVER=postmark; createMailDriver() puts this `send` in front of the inbound driver.
//
// Two transactional message streams, one per sending domain, so broker letters (MAIL_DOMAIN) and customer email
// (NOTIFY_DOMAIN: sign-in links, invites) never share a suppression list, bounce statistics, webhook or a sending
// pause. Domain reputation is kept apart by the domains themselves: each has its own Postmark DKIM key and custom
// Return-Path. Postmark servers are only "folders" (separate tokens and stats) and two transactional streams use the
// same transactional IP pool either way, so one server with two streams is the default; giving customer email its
// own server is one extra variable (POSTMARK_NOTIFY_SERVER_TOKEN). See docs/deploy.md "Switching outbound to Postmark".
//
// What the SES driver guarantees, kept: our own Message-ID (sent as a custom header, plus X-PM-KeepID so Postmark
// does not replace it; the live test checks the message as Postmark sent it), In-Reply-To / References, letters in plain
// text only, no open or link tracking, the same sender check and MAIL_REDIRECT_TO.
//
// Errors become MailSendError. 406 (inactive recipient: it bounced hard or complained before) and an invalid To
// address set `deadRecipient`, which the agent treats exactly like a hard bounce. HTTP 429 and 5xx are retried with
// backoff, then reported as retryable.
//
// Webhooks (bounce, spam complaint, delivery) arrive at POST /api/mail/postmark, authenticated with HTTP Basic auth
// (Postmark's webhook "HTTP Auth" setting) or an X-Postmark-Webhook-Token header, both checked against
// POSTMARK_WEBHOOK_SECRET. Postmark does not sign webhooks. Events are matched to letters by our Message-ID, which
// every message carries in its Metadata.

import { createHash, timingSafeEqual } from 'node:crypto'
import type { OutboundMail } from '@sepia/contracts'
import { addressOf, assertOwnSender, assertPlainLetter, domainOf, newMessageId, threadingOf, unsubscribeHeaders } from './common.ts'
import { WebhookError } from './sns.ts'
import type { DriverDeps, Limiter, MailEvent, MailEventSource } from './types.ts'

export const POSTMARK_API_URL = 'https://api.postmarkapp.com'
/** Metadata keys on every message (Postmark: keys up to 20 characters, values up to 80). */
export const META_MESSAGE_ID = 'sepia_message_id'
export const META_FROM = 'sepia_from'

export interface PostmarkStream {
  token: string
  stream: string
}

export interface PostmarkConfig {
  /** MAIL_DOMAIN: broker letters. */
  domain: string
  /** NOTIFY_DOMAIN: customer email. */
  notifyDomain?: string | undefined
  letters: PostmarkStream
  notify: PostmarkStream
  /** Progress email from NOTIFY_DOMAIN (`stream: 'updates'`). Unset: the notify stream. */
  updates?: PostmarkStream | undefined
  redirectTo?: string | undefined
  apiUrl?: string | undefined
  /** Attempts on HTTP 429 / 5xx / network errors, first one included (default 3). */
  attempts?: number
}

/**
 * `sending_limit` and `account_blocked` are about us, not about one message: nothing goes out for anybody until the
 * plan is raised or the provider lets the account send. The API tells the operator (apps/api/src/mail-watch.ts).
 */
export type MailSendErrorCode = 'recipient_inactive' | 'invalid_address' | 'rate_limited' | 'sending_limit' | 'account_blocked' | 'unavailable' | 'rejected'

/**
 * A send the provider refused. `deadRecipient`: the recipient address will never take our mail, so the request moves
 * on as if the letter had bounced (the agent checks this field, not the class, since it does not depend on this
 * package). `retryable`: trying again later may work (rate limit, provider outage). `maybeSent`: nobody can know whether
 * the message went out (the line broke after the request had left, or the provider answered with a 5xx). Whoever must
 * not send twice treats it as sent.
 */
export class MailSendError extends Error {
  readonly deadRecipient: boolean
  readonly retryable: boolean
  readonly status: number | undefined
  readonly providerCode: number | undefined
  readonly maybeSent: boolean
  constructor(
    message: string,
    readonly code: MailSendErrorCode,
    readonly recipient: string,
    opts: { deadRecipient?: boolean; retryable?: boolean; status?: number; providerCode?: number; maybeSent?: boolean } = {},
  ) {
    super(message)
    this.name = 'MailSendError'
    this.deadRecipient = opts.deadRecipient ?? false
    this.retryable = opts.retryable ?? false
    this.status = opts.status
    this.providerCode = opts.providerCode
    this.maybeSent = opts.maybeSent ?? code === 'unavailable'
  }
}

const NO_CONNECTION = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'ENETDOWN', 'UND_ERR_CONNECT_TIMEOUT'])
/** Did the connection never come about? Then nothing was handed over, and sending again is safe. */
export function neverConnected(err: unknown): boolean {
  for (let e = err as { code?: unknown; cause?: unknown; errors?: unknown[] } | null | undefined, depth = 0; e && depth < 4; e = e.cause as typeof e, depth++) {
    if (NO_CONNECTION.has(String(e.code))) return true
    if (Array.isArray(e.errors) && e.errors.length && e.errors.every((x) => NO_CONNECTION.has(String((x as { code?: unknown }).code)))) return true
  }
  return false
}

interface PostmarkResponse {
  ErrorCode?: number
  Message?: string
  MessageID?: string
}

/** The JSON body of POST /email for one message: a plain-text letter, or email to a customer. Exported for tests. */
export function postmarkBody(mail: OutboundMail, opts: { messageId: string; stream: string; redirectTo?: string | undefined }) {
  assertPlainLetter(mail)
  const { inReplyTo, references } = threadingOf(mail)
  const redirect = opts.redirectTo?.trim()
  const headers: { Name: string; Value: string }[] = [
    { Name: 'Message-ID', Value: opts.messageId },
    { Name: 'X-PM-KeepID', Value: 'true' },
  ]
  if (inReplyTo) headers.push({ Name: 'In-Reply-To', Value: inReplyTo })
  if (references.length) headers.push({ Name: 'References', Value: references.join(' ') })
  if (redirect) headers.push({ Name: 'X-Original-To', Value: mail.to })
  if (mail.unsubscribeUrl) for (const [Name, Value] of Object.entries(unsubscribeHeaders(mail.unsubscribeUrl))) headers.push({ Name, Value })
  return {
    From: mail.from,
    To: redirect || mail.to,
    Subject: mail.subject,
    TextBody: mail.text,
    ...(mail.html !== undefined ? { HtmlBody: mail.html } : {}),
    ...(mail.inline?.length ? { Attachments: mail.inline.map((a) => ({ Name: a.filename, Content: a.content, ContentType: a.contentType, ContentID: `cid:${a.contentId}` })) } : {}),
    MessageStream: opts.stream,
    TrackOpens: false,
    TrackLinks: 'None',
    Headers: headers,
    Metadata: { [META_MESSAGE_ID]: opts.messageId, [META_FROM]: addressOf(mail.from) },
  }
}

function retryAfterMs(res: Response, attempt: number): number {
  const s = Number(res.headers.get('retry-after'))
  if (Number.isFinite(s) && s > 0) return Math.min(s * 1000, 30_000)
  return 1000 * 2 ** attempt
}

/**
 * POST one message to Postmark's /email with retries on 429, 5xx and network errors; refusals become MailSendError.
 * Returns Postmark's MessageID. Shared by the letters/notify sender and the marketing sender (marketing.ts).
 * `once`: never repeated when the first try may have gone out, so that nobody gets the same message twice.
 */
export function createPostmarkPoster(cfg: { apiUrl?: string | undefined; attempts?: number | undefined; redirectTo?: string | undefined }, deps: DriverDeps = {}) {
  const fetchFn = deps.fetch ?? fetch
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const url = `${(cfg.apiUrl ?? POSTMARK_API_URL).replace(/\/$/, '')}/email`
  const attempts = Math.max(1, cfg.attempts ?? 3)

  return async function post(token: string, body: { To: string } & Record<string, unknown>, once = false): Promise<string | null> {
    const recipient = addressOf(body.To)
    const redirected = !!cfg.redirectTo?.trim()
    let maybeSent = false
    for (let attempt = 0; ; attempt++) {
      const last = attempt + 1 >= attempts
      let res: Response
      try {
        res = await fetchFn(url, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json', 'x-postmark-server-token': token },
          body: JSON.stringify(body),
          redirect: 'error',
        })
      } catch (err) {
        const unsent = neverConnected(err)
        if (!last && (!once || unsent)) {
          maybeSent ||= !unsent
          await sleep(1000 * 2 ** attempt)
          continue
        }
        // An earlier try of this message may have gone out, whatever happened to the last one.
        throw new MailSendError(`mail: Postmark unreachable: ${err instanceof Error ? err.message : String(err)}`, 'unavailable', recipient, { retryable: true, maybeSent: maybeSent || !unsent })
      }
      if ((res.status === 429 || (res.status >= 500 && !once)) && !last) {
        maybeSent ||= res.status >= 500
        await sleep(retryAfterMs(res, attempt))
        continue
      }
      const json = (await res.json().catch(() => ({}))) as PostmarkResponse
      const code = typeof json.ErrorCode === 'number' ? json.ErrorCode : undefined
      if (res.ok && !code) return typeof json.MessageID === 'string' ? json.MessageID : null
      const message = json.Message ?? `HTTP ${res.status}`
      const info = { status: res.status, ...(code !== undefined ? { providerCode: code } : {}) }
      if (res.status === 429) throw new MailSendError(`mail: Postmark rate limit, try again later (${message})`, 'rate_limited', recipient, { ...info, retryable: true })
      if (res.status >= 500) throw new MailSendError(`mail: Postmark error ${res.status} (${message})`, 'unavailable', recipient, { ...info, retryable: true })
      // Postmark's own codes: 405 "not allowed to send" (the plan's emails are used up); 412 and 413 the account waits
      // for approval or may not send; 400 and 401 our own sender is not set up or not confirmed there; 10 the server
      // token is wrong or gone.
      if (code === 405) throw new MailSendError(`mail: Postmark's sending limit is reached (${message})`, 'sending_limit', recipient, { ...info, retryable: true })
      if (code === 412 || code === 413 || code === 400 || code === 401 || code === 10) throw new MailSendError(`mail: Postmark does not let this account send (${message})`, 'account_blocked', recipient, { ...info, retryable: true })
      // A staging redirect address bouncing says nothing about the broker's address.
      if (code === 406) throw new MailSendError(`mail: ${recipient} is inactive at Postmark (it bounced or complained before)`, 'recipient_inactive', recipient, { ...info, deadRecipient: !redirected })
      if (code === 300 && /'to'/i.test(message)) throw new MailSendError(`mail: invalid recipient address ${recipient} (${message})`, 'invalid_address', recipient, { ...info, deadRecipient: !redirected })
      throw new MailSendError(`mail: Postmark refused the message: ${message}${code !== undefined ? ` (ErrorCode ${code})` : ''}`, 'rejected', recipient, info)
    }
  }
}

export function createPostmarkSender(cfg: PostmarkConfig, limiter: Limiter, deps: DriverDeps = {}) {
  const domain = cfg.domain.toLowerCase()
  const notify = cfg.notifyDomain?.toLowerCase()
  const canSendAs = (a: string) => domainOf(a) === domain || (!!notify && domainOf(a) === notify)
  const post = createPostmarkPoster(cfg, deps)

  return {
    kind: 'postmark' as const,
    async send(mail: OutboundMail): Promise<{ messageId: string }> {
      assertOwnSender(mail.from, canSendAs)
      const target = domainOf(mail.from) === domain ? cfg.letters : mail.stream === 'updates' ? (cfg.updates ?? cfg.notify) : cfg.notify
      const messageId = newMessageId(domainOf(mail.from))
      const body = postmarkBody(mail, { messageId, stream: target.stream, redirectTo: cfg.redirectTo })
      await limiter.run(() => post(target.token, body, mail.stream === 'updates'))
      return { messageId }
    },
  }
}

// ───────────────────────────── webhooks ─────────────────────────────

const digest = (s: string) => createHash('sha256').update(s).digest()
const sameSecret = (a: string, b: string) => timingSafeEqual(digest(a), digest(b))

/** Basic auth password (any user name) or X-Postmark-Webhook-Token, compared in constant time. */
export function postmarkWebhookAuthorized(headers: Record<string, string>, secret: string | undefined): boolean {
  if (!secret) return false
  const h: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers ?? {})) h[k.toLowerCase()] = String(v)
  const token = h['x-postmark-webhook-token']
  if (token && sameSecret(token, secret)) return true
  const basic = h.authorization?.match(/^Basic\s+([A-Za-z0-9+/=]+)\s*$/i)?.[1]
  if (!basic) return false
  const decoded = Buffer.from(basic, 'base64').toString('utf8')
  const colon = decoded.indexOf(':')
  return colon >= 0 && sameSecret(decoded.slice(colon + 1), secret)
}

/** Bounce types that mean the address is gone for good (Postmark bounce type names). */
const DEAD_BOUNCES = new Set(['HardBounce', 'BadEmailAddress'])
/** Deactivations that say nothing about the address itself. */
const NOT_DEAD_INACTIVE = new Set(['SpamComplaint', 'ManuallyDeactivated'])

interface PostmarkWebhook {
  RecordType?: string
  Type?: string
  Description?: string
  Details?: string
  Email?: string
  Recipient?: string
  From?: string
  Inactive?: boolean
  BouncedAt?: string
  DeliveredAt?: string
  MessageStream?: string
  Metadata?: Record<string, unknown>
  // SubscriptionChange (https://postmarkapp.com/developer/webhooks/subscription-change-webhook)
  ChangedAt?: string
  Origin?: string
  SuppressSending?: boolean
  SuppressionReason?: string | null
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

/**
 * SubscriptionChange: { RecordType, MessageID, ServerID, MessageStream, ChangedAt, Recipient, Origin (Recipient |
 * Customer | Admin), SuppressSending (true: suppressed, false: reactivated), SuppressionReason (HardBounce |
 * SpamComplaint | ManualSuppression; null on reactivation), Tag, Metadata }.
 */
function subscriptionEvent(p: PostmarkWebhook, now: number): MailEvent {
  const recipient = str(p.Recipient) ?? str(p.Email)
  if (!recipient) throw new WebhookError('Postmark webhook without a recipient', 400)
  if (typeof p.SuppressSending !== 'boolean') throw new WebhookError('Postmark SubscriptionChange without SuppressSending', 400)
  const at = Date.parse(p.ChangedAt ?? '')
  const reason = str(p.SuppressionReason)
  const meta = p.Metadata && typeof p.Metadata === 'object' ? p.Metadata : {}
  return {
    type: 'subscription',
    provider: 'postmark',
    messageId: str(meta[META_MESSAGE_ID]),
    from: null,
    recipient: addressOf(recipient),
    permanent: false,
    at: Number.isFinite(at) ? at : now,
    detail: [p.SuppressSending ? 'suppressed' : 'reactivated', reason, str(p.Origin)].filter(Boolean).join(': ').slice(0, 300),
    stream: str(p.MessageStream),
    suppress: p.SuppressSending,
    suppressionReason: reason,
    origin: str(p.Origin),
  }
}

/** One Postmark webhook payload as a MailEvent; null for record types we do not use (Open, Click, ...). */
export function postmarkEvent(p: PostmarkWebhook, now: number): MailEvent | null {
  if (p.RecordType === 'SubscriptionChange') return subscriptionEvent(p, now)
  const type = p.RecordType === 'Bounce' ? 'bounce' : p.RecordType === 'SpamComplaint' ? 'complaint' : p.RecordType === 'Delivery' ? 'delivery' : null
  if (!type) return null
  const meta = p.Metadata && typeof p.Metadata === 'object' ? p.Metadata : {}
  const recipient = str(p.Email) ?? str(p.Recipient)
  if (!recipient) throw new WebhookError('Postmark webhook without a recipient', 400)
  const atRaw = Date.parse((type === 'delivery' ? p.DeliveredAt : p.BouncedAt) ?? '')
  const from = str(meta[META_FROM]) ?? str(p.From)
  const bounceType = str(p.Type) ?? ''
  const permanent = type === 'bounce' && (DEAD_BOUNCES.has(bounceType) || (p.Inactive === true && !NOT_DEAD_INACTIVE.has(bounceType)))
  return {
    type,
    provider: 'postmark',
    messageId: str(meta[META_MESSAGE_ID]),
    from: from ? addressOf(from) : null,
    recipient: addressOf(recipient),
    permanent,
    at: Number.isFinite(atRaw) ? atRaw : now,
    detail: [bounceType, str(p.Description) ?? str(p.Details)].filter(Boolean).join(': ').slice(0, 300),
    stream: str(p.MessageStream),
  }
}

export function createPostmarkEvents(cfg: { webhookSecret?: string | undefined }, deps: DriverDeps = {}): MailEventSource {
  const now = deps.now ?? Date.now
  return {
    provider: 'postmark',
    parse(body, headers) {
      if (!postmarkWebhookAuthorized(headers, cfg.webhookSecret)) throw new WebhookError('Postmark webhook not authenticated', 401)
      let payload: unknown = body
      if (typeof body === 'string') {
        try {
          payload = JSON.parse(body)
        } catch {
          throw new WebhookError('Postmark webhook body is not JSON', 400)
        }
      }
      if (!payload || typeof payload !== 'object') throw new WebhookError('Postmark webhook body is not an object', 400)
      const items = (Array.isArray(payload) ? payload : [payload]) as PostmarkWebhook[]
      return items.flatMap((p) => {
        const e = postmarkEvent(p, now())
        return e ? [e] : []
      })
    },
  }
}
