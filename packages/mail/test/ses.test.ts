import { execFileSync } from 'node:child_process'
import { createSign, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createMailDriver, WebhookError } from '../src/index.ts'
import { clearCertCache, stringToSign, type SnsMessage } from '../src/sns.ts'

const TOPIC = 'arn:aws:sns:us-east-1:123456789012:sepia-inbound'
const CERT_URL = 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-0000000000000000000000.pem'
const BUCKET = 'sepia-inbound-test'

let certPem = ''
let keyPem = ''
let dir = ''

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'bh-mail-sns-'))
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-days', '2', '-subj', '/CN=sns.amazonaws.com'], { stdio: 'ignore' })
    certPem = readFileSync(join(dir, 'cert.pem'), 'utf8')
    keyPem = readFileSync(join(dir, 'key.pem'), 'utf8')
  } catch {
    // No openssl: a bare public key verifies the same way.
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
    certPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    keyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  }
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))
beforeEach(() => clearCertCache())

function sign(m: Omit<SnsMessage, 'Signature' | 'SignatureVersion' | 'SigningCertURL'> & { SigningCertURL?: string }, version: '1' | '2' = '2'): SnsMessage {
  const full = { SignatureVersion: version, SigningCertURL: CERT_URL, ...m, Signature: '' } as SnsMessage
  full.Signature = createSign(version === '1' ? 'RSA-SHA1' : 'RSA-SHA256').update(stringToSign(full), 'utf8').sign(keyPem, 'base64')
  return full
}

const RAW = [
  'Return-Path: <bounce@acme-data.com>',
  'DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=acme-data.com; s=s1; h=from:to:subject; bh=x; b=y',
  'From: Acme Privacy <privacy@acme-data.com>',
  'To: jordan.k7x2@mail.example.com',
  'Subject: Re: Deletion request req-0000abcd',
  'Message-ID: <reply-9@acme-data.com>',
  'In-Reply-To: <0100018c-abc-000000@email.amazonses.com>',
  'References: <0100018c-abc-000000@email.amazonses.com>',
  'Date: Mon, 21 Dec 2026 10:00:00 +0000',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Your data has been deleted.',
  '',
].join('\r\n')

function notification(over: { spf?: string; dkim?: string; dmarc?: string; source?: string; bucket?: string } = {}) {
  return {
    notificationType: 'Received',
    mail: { timestamp: '2026-12-21T10:00:00.000Z', source: over.source ?? 'bounce@acme-data.com', messageId: 'abc123', destination: ['jordan.k7x2@mail.example.com'] },
    receipt: {
      timestamp: '2026-12-21T10:00:01.000Z',
      processingTimeMillis: 400,
      recipients: ['jordan.k7x2@mail.example.com'],
      spamVerdict: { status: 'PASS' },
      virusVerdict: { status: 'PASS' },
      spfVerdict: { status: over.spf ?? 'PASS' },
      dkimVerdict: { status: over.dkim ?? 'PASS' },
      dmarcVerdict: { status: over.dmarc ?? 'PASS' },
      action: { type: 'S3', topicArn: TOPIC, bucketName: over.bucket ?? BUCKET, objectKey: 'inbound/abc123' },
    },
  }
}

function setup(now = Date.parse('2026-12-21T10:05:00Z')) {
  const fetched: string[] = []
  const certFetches: string[] = []
  const s3Reads: string[] = []
  const sent: { raw: Buffer; from: string; to: string; configurationSet?: string | undefined }[] = []
  const env = { MAIL_DRIVER: 'ses', AWS_REGION: 'us-east-1', MAIL_DOMAIN: 'mail.example.com', SES_INBOUND_BUCKET: BUCKET, SES_SNS_TOPIC_ARN: TOPIC, SES_CONFIGURATION_SET: 'letters' }
  const driver = createMailDriver(env, {
    now: () => now,
    fetchCert: async (url) => {
      certFetches.push(url)
      return certPem
    },
    fetch: (async (url: string) => {
      fetched.push(String(url))
      return new Response('<ConfirmSubscriptionResponse/>', { status: 200 })
    }) as typeof fetch,
    getObject: async (bucket, key) => {
      s3Reads.push(`${bucket}/${key}`)
      return Buffer.from(RAW)
    },
    sesSendRaw: async (input) => {
      sent.push(input)
      return { MessageId: '0100018c-abc-000000' }
    },
  })
  return { driver, fetched, certFetches, s3Reads, sent }
}

