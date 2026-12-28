// The client's jobs that only look: a page, a web search, and what happens when every browser is busy. No network.

import { describe, expect, it } from 'vitest'
import { createBrowserClient } from '../src/index.ts'

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

describe('looking', () => {
  it('asks for one page and for one web search, and checks what comes back', async () => {
    const asked: [string, any][] = []
    const answers = [{ outcome: 'read', lines: [{ text: 'Age 46', kind: 'main' }], textHash: 'h', truncated: false, screenshot: null, seconds: 1 }, { outcome: 'none', engine: 'google', results: [], textHash: null, screenshot: null, seconds: 1 }, { outcome: 'surprise' }]
    const c = createBrowserClient({ BROWSER_URL: 'http://browser' }, { cloudCredentials: null, fetch: async (u, o) => (asked.push([String(u), JSON.parse(String(o!.body))]), reply(200, answers.shift())) })
    expect((await c.page!({ url: 'https://people.example/p/1', domains: ['people.example'] })).lines).toHaveLength(1)
    expect((await c.webSearch!({ query: '"A B"', engine: 'google', names: ['A B'] })).outcome).toBe('none')
    expect(asked.map(([u, b]) => [u, Object.keys(b)])).toEqual([['http://browser/page', ['url', 'domains', 'timeoutSeconds']], ['http://browser/web-search', ['query', 'engine', 'names', 'maxResults', 'timeoutSeconds']]])
    await expect(c.page!({ url: 'https://people.example/p/1', domains: ['people.example'] })).rejects.toThrow(/invalid result/)
  })

  it('waits its turn when every browser is busy, and gives up in the end', async () => {
    let n = 0
    let waited = 0
    const client = (free: number) => createBrowserClient({}, { cloudCredentials: null, sleep: async (ms) => void (waited += ms), fetch: async () => (++n < free ? reply(503, { detail: 'queue full' }) : reply(200, { outcome: 'none', engine: 'google', results: [], textHash: null, screenshot: null, seconds: 1 })) })
    const ask = { query: '"A B"', engine: 'google' as const, names: ['A B'] }
    expect((await client(3).webSearch!(ask)).outcome).toBe('none')
    expect([n, waited]).toEqual([3, 60_000])
    n = 0
    await expect(client(99).webSearch!(ask)).rejects.toThrow(/503/)
    expect(n).toBe(5)
  })
})
