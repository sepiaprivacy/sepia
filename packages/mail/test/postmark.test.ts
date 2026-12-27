// Postmark outbound driver and webhook parsing, against a mocked fetch.

import { describe, expect, it } from 'vitest'
import { createMailDriver, createMailEvents, MailSendError, WebhookError } from '../src/index.ts'
import { META_FROM, META_MESSAGE_ID, postmarkWebhookAuthorized } from '../src/postmark.ts'

const LETTERS_TOKEN = 'letters-server-token'
const NOTIFY_TOKEN = 'notify-server-token'
const SECRET = 'a-webhook-secret-of-at-least-24-chars'
const FROM = 'Jordan Lee <jordan.lee.k7x2@mail.example.com>'

interface Call {
  url: string
  headers: Record<string, string>
  body: any
}

function mockFetch(responses: (Response | (() => Response))[]) {
  const calls: Call[] = []
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: Object.fromEntries(new Headers(init?.headers).entries()), body: JSON.parse(String(init?.body)) })
    const next = responses.shift() ?? ok()
    return typeof next === 'function' ? next() : next
  }) as typeof globalThis.fetch
  return { fetch, calls }
}

const ok = () => new Response(JSON.stringify({ To: 'x', SubmittedAt: '2026-12-21T10:00:00Z', MessageID: 'b7bc2f4a-e38e-4336-af7d-e6c392c2f817', ErrorCode: 0, Message: 'OK' }), { status: 200 })
const err = (status: number, code: number, message: string, headers: Record<string, string> = {}) => new Response(JSON.stringify({ ErrorCode: code, Message: message }), { status, headers })

function driver(fetch: typeof globalThis.fetch, env: Record<string, string> = {}, sleeps: number[] = []) {
  return createMailDriver(
    {
      MAIL_DRIVER: 'mailpit',
      MAIL_OUTBOUND_DRIVER: 'postmark',
      MAIL_DOMAIN: 'mail.example.com',
      NOTIFY_DOMAIN: 'notify.example.com',
      POSTMARK_SERVER_TOKEN: LETTERS_TOKEN,
      MAIL_MAX_PER_SECOND: '1000',
      ...env,
    },
    { fetch, sleep: async (ms) => void sleeps.push(ms) },
  )
}

const letter = { from: FROM, to: 'privacy@acme-data.com', subject: 'Deletion request [SP-7K2Q]', text: 'Please delete my personal information.\n\nJordan Lee' }

