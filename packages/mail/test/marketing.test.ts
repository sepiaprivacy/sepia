// The marketing sender: its own stream and domain, never the letters' or customer email's; no tracking; inline logo;
// Postmark suppression sync; SubscriptionChange parsing. Against a mocked fetch.

import { describe, expect, it } from 'vitest'
import { createMailEvents, createMarketingSender, marketingConfigFrom, MarketingConfigError } from '../src/index.ts'

const SECRET = 'a-webhook-secret-of-at-least-24-chars'
const POSTMARK = {
  MAIL_DRIVER: 'ses',
  MAIL_OUTBOUND_DRIVER: 'postmark',
  MAIL_DOMAIN: 'mail.sepiaprivacy.com',
  NOTIFY_DOMAIN: 'notify.sepiaprivacy.com',
  POSTMARK_SERVER_TOKEN: 'server-token',
  POSTMARK_WEBHOOK_SECRET: SECRET,
}

function mockFetch() {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = []
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: Object.fromEntries(new Headers(init?.headers).entries()), body: JSON.parse(String(init?.body)) })
    if (String(url).includes('/suppressions')) return new Response(JSON.stringify({ Suppressions: [{ EmailAddress: 'a@example.com', Status: String(url).endsWith('delete') ? 'Deleted' : 'Suppressed', Message: null }] }), { status: 200 })
    return new Response(JSON.stringify({ To: 'a@example.com', MessageID: 'pm-message-1', ErrorCode: 0, Message: 'OK' }), { status: 200 })
  }) as typeof globalThis.fetch
  return { fetch, calls }
}

describe('marketing sender configuration', () => {
  it('defaults to the product-updates stream and updates@news.sepiaprivacy.com', () => {
    expect(marketingConfigFrom(POSTMARK)).toEqual({ from: 'Sepia Privacy <updates@news.sepiaprivacy.com>', domain: 'news.sepiaprivacy.com', stream: 'product-updates', provider: 'postmark', redirectTo: undefined })
    expect(marketingConfigFrom({ MAIL_DRIVER: 'mailpit' })).toMatchObject({ provider: 'mailpit', stream: null })
  })

  it('can never use the letters or notify stream or domain, or send through SES or SMTP', () => {
    expect(() => marketingConfigFrom({ ...POSTMARK, POSTMARK_BROADCAST_STREAM: 'broker-letters' })).toThrow(MarketingConfigError)
    expect(() => marketingConfigFrom({ ...POSTMARK, POSTMARK_BROADCAST_STREAM: 'outbound' })).toThrow(MarketingConfigError)
    expect(() => marketingConfigFrom({ ...POSTMARK, POSTMARK_NOTIFY_STREAM: 'product-updates' })).toThrow(MarketingConfigError)
    expect(() => marketingConfigFrom({ ...POSTMARK, MARKETING_DOMAIN: 'notify.sepiaprivacy.com', MARKETING_FROM: 'x@notify.sepiaprivacy.com' })).toThrow(/must differ/)
    expect(() => marketingConfigFrom({ ...POSTMARK, MARKETING_DOMAIN: 'mail.sepiaprivacy.com', MARKETING_FROM: 'x@mail.sepiaprivacy.com' })).toThrow(/must differ/)
    expect(() => marketingConfigFrom({ ...POSTMARK, MARKETING_FROM: 'Sepia <updates@sepiaprivacy.com>' })).toThrow(/must be on MARKETING_DOMAIN/)
    expect(() => marketingConfigFrom({ ...POSTMARK, MAIL_OUTBOUND_DRIVER: '' })).toThrow(/only through Postmark/)
    expect(() => marketingConfigFrom({ MAIL_DRIVER: 'smtp' })).toThrow(/only through Postmark/)
  })
})

