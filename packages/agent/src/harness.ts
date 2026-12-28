// The model loop behind one interface, so the harness can be swapped (Pi today; anything that can run a tool loop
// tomorrow). A harness only knows how to ask a model and call the tools it is given. It gets no file, shell or edit
// tools of any kind: the agent reads hostile content (broker mail, web pages), so our tools are all it can touch.

import { Agent, type AgentTool, type StreamFn } from '@earendil-works/pi-agent-core'
import { createModels, type Api, type AssistantMessage, type Model, type MutableModels } from '@earendil-works/pi-ai'
import { openrouterProvider } from '@earendil-works/pi-ai/providers/openrouter'
import { z } from 'zod/v4'
import { endpointModel, endpointModels, NO_KEY } from './endpoint.ts'

export interface ToolOutput {
  ok: boolean
  /** What the model reads. Short. */
  result: string
}

export interface HarnessTool {
  name: string
  description: string
  schema: z.ZodType
  /** Receives the model's raw arguments; validation happens inside (see tools.ts). */
  execute(args: unknown): Promise<ToolOutput>
}

export interface HarnessRun {
  model: string
  system: string
  prompt: string
  tools: HarnessTool[]
  /** Model requests allowed. */
  maxSteps: number
  /** Tool calls allowed. */
  maxToolCalls: number
  /** Spend allowed, in US dollars. */
  maxCostUsd: number
  /** Called for every tool call the harness refused before it reached a tool: unknown tool, invalid arguments, budget. */
  onRejected?: (tool: string, args: unknown, reason: string) => Promise<void>
  /** Asked before every tool call. True: the run ends now and that tool is not called (stop `halted`). */
  halt?: () => Promise<boolean>
  /** Asked after every answer of the model and its tool calls. True: the work is finished, and the model is not asked again (stop `done`). */
  finished?: () => boolean
}

export type HarnessStop = 'done' | 'max_steps' | 'max_tool_calls' | 'max_cost' | 'error' | 'halted'

export interface HarnessResult {
  model: string
  steps: number
  toolCalls: number
  /** Billed cost when the provider reports it (OpenRouter does), otherwise the catalog estimate. */
  costUsd: number
  stop: HarnessStop
  error?: string
  finalText: string
}

export interface AgentHarness {
  readonly name: string
  run(run: HarnessRun): Promise<HarnessResult>
}

/** JSON Schema for a tool's arguments, as models expect it. */
export function toolParameters(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _drop, ...json } = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>
  return json
}

/**
 * What every request tells OpenRouter about which model providers may serve it (the `provider` object of the request
 * body). Customer details, broker replies and page text are in these prompts, so:
 *   data_collection: 'deny'   never a provider that stores prompts beyond the request or may train on them
 *   zdr: true                 only zero-data-retention endpoints (OPENROUTER_ZDR=off drops this one line, for a model
 *                             that has no such endpoint; `data_collection: 'deny'` cannot be switched off)
 *   only: [...]               OPENROUTER_PROVIDERS, a comma-separated allow-list of provider slugs (`anthropic`,
 *                             `google-vertex`, ...). Unset: any provider that meets the two rules above.
 * When no provider meets them OpenRouter refuses the request, so the turn stops with a model error. It never falls
 * back to a provider outside these rules. The browser service sends the same object (services/browser/app/config.py).
 * Fields: https://openrouter.ai/docs/guides/routing/provider-selection, and for the Anthropic-style endpoint
 * https://openrouter.ai/docs/api/api-reference/anthropic-messages/create-a-message (both read 2026-12-22).
 */
export interface ProviderPreferences {
  data_collection: 'deny'
  zdr?: true
  only?: string[]
}

export function providerPreferences(env: NodeJS.ProcessEnv): ProviderPreferences {
  const only = (env.OPENROUTER_PROVIDERS ?? '').split(',').map((p) => p.trim().toLowerCase()).filter(Boolean)
  const zdr = !/^(off|0|false|no)$/i.test(env.OPENROUTER_ZDR?.trim() ?? '')
  return { data_collection: 'deny', ...(zdr ? { zdr: true as const } : {}), ...(only.length ? { only } : {}) }
}

/**
 * No request may carry a provider's own web search. Zero retention covers the model call only: a query such a tool sends
 * goes to a search company outside every rule above, and these prompts hold people's names. Sepia searches the web in its
 * own browser, with a query code wrote (`composeWebQuery`). Our own tools are plain functions and pass.
 * Checked on the finished body, so neither a model setting nor a library can bring one in.
 */
