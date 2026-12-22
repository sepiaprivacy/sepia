// Cloud: Amazon SES for sending and receiving.
//
// Sending: SESv2 SendEmail with Raw content we build (plain text, our threading headers). Note that SES replaces the
// Message-ID header of every message it sends with `<SES-MessageId@<region>.amazonses.com>` (us-east-1:
// `@email.amazonses.com`); that is the id brokers reply to, so it is the one `send()` returns.
//
// Receiving: a catch-all receipt rule on MAIL_DOMAIN stores every message in SES_INBOUND_BUCKET and publishes a
// notification to SES_SNS_TOPIC_ARN, which is subscribed to the API's inbound endpoint. `parseWebhook()` verifies the
// SNS signature, confirms the subscription, reads the stored message from S3 and returns it. `poll()` returns [].

import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2'
import type { InboundMail, MailDriver, OutboundMail } from '@sepia/contracts'
import type { ParsedMail } from 'mailparser'
import { aligned, type Verdict } from './auth-results.ts'
import { assertOwnSender, compose, domainOf, mailboxFor } from './common.ts'
import { headerValues, parseInbound } from './parse.ts'
import { httpsCertFetcher, isSnsUrl, parseSnsBody, regionOfTopic, verifySnsMessage, WebhookError } from './sns.ts'
import type { DriverDeps, Limiter } from './types.ts'

export interface SesConfig {
  region: string
  domain: string
  /** Second sending domain for customer email (sign-in links, invites, alerts); never receives. */
  notifyDomain?: string | undefined
  inboundBucket: string
  topicArn: string
  /** Optional second topic carrying configuration-set events (bounces, complaints). Verified, then ignored for now. */
  eventsTopicArn?: string | undefined
  configurationSet?: string | undefined
  redirectTo?: string | undefined
}

interface SesVerdict {
  status?: string
}

export interface SesReceivedNotification {
  notificationType: string
  mail: { timestamp: string; source: string; messageId: string; destination: string[] }
  receipt: {
    timestamp: string
    recipients: string[]
    spfVerdict?: SesVerdict
    dkimVerdict?: SesVerdict
    dmarcVerdict?: SesVerdict
    spamVerdict?: SesVerdict
    virusVerdict?: SesVerdict
    action: { type: string; bucketName?: string; objectKey?: string; encoding?: string; topicArn?: string }
  }
  /** Present when the receipt action is SNS (message included in the notification). */
  content?: string
}

export function sesMessageIdHeader(sesMessageId: string, region: string): string {
  return `<${sesMessageId}@${region === 'us-east-1' ? 'email' : region}.amazonses.com>`
}

function mapStatus(s: SesVerdict | undefined): Verdict {
  switch (s?.status?.toUpperCase()) {
    case 'PASS':
      return 'pass'
    case 'FAIL':
      return 'fail'
    case 'GRAY':
      return 'none'
    default:
      return 'unknown'
  }
}

/**
 * Turns the SES receipt verdicts into aligned verdicts (see auth-results.ts for why alignment matters):
 * - SPF counts only when the envelope sender (`mail.source`) is aligned with From.
 * - SES gives one DKIM verdict for the whole message, so a DKIM pass counts only when every DKIM signature is for
 *   the From domain, or when SES's DMARC verdict passed without an aligned SPF pass (then an aligned DKIM signature
 *   must have passed).
 * - A DMARC fail downgrades every pass to none.
 */
export function sesVerdicts(n: SesReceivedNotification, parsed: ParsedMail, fromDomain: string): { spf: Verdict; dkim: Verdict } {
  const envelopeDomain = domainOf(n.mail.source ?? '')
  const spfAligned = aligned(envelopeDomain, fromDomain)
  const spfRaw = mapStatus(n.receipt.spfVerdict)
  let spf: Verdict = spfRaw === 'pass' || spfRaw === 'fail' ? (spfAligned ? spfRaw : 'none') : spfRaw
  const sigDomains = headerValues(parsed, 'dkim-signature')
    .map((h) => h.value.match(/(?:^|;)\s*d\s*=\s*([^;\s]+)/i)?.[1]?.toLowerCase() ?? '')
    .filter(Boolean)
  const dkimRaw = mapStatus(n.receipt.dkimVerdict)
  const dmarc = mapStatus(n.receipt.dmarcVerdict)
  let dkim: Verdict
  if (dkimRaw === 'pass') {
    const allAligned = sigDomains.length > 0 && sigDomains.every((d) => aligned(d, fromDomain))
    dkim = allAligned || (dmarc === 'pass' && spf !== 'pass') ? 'pass' : 'none'
  } else if (dkimRaw === 'fail') {
    dkim = sigDomains.some((d) => aligned(d, fromDomain)) ? 'fail' : 'none'
  } else dkim = dkimRaw
  if (dmarc === 'fail') {
    if (spf === 'pass') spf = 'none'
    if (dkim === 'pass') dkim = 'none'
  }
  return { spf, dkim }
}

function lowerKeys(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(h ?? {})) out[k.toLowerCase()] = String(v)
  return out
}

