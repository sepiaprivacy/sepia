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
  /**
   * LETTERS_PER_DAY_MONTHLY, FORMS_PER_DAY_MONTHLY: the pace of a plan paid by the month (docs/billing.md, "Pacing").
   * A month's payment buys a month's share of the work, so one cheap month cannot buy the whole first year.
   */
  lettersPerDayMonthly: number
  formsPerDayMonthly: number
  /** What a profile's AI work may cost (docs/costs.md, "Caps"). 0 turns a cap off. */
  caps: SpendCaps
  /** BROWSER_STEP_COST_USD: dollars per model step, for a browser run that reports no cost of its own. */
  browserStepUsd: number
  /** AGENT_EARLY_STOPS_PER_DAY: turns cut short (model error, step or cost limit) in 24 hours before retries wait for the daily check. */
  earlyStopsPerDay: number
  browserUrl: string
  /** BROWSER_MODEL_STRONG: the browser model for the second try at a form that failed. Unset: the service's default. */
  browserModelStrong: string | undefined
  openrouterApiKey: string | undefined
}

export interface SpendCaps {
  /** SPEND_CAP_MONTH_USD: model dollars per profile in any 30 days. */
  monthUsd: number
  /** SPEND_CAP_YEAR_USD: model dollars per profile in any 365 days. */
  yearUsd: number
  /** SPEND_CAP_GLOBAL_DAY_USD: model dollars for every profile together in a UTC day. Over it, all AI work waits for tomorrow. */
  globalDayUsd: number
  /**
   * SPEND_CAP_SCAN_SHARE: the part of the month's and the year's cap that people-search scans may use (0 to 1). The
   * rest is only for removal: reading replies, web forms, opt-outs. Without it one scan could use the whole month.
   */
  scanShare: number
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
  const lettersPerDay = int(env.LETTERS_PER_DAY, 20, 0, 500)
  const formsPerDay = int(env.FORMS_PER_DAY, 5, 0, 100)
  return {
    model: env.AGENT_MODEL?.trim() || DEFAULT_MODEL,
    modelStrong: env.AGENT_MODEL_STRONG?.trim() || DEFAULT_MODEL_STRONG,
    /** Model requests per turn; tool calls per turn are capped at the same number. */
    maxSteps: int(env.AGENT_MAX_STEPS, 30, 1, 200),
    /** Spend per turn, in US dollars, after which the agent stops asking the model. */
    maxCostUsd: num(env.AGENT_MAX_COST_USD, 0.25, 0, 50),
    lettersPerDay,
    formsPerDay,
    // Never faster than a yearly plan, whatever the variables say.
    lettersPerDayMonthly: Math.min(lettersPerDay, int(env.LETTERS_PER_DAY_MONTHLY, 3, 0, 500)),
    formsPerDayMonthly: Math.min(formsPerDay, int(env.FORMS_PER_DAY_MONTHLY, 1, 0, 100)),
    caps: {
      monthUsd: num(env.SPEND_CAP_MONTH_USD, 3, 0, 10_000),
      yearUsd: num(env.SPEND_CAP_YEAR_USD, 25, 0, 100_000),
      globalDayUsd: num(env.SPEND_CAP_GLOBAL_DAY_USD, 20, 0, 1_000_000),
      scanShare: num(env.SPEND_CAP_SCAN_SHARE, 0.5, 0, 1),
    },
    browserStepUsd: num(env.BROWSER_STEP_COST_USD, 0.01, 0, 5),
    earlyStopsPerDay: int(env.AGENT_EARLY_STOPS_PER_DAY, 4, 1, 24),
    browserUrl: (env.BROWSER_URL?.trim() || 'http://localhost:8790').replace(/\/+$/, ''),
    browserModelStrong: env.BROWSER_MODEL_STRONG?.trim() || undefined,
    openrouterApiKey: env.OPENROUTER_API_KEY?.trim() || undefined,
  }
}