const notify = (n: unknown, version: '1' | '2' = '2') =>
  sign({ Type: 'Notification', MessageId: 'm-1', TopicArn: TOPIC, Subject: 'Amazon SES Email Receipt Notification', Message: JSON.stringify(n), Timestamp: '2026-12-21T10:00:02.000Z' }, version)

describe('SES webhook', () => {
  it('turns a signed SES receipt notification into InboundMail via S3', async () => {
    const { driver, s3Reads, certFetches } = setup()
    const [mail, ...rest] = await driver.parseWebhook!(JSON.stringify(notify(notification())), { 'X-Amz-Sns-Message-Type': 'Notification' })
    expect(rest).toEqual([])
    expect(s3Reads).toEqual([`${BUCKET}/inbound/abc123`])
    expect(certFetches).toEqual([CERT_URL])
    expect(mail).toMatchObject({
      to: 'jordan.k7x2@mail.example.com',
      from: 'privacy@acme-data.com',
      subject: 'Re: Deletion request req-0000abcd',
      messageId: '<reply-9@acme-data.com>',
      inReplyTo: '<0100018c-abc-000000@email.amazonses.com>',
      references: ['<0100018c-abc-000000@email.amazonses.com>'],
      spf: 'pass',
      dkim: 'pass',
      receivedAt: Date.parse('2026-12-21T10:00:01.000Z'),
      raw: RAW,
    })
    expect(mail!.text.trim()).toBe('Your data has been deleted.')
  })

  it('accepts SignatureVersion 1 and an object body', async () => {
    const { driver } = setup()
    const out = await driver.parseWebhook!(notify(notification(), '1'), {})
    expect(out).toHaveLength(1)
  })

  it('maps SES verdicts with alignment', async () => {
    const { driver } = setup()
    const run = async (n: ReturnType<typeof notification>) => (await driver.parseWebhook!(notify(n), {}))[0]!
    expect(await run(notification({ spf: 'FAIL', dkim: 'FAIL' }))).toMatchObject({ spf: 'fail', dkim: 'fail' })
    expect(await run(notification({ spf: 'GRAY', dkim: 'PROCESSING_FAILED' }))).toMatchObject({ spf: 'none', dkim: 'unknown' })
    // Envelope on another domain: SPF pass does not count, DKIM (aligned signature) still does.
    expect(await run(notification({ source: 'bounce@sendgrid.net' }))).toMatchObject({ spf: 'none', dkim: 'pass' })
    // DMARC fail overrides.
    expect(await run(notification({ dmarc: 'FAIL' }))).toMatchObject({ spf: 'none', dkim: 'none' })
  })

  it('flags what SES judged spam and what it judged a virus, each on its own', async () => {
    const { driver } = setup()
    const run = async (n: ReturnType<typeof notification>) => (await driver.parseWebhook!(notify(n), {}))[0]!
    expect(await run(notification())).not.toHaveProperty('spam')
    expect(await run(notification())).not.toHaveProperty('virus')
    const spam = notification()
    spam.receipt.spamVerdict = { status: 'FAIL' }
    expect(await run(spam)).toMatchObject({ spam: true })
    expect((await run(spam)).virus).toBeUndefined()
    const virus = notification()
    virus.receipt.virusVerdict = { status: 'FAIL' }
    expect(await run(virus)).toMatchObject({ virus: true })
    expect((await run(virus)).spam).toBeUndefined()
    // GRAY is "not sure": kept.
    const gray = notification()
    gray.receipt.spamVerdict = { status: 'GRAY' }
    expect((await run(gray)).spam).toBeUndefined()
  })

  it('rejects a tampered message', async () => {
    const { driver, s3Reads } = setup()
    const m = notify(notification())
    m.Message = m.Message.replace('inbound/abc123', 'inbound/other')
    await expect(driver.parseWebhook!(m, {})).rejects.toMatchObject({ name: 'WebhookError', status: 403 })
    expect(s3Reads).toEqual([])
  })

  it('rejects another topic, a foreign cert host, and stale messages, without fetching the cert', async () => {
    const { driver, certFetches } = setup()
    const other = sign({ Type: 'Notification', MessageId: 'm', TopicArn: 'arn:aws:sns:us-east-1:999999999999:evil', Message: '{}', Timestamp: '2026-12-21T10:00:00Z' })
    await expect(driver.parseWebhook!(other, {})).rejects.toBeInstanceOf(WebhookError)
    for (const url of ['https://sns.us-east-1.amazonaws.com.evil.example/cert.pem', 'http://sns.us-east-1.amazonaws.com/cert.pem', 'https://sns.eu-west-1.amazonaws.com/cert.pem', 'https://evil.example/sns.us-east-1.amazonaws.com/cert.pem', 'https://sns.us-east-1.amazonaws.com:8443/cert.pem']) {
      const m = sign({ Type: 'Notification', MessageId: 'm', TopicArn: TOPIC, Message: '{}', Timestamp: '2026-12-21T10:00:00Z', SigningCertURL: url })
      await expect(driver.parseWebhook!(m, {})).rejects.toMatchObject({ status: 403 })
    }
    expect(certFetches).toEqual([])
    const stale = sign({ Type: 'Notification', MessageId: 'm', TopicArn: TOPIC, Message: '{}', Timestamp: '2026-12-01T10:00:00Z' })
    await expect(driver.parseWebhook!(stale, {})).rejects.toThrow(/stale/)
  })

  it('refuses an S3 action for another bucket', async () => {
    const { driver, s3Reads } = setup()
    await expect(driver.parseWebhook!(notify(notification({ bucket: 'someone-elses' })), {})).rejects.toMatchObject({ status: 400 })
    expect(s3Reads).toEqual([])
  })

  it('confirms a subscription only for our topic on an amazonaws.com https URL', async () => {
    const { driver, fetched } = setup()
    const good = `https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(TOPIC)}&Token=tok`
    const sub = (url: string) => sign({ Type: 'SubscriptionConfirmation', MessageId: 's', TopicArn: TOPIC, Message: 'confirm', Timestamp: '2026-12-21T10:00:00Z', SubscribeURL: url, Token: 'tok' })
    expect(await driver.parseWebhook!(sub(good), { 'x-amz-sns-message-type': 'SubscriptionConfirmation' })).toEqual([])
    expect(fetched).toEqual([good])
    await expect(driver.parseWebhook!(sub('https://evil.example/?TopicArn=' + encodeURIComponent(TOPIC)), {})).rejects.toMatchObject({ status: 403 })
    await expect(driver.parseWebhook!(sub('https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=arn:aws:sns:us-east-1:1:other&Token=t'), {})).rejects.toMatchObject({ status: 403 })
    expect(fetched).toHaveLength(1)
  })

  it('ignores non-receipt notifications and rejects a mismatched type header', async () => {
    const { driver } = setup()
    expect(await driver.parseWebhook!(notify({ notificationType: 'Bounce' }), {})).toEqual([])
    await expect(driver.parseWebhook!(notify(notification()), { 'x-amz-sns-message-type': 'SubscriptionConfirmation' })).rejects.toMatchObject({ status: 400 })
    await expect(driver.parseWebhook!('not json', {})).rejects.toMatchObject({ status: 400 })
  })
})