export function refuseHostedSearch(payload: object): void {
  const p = payload as { model?: unknown; models?: unknown; plugins?: unknown; web_search_options?: unknown; tools?: unknown }
  const bad = (what: string): never => {
    throw new Error(`A model provider's web search is not allowed (${what}).`)
  }
  const ids = [p.model, ...(Array.isArray(p.models) ? p.models : [])].filter((m): m is string => typeof m === 'string')
  if (ids.some((id) => /:online\b/i.test(id))) bad('an :online model')
  if (p.web_search_options !== undefined) bad('web_search_options')
  if (Array.isArray(p.plugins) && p.plugins.some((x) => /web|search|fetch/i.test(String((x as { id?: unknown })?.id ?? x)))) bad('a search plugin')
  // A function tool has no type (Anthropic style), or `function` or `custom`. Anything else runs at the provider.
  if (Array.isArray(p.tools) && p.tools.some((t) => !['function', 'custom', undefined].includes((t as { type?: string }).type))) bad('a hosted tool')
}

export interface PiHarnessOptions {
  /** OpenRouter key, or the key of the endpoint at `baseUrl`. Required for OpenRouter unless `streamFn` is given. */
  apiKey?: string
  /** Which providers may serve the requests. Defaults to `providerPreferences(process.env)`; there is no "none". */
  routing?: ProviderPreferences
  /** An OpenAI-compatible server to use instead of OpenRouter (MODEL_BASE_URL, endpoint.ts). */
  baseUrl?: string
  /** Replaces the OpenRouter call (tests use a scripted model here). */
  streamFn?: StreamFn
  /** Maps a model id to a Pi model. Defaults to OpenRouter's catalog. */
  resolveModel?: (id: string) => Model<Api>
}

let openrouter: MutableModels | undefined
function openrouterModels(): MutableModels {
  if (!openrouter) {
    openrouter = createModels()
    openrouter.setProvider(openrouterProvider())
  }
  return openrouter
}

/** Models that refused to answer without thinking. They are asked without that wish from then on. */
const mustThink = new Set<string>()
const THINKING_REFUSED = /reasoning[^.]{0,80}(?:mandatory|required|cannot be disabled|not supported)|(?:invalid|unsupported)[^.]{0,60}reasoning/i

/**
 * An OpenRouter model id Pi's bundled catalog does not know yet: same API, prices come from OpenRouter's bill. It is taken for one that
 * can think, so that "do not" is said to it like to the others (`thinkingLevel` below): left unsaid, a new model thinks at length.
 */
export function openrouterModel(id: string): Model<Api> {
  const models = openrouterModels()
  const known = models.getModel('openrouter', id)
  if (known) return known
  const template = models.getModels('openrouter').find((m) => m.api === 'openai-completions')
  if (!template) throw new Error('Pi has no OpenRouter models')
  return { ...template, id, name: id, reasoning: true, thinkingLevelMap: { off: mustThink.has(id) ? null : 'none' }, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } } as Model<Api>
}

/**
 * Pi (`@earendil-works/pi-agent-core`): the smallest part of Pi that runs an agent loop. It ships no tools of its own;
 * the agent gets only `run.tools`. OpenRouter runs in-process through `@earendil-works/pi-ai`.
 */
