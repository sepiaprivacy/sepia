// Settings the agent reads from the environment. Everything has a safe default so a missing variable never
// makes the agent spend more or write more letters than intended.

/** Cheap default: strong tool calling at a low price. */
export const DEFAULT_MODEL = 'anthropic/claude-haiku-5.5'
/** Used only to take a second look at replies the cheap model could not classify. */
export const DEFAULT_MODEL_STRONG = 'anthropic/claude-sonnet-5.5'

export interface AgentConfig {
  model: string
  modelStrong: string
  maxSteps: number
  maxCostUsd: number
  lettersPerDay: number
  /** FORMS_PER_DAY: broker web forms tried per customer per day, first contacts and retries together. */
  formsPerDay: number
  browserUrl: string
  /**
   * BROWSER_MODEL_STRONG: the browser model for the second try at a form that failed. Unset: there is no second try
   * in the same turn for a broker form (the same model would only fail the same way).
   */
  browserModelStrong: string | undefined
  /** BROWSER_QUEUE_WAIT_SECONDS: how long the browser service lets a job wait for a browser (the same setting it reads). */
  browserQueueWaitSeconds: number
  /**
   * AUTHORIZED_AGENT_NAME: who submits web forms for the customer, as their signed authorization names it. Undefined
   * with MODE=self: someone running Sepia for themself signed nothing and submits as the consumer.
   */
  agentName: string | undefined
  openrouterApiKey: string | undefined
}

function int(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(value)
  return Number.isFinite(n) && value !== undefined && value.trim() !== '' ? Math.min(max, Math.max(min, Math.floor(n))) : fallback
}

function num(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(value)
  return Number.isFinite(n) && value !== undefined && value.trim() !== '' ? Math.min(max, Math.max(min, n)) : fallback
}

export function readConfig(env: NodeJS.ProcessEnv): AgentConfig {
  return {
    model: env.AGENT_MODEL?.trim() || DEFAULT_MODEL,
    modelStrong: env.AGENT_MODEL_STRONG?.trim() || DEFAULT_MODEL_STRONG,
    /** Model requests per turn; tool calls per turn are capped at the same number. */
    maxSteps: int(env.AGENT_MAX_STEPS, 30, 1, 200),
    /** Spend per turn, in US dollars, after which the agent stops asking the model. */
    maxCostUsd: num(env.AGENT_MAX_COST_USD, 0.25, 0, 50),
    lettersPerDay: int(env.LETTERS_PER_DAY, 20, 0, 500),
    formsPerDay: int(env.FORMS_PER_DAY, 5, 0, 100),
    browserUrl: (env.BROWSER_URL?.trim() || 'http://localhost:8790').replace(/\/+$/, ''),
    browserModelStrong: env.BROWSER_MODEL_STRONG?.trim() || undefined,
    browserQueueWaitSeconds: int(env.BROWSER_QUEUE_WAIT_SECONDS, 120, 0, 3600),
    agentName: env.MODE?.trim().toLowerCase() === 'self' ? undefined : env.AUTHORIZED_AGENT_NAME?.trim() || 'Sepia Privacy',
    openrouterApiKey: env.OPENROUTER_API_KEY?.trim() || undefined,
  }
}
