import { brokers as registry } from '@sepia/broker-data'
import type { FillRequest } from '@sepia/contracts'
import { letter, newRequest, REPLY_KINDS, transition } from '@sepia/core'
import { describe, expect, it } from 'vitest'
import { applyEffects, applyTransition, createBrokerDirectory, createBrowserClient, readConfig, skill } from '../src/index.ts'
import { ALL_TOOLS } from '../src/tools.ts'
import { toolParameters } from '../src/harness.ts'
import { brokerText, quoteFound } from '../src/turn.ts'
import { createFakeMail, createMemoryStore } from '../src/testing/index.ts'
import { BROKERS, DAY, setup, T0, USER } from './fixture.ts'

const fillReq: FillRequest = { url: 'https://acme-data.com/privacy', values: { fullName: 'Jordan Lee' }, goal: 'Submit', timeoutSeconds: 60 }
const okResult = { outcome: 'submitted', finalUrl: 'https://acme-data.com/done', screenshot: null, notes: 'ok', steps: 4, model: 'm', seconds: 12 }

describe('createBrowserClient', () => {
  it('posts the FillRequest to BROWSER_URL/fill with a timeout 30s past the service timeout, and validates the result', async () => {
    let seen: { url: string; init: RequestInit } | undefined
    const fetch = (async (url: string, init: RequestInit) => {
      seen = { url, init }
      return new Response(JSON.stringify(okResult), { status: 200 })
    }) as unknown as typeof globalThis.fetch
    const client = createBrowserClient({ BROWSER_URL: 'http://browser:8790/' }, { fetch })
    expect(await client.fill(fillReq)).toEqual(okResult)
    expect(seen!.url).toBe('http://browser:8790/fill')
    expect(JSON.parse(String(seen!.init.body))).toEqual(fillReq)
    expect(seen!.init.signal).toBeInstanceOf(AbortSignal)
  })

  it('rejects an invalid result and a failing service', async () => {
    const bad = (async () => new Response(JSON.stringify({ outcome: 'great' }), { status: 200 })) as unknown as typeof fetch
    await expect(createBrowserClient({}, { fetch: bad }).fill(fillReq)).rejects.toThrow(/invalid result/)
    const down = (async () => new Response('boom', { status: 502 })) as unknown as typeof fetch
    await expect(createBrowserClient({}, { fetch: down }).fill(fillReq)).rejects.toThrow(/502/)
    const timeout = (async () => {
      throw Object.assign(new Error('t'), { name: 'TimeoutError' })
    }) as unknown as typeof fetch
    await expect(createBrowserClient({}, { fetch: timeout }).fill(fillReq)).rejects.toThrow(/timed out after 180s/)
  })
})

describe('applyEffects', () => {
  it('executes core effects without a model', async () => {
    const brokers = createBrokerDirectory(BROKERS)
    const store = createMemoryStore({ brokerFor: (id) => brokers.get(id) })
    const mail = createFakeMail()
    const s = setup()
    const profile = await s.profile()
    const broker = brokers.get('acme')!
    const sent = transition(newRequest('req-0000abcd', 'acme', 'us-ca'), { type: 'sent', at: T0 })
    await store.saveRequest(USER, sent.request)
    await store.addMessage(USER, { ref: sent.request.ref, direction: 'out', mail: { from: profile.replyTo, to: broker.email!, subject: 'x', text: 'x' }, messageId: '<first@x>' })

    // Twice refused: into the complaint packet (no card per broker); once wants_id: a letter from core; a deadline: a wake-up.
    const wantsId = transition(sent.request, { type: 'reply', at: T0 + DAY, kind: 'wants_id' })
    const ctx = { userId: USER, store, mail, profile, broker, request: wantsId.request, now: T0 + DAY }
    const out = await applyEffects(wantsId.effects, ctx)
    expect(out.map((o) => [o.effect, o.ok])).toEqual([
      ['send', true],
      ['schedule', true],
    ])
    expect(mail.sent[0]).toMatchObject({ text: letter({ kind: 'refuse_id', profile, broker, request: wantsId.request, now: T0 + DAY }).body, inReplyTo: '<first@x>', references: ['<first@x>'] })
    expect(store.wakes).toEqual([{ userId: USER, at: T0 + 45 * DAY, trigger: { type: 'deadline', ref: 'req-0000abcd' } }])

    const r1 = transition(sent.request, { type: 'reply', at: T0, kind: 'refused' })
    const r2 = transition(r1.request, { type: 'reply', at: T0, kind: 'refused' })
    await applyEffects(r2.effects, { ...ctx, request: r2.request })
    expect(store.tasks).toEqual([])
    expect(store.events.at(-1)).toMatchObject({ kind: 'complaint_ready', ref: 'req-0000abcd', summary: 'Acme Data refused twice. It goes into your complaint packet for the California Privacy Protection Agency.' })

    // A form effect outside a model run wakes the agent to fill it.
    const form = transition(sent.request, { type: 'reply', at: T0, kind: 'wants_form' })
    await applyEffects(form.effects, { ...ctx, request: form.request, agentRunning: false })
    expect(store.wakes.at(-1)).toEqual({ userId: USER, at: T0 + DAY, trigger: { type: 'deadline', ref: 'req-0000abcd' } })

    // A broker without an email is chased through its web form; any other letter to it fails cleanly.
    const formOnly = { ...ctx, broker: brokers.get('formonly')! }
    expect((await applyEffects([{ type: 'send', letter: 'reminder' }], formOnly))[0]).toMatchObject({ ok: true })
    expect(await store.getRequest(USER, 'req-0000abcd')).toMatchObject({ state: 'form_needed' })
    expect((await applyEffects([{ type: 'send', letter: 'refuse_id' }], formOnly))[0]).toMatchObject({ ok: false })
    expect(store.events.at(-1)).toMatchObject({ kind: 'letter_failed' })
  })
})