export function createPiHarness(options: PiHarnessOptions = {}): AgentHarness {
  const routing = options.routing ?? providerPreferences(process.env)
  const { baseUrl } = options
  const resolveModel = options.resolveModel ?? (baseUrl ? (id: string) => endpointModel(baseUrl, id) : openrouterModel)
  // The rules go into the body of every request to OpenRouter, just before it is sent. Pi talks to OpenRouter through
  // two endpoints (chat completions, and the Anthropic-style /v1/messages for Claude models); both take `provider`,
  // and this hook runs for both, so no model choice can leave it out. A custom endpoint (MODEL_BASE_URL) is the
  // person's own server: it is not OpenRouter and gets no OpenRouter field.
  const streamFn: StreamFn =
    options.streamFn ??
    (baseUrl
      ? (model, context, streamOptions) =>
          endpointModels(baseUrl).streamSimple(model, context, {
            ...streamOptions,
            apiKey: options.apiKey || NO_KEY,
            onPayload: async (payload, m) => {
              const body = ((await streamOptions?.onPayload?.(payload, m)) ?? payload) as object
              refuseHostedSearch(body)
              return body
            },
          })
      : (model, context, streamOptions) =>
          openrouterModels().streamSimple(model, context, {
            ...streamOptions,
            apiKey: options.apiKey,
            onPayload: async (payload, m) => {
              const body = { ...(((await streamOptions?.onPayload?.(payload, m)) ?? payload) as object), provider: routing }
              refuseHostedSearch(body)
              return body
            },
          }))

  const harness: AgentHarness = {
    name: 'pi',
    async run(run) {
      if (!options.streamFn && !options.apiKey && !baseUrl) {
        return { model: run.model, steps: 0, toolCalls: 0, costUsd: 0, stop: 'error', error: 'OPENROUTER_API_KEY is not set', finalText: '' }
      }
      if (/:online\b/i.test(run.model)) return { model: run.model, steps: 0, toolCalls: 0, costUsd: 0, stop: 'error', error: 'An :online model sends the prompt to a web search and is not allowed.', finalText: '' }
      let steps = 0
      let toolCalls = 0
      let costUsd = 0
      let stop: HarnessStop = 'done'
      let error: string | undefined
      let finalText = ''
      const executed = new Set<string>()
      const started = new Map<string, unknown>()

      const tools: AgentTool<any>[] = run.tools.map((t) => ({
        name: t.name,
        label: t.name,
        description: t.description,
        parameters: toolParameters(t.schema),
        executionMode: 'sequential',
        execute: async (id: string, params: unknown) => {
          executed.add(id)
          const out = await t.execute(params)
          return { content: [{ type: 'text', text: out.result }], details: { ok: out.ok }, ...(out.ok ? {} : { isError: true }) }
        },
      }))

      const agent = new Agent({
        initialState: { systemPrompt: run.system, model: resolveModel(run.model), thinkingLevel: 'off', tools },
        streamFn,
        toolExecution: 'sequential',
        // No attribution headers: providers do not need to know which app or customer is calling.
        identity: { attribution: null },
        beforeToolCall: async () => {
          if (stop === 'halted' || (await run.halt?.())) {
            stop = 'halted'
            return { block: true, reason: 'This turn has been stopped. Stop now.', terminate: true }
          }
          if (toolCalls >= run.maxToolCalls) {
            stop = 'max_tool_calls'
            return { block: true, reason: 'The tool budget for this turn is used up. Stop now; you will be woken again.', terminate: true }
          }
          toolCalls += 1
          return undefined
        },
        finishTurn: async ({ message }) => {
          steps += 1
          costUsd += message.usage?.cost?.total ?? 0
          if (message.stopReason === 'error' || message.stopReason === 'aborted') {
            stop = 'error'
            error = message.errorMessage ?? message.stopReason
            return { action: 'end' }
          }
          const text = message.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n').trim()
          if (text) finalText = text
          if (stop === 'max_tool_calls' || stop === 'halted') return { action: 'end' }
          if (run.finished?.()) return { action: 'end' }
          if (costUsd >= run.maxCostUsd) {
            stop = 'max_cost'
            return { action: 'end' }
          }
          if (steps >= run.maxSteps) {
            stop = 'max_steps'
            return { action: 'end' }
          }
          return undefined
        },
      })

      agent.subscribe(async (event) => {
        if (event.type === 'tool_execution_start') started.set(event.toolCallId, event.args)
        // A call blocked because the run was halted is not a refusal worth recording: the same work is due again later.
        if (event.type === 'tool_execution_end' && !executed.has(event.toolCallId) && run.onRejected && stop !== 'halted') {
          const content = (event.result as { content?: { type: string; text?: string }[] } | undefined)?.content ?? []
          const reason = content.map((c) => c.text ?? '').join(' ').trim() || 'rejected'
          await run.onRejected(event.toolName, started.get(event.toolCallId), reason)
        }
      })

      try {
        await agent.prompt(run.prompt)
      } catch (err) {
        stop = 'error'
        error = err instanceof Error ? err.message : String(err)
      }
      if (!error && agent.state.errorMessage) {
        stop = 'error'
        error = agent.state.errorMessage
      }
      // The very first answer: nothing was done yet, so asking again repeats nothing.
      if (error && steps <= 1 && !toolCalls && !mustThink.has(run.model) && THINKING_REFUSED.test(error)) {
        mustThink.add(run.model)
        return harness.run(run)
      }
      return { model: run.model, steps, toolCalls, costUsd, stop, ...(error ? { error } : {}), finalText }
    },
  }
  return harness
}

export type { AssistantMessage }