describe('marketing sender on Postmark', () => {
  const mail = {
    to: 'ann@example.com',
    subject: 'Hello',
    html: '<p>Hi</p>',
    text: 'Hi',
    listUnsubscribeUrl: 'https://api.sepiaprivacy.com/api/marketing/unsubscribe?token=t',
    tag: 'campaign-1',
    metadata: { sepia_campaign: 'campaign-1' },
    inline: [{ contentId: 'sepia-logo', filename: 'logo.png', contentType: 'image/png', content: Buffer.from('png') }],
  }

  it('sends on the broadcast stream from the marketing domain, HTML and text, without tracking', async () => {
    const { fetch, calls } = mockFetch()
    const sender = createMarketingSender(POSTMARK, { fetch })
    expect(await sender.send(mail)).toEqual({ messageId: 'pm-message-1' })
    expect(calls[0]!.url).toBe('https://api.postmarkapp.com/email')
    expect(calls[0]!.headers['x-postmark-server-token']).toBe('server-token')
    expect(calls[0]!.body).toMatchObject({
      From: 'Sepia Privacy <updates@news.sepiaprivacy.com>',
      To: 'ann@example.com',
      MessageStream: 'product-updates',
      HtmlBody: '<p>Hi</p>',
      TextBody: 'Hi',
      TrackOpens: false,
      TrackLinks: 'None',
      Tag: 'campaign-1',
      Attachments: [{ Name: 'logo.png', ContentType: 'image/png', ContentID: 'cid:sepia-logo', Content: Buffer.from('png').toString('base64') }],
    })
    // Postmark adds List-Unsubscribe and List-Unsubscribe-Post itself on broadcast streams; we add none.
    expect(JSON.stringify(calls[0]!.body.Headers ?? [])).not.toMatch(/List-Unsubscribe/)
  })

  it('honours MAIL_REDIRECT_TO', async () => {
    const { fetch, calls } = mockFetch()
    await createMarketingSender({ ...POSTMARK, MAIL_REDIRECT_TO: 'me@example.org' }, { fetch }).send(mail)
    expect(calls[0]!.body.To).toBe('me@example.org')
  })

  it('keeps Postmark suppressions in step', async () => {
    const { fetch, calls } = mockFetch()
    const sender = createMarketingSender(POSTMARK, { fetch })
    await sender.suppress('Ann@Example.com')
    await sender.unsuppress('ann@example.com')
    expect(calls.map((c) => c.url)).toEqual(['https://api.postmarkapp.com/message-streams/product-updates/suppressions', 'https://api.postmarkapp.com/message-streams/product-updates/suppressions/delete'])
    expect(calls[0]!.body).toEqual({ Suppressions: [{ EmailAddress: 'ann@example.com' }] })
  })
})

describe('SubscriptionChange webhook', () => {
  const auth = { authorization: `Basic ${Buffer.from(`postmark:${SECRET}`).toString('base64')}` }
  it('parses suppressions and reactivations', () => {
    const events = createMailEvents(POSTMARK)!
    const [off] = events.parse(
      { RecordType: 'SubscriptionChange', MessageID: null, ServerID: 1, MessageStream: 'product-updates', ChangedAt: '2026-12-21T10:00:00Z', Recipient: 'Ann@Example.com', Origin: 'Recipient', SuppressSending: true, SuppressionReason: 'ManualSuppression', Tag: null, Metadata: {} },
      auth,
    )
    expect(off).toMatchObject({ type: 'subscription', recipient: 'ann@example.com', stream: 'product-updates', suppress: true, suppressionReason: 'ManualSuppression', origin: 'Recipient', at: Date.parse('2026-12-21T10:00:00Z') })
    const [on] = events.parse({ RecordType: 'SubscriptionChange', MessageStream: 'product-updates', Recipient: 'ann@example.com', Origin: 'Customer', SuppressSending: false, SuppressionReason: null }, auth)
    expect(on).toMatchObject({ suppress: false, suppressionReason: null })
    expect(() => events.parse({ RecordType: 'SubscriptionChange', MessageStream: 'product-updates', Recipient: 'ann@example.com' }, auth)).toThrow(/SuppressSending/)
  })
})
