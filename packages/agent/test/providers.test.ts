// Which model providers may see a prompt. The request body is captured at `fetch`, so this is what OpenRouter would
// really receive, with no network call.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPiHarness, providerPreferences } from '../src/index.ts'

describe('provider preferences', () => {
  it('always denies data collection, asks for zero retention, and takes an allow-list', () => {
    expect(providerPreferences({})).toEqual({ data_collection: 'deny', zdr: true })
    expect(providerPreferences({ OPENROUTER_PROVIDERS: ' Anthropic, google-vertex ,, ' })).toEqual({ data_collection: 'deny', zdr: true, only: ['anthropic', 'google-vertex'] })
    // Zero retention can be given up for a model without such an endpoint. Data collection cannot be allowed.
    expect(providerPreferences({ OPENROUTER_ZDR: 'off' })).toEqual({ data_collection: 'deny' })
    expect(providerPreferences({ OPENROUTER_ZDR: 'on', OPENROUTER_DATA_COLLECTION: 'allow' } as NodeJS.ProcessEnv)).toEqual({ data_collection: 'deny', zdr: true })
  })
})

describe('the request that leaves for OpenRouter', () => {
  afterEach(() => vi.unstubAllGlobals())

  async function capture(options: Parameters<typeof createPiHarness>[0], model = 'anthropic/claude-haiku-5.5') {
    const bodies: { url: string; body: any; headers: Headers }[] = []
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(String(input), init)
      bodies.push({ url: req.url, body: JSON.parse(await req.text()), headers: req.headers })
      // No provider is available: what OpenRouter answers when nothing meets the rules.
      return new Response(JSON.stringify({ error: { message: 'No endpoints found matching your data policy', code: 404 } }), { status: 404, headers: { 'content-type': 'application/json' } })
    })
    const res = await createPiHarness(options).run({ model, system: 'You are a test.', prompt: 'Say hi.', tools: [], maxSteps: 1, maxToolCalls: 1, maxCostUsd: 0.01 })
    return { bodies, res }
  }

  it('carries the provider rules, and a refusal ends the run as an error (no fallback to another provider)', async () => {
    const { bodies, res } = await capture({ apiKey: 'test-key', routing: providerPreferences({ OPENROUTER_PROVIDERS: 'anthropic' }) })
    expect(bodies.length).toBeGreaterThan(0)
    for (const b of bodies) {
      expect(new URL(b.url).hostname).toBe('openrouter.ai')
      expect(b.body.provider).toEqual({ data_collection: 'deny', zdr: true, only: ['anthropic'] })
    }
    expect(res.stop).toBe('error')
  })

  it('carries them when the caller configures nothing at all', async () => {
    const { bodies } = await capture({ apiKey: 'test-key' })
    expect(bodies[0]!.body.provider).toMatchObject({ data_collection: 'deny' })
  })

  it('carries them on both OpenRouter endpoints: Claude models (/v1/messages) and the rest (chat completions)', async () => {
    const seen = new Set<string>()
    for (const model of ['anthropic/claude-haiku-5.5', 'some-lab/a-model-pi-does-not-know']) {
      const { bodies } = await capture({ apiKey: 'test-key' }, model)
      for (const b of bodies) {
        seen.add(new URL(b.url).pathname)
        expect(b.body.provider, b.url).toMatchObject({ data_collection: 'deny', zdr: true })
      }
    }
    expect([...seen].sort()).toEqual(['/api/v1/chat/completions', '/api/v1/messages'])
  })

  it('asks every model not to think at length, also one the library does not know, and takes no for an answer once', async () => {
    const [first] = (await capture({ apiKey: 'test-key' }, 'some-lab/a-new-model')).bodies
    expect(first!.body.reasoning).toEqual({ effort: 'none' })
    const asked: unknown[] = []
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(String(input), init)
      asked.push(JSON.parse(await req.text()).reasoning)
      return new Response(JSON.stringify({ error: { message: 'Reasoning is mandatory for this endpoint and cannot be disabled.', code: 400 } }), { status: 400, headers: { 'content-type': 'application/json' } })
    })
    const res = await createPiHarness({ apiKey: 'test-key' }).run({ model: 'some-lab/always-thinks', system: '', prompt: 'Say hi.', tools: [], maxSteps: 1, maxToolCalls: 1, maxCostUsd: 0.01 })
    expect(asked).toEqual([{ effort: 'none' }, undefined])
    expect(res.stop).toBe('error')
  })
})
