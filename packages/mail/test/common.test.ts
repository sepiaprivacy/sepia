import { describe, expect, it } from 'vitest'
import { compose, createRateLimiter, messageIdList, normalizeMessageId, slug } from '../src/common.ts'
import { createMailDriver } from '../src/index.ts'

describe('redirect (MAIL_REDIRECT_TO)', () => {
  it('rewrites To, keeps the broker in X-Original-To, and never addresses the broker', async () => {
    const c = await compose({ from: 'jordan.k7x2@mail.example.com', to: 'Acme Privacy <privacy@acme-data.com>', subject: 'Deletion request', text: 'Hello' }, { messageIdDomain: 'mail.example.com', redirectTo: 'staging@team.example' })
    const raw = c.raw.toString()
    expect(c.envelopeTo).toBe('staging@team.example')
    expect(raw).toMatch(/^To: staging@team\.example$/m)
    expect(raw).toMatch(/^X-Original-To: Acme Privacy <privacy@acme-data\.com>$/m)
    expect(raw.split(/\r\n\r\n/)[0]).not.toMatch(/^(To|Cc|Bcc):.*acme-data/im)
  })

  it('SES driver hands SES only the redirect address', async () => {
    const sent: { to: string; raw: Buffer }[] = []
    const driver = createMailDriver(
      { MAIL_DRIVER: 'ses', AWS_REGION: 'eu-west-1', MAIL_DOMAIN: 'mail.example.com', SES_INBOUND_BUCKET: 'b', SES_SNS_TOPIC_ARN: 'arn:aws:sns:eu-west-1:1:t', MAIL_REDIRECT_TO: 'me@team.example' },
      { sesSendRaw: async (i) => (sent.push(i), { MessageId: 'x1' }) },
    )
    const res = await driver.send({ from: 'a.b2c3@mail.example.com', to: 'privacy@acme-data.com', subject: 's', text: 't' })
    expect(res.messageId).toBe('<x1@eu-west-1.amazonses.com>')
    expect(sent[0]!.to).toBe('me@team.example')
    expect(sent[0]!.raw.toString()).toMatch(/^X-Original-To: privacy@acme-data\.com$/m)
  })

  it('without redirect, sends to the broker and adds no X-Original-To', async () => {
    const c = await compose({ from: 'a@mail.example.com', to: 'privacy@acme-data.com', subject: 's', text: 't' }, { messageIdDomain: 'mail.example.com' })
    expect(c.envelopeTo).toBe('privacy@acme-data.com')
    expect(c.raw.toString()).not.toMatch(/X-Original-To/i)
  })
})

describe('helpers', () => {
  it('slugs hints', () => {
    expect(slug('Jordan Lée')).toBe('jordan.lee')
    expect(slug('  ...  ')).toBe('user')
    expect(slug('ÅSA O’Brien-Smith the Third of Many Names')).toMatch(/^[a-z0-9.]{1,24}$/)
  })
  it('normalises message ids', () => {
    expect(normalizeMessageId('abc@x')).toBe('<abc@x>')
    expect(normalizeMessageId(' <abc@x> ')).toBe('<abc@x>')
    expect(messageIdList('<a@x>\r\n <b@y>')).toEqual(['<a@x>', '<b@y>'])
    expect(messageIdList(['<a@x>', '<a@x>'])).toEqual(['<a@x>'])
  })
  it('folds a long subject and encodes non-ASCII text', async () => {
    const c = await compose({ from: 'a@mail.example.com', to: 'b@acme-data.com', subject: 'Löschantrag '.repeat(10), text: 'Grüße\n' }, { messageIdDomain: 'mail.example.com' })
    const raw = c.raw.toString()
    expect(raw).toMatch(/^Subject: =\?UTF-8\?/m)
    expect(raw).toMatch(/Content-Transfer-Encoding: quoted-printable/)
  })
})

describe('rate limiter', () => {
  it('starts at most N sends in any rolling second', async () => {
    let t = 0
    const waits: number[] = []
    const limiter = createRateLimiter(
      2,
      () => t,
      async (ms) => {
        waits.push(ms)
        t += ms
      },
    )
    const starts: number[] = []
    await Promise.all(Array.from({ length: 5 }, () => limiter.run(async () => void starts.push(t))))
    expect(starts).toEqual([0, 0, 1000, 1000, 2000])
  })

  it('keeps going after a failing send', async () => {
    const limiter = createRateLimiter(100)
    await expect(limiter.run(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    await expect(limiter.run(async () => 7)).resolves.toBe(7)
  })
})

describe('createMailDriver', () => {
  it('picks the driver and validates configuration', () => {
    expect(createMailDriver({ MAIL_DRIVER: 'mailpit' }).kind).toBe('mailpit')
    expect(createMailDriver({ MAIL_DRIVER: 'smtp', SELF_MAILBOX: 'me@example.org', SMTP_HOST: 'smtp.example.org' }).kind).toBe('smtp')
    expect(() => createMailDriver({ MAIL_DRIVER: 'ses' })).toThrow(/AWS_REGION/)
    expect(() => createMailDriver({ MAIL_DRIVER: 'pigeon' })).toThrow(/unknown MAIL_DRIVER/)
  })

  it('smtp mode provisions the configured mailbox and refuses other senders', async () => {
    const d = createMailDriver({ MAIL_DRIVER: 'smtp', SELF_MAILBOX: 'Me <me@example.org>', SMTP_HOST: 'smtp.example.org' })
    expect(await d.provisionMailbox('whatever')).toBe('me@example.org')
    await expect(d.send({ from: 'other@example.org', to: 'x@acme-data.com', subject: 's', text: 't' })).rejects.toThrow(/not one of our mailboxes/)
  })
})
