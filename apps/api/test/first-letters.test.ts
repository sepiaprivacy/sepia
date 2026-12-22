// What the person approves is what is sent: the letter and the list on the approval screen come from the code that
// sends them. Also what a letter may say about the signed authorization. Runs the real agent (with a scripted model)
// on the API's own store and mail driver. Needs DATABASE_URL.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAgentRunner, createBrokerDirectory } from '@sepia/agent'
import { call, say, scriptedModel } from '@sepia/agent/testing'
import type { LetterPreview, Me } from '@sepia/contracts'
import { StubBrowserClient } from '../src/stubs.ts'
import { BROKERS } from '../src/views.ts'
import { confirmLink, DATABASE_URL, setup, type Harness } from './helpers.ts'

const PER_DAY = 3
const AGENT_ENV = { LETTERS_PER_DAY: String(PER_DAY), AGENT_MODEL: 'cheap', AGENT_MODEL_STRONG: 'strong' }
const REQUEST = /deletion and opt-out request/

describe.skipIf(!DATABASE_URL)('first letters', () => {
  let h: Harness
  let userId: string
  const model = scriptedModel()
  /** The real agent on the API's store and mail driver. Only the model is scripted. */
  const agent = () => createAgentRunner({ store: h.deps.store, mail: h.mail, browser: new StubBrowserClient(), env: AGENT_ENV, harness: model.harness })
  const letters = () => h.mail.outbox.filter((m) => REQUEST.test(m.subject) || m.subject.startsWith('Re: '))
  const preview = async () => (await h.call<LetterPreview>('GET', '/api/onboarding/letter-preview')).json

  beforeAll(async () => {
    h = await setup('dev', { env: { LETTERS_PER_DAY: String(PER_DAY) } })
    await h.signIn('jordan@example.com')
    userId = (await h.call<Me>('GET', '/api/me')).json.user!.id
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Lee', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA', country: 'US' })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('tells the app when no email address is listed in letters', async () => {
    // Only the sign-in address so far, and that one stays out of letters.
    let me = (await h.call<Me>('GET', '/api/me')).json
    expect(me.customer).toMatchObject({ lettersEmails: 0, knownEmails: [{ address: 'jordan@example.com', letters: false }] })
    // An address brokers may hold counts once it is confirmed.
    me = (await h.call<Me>('POST', '/api/onboarding/emails', { address: 'old.jordan@example.org' })).json
    expect(me.customer?.lettersEmails).toBe(0)
    expect((await h.app.request(confirmLink(h.mail, 'old.jordan@example.org'))).status).toBe(302)
    expect((await h.call<Me>('GET', '/api/me')).json.customer?.lettersEmails).toBe(1)
    me = (await h.call<Me>('POST', '/api/onboarding/emails/letters', { address: 'old.jordan@example.org', letters: false })).json
    expect(me.customer?.lettersEmails).toBe(0)
    me = (await h.call<Me>('POST', '/api/onboarding/emails/letters', { address: 'old.jordan@example.org', letters: true })).json
    expect(me.customer?.lettersEmails).toBe(1)
  })

  it('shows the letter that will be sent and the brokers that are written to first, then sends exactly those', async () => {
    const me = (await h.call<Me>('POST', '/api/onboarding/authorize', { signedName: 'Jordan Lee', agree: true })).json
    expect(me.customer?.onboardingStep).toBe('approve')

    const shown = await preview()
    expect(shown.perDay).toBe(PER_DAY)
    expect(shown.first).toHaveLength(PER_DAY)
    expect(shown.total).toBeGreaterThan(PER_DAY)
    // The real order: people-search sites first, then by delete requests on record.
    expect(shown.first.map((b) => b.id)).toEqual(createBrokerDirectory().emailable('us-ca').slice(0, PER_DAY).map((b) => b.id))
    expect(BROKERS.get(shown.first[0]!.id)!.kind).toBe('people_search')
    // It is the letter as the sending code writes it: the addresses chosen for letters only, and who sends it.
    const l = shown.letter!
    expect(l.broker).toBe(shown.first[0]!.name)
    expect(l.from).toBe(me.customer!.mailbox)
    expect(l.body).toContain('Email address: old.jordan@example.org')
    expect(l.body).not.toContain('jordan@example.com')
    expect(l.body).toContain('This request is sent for me by Sepia Privacy, my authorized agent')
    expect(h.mail.outbox.some((m) => REQUEST.test(m.subject))).toBe(false)

    await h.call('POST', '/api/onboarding/approve')
    model.queue(call('send_letters', { count: PER_DAY }), say('Done.'))
    await agent().runTurn(userId, { type: 'tick' })

    const sent = letters()
    expect(sent).toHaveLength(PER_DAY)
    // Word for word what was approved.
    expect({ from: sent[0]!.from, to: sent[0]!.to, subject: sent[0]!.subject, body: sent[0]!.text }).toEqual({ from: l.from, to: l.to, subject: l.subject, body: l.body })
    expect(sent.map((m) => m.to)).toEqual(shown.first.map((b) => BROKERS.get(b.id)!.email))
    // Afterwards the preview moves on to the next in line.
    const next = await preview()
    expect(next.total).toBe(shown.total - PER_DAY)
    expect(next.first.map((b) => b.id)).not.toContain(shown.first[0]!.id)
  })

  it('offers a copy of the authorization only when its text is stored, and then sends exactly that text', async () => {
    // Signed through the route above. Whatever that route stores is what the letters may promise.
    const signed = (await h.deps.store.getCustomer(userId))!.authorization!
    const first = letters()[0]!.text
    if (signed.text) expect(first).toContain('will send you a copy if you ask')
    else {
      expect(first).toContain('I signed the authorization on')
      expect(first).toContain('will give you its details if you ask')
      expect(first).not.toMatch(/\bcopy\b/)
    }

    // A broker asks for proof. The answer states when and how it was signed, and encloses the text only if it is kept.
    const request = (await h.deps.store.listRequests(userId)).find((r) => r.state === 'sent')!
    const broker = BROKERS.get(request.brokerId)!
    const letter = (await h.deps.store.lastOutbound(userId, request.ref))!
    const ask = async () => {
      const id = `<proof-${Math.random().toString(36).slice(2)}@${broker.domains[0]}>`
      await h.deps.store.addInbound(userId, {
        mail: { to: letter.from, from: broker.email!, subject: `Re: ${letter.subject}`, text: 'Please provide signed permission showing you are authorized to act for this consumer.', messageId: id, inReplyTo: letter.messageId, references: [letter.messageId], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: '' },
        ref: request.ref,
        authentic: true,
      })
      const m = (await h.deps.store.unhandledInbound(userId)).find((x) => x.mail.messageId === id)!
      model.queue(call('read_inbox'), call('record_reply', { messageId: m.id, kind: 'wants_authorization', quote: 'Please provide signed permission' }), say('Done.'))
      await agent().runTurn(userId, { type: 'inbound', messageId: m.id })
      return letters().at(-1)!.text
    }
    const plain = await ask()
    expect(plain).toContain('I signed it electronically by typing my full legal name, Jordan Lee.')
    if (!signed.text) expect(plain).not.toMatch(/copied in full|Authorization as signed/)

    // With the text kept under `authorization.text` (where the store reads it), both letters change with it.
    const text = 'AUTHORIZATION\n\nI, Jordan Lee, authorize Sepia Privacy to act as my authorized agent.\n\nSigned electronically by Jordan Lee.'
    await h.deps.store.updateCustomer(userId, { authorization: { ...signed, text } })
    expect((await h.deps.store.getProfile(userId))!.agent?.text).toBe(text)
    expect((await preview()).letter!.body).toContain('will send you a copy if you ask')
    // The same excuse is answered once per request, so ask again on a request that has not had the answer.
    await h.deps.store.saveRequest(userId, { ...(await h.deps.store.getRequest(userId, request.ref))!, answered: [] })
    const withText = await ask()
    expect(withText).toContain('The authorization is copied in full below, exactly as it was signed.')
    expect(withText.endsWith(`----- Authorization as signed -----\n\n${text}`)).toBe(true)
  })
})
