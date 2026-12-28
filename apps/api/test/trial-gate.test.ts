// The gate a real model's requests go through in the trial (apps/api/trial/real.ts): no zero retention, no request; no money, no request.

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { compare, spentIn, startGate, usageOf, type Gate } from '../trial/real.ts'

let gate: Gate | null = null
afterEach(() => gate?.stop())

const ledger = () => join(mkdtempSync(join(tmpdir(), 'sepia-gate-')), 'spent.jsonl')
const ask = (body: object, path = '/api/v1/chat/completions') => fetch(`${gate!.url}${path}`, { method: 'POST', body: JSON.stringify(body) })
const routing = { zdr: true, data_collection: 'deny' }

it('sends nothing on that does not ask for zero retention, names another model or goes elsewhere', async () => {
  gate = await startGate({ key: 'k', models: ['a/b'], ledger: ledger(), limitUsd: 1 })
  expect((await ask({ model: 'a/b' })).status).toBe(403)
  expect((await ask({ model: 'a/b', provider: { data_collection: 'deny' } })).status).toBe(403)
  expect((await ask({ model: 'c/d', provider: routing })).status).toBe(403)
  expect((await ask({ model: 'a/b', provider: routing }, '/api/v1/credits')).status).toBe(404)
  expect(gate.bills).toEqual([])
})

it('stops before the limit, counting what earlier runs cost', async () => {
  const file = ledger()
  writeFileSync(file, `${JSON.stringify({ usd: 0.6 })}\n${JSON.stringify({ usd: 0.35 })}\n`)
  expect(spentIn(file)).toBeCloseTo(0.95)
  gate = await startGate({ key: 'k', models: ['a/b'], ledger: file, limitUsd: 1 })
  expect((await ask({ model: 'a/b', provider: routing })).status).toBe(402)
  expect(gate.broke).toBe(1)
})

it('reads the cost from both formats OpenRouter answers in', () => {
  const chat = 'data: {"provider":"X","choices":[]}\n\ndata: {"usage":{"prompt_tokens":50,"completion_tokens":7,"cost":0.002,"prompt_tokens_details":{"cached_tokens":40}}}\n\ndata: [DONE]\n'
  expect(usageOf(chat)).toEqual({ usd: 0.002, provider: 'X', tokensIn: 50, tokensOut: 7, cached: 40 })
  const messages = 'event: message_start\ndata: {"message":{"usage":{"input_tokens":10,"cache_read_input_tokens":40,"output_tokens":1}}}\n\ndata: {"type":"message_delta","usage":{"output_tokens":9,"cost":0.001}}\n'
  expect(usageOf(messages)).toMatchObject({ usd: 0.001, tokensIn: 50, tokensOut: 9, cached: 40 })
  expect(usageOf('data: {"choices":[]}\n').usd).toBeNull()
})

it('tells a step of its own from one on the list of code', () => {
  const prompt = 'x\nFacts\n- F1 name (legal), given\n- F2 city (current), given\n- F6 city (past), lead, seen on folkfinder\n\nWhat code would do next\n- D1 search_site folkfinder name F1 city F2 (never_searched)\n- D2 search_site rollcall name F1 (never_searched)\n'
  const step = (args: object, ok = true) => ({ tool: 'search_site', args, ok, said: '' })
  expect(compare(prompt, [step({ site: 'folkfinder', name: 'F1', city: 'F2' })])).toEqual({ own: 0, followed: 0, differs: false })
  expect(compare(prompt, [step({ site: 'folkfinder', name: 'F1', city: 'F6' })])).toEqual({ own: 1, followed: 1, differs: true })
  expect(compare(prompt, [step({ site: 'folkfinder', name: 'F1', city: 'F6' }, false)])).toEqual({ own: 0, followed: 0, differs: false })
})
