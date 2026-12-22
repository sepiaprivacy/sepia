// POST /api/mail/postmark: Postmark bounce / complaint / delivery webhooks. Needs DATABASE_URL.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { brokerHasForm } from '@sepia/agent'
import type { Me } from '@sepia/contracts'
import { transition } from '@sepia/core'
import { BROKERS } from '../src/views.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const SECRET = 'test-webhook-secret-0123456789abcdef'
const auth = { authorization: `Basic ${Buffer.from(`postmark:${SECRET}`).toString('base64')}` }

describe.skipIf(!DATABASE_URL)('postmark webhooks', () => {
  let h: Harness
  const who: Record<string, { userId: string; mailbox: string; ref: string; messageId: string; listed: string }> = {}

  beforeAll(async () => {
    h = await setup('dev', { env: { MAIL_OUTBOUND_DRIVER: 'postmark', POSTMARK_WEBHOOK_SECRET: SECRET } })
    for (const name of ['alice', 'bob']) {
      await h.signIn(`${name}@example.com`)
      const userId = (await h.call<Me>('GET', '/api/me')).json.user!.id
      await h.call('POST', '/api/onboarding/profile', { legalName: `${name} Lee`, jurisdiction: 'us-ca' })
      await h.call('POST', '/api/onboarding/authorize', { signedName: `${name} Lee`, agree: true })
      await h.call('POST', '/api/onboarding/approve')
      const c = (await h.deps.store.getCustomer(userId))!
      const req = (await h.deps.store.listRequests(userId)).find((r) => r.channel === 'email')!
      await h.deps.store.saveRequest(userId, transition(req, { type: 'sent', at: Date.now() }).request)
      const messageId = `<${name}-letter@${c.mailbox!.split('@')[1]}>`
      const listed = BROKERS.get(req.brokerId)!.email!
      await h.deps.store.addMessage(userId, { ref: req.ref, direction: 'out', messageId, mail: { from: c.mailbox!, to: listed, subject: 'Deletion request', text: 'Please delete.' } })
      who[name] = { userId, mailbox: c.mailbox!, ref: req.ref, messageId, listed }
      h.setToken(null)
    }
  })
  afterAll(async () => {
    await h?.close()
  })

  const bounce = (from: string, messageId: string, over: Record<string, unknown> = {}) => ({
    RecordType: 'Bounce',
    MessageStream: 'broker-letters',
    Type: 'HardBounce',
    TypeCode: 1,
    Description: 'Unknown user',
    Email: 'privacy@broker.example',
    From: from,
    BouncedAt: new Date().toISOString(),
    Inactive: true,
    Metadata: { sepia_message_id: messageId, sepia_from: from },
    ...over,
  })
  const post = (body: unknown, headers: Record<string, string> = auth) => h.callAs(null, 'POST', '/api/mail/postmark', body, headers)

  it('requires authentication (no session needed, the webhook secret is)', async () => {
    const a = who.alice!
    expect((await post(bounce(a.mailbox, a.messageId), {})).status).toBe(401)
    expect((await post(bounce(a.mailbox, a.messageId), { authorization: `Basic ${Buffer.from('postmark:wrong').toString('base64')}` })).status).toBe(401)
    expect((await h.deps.store.getRequest(a.userId, a.ref))!.state).toBe('sent')
    expect((await post('{nope', auth)).status).toBe(400)
  })

  it('records a delivery on the request timeline without changing it', async () => {
    const a = who.alice!
    const res = await post({ RecordType: 'Delivery', MessageStream: 'broker-letters', Recipient: 'privacy@broker.example', DeliveredAt: new Date().toISOString(), Details: '250 OK', Metadata: { sepia_message_id: a.messageId, sepia_from: a.mailbox } })
    expect(res.json).toEqual({ ok: true, received: 1, outcomes: ['recorded'] })
    expect((await h.deps.store.getRequest(a.userId, a.ref))!.state).toBe('sent')
  })

  it("respects tenancy: another mailbox's Message-ID, or an unknown one, changes nothing", async () => {
    const a = who.alice!
    const b = who.bob!
    expect((await post(bounce(b.mailbox, a.messageId))).json.outcomes).toEqual(['unmatched'])
    expect((await post(bounce(a.mailbox, '<never-sent@x>'))).json.outcomes).toEqual(['unmatched'])
    expect((await post(bounce('stranger@mail.localhost', a.messageId))).json.outcomes).toEqual(['unmatched'])
    expect((await post(bounce(a.mailbox, a.messageId, { Metadata: undefined }))).json.outcomes).toEqual(['unmatched'])
    expect((await h.deps.store.getRequest(a.userId, a.ref))!.state).toBe('sent')
    expect((await h.deps.store.getRequest(b.userId, b.ref))!.state).toBe('sent')
  })

  it('a spam report is recorded, and the operator sees it per broker', async () => {
    const b = who.bob!
    const res = await post({ RecordType: 'SpamComplaint', MessageStream: 'broker-letters', Email: 'privacy@broker.example', From: b.mailbox, BouncedAt: new Date().toISOString(), Metadata: { sepia_message_id: b.messageId, sepia_from: b.mailbox } })
    expect(res.json.outcomes).toEqual(['recorded'])
    const request = (await h.deps.store.getRequest(b.userId, b.ref))!
    expect(request.state).toBe('sent')
    const health = await h.deps.store.removalHealth()
    expect(health.brokers.find((x) => x.brokerId === request.brokerId)!.mail).toEqual({ letter_complaint: 1 })
  })

  it('a soft bounce is recorded only', async () => {
    const a = who.alice!
    expect((await post(bounce(a.mailbox, a.messageId, { Type: 'SoftBounce', TypeCode: 4096, Inactive: false }))).json.outcomes).toEqual(['recorded'])
    expect((await h.deps.store.getRequest(a.userId, a.ref))!.state).toBe('sent')
  })

  it("a hard bounce marks the broker's address dead: web form next, or closed as bounced", async () => {
    const a = who.alice!
    // A bounce of some other address (one the broker once answered from, say) says nothing about the listed one.
    expect((await post(bounce(a.mailbox, a.messageId))).json.outcomes).toEqual(['bounced'])
    expect(await h.deps.store.getRequest(a.userId, a.ref)).toMatchObject({ state: 'sent' })
    expect((await h.deps.store.getRequest(a.userId, a.ref))!.emailDead).toBeUndefined()
    const res = await post(bounce(a.mailbox, a.messageId, { Email: a.listed }))
    expect(res.status).toBe(200)
    expect(res.json.outcomes).toEqual(['bounced'])
    const request = (await h.deps.store.getRequest(a.userId, a.ref))!
    expect(request.state).toBe(brokerHasForm(BROKERS.get(request.brokerId)!) ? 'form_needed' : 'bounced')
    expect(request.emailDead).toBe(true)
    // Postmark retries webhooks: the same bounce again changes nothing more.
    expect((await post(bounce(a.mailbox, a.messageId, { Email: a.listed }))).json.outcomes).toEqual(['bounced'])
    expect((await h.deps.store.getRequest(a.userId, a.ref))!.state).toBe(request.state)
    // Bob's request is untouched.
    expect((await h.deps.store.getRequest(who.bob!.userId, who.bob!.ref))!.state).toBe('sent')
  })
})