describe('SES send', () => {
  it('sends raw plain text with threading headers and returns the SES Message-ID', async () => {
    const { driver, sent } = setup()
    const res = await driver.send({ from: 'Jordan Lee <jordan.k7x2@mail.example.com>', to: 'privacy@acme-data.com', subject: 'Deletion request req-0000abcd', text: 'Please delete my data.', inReplyTo: '<b@acme-data.com>', references: ['<a@mail.example.com>'] })
    expect(res.messageId).toBe('<0100018c-abc-000000@email.amazonses.com>')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ from: 'jordan.k7x2@mail.example.com', to: 'privacy@acme-data.com', configurationSet: 'letters' })
    const raw = sent[0]!.raw.toString()
    expect(raw).toMatch(/^Message-ID: <[a-z2-7]{26}@mail\.example\.com>$/m)
    expect(raw).toMatch(/^In-Reply-To: <b@acme-data\.com>$/m)
    expect(raw).toMatch(/^References: <a@mail\.example\.com> <b@acme-data\.com>$/m)
    expect(raw).toMatch(/^Content-Type: text\/plain/m)
    expect(raw).not.toMatch(/text\/html|multipart/i)
  })

  it('refuses to send from an address outside MAIL_DOMAIN', async () => {
    const { driver, sent } = setup()
    await expect(driver.send({ from: 'ceo@example.com', to: 'privacy@acme-data.com', subject: 's', text: 't' })).rejects.toThrow(/not one of our mailboxes/)
    expect(sent).toEqual([])
  })

  it('provisions slug.xxxx@MAIL_DOMAIN mailboxes and polls nothing', async () => {
    const { driver } = setup()
    expect(await driver.provisionMailbox('Jordan Lée!')).toMatch(/^jordan\.lee\.[a-z2-7]{4}@mail\.example\.com$/)
    expect(await driver.poll()).toEqual([])
  })
})