describe('postmark driver: sending', () => {
  it('posts a plain-text letter with our Message-ID, no tracking, on the letters stream', async () => {
    const m = mockFetch([ok()])
    const { messageId } = await driver(m.fetch).send(letter)
    expect(messageId).toMatch(/^<[a-z2-7]{26}@mail\.example\.com>$/)
    expect(m.calls).toHaveLength(1)
    const [c] = m.calls
    expect(c!.url).toBe('https://api.postmarkapp.com/email')
    expect(c!.headers['x-postmark-server-token']).toBe(LETTERS_TOKEN)
    expect(c!.headers['content-type']).toBe('application/json')
    expect(c!.headers.accept).toBe('application/json')
    expect(c!.body).toEqual({
      From: FROM,
      To: 'privacy@acme-data.com',
      Subject: letter.subject,
      TextBody: letter.text,
      MessageStream: 'broker-letters',
      TrackOpens: false,
      TrackLinks: 'None',
      Headers: [
        { Name: 'Message-ID', Value: messageId },
        { Name: 'X-PM-KeepID', Value: 'true' },
      ],
      Metadata: { [META_MESSAGE_ID]: messageId, [META_FROM]: 'jordan.lee.k7x2@mail.example.com' },
    })
    expect(c!.body.HtmlBody).toBeUndefined()
    // Postmark metadata limits: keys up to 20 characters, values up to 80.
    for (const [k, v] of Object.entries(c!.body.Metadata as Record<string, string>)) {
      expect(k.length).toBeLessThanOrEqual(20)
      expect(v.length).toBeLessThanOrEqual(80)
    }
  })

  it('threads follow-ups with In-Reply-To and References', async () => {
    const m = mockFetch([ok()])
    await driver(m.fetch).send({ ...letter, inReplyTo: 'first@mail.example.com', references: ['<root@acme-data.com>'] })
    const headers = m.calls[0]!.body.Headers as { Name: string; Value: string }[]
    expect(headers).toContainEqual({ Name: 'In-Reply-To', Value: '<first@mail.example.com>' })
    expect(headers).toContainEqual({ Name: 'References', Value: '<root@acme-data.com> <first@mail.example.com>' })
  })

  it('sends customer email from NOTIFY_DOMAIN on its own stream, and its own server token when given', async () => {
    const m = mockFetch([ok(), ok()])
    const notifyMail = { from: 'Sepia <hello@notify.example.com>', to: 'jordan@example.org', subject: 'Sign in', text: 'https://app.example.com/x' }
    const { messageId } = await driver(m.fetch).send(notifyMail)
    expect(messageId).toMatch(/@notify\.example\.com>$/)
    expect(m.calls[0]!.body.MessageStream).toBe('outbound')
    expect(m.calls[0]!.headers['x-postmark-server-token']).toBe(LETTERS_TOKEN)

    await driver(m.fetch, { POSTMARK_NOTIFY_SERVER_TOKEN: NOTIFY_TOKEN, POSTMARK_NOTIFY_STREAM: 'customer', POSTMARK_LETTERS_STREAM: 'letters' }).send(notifyMail)
    expect(m.calls[1]!.body.MessageStream).toBe('customer')
    expect(m.calls[1]!.headers['x-postmark-server-token']).toBe(NOTIFY_TOKEN)
  })

  it('customer email may carry HTML, a picture inside it and one-click unsubscribe, on the updates stream when there is one', async () => {
    const update = {
      from: 'Sepia Privacy <no-reply@notify.example.com>',
      to: 'jordan@example.org',
      subject: 'One down',
      text: 'One down.',
      html: '<p>One down.</p><img src="cid:logo">',
      inline: [{ contentId: 'logo', filename: 'logo.png', contentType: 'image/png' as const, content: 'iVBORw0=' }],
      unsubscribeUrl: 'https://api.example.com/api/updates/stop?token=t',
      stream: 'updates' as const,
    }
    const m = mockFetch([ok(), ok()])
    await driver(m.fetch, { POSTMARK_UPDATES_STREAM: 'updates' }).send(update)
    expect(m.calls[0]!.body).toMatchObject({ MessageStream: 'updates', HtmlBody: update.html, TextBody: 'One down.', TrackOpens: false, TrackLinks: 'None', Attachments: [{ Name: 'logo.png', Content: 'iVBORw0=', ContentType: 'image/png', ContentID: 'cid:logo' }] })
    expect(m.calls[0]!.body.Headers).toContainEqual({ Name: 'List-Unsubscribe', Value: '<https://api.example.com/api/updates/stop?token=t>' })
    expect(m.calls[0]!.body.Headers).toContainEqual({ Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' })
    // Without a stream of its own it shares the one for sign-in links.
    await driver(m.fetch).send(update)
    expect(m.calls[1]!.body.MessageStream).toBe('outbound')
    expect(() => driver(m.fetch, { POSTMARK_UPDATES_STREAM: 'broker-letters' })).toThrow(/must not be the letters stream/)
  })

  it('a letter to a broker is plain text: anything else is refused before it leaves', async () => {
    const m = mockFetch([])
    for (const extra of [{ html: '<p>x</p>' }, { unsubscribeUrl: 'https://example.com/u' }, { stream: 'updates' as const }, { inline: [{ contentId: 'a', filename: 'a.png', contentType: 'image/png' as const, content: '' }] }]) {
      await expect(driver(m.fetch).send({ ...letter, ...extra })).rejects.toThrow(/a letter is plain text/)
    }
    expect(m.calls).toHaveLength(0)
  })

  it('refuses to send as anyone but our own domains, without calling Postmark', async () => {
    const m = mockFetch([])
    await expect(driver(m.fetch).send({ ...letter, from: 'someone@gmail.com' })).rejects.toThrow(/refusing to send from someone@gmail\.com/)
    expect(m.calls).toHaveLength(0)
  })

  it('honours MAIL_REDIRECT_TO (staging) and keeps the intended recipient in X-Original-To', async () => {
    const m = mockFetch([ok()])
    await driver(m.fetch, { MAIL_REDIRECT_TO: 'me@example.org' }).send(letter)
    expect(m.calls[0]!.body.To).toBe('me@example.org')
    expect(m.calls[0]!.body.Headers).toContainEqual({ Name: 'X-Original-To', Value: 'privacy@acme-data.com' })
  })

  it('406 inactive recipient: MailSendError with deadRecipient (handled like a hard bounce)', async () => {
    const m = mockFetch([err(422, 406, "You tried to send to recipient(s) that have been marked as inactive. Found inactive addresses: privacy@acme-data.com.")])
    const e = await driver(m.fetch).send(letter).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(MailSendError)
    expect(e).toMatchObject({ code: 'recipient_inactive', deadRecipient: true, retryable: false, recipient: 'privacy@acme-data.com', status: 422, providerCode: 406 })
    expect(m.calls).toHaveLength(1)
  })

  it('invalid To address: dead recipient; other validation errors are not', async () => {
    const m = mockFetch([err(422, 300, "Invalid 'To' address: 'privacy@@acme'."), err(422, 300, 'Provide either email TextBody or HtmlBody or both.')])
    await expect(driver(m.fetch).send(letter)).rejects.toMatchObject({ code: 'invalid_address', deadRecipient: true })
    await expect(driver(m.fetch).send(letter)).rejects.toMatchObject({ code: 'rejected', deadRecipient: false, retryable: false })
  })

  it('a dead staging redirect address does not mark the broker dead', async () => {
    const m = mockFetch([err(422, 406, 'inactive')])
    await expect(driver(m.fetch, { MAIL_REDIRECT_TO: 'me@example.org' }).send(letter)).rejects.toMatchObject({ code: 'recipient_inactive', deadRecipient: false })
  })

  it('429: retries with backoff (Retry-After when given), then succeeds', async () => {
    const m = mockFetch([err(429, 0, 'Rate limit exceeded', { 'retry-after': '3' }), err(429, 0, 'Rate limit exceeded'), ok()])
    const sleeps: number[] = []
    const { messageId } = await driver(m.fetch, {}, sleeps).send(letter)
    expect(messageId).toMatch(/@mail\.example\.com>$/)
    expect(m.calls).toHaveLength(3)
    expect(sleeps).toEqual([3000, 2000])
    // Every retry carries the same Message-ID: a retried letter is still one letter.
    expect(new Set(m.calls.map((c) => c.body.Headers[0].Value)).size).toBe(1)
  })

  it('429 that persists: retryable rate_limited error, address not dead', async () => {
    const m = mockFetch([err(429, 0, 'slow down'), err(429, 0, 'slow down'), err(429, 0, 'slow down')])
    await expect(driver(m.fetch).send(letter)).rejects.toMatchObject({ code: 'rate_limited', retryable: true, deadRecipient: false, status: 429 })
    expect(m.calls).toHaveLength(3)
  })

  it('5xx and network errors are retried, then reported as unavailable', async () => {
    const m = mockFetch([err(500, 100, 'Maintenance'), ok()])
    await expect(driver(m.fetch).send(letter)).resolves.toHaveProperty('messageId')
    let n = 0
    const failing = (async () => {
      n++
      throw new TypeError('fetch failed')
    }) as unknown as typeof globalThis.fetch
    await expect(driver(failing).send(letter)).rejects.toMatchObject({ code: 'unavailable', retryable: true })
    expect(n).toBe(3)
  })

  it('an update is never handed over twice: no second try after one that may have gone out, but one after no connection', async () => {
    const plain = { ...letter, from: 'Sepia Privacy <no-reply@notify.example.com>', stream: 'updates' as const }
    const failing = (error: Error) => {
      const f = Object.assign((async () => (f.n++, Promise.reject(error))) as unknown as typeof globalThis.fetch & { n: number }, { n: 0 })
      return f
    }
    const lost = failing(new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNRESET' }) }))
    await expect(driver(lost).send(plain)).rejects.toMatchObject({ code: 'unavailable', maybeSent: true })
    expect(lost.n).toBe(1)
    const down = mockFetch([err(503, 100, 'Maintenance'), ok()])
    await expect(driver(down.fetch).send(plain)).rejects.toMatchObject({ code: 'unavailable', maybeSent: true })
    expect(down.calls).toHaveLength(1)
    const refused = failing(new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) }))
    await expect(driver(refused).send(plain)).rejects.toMatchObject({ code: 'unavailable', maybeSent: false })
    expect(refused.n).toBe(3)
    // Asked to slow down is a clear answer: nothing was taken.
    const slow = mockFetch([err(429, 0, 'slow down'), ok()])
    await expect(driver(slow.fetch).send(plain)).resolves.toHaveProperty('messageId')
  })

  it('says when the refusal is about our account and not about the message: used-up plan, not approved, wrong token', async () => {
    const m = mockFetch([err(401, 10, 'Bad or missing Server API token.')])
    await expect(driver(m.fetch).send(letter)).rejects.toMatchObject({ code: 'account_blocked', status: 401, providerCode: 10, deadRecipient: false })
    for (const [postmark, code] of [[405, 'sending_limit'], [412, 'account_blocked'], [413, 'account_blocked'], [400, 'account_blocked'], [401, 'account_blocked']] as const) {
      const refused = mockFetch([err(422, postmark, 'Not allowed to send.')])
      await expect(driver(refused.fetch).send(letter)).rejects.toMatchObject({ code, retryable: true, deadRecipient: false })
    }
  })

  it('needs POSTMARK_SERVER_TOKEN; MAIL_DRIVER=postmark points at MAIL_OUTBOUND_DRIVER', () => {
    expect(() => driver(mockFetch([]).fetch, { POSTMARK_SERVER_TOKEN: '' })).toThrow(/POSTMARK_SERVER_TOKEN/)
    expect(() => createMailDriver({ MAIL_DRIVER: 'postmark' })).toThrow(/MAIL_OUTBOUND_DRIVER=postmark/)
    expect(() => createMailDriver({ MAIL_OUTBOUND_DRIVER: 'mailgun' })).toThrow(/unknown MAIL_OUTBOUND_DRIVER/)
  })

  it('keeps the inbound driver for receiving (kind, mailboxes, polling)', async () => {
    const d = driver(mockFetch([]).fetch)
    expect(d.kind).toBe('mailpit')
    expect(await d.provisionMailbox('Jordan Lee')).toMatch(/^jordan\.lee\.[a-z2-7]{4}@mail\.example\.com$/)
    expect(createMailDriver({ MAIL_DRIVER: 'mailpit' }).kind).toBe('mailpit')
  })
})

