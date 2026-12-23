// MODEL_BASE_URL: the agent talks to any OpenAI-compatible server instead of OpenRouter. The server here is a small
// local stand-in that speaks the same wire format Ollama, LM Studio and llama.cpp do, so the whole path runs for
// real: Pi builds the request, sends it over HTTP, reads the stream and calls our tool.

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod/v4'
import { createPiHarness, browserModelConfigured, modelConfigured, modelSettings, readConfig } from '../src/index.ts'

interface Seen {
  path: string
  authorization: string | undefined
  body: { model: string; stream?: boolean; messages: { role: string; content?: unknown; tool_call_id?: string }[]; tools?: { function: { name: string } }[]; [k: string]: unknown }
}

const seen: Seen[] = []
let server: Server
let baseUrl = ''

const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'llama-test', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`

beforeAll(async () => {
  server = createServer((req, res) => {
    let text = ''
    req.on('data', (d) => (text += d))
    req.on('end', () => {
      const body = JSON.parse(text) as Seen['body']
      seen.push({ path: req.url ?? '', authorization: req.headers.authorization, body })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      // First ask: call the tool. Once the tool result is in the conversation: finish with text.
      if (!body.messages.some((m) => m.role === 'tool')) {
        res.write(chunk({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'note', arguments: '{"text":"hello"}' } }] }))
        res.write(chunk({}, 'tool_calls'))
      } else {
        res.write(chunk({ role: 'assistant', content: 'All done.' }))
        res.write(chunk({}, 'stop'))
      }
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
})

afterAll(async () => {
  await new Promise((r) => server.close(r))
})

describe('MODEL_BASE_URL: settings', () => {
  it('uses OpenRouter unless a base URL is set', () => {
    expect(modelSettings({})).toEqual({})
    expect(modelConfigured({})).toBe(false)
    expect(modelSettings({ OPENROUTER_API_KEY: ' sk-or-x ' })).toEqual({ apiKey: 'sk-or-x' })
    expect(modelConfigured({ OPENROUTER_API_KEY: 'sk-or-x' })).toBe(true)
  })

  it('a base URL switches to that server, with or without a key, and never falls back to the OpenRouter key', () => {
    expect(modelSettings({ MODEL_BASE_URL: 'http://localhost:11434/v1/', OPENROUTER_API_KEY: 'sk-or-x' })).toEqual({ baseUrl: 'http://localhost:11434/v1' })
    expect(modelSettings({ MODEL_BASE_URL: 'https://llm.example/v1', MODEL_API_KEY: 'k' })).toEqual({ baseUrl: 'https://llm.example/v1', apiKey: 'k' })
    expect(modelConfigured({ MODEL_BASE_URL: 'http://localhost:11434/v1' })).toBe(true)
  })

  it('knows when the browser service has no model: a base URL needs BROWSER_MODEL, an OpenRouter key does not', () => {
    expect(browserModelConfigured({})).toBe(false)
    expect(browserModelConfigured({ OPENROUTER_API_KEY: 'sk-or-x' })).toBe(true)
    expect(browserModelConfigured({ MODEL_BASE_URL: 'http://localhost:11434/v1', AGENT_MODEL: 'a', OPENROUTER_API_KEY: 'sk-or-x' })).toBe(false)
    expect(browserModelConfigured({ MODEL_BASE_URL: 'http://localhost:11434/v1', AGENT_MODEL: 'a', BROWSER_MODEL: 'b' })).toBe(true)
  })

  it('rejects an address that cannot work instead of quietly using OpenRouter', () => {
    expect(() => modelSettings({ MODEL_BASE_URL: 'localhost:11434' })).toThrow(/http:\/\/ or https:\/\//)
    expect(() => modelSettings({ MODEL_BASE_URL: 'not a url' })).toThrow(/full address/)
  })

  it('with one local model, the second reading of unclear replies uses it too', () => {
    expect(readConfig({ MODEL_BASE_URL: 'http://localhost:11434/v1', AGENT_MODEL: 'qwen3:14b' })).toMatchObject({ model: 'qwen3:14b', modelStrong: 'qwen3:14b' })
    expect(readConfig({ MODEL_BASE_URL: 'http://localhost:11434/v1', AGENT_MODEL: 'a', AGENT_MODEL_STRONG: 'b' })).toMatchObject({ model: 'a', modelStrong: 'b' })
    expect(readConfig({ AGENT_MODEL: 'a' }).modelStrong).not.toBe('a')
  })
})

describe('MODEL_BASE_URL: a turn against an OpenAI-compatible server', () => {
  it('sends the request there, runs the tool the model asked for, and reads the answer', async () => {
    const notes: string[] = []
    const harness = createPiHarness(modelSettings({ MODEL_BASE_URL: baseUrl, OPENROUTER_API_KEY: 'sk-or-must-not-leak' }))
    const result = await harness.run({
      model: 'llama-test',
      system: 'You are a test.',
      prompt: 'Take a note.',
      maxSteps: 5,
      maxToolCalls: 5,
      maxCostUsd: 1,
      tools: [
        {
          name: 'note',
          description: 'Write a note.',
          schema: z.object({ text: z.string() }),
          execute: async (args) => {
            notes.push((args as { text: string }).text)
            return { ok: true, result: 'noted' }
          },
        },
      ],
    })

    expect(result).toMatchObject({ model: 'llama-test', stop: 'done', steps: 2, toolCalls: 1, finalText: 'All done.', costUsd: 0 })
    expect(result.error).toBeUndefined()
    expect(notes).toEqual(['hello'])

    expect(seen).toHaveLength(2)
    for (const req of seen) {
      expect(req.path).toBe('/v1/chat/completions')
      expect(req.body.model).toBe('llama-test')
      expect(req.body.stream).toBe(true)
      // Ollama needs no key; the OpenRouter key must never be sent to another server.
      expect(req.authorization).toBe('Bearer not-needed')
      expect(req.body.tools?.map((t) => t.function.name)).toEqual(['note'])
      // Only fields every OpenAI-compatible server accepts.
      expect(req.body).not.toHaveProperty('store')
      expect(req.body).not.toHaveProperty('max_completion_tokens')
      expect(req.body).not.toHaveProperty('reasoning_effort')
      expect(req.body.messages[0]).toMatchObject({ role: 'system' })
    }
    expect(seen[1]!.body.messages.find((m) => m.role === 'tool')).toMatchObject({ tool_call_id: 'call_1', content: 'noted' })
  })

  it('passes MODEL_API_KEY when the server wants one', async () => {
    seen.length = 0
    const harness = createPiHarness(modelSettings({ MODEL_BASE_URL: baseUrl, MODEL_API_KEY: 'local-key' }))
    await harness.run({ model: 'llama-test', system: 's', prompt: 'p', maxSteps: 1, maxToolCalls: 0, maxCostUsd: 1, tools: [] })
    expect(seen[0]!.authorization).toBe('Bearer local-key')
  })

  it('reports a server that is not running as an error, not a crash', async () => {
    const harness = createPiHarness({ baseUrl: 'http://127.0.0.1:9/v1' })
    const result = await harness.run({ model: 'llama-test', system: 's', prompt: 'p', maxSteps: 1, maxToolCalls: 0, maxCostUsd: 1, tools: [] })
    expect(result.stop).toBe('error')
    expect(result.error).toBeTruthy()
  }, 60_000)
})
