// Settings the agent reads from the environment. Everything has a safe default so a missing variable never
// makes the agent spend more or write more letters than intended.

import { AGENT_NAME, PLAN_NUMBERS, type Voice } from '@sepia/core'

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
  /** INVESTIGATOR_MODEL: the lead that chooses what to try next, and the checker that reads saved pages. Default: AGENT_MODEL. */
  investigatorModel: string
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
  /**
   * LETTERS_PER_DAY_MONTHLY, FORMS_PER_DAY_MONTHLY: the pace of a plan paid by the month (docs/billing.md, "Pacing").
   * A month's payment buys a month's share of the work. No
   * monthly plan is sold: this is the safety net for a monthly purchase that arrives anyway.
   */
  lettersPerDayMonthly: number
  formsPerDayMonthly: number
  /** What a profile's AI work may cost (docs/spend-limits.md, "Caps"). 0 turns a cap off. */
  caps: SpendCaps
  /** BROWSER_STEP_COST_USD: dollars per model step, for a browser run that reports no cost of its own. */
  browserStepUsd: number
  /** AGENT_EARLY_STOPS_PER_DAY: turns cut short (model error, step or cost limit) in 24 hours before retries wait for the daily check. */
  earlyStopsPerDay: number
  browserUrl: string
  /**
   * BROWSER_MODEL_STRONG: the browser model for the second try at a form that failed. Unset: there is no second try
   * in the same turn for a broker form (the same model would only fail the same way).
   */
  browserModelStrong: string | undefined
  /** BROWSER_QUEUE_WAIT_SECONDS: how long the browser service lets a job wait for a browser (the same setting it reads). */
  browserQueueWaitSeconds: number
  /**
   * REQUEST_VOICE: in whose voice a web form speaks. `consumer` (default): as the person, like every letter. `agent`:
   * as their authorized agent, and only for a broker that has no email address and so never gets a letter
   * (core `formVoice`). Always `consumer` with MODE=self: someone running Sepia for themself signed nothing.
   */
  voice: Voice
  /** MODE=self: nothing is signed there, so approving the first letters is the go for people-search opt-outs too. */
  optOutsNeedApproval: boolean
  /** AUTHORIZED_AGENT_NAME: the agent's name as the signed authorization gives it. Used only with the agent voice. */
  agentName: string
  openrouterApiKey: string | undefined
}

export interface SpendCaps {
  /** SPEND_CAP_MONTH_USD: model dollars per profile in any 30 days. */
  monthUsd: number
  /** SPEND_CAP_YEAR_USD: model dollars per profile in any 365 days. */
  yearUsd: number
  /**
   * SPEND_CAP_ADDED_MONTH_USD: what each person added to a plan adds, in any 30 days, to the limit everybody on the plan
   * shares. That limit is `monthUsd` and one of these for each added person. Each person's own caps hold inside it too.
   */
  addedMonthUsd: number
  /** SPEND_CAP_ADDED_YEAR_USD: the same in any 365 days, on top of `yearUsd`. */
  addedYearUsd: number
  /** SPEND_CAP_GLOBAL_DAY_USD: model dollars for every profile together in a UTC day. Over it, all AI work waits for tomorrow. */
  globalDayUsd: number
  /**
   * SPEND_CAP_SCAN_SHARE: the most of every cap (a person's, a plan's and the service's day) that people-search scans may use
   * (0 to 1). The rest is only for removal: reading replies, web forms, opt-outs, confirmation links. A site searched before
   * gives way to removal below that too (budget.ts `checkScanBudget`).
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
  // The defaults are OpenRouter ids. A custom endpoint (MODEL_BASE_URL) knows only its own names, and often has
  // one model: the second reading of unclear replies then uses AGENT_MODEL too.
  const custom = !!env.MODEL_BASE_URL?.trim()
  const model = env.AGENT_MODEL?.trim() || DEFAULT_MODEL
  const lettersPerDay = int(env.LETTERS_PER_DAY, 20, 0, 500)
  const formsPerDay = int(env.FORMS_PER_DAY, 5, 0, 100)
  return {
    model,
    modelStrong: env.AGENT_MODEL_STRONG?.trim() || (custom ? model : DEFAULT_MODEL_STRONG),
    investigatorModel: env.INVESTIGATOR_MODEL?.trim() || model,
    /** Model requests per turn; tool calls per turn are capped at the same number. */
    maxSteps: int(env.AGENT_MAX_STEPS, 30, 1, 200),
    /** Spend per turn, in US dollars, after which the agent stops asking the model. */
    maxCostUsd: num(env.AGENT_MAX_COST_USD, 0.25, 0, 50),
    lettersPerDay,
    formsPerDay,
    rerequestAfterDays: int(env.REREQUEST_AFTER_DAYS, 0, 0, 3650),
    // Never faster than a yearly plan, whatever the variables say.
    lettersPerDayMonthly: Math.min(lettersPerDay, int(env.LETTERS_PER_DAY_MONTHLY, 3, 0, 500)),
    formsPerDayMonthly: Math.min(formsPerDay, int(env.FORMS_PER_DAY_MONTHLY, 1, 0, 100)),
    caps: {
      monthUsd: num(env.SPEND_CAP_MONTH_USD, PLAN_NUMBERS.aiFirstMonthUsd, 0, 10_000),
      yearUsd: num(env.SPEND_CAP_YEAR_USD, PLAN_NUMBERS.aiFirstYearUsd, 0, 100_000),
      addedMonthUsd: num(env.SPEND_CAP_ADDED_MONTH_USD, PLAN_NUMBERS.aiAddedMonthUsd, 0, 10_000),
      addedYearUsd: num(env.SPEND_CAP_ADDED_YEAR_USD, PLAN_NUMBERS.aiAddedYearUsd, 0, 100_000),
      globalDayUsd: num(env.SPEND_CAP_GLOBAL_DAY_USD, 20, 0, 1_000_000),
      scanShare: num(env.SPEND_CAP_SCAN_SHARE, PLAN_NUMBERS.aiScanShare, 0, 1),
    },
    // A custom endpoint (the person's own model server) sends no bill: nothing is assumed for it unless they say so.
    browserStepUsd: num(env.BROWSER_STEP_COST_USD, custom ? 0 : 0.01, 0, 5),
    earlyStopsPerDay: int(env.AGENT_EARLY_STOPS_PER_DAY, 4, 1, 24),
    browserUrl: (env.BROWSER_URL?.trim() || 'http://localhost:8790').replace(/\/+$/, ''),
    browserModelStrong: env.BROWSER_MODEL_STRONG?.trim() || undefined,
    browserQueueWaitSeconds: int(env.BROWSER_QUEUE_WAIT_SECONDS, 120, 0, 3600),
    voice: env.MODE?.trim().toLowerCase() !== 'self' && env.REQUEST_VOICE?.trim().toLowerCase() === 'agent' ? 'agent' : 'consumer',
    optOutsNeedApproval: env.MODE?.trim().toLowerCase() === 'self',
    // The same name the letters give (core AGENT_NAME), unless the operator's signed authorization names another.
    agentName: env.AUTHORIZED_AGENT_NAME?.trim() || AGENT_NAME,
    openrouterApiKey: env.OPENROUTER_API_KEY?.trim() || undefined,
  }
}
