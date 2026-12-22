// Settings the agent reads from the environment. Everything has a safe default so a missing variable never
// makes the agent spend more or write more letters than intended.

/** Cheap default: strong tool calling at a low price. */
export const DEFAULT_MODEL = 'anthropic/claude-haiku-5.5'
/**
 * Gives the second reading to replies the first reading called unclear or read as closing the request. Set it to the
 * same id as the default to have one model read those twice.
 */
export const DEFAULT_MODEL_STRONG = 'anthropic/claude-sonnet-5.5'

export interface AgentConfig {
  model: string
  modelStrong: string
  maxSteps: number
  maxCostUsd: number
  lettersPerDay: number
  /** FORMS_PER_DAY: broker web forms tried per customer per day, first contacts and retries together. */
  formsPerDay: number
  /**
   * REREQUEST_AFTER_DAYS: ask a broker again this many days after it confirmed deletion or the request closed with no
   * answer. 0 (the default) is off. 365 is the yearly renewed request.
   */
  rerequestAfterDays: number
  browserUrl: string
  /** BROWSER_MODEL_STRONG: the browser model for the second try at a form that failed. Unset: the service's default. */
  browserModelStrong: string | undefined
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
    rerequestAfterDays: int(env.REREQUEST_AFTER_DAYS, 0, 0, 3650),
    browserUrl: (env.BROWSER_URL?.trim() || 'http://localhost:8790').replace(/\/+$/, ''),
    browserModelStrong: env.BROWSER_MODEL_STRONG?.trim() || undefined,
    openrouterApiKey: env.OPENROUTER_API_KEY?.trim() || undefined,
  }
}
