// Which model server the agent talks to.
//
// Default: OpenRouter (OPENROUTER_API_KEY). With MODEL_BASE_URL set, any server that speaks the OpenAI
// chat-completions API instead: Ollama, LM Studio, llama.cpp, vLLM, or a hosted one. That lets a self-hoster keep
// every model call on their own computer. The price of that is quality: the agent needs a model that calls tools
// reliably, and small local models often do not (docs/self-host.md says which parts suffer).
//
// A custom endpoint has no catalog, so the model ids (AGENT_MODEL, and BROWSER_MODEL for the browser service) must
// be set to names that server knows, and no cost is known: spend is reported as 0.

import { createModels, type Api, type Model, type MutableModels } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { createProvider } from '@earendil-works/pi-ai/models'

export interface ModelSettings {
  /** MODEL_BASE_URL without a trailing slash, e.g. http://localhost:11434/v1. Unset: OpenRouter. */
  baseUrl?: string
  /** MODEL_API_KEY for a custom endpoint, otherwise OPENROUTER_API_KEY. */
  apiKey?: string
}

/** Model settings from the environment. An unusable MODEL_BASE_URL is an error, not a silent fall back to OpenRouter. */
export function modelSettings(env: NodeJS.ProcessEnv): ModelSettings {
  const raw = env.MODEL_BASE_URL?.trim()
  if (!raw) {
    const apiKey = env.OPENROUTER_API_KEY?.trim()
    return apiKey ? { apiKey } : {}
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('MODEL_BASE_URL must be a full address such as http://localhost:11434/v1')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('MODEL_BASE_URL must start with http:// or https://')
  const apiKey = env.MODEL_API_KEY?.trim()
  return { baseUrl: raw.replace(/\/+$/, ''), ...(apiKey ? { apiKey } : {}) }
}

/** Can the agent reach a model at all? False means model-driven work is skipped and only plain code runs. */
export function modelConfigured(env: NodeJS.ProcessEnv): boolean {
  const s = modelSettings(env)
  return !!(s.baseUrl || s.apiKey)
}

/**
 * Does the browser service have a model? It reads the same settings (services/browser config.py `model_problem`): an
 * OpenRouter key comes with a default model, MODEL_BASE_URL does not, so there BROWSER_MODEL must name one. False:
 * sites are read by plain code only, and nothing that needs a model is asked of it.
 */
export function browserModelConfigured(env: NodeJS.ProcessEnv): boolean {
  return modelSettings(env).baseUrl ? !!env.BROWSER_MODEL?.trim() : modelConfigured(env)
}

const PROVIDER = 'custom'
/** Local servers such as Ollama take any key; the client library insists on a non-empty one. */
export const NO_KEY = 'not-needed'

const registries = new Map<string, MutableModels>()

/** Pi's model registry with one provider: the OpenAI-compatible server at `baseUrl`. */
export function endpointModels(baseUrl: string): MutableModels {
  let models = registries.get(baseUrl)
  if (!models) {
    models = createModels()
    models.setProvider(
      createProvider({
        id: PROVIDER,
        name: 'OpenAI-compatible endpoint',
        baseUrl,
        // The key is handed over with every request (harness.ts), so nothing is read from the process environment.
        auth: { apiKey: { name: 'Model API key', resolve: async () => ({ auth: { apiKey: NO_KEY } }) } },
        models: [],
        api: openAICompletionsApi(),
      }),
    )
    registries.set(baseUrl, models)
  }
  return models
}

/**
 * A model on the custom endpoint. Nothing is known about it, so the settings are the conservative ones every
 * OpenAI-compatible server accepts: text in, plain `max_tokens`, no reasoning options, no cost.
 */
export function endpointModel(baseUrl: string, id: string): Model<Api> {
  return {
    id,
    name: id,
    api: 'openai-completions',
    provider: PROVIDER,
    baseUrl,
    input: ['text'],
    reasoning: false,
    contextWindow: 32_768,
    maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false, supportsStrictMode: false, maxTokensField: 'max_tokens' },
  } as Model<Api>
}