describe('applyTransition', () => {
  it('records a step only when its letter has gone, and tries again after a failed send', async () => {
    const brokers = createBrokerDirectory(BROKERS)
    const store = createMemoryStore({ brokerFor: (id) => brokers.get(id) })
    const mail = createFakeMail()
    const profile = await setup().profile()
    const broker = brokers.get('acme')!
    const sent = transition(newRequest('req-0000abcd', 'acme', 'us-ca'), { type: 'sent', at: T0 }).request
    await store.saveRequest(USER, sent)
    const ctx = { userId: USER, store, mail, profile, broker, request: sent, now: T0 + 45 * DAY }
    const due = transition(sent, { type: 'deadline', at: T0 + 45 * DAY })

    const send = mail.send
    mail.send = async () => {
      throw new Error('provider is down')
    }
    const failed = await applyTransition(ctx, due)
    expect(failed).toMatchObject({ applied: false, request: sent })
    // Nothing moved: no reminder is on record, and the deadline is still due.
    expect(await store.getRequest(USER, sent.ref)).toEqual(sent)
    expect(store.events.at(-1)).toMatchObject({ kind: 'letter_failed' })
    expect(store.wakes.at(-1)).toEqual({ userId: USER, at: T0 + 45 * DAY + 3_600_000, trigger: { type: 'deadline', ref: sent.ref } })

    mail.send = send
    const ok = await applyTransition(ctx, due)
    expect(ok.applied).toBe(true)
    expect(await store.getRequest(USER, sent.ref)).toMatchObject({ escalation: 1, dueAt: T0 + 60 * DAY })
    expect(mail.sent).toHaveLength(1)
  })
})

describe('pieces', () => {
  it('orders the real registry biggest first: people-search sites, then by delete-request volume, emailable only', () => {
    const dir = createBrokerDirectory(registry)
    const list = dir.emailable('us-ca')
    expect(list.length).toBeGreaterThan(100)
    expect(list.every((b) => !!b.email && (b.only === undefined || b.only.includes('us-ca')))).toBe(true)
    const kinds = list.map((b) => (b.kind === 'people_search' ? 0 : 1))
    expect([...kinds].sort((a, b) => a - b)).toEqual(kinds)
    expect(kinds[0]).toBe(0)
    for (const group of [0, 1]) {
      const volumes = list.filter((b) => (b.kind === 'people_search' ? 0 : 1) === group).map((b) => registry.find((r) => r.id === b.id)!.stats?.deleteRequests ?? 0)
      expect([...volumes].sort((a, b) => b - a)).toEqual(volumes)
    }
    // The order drafts are sent in is the same one.
    expect(dir.rank(list[0]!.id)).toBeLessThan(dir.rank(list.at(-1)!.id))
  })

  it('documents every reply kind in SKILL.md', () => {
    for (const kind of REPLY_KINDS) expect(skill()).toContain(`\`${kind}\``)
    expect(skill()).not.toMatch(/^---/)
  })

  it('gives every tool a JSON schema a model can use', () => {
    for (const t of ALL_TOOLS) expect(toolParameters(t.schema)).toMatchObject({ type: 'object' })
    expect(toolParameters(ALL_TOOLS.find((t) => t.name === 'record_reply')!.schema)).toMatchObject({ required: ['messageId', 'kind'] })
  })

  it('matches quotes word for word, ignoring whitespace and curly quotes', () => {
    expect(quoteFound('We have  deleted\nyour data.', 'We have deleted your data.')).toBe(true)
    expect(quoteFound('We don’t hold data.', "We don't hold data.")).toBe(true)
    expect(quoteFound('We have deleted your data.', 'We have removed your data.')).toBe(false)
    expect(quoteFound('abc', '')).toBe(false)
  })

  it('shows the model only what the broker wrote', () => {
    expect(brokerText('Done, deleted.\n\nOn Mon, Jan 4, 2027 Jordan wrote:\n> please delete\n> my data')).toBe('Done, deleted.')
  })

  it('has safe defaults', () => {
    expect(readConfig({})).toMatchObject({ maxSteps: 30, lettersPerDay: 20, browserUrl: 'http://localhost:8790' })
    expect(readConfig({ AGENT_MAX_STEPS: 'lots', LETTERS_PER_DAY: '-5' })).toMatchObject({ maxSteps: 30, lettersPerDay: 0 })
  })
})