export function createSesDriver(cfg: SesConfig, limiter: Limiter, deps: DriverDeps = {}): MailDriver {
  const domain = cfg.domain.toLowerCase()
  const isOurs = (a: string) => domainOf(a) === domain
  const notify = cfg.notifyDomain?.toLowerCase()
  const canSendAs = (a: string) => isOurs(a) || (!!notify && domainOf(a) === notify)
  const fetchFn = deps.fetch ?? fetch
  const fetchCert = deps.fetchCert ?? httpsCertFetcher(fetchFn)
  const topicRegion = regionOfTopic(cfg.topicArn)

  let ses: SESv2Client | undefined
  const sesSendRaw =
    deps.sesSendRaw ??
    (async (input: { raw: Buffer; from: string; to: string; configurationSet?: string | undefined }) => {
      ses ??= new SESv2Client({ region: cfg.region })
      return ses.send(
        new SendEmailCommand({
          FromEmailAddress: input.from,
          Destination: { ToAddresses: [input.to] },
          Content: { Raw: { Data: input.raw } },
          ...(input.configurationSet ? { ConfigurationSetName: input.configurationSet } : {}),
        }),
      )
    })

  let s3: S3Client | undefined
  const getObject =
    deps.getObject ??
    (async (bucket: string, key: string) => {
      s3 ??= new S3Client({ region: cfg.region })
      const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
      if (!res.Body) throw new Error(`mail: empty S3 object ${key}`)
      return Buffer.from(await res.Body.transformToByteArray())
    })

  async function received(n: SesReceivedNotification): Promise<InboundMail[]> {
    const { action } = n.receipt
    let raw: Buffer
    if (action.type === 'S3') {
      if (action.bucketName !== cfg.inboundBucket || !action.objectKey) throw new WebhookError(`S3 action for unexpected bucket ${action.bucketName}`, 400)
      raw = await getObject(action.bucketName, action.objectKey)
    } else if (action.type === 'SNS' && typeof n.content === 'string') {
      raw = Buffer.from(n.content, action.encoding === 'BASE64' ? 'base64' : 'utf8')
    } else {
      throw new WebhookError(`unsupported SES receipt action ${action.type}`, 400)
    }
    const to = n.receipt.recipients.map((r) => r.toLowerCase()).find(isOurs) ?? n.receipt.recipients[0]?.toLowerCase()
    const receivedAt = Date.parse(n.receipt.timestamp || n.mail.timestamp)
    const mail = await parseInbound(raw, {
      ...(to ? { to } : {}),
      receivedAt: Number.isFinite(receivedAt) ? receivedAt : (deps.now ?? Date.now)(),
      auth: (parsed, fromDomain) => sesVerdicts(n, parsed, fromDomain),
    })
    // SES scans inbound mail. The API drops a virus always, and spam unless it is a reply the sender check accepts.
    if (mapStatus(n.receipt.spamVerdict) === 'fail') mail.spam = true
    if (mapStatus(n.receipt.virusVerdict) === 'fail') mail.virus = true
    return [mail]
  }

  return {
    kind: 'ses',
    async send(mail: OutboundMail) {
      assertOwnSender(mail.from, canSendAs)
      const composed = await compose(mail, { messageIdDomain: domainOf(mail.from), redirectTo: cfg.redirectTo })
      const res = await limiter.run(() => sesSendRaw({ raw: composed.raw, from: composed.envelopeFrom, to: composed.envelopeTo, configurationSet: cfg.configurationSet }))
      return { messageId: res.MessageId ? sesMessageIdHeader(res.MessageId, cfg.region) : composed.messageId }
    },
    async provisionMailbox(hint: string) {
      return mailboxFor(hint, domain)
    },
    async poll() {
      return []
    },
    async parseWebhook(body: unknown, headers: Record<string, string>) {
      const m = parseSnsBody(body)
      const typeHeader = lowerKeys(headers)['x-amz-sns-message-type']
      if (typeHeader && typeHeader !== m.Type) throw new WebhookError('message type header does not match body', 400)
      const topicArn = cfg.eventsTopicArn && m.TopicArn === cfg.eventsTopicArn ? cfg.eventsTopicArn : cfg.topicArn
      await verifySnsMessage(m, { topicArn, fetchCert, ...(deps.now ? { now: deps.now() } : {}) })
      if (m.Type === 'SubscriptionConfirmation') {
        const url = m.SubscribeURL ?? ''
        if (!isSnsUrl(url, topicRegion) || new URL(url).searchParams.get('TopicArn') !== topicArn) throw new WebhookError('SubscribeURL is not for our topic', 403)
        const res = await fetchFn(url, { redirect: 'error' })
        if (!res.ok) throw new Error(`mail: confirming SNS subscription -> ${res.status}`)
        return []
      }
      if (m.Type !== 'Notification' || topicArn !== cfg.topicArn) return []
      let n: SesReceivedNotification
      try {
        n = JSON.parse(m.Message) as SesReceivedNotification
      } catch {
        throw new WebhookError('SNS Message is not JSON', 400)
      }
      if (n.notificationType !== 'Received' || !n.receipt || !n.mail) return []
      return received(n)
    },
  }
}