describe('postmark webhooks', () => {
  const basic = (user: string, pass: string) => ({ authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` })
  const events = (env: Record<string, string> = {}) => createMailEvents({ MAIL_OUTBOUND_DRIVER: 'postmark', POSTMARK_WEBHOOK_SECRET: SECRET, ...env }, { now: () => 1_000 })!
  const meta = { [META_MESSAGE_ID]: '<abc@mail.example.com>', [META_FROM]: 'jordan.lee.k7x2@mail.example.com' }
  const bounce = (over: Record<string, unknown> = {}) => ({
    RecordType: 'Bounce',
    MessageStream: 'broker-letters',
    ID: 4323372036854775807,
    Type: 'HardBounce',
    TypeCode: 1,
    Name: 'Hard bounce',
    MessageID: '883953f4-6105-42a2-a16a-77a8eac79483',
    Metadata: meta,
    Description: 'The server was unable to deliver your message (ex: unknown user, mailbox not found).',
    Details: 'smtp;550 5.1.1 The email account that you tried to reach does not exist.',
    Email: 'Privacy@Acme-Data.com',
    From: 'jordan.lee.k7x2@mail.example.com',
    BouncedAt: '2026-12-21T10:00:00Z',
    Inactive: true,
    ...over,
  })

  it('is off unless Postmark sends', () => {
    expect(createMailEvents({ MAIL_DRIVER: 'ses' })).toBeNull()
  })

  it('requires the secret: Basic auth password or the token header', () => {
    expect(postmarkWebhookAuthorized(basic('postmark', SECRET), SECRET)).toBe(true)
    expect(postmarkWebhookAuthorized({ 'X-Postmark-Webhook-Token': SECRET }, SECRET)).toBe(true)
    expect(postmarkWebhookAuthorized(basic('postmark', 'wrong'), SECRET)).toBe(false)
    expect(postmarkWebhookAuthorized({}, SECRET)).toBe(false)
    expect(postmarkWebhookAuthorized(basic('postmark', ''), undefined)).toBe(false)
    const e = (() => {
      try {
        events().parse(bounce(), {})
      } catch (x) {
        return x
      }
    })()
    expect(e).toBeInstanceOf(WebhookError)
    expect((e as WebhookError).status).toBe(401)
    // No secret configured: every webhook is refused.
    expect(() => events({ POSTMARK_WEBHOOK_SECRET: '' }).parse(bounce(), basic('x', ''))).toThrow(WebhookError)
  })

  it('maps a hard bounce to a permanent bounce matched by our Message-ID', () => {
    expect(events().parse(JSON.stringify(bounce()), basic('postmark', SECRET))).toEqual([
      {
        type: 'bounce',
        provider: 'postmark',
        messageId: '<abc@mail.example.com>',
        from: 'jordan.lee.k7x2@mail.example.com',
        recipient: 'privacy@acme-data.com',
        permanent: true,
        at: Date.parse('2026-12-21T10:00:00Z'),
        detail: 'HardBounce: The server was unable to deliver your message (ex: unknown user, mailbox not found).',
        stream: 'broker-letters',
      },
    ])
  })

  it('soft bounces are temporary; complaints and deliveries map to their own types; opens are ignored', () => {
    const auth = basic('postmark', SECRET)
    expect(events().parse(bounce({ Type: 'SoftBounce', TypeCode: 4096, Inactive: false }), auth)[0]).toMatchObject({ type: 'bounce', permanent: false })
    expect(events().parse(bounce({ Type: 'BadEmailAddress', Inactive: false }), auth)[0]).toMatchObject({ permanent: true })
    expect(events().parse(bounce({ RecordType: 'SpamComplaint', Type: 'SpamComplaint', TypeCode: 100001 }), auth)[0]).toMatchObject({ type: 'complaint', permanent: false })
    const delivery = { RecordType: 'Delivery', MessageStream: 'broker-letters', ServerID: 23, MessageID: 'x', Recipient: 'privacy@acme-data.com', DeliveredAt: '2026-12-21T10:01:00Z', Details: '250 OK', Metadata: meta }
    expect(events().parse(delivery, auth)).toEqual([
      { type: 'delivery', provider: 'postmark', messageId: '<abc@mail.example.com>', from: 'jordan.lee.k7x2@mail.example.com', recipient: 'privacy@acme-data.com', permanent: false, at: Date.parse('2026-12-21T10:01:00Z'), detail: '250 OK', stream: 'broker-letters' },
    ])
    expect(events().parse({ RecordType: 'Open', Recipient: 'x@y.z' }, auth)).toEqual([])
  })

  it('without our metadata the event cannot be matched (messageId null)', () => {
    expect(events().parse(bounce({ Metadata: undefined }), basic('p', SECRET))[0]).toMatchObject({ messageId: null, from: 'jordan.lee.k7x2@mail.example.com' })
  })

  it('rejects malformed bodies with 400', () => {
    expect(() => events().parse('{nope', basic('p', SECRET))).toThrow(/not JSON/)
    expect(() => events().parse(bounce({ Email: undefined }), basic('p', SECRET))).toThrow(/without a recipient/)
  })
})
