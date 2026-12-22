// Amazon SNS HTTP(S) message verification.
// https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html

import { createVerify } from 'node:crypto'

export interface SnsMessage {
  Type: 'Notification' | 'SubscriptionConfirmation' | 'UnsubscribeConfirmation' | string
  MessageId: string
  TopicArn: string
  Message: string
  Timestamp: string
  SignatureVersion: string
  Signature: string
  SigningCertURL: string
  Subject?: string
  SubscribeURL?: string
  Token?: string
}

export class WebhookError extends Error {
  constructor(
    message: string,
    /** HTTP status the endpoint should answer with. */
    readonly status: 400 | 401 | 403,
  ) {
    super(message)
    this.name = 'WebhookError'
  }
}

export function regionOfTopic(topicArn: string): string {
  const parts = topicArn.split(':')
  if (parts.length < 6 || parts[0] !== 'arn' || parts[2] !== 'sns' || !/^[a-z0-9-]+$/.test(parts[3] ?? '')) throw new Error(`mail: not an SNS topic ARN: ${topicArn}`)
  return parts[3]!
}

/** True for `https://sns.<region>.amazonaws.com/...` with nothing unusual (no port, no credentials). */
export function isSnsUrl(url: string, region: string, pathSuffix?: string): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  return (
    u.protocol === 'https:' &&
    u.hostname === `sns.${region}.amazonaws.com` &&
    u.port === '' &&
    u.username === '' &&
    u.password === '' &&
    (!pathSuffix || u.pathname.endsWith(pathSuffix))
  )
}

export function stringToSign(m: SnsMessage): string {
  const keys =
    m.Type === 'Notification'
      ? ['Message', 'MessageId', ...(m.Subject !== undefined && m.Subject !== null ? ['Subject'] : []), 'Timestamp', 'TopicArn', 'Type']
      : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type']
  return keys.map((k) => `${k}\n${(m as unknown as Record<string, string>)[k] ?? ''}\n`).join('')
}

export function parseSnsBody(body: unknown): SnsMessage {
  let obj: unknown = body
  if (Buffer.isBuffer(obj)) obj = obj.toString('utf8')
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj)
    } catch {
      throw new WebhookError('body is not JSON', 400)
    }
  }
  const m = obj as Partial<SnsMessage> | null
  if (!m || typeof m !== 'object' || typeof m.Type !== 'string' || typeof m.Signature !== 'string' || typeof m.SigningCertURL !== 'string' || typeof m.TopicArn !== 'string' || typeof m.Message !== 'string') {
    throw new WebhookError('not an SNS message', 400)
  }
  return m as SnsMessage
}

export interface VerifyOptions {
  topicArn: string
  fetchCert: (url: string) => Promise<string>
  now?: number
  /** Reject messages older than this (replays). Default 24 h. */
  maxAgeMs?: number
}

const certCache = new Map<string, Promise<string>>()

/** Throws a WebhookError unless the message is for our topic and carries a valid Amazon signature. */
export async function verifySnsMessage(m: SnsMessage, opts: VerifyOptions): Promise<void> {
  if (m.TopicArn !== opts.topicArn) throw new WebhookError(`unexpected topic ${m.TopicArn}`, 403)
  const region = regionOfTopic(opts.topicArn)
  if (!isSnsUrl(m.SigningCertURL, region, '.pem')) throw new WebhookError('signing certificate URL is not on sns.<region>.amazonaws.com', 403)
  const alg = m.SignatureVersion === '1' ? 'RSA-SHA1' : m.SignatureVersion === '2' ? 'RSA-SHA256' : null
  if (!alg) throw new WebhookError(`unsupported SignatureVersion ${m.SignatureVersion}`, 403)
  let cert = certCache.get(m.SigningCertURL)
  if (!cert) {
    cert = opts.fetchCert(m.SigningCertURL)
    certCache.set(m.SigningCertURL, cert)
    cert.catch(() => certCache.delete(m.SigningCertURL))
  }
  const pem = await cert
  let ok = false
  try {
    ok = createVerify(alg).update(stringToSign(m), 'utf8').verify(pem, m.Signature, 'base64')
  } catch {
    ok = false
  }
  if (!ok) throw new WebhookError('invalid SNS signature', 403)
  const ts = Date.parse(m.Timestamp)
  const now = opts.now ?? Date.now()
  if (!Number.isFinite(ts) || now - ts > (opts.maxAgeMs ?? 86_400_000)) throw new WebhookError('stale SNS message', 403)
}

/** Default certificate fetcher; only ever called with a URL that passed `isSnsUrl`. */
export function httpsCertFetcher(fetchFn: typeof fetch = fetch): (url: string) => Promise<string> {
  return async (url) => {
    const res = await fetchFn(url, { redirect: 'error' })
    if (!res.ok) throw new Error(`mail: fetching SNS certificate -> ${res.status}`)
    const pem = await res.text()
    if (!pem.includes('-----BEGIN CERTIFICATE-----')) throw new Error('mail: SNS certificate is not PEM')
    return pem
  }
}

/** For tests. */
export function clearCertCache(): void {
  certCache.clear()
}
