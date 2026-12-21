// A scripted model for tests: it plugs into the real Pi harness in place of OpenRouter, so tests exercise the actual
// agent loop, tool validation and budgets without network.

import type { StreamFn } from '@earendil-works/pi-agent-core'
import { createAssistantMessageEventStream, getCurrentTools, type Api, type AssistantMessage, type JsonObject, type Message, type Model } from '@earendil-works/pi-ai'
import { createPiHarness, type AgentHarness } from '../harness.ts'

export interface ScriptView {
  model: string
  /** Tools the model was offered on this request. */
  tools: string[]
  /** Text of the tool results since the model last spoke. */
  lastResults: string[]
  /** The first user message of the run. */
  prompt: string
}

export interface ScriptReply {
  text?: string
  calls?: { name: string; args: Record<string, unknown> }[]
  /** What this response costs, in US dollars (as OpenRouter would bill it). */
  costUsd?: number
}

export type ScriptStep = ScriptReply | ((view: ScriptView) => ScriptReply)

export const call = (name: string, args: Record<string, unknown> = {}): ScriptReply => ({ calls: [{ name, args }] })
export const calls = (...cs: [string, Record<string, unknown>?][]): ScriptReply => ({ calls: cs.map(([name, args]) => ({ name, args: args ?? {} })) })
export const say = (text: string): ScriptReply => ({ text })

export interface ScriptedModel {
  harness: AgentHarness
  /** Steps for the coming model requests, consumed in order. When empty the model says "Done." and stops. */
  queue(...steps: ScriptStep[]): void
  /** Replace the script with a function that answers every request (for open-ended loops). */
  always(fn: (view: ScriptView) => ScriptReply): void
  pending(): number
  /** Every request the model received. */
  requests: ScriptView[]
}

function text(m: Message): string {
  if (typeof m.content === 'string') return m.content
  return m.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n')
}

function fakeModel(id: string): Model<Api> {
  return { id, name: id, api: 'scripted', provider: 'scripted', baseUrl: '', input: ['text'], reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200_000, maxTokens: 8_000 } as Model<Api>
}

export function scriptedModel(): ScriptedModel {
  const steps: ScriptStep[] = []
  let fallback: ((view: ScriptView) => ScriptReply) | null = null
  let n = 0
  const requests: ScriptView[] = []

  const streamFn: StreamFn = (model, context) => {
    const msgs = context.messages
    let i = msgs.length
    while (i > 0 && msgs[i - 1]!.role === 'toolResult') i--
    const view: ScriptView = {
      model: model.id,
      tools: getCurrentTools(msgs).map((t) => t.name),
      lastResults: msgs.slice(i).map(text),
      prompt: text(msgs.find((m) => m.role === 'user') ?? { role: 'user', content: '', timestamp: 0 }),
    }
    requests.push(view)
    const step = steps.shift() ?? fallback ?? say('Done.')
    const reply = typeof step === 'function' ? step(view) : step
    const toolCalls = (reply.calls ?? []).map((c) => ({ type: 'toolCall' as const, id: `call_${++n}`, name: c.name, arguments: c.args as JsonObject }))
    const message: AssistantMessage = {
      role: 'assistant',
      content: [...(reply.text ? [{ type: 'text' as const, text: reply.text }] : []), ...toolCalls],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: reply.costUsd ?? 0, totalFromProvider: true } },
      stopReason: toolCalls.length ? 'toolUse' : 'stop',
      timestamp: Date.now(),
    }
    const stream = createAssistantMessageEventStream()
    queueMicrotask(() => {
      stream.push({ type: 'start', partial: message })
      stream.push({ type: 'done', reason: toolCalls.length ? 'toolUse' : 'stop', message })
    })
    return stream
  }

  return {
    harness: createPiHarness({ streamFn, resolveModel: fakeModel }),
    queue: (...s) => {
      fallback = null
      steps.push(...s)
    },
    always: (fn) => {
      steps.length = 0
      fallback = fn
    },
    pending: () => steps.length,
    requests,
  }
}
