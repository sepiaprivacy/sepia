// Whether the investigator works for a person, and whether search engines may be asked about them. Its settings are read in
// env.ts; what it does is case-work.ts.

import { WEB_ENGINE_NAMES, type CaseNow, type InvestigatorMode, type Task, type WebEngine } from '@sepia/contracts'
import { listed } from './env.ts'
import { loginsFor } from './notices.ts'
import { isReviewProfile } from './review-ids.ts'
import type { Deps } from './wiring.ts'

/** The operator's switch in the database (`ops investigator stop`). It stands over every setting, and every process obeys it at once. */
export const INVESTIGATOR_STOP_STATE = 'investigator_stopped'
/** Null: it was never used. `at`: when it was last turned, either way. */
export async function investigatorStop(deps: Pick<Deps, 'store'>): Promise<{ on: boolean; reason: string; at: number } | null> {
  const v = (await deps.store.getOpsState(INVESTIGATOR_STOP_STATE))?.value
  return v ? { on: v.on === true, reason: typeof v.reason === 'string' ? v.reason : '', at: Number(v.at) || 0 } : null
}

/** INVESTIGATOR for this person: `on` for an account on INVESTIGATOR_ALLOW, else what the switch says. `off` for everybody once stopped. */
export async function investigatorFor(deps: Pick<Deps, 'env' | 'store'>, userId: string): Promise<InvestigatorMode> {
  const mode = await settingFor(deps, userId)
  return mode !== 'off' && (await investigatorStop(deps))?.on ? 'off' : mode
}
async function settingFor(deps: Pick<Deps, 'env' | 'store'>, userId: string): Promise<InvestigatorMode> {
  const { mode, allow } = deps.env.investigator
  if (deps.env.auditOnly || isReviewProfile(userId)) return 'off'
  if (mode === 'on' || !allow.length) return mode
  for (const login of await loginsFor(deps, userId)) {
    const email = (await deps.store.getUser(login))?.email
    if (email && listed(email, allow)) return 'on'
  }
  return mode
}

/** Can it be on for anybody here? Then visits to a site are kept one at a time over everything that runs (one-visit.ts). */
export const investigatorPossible = (env: Pick<Deps['env'], 'investigator'>): boolean => env.investigator.mode !== 'off' || env.investigator.allow.length > 0

// ───────────── search engines: only after a yes ─────────────

export const WEB_ANSWERS = { yes: 'Yes, search there', no: 'No, leave search engines out' } as const
/** The event that says the card went up. */
export const TOLD = 'web_search_told'

/** `untold`: nobody asked them yet. `unanswered`: the card went up and they said nothing, which is a no until they say yes. */
export type WebStanding = 'on' | 'off' | 'untold' | 'unanswered' | 'declined'

/** May search engines be asked about this person now? Only with WEB_SEARCH on and their own yes. */
export async function webStanding(deps: Pick<Deps, 'env' | 'store'>, userId: string): Promise<WebStanding> {
  const { web } = deps.env.investigator
  if (!web.on || !web.engines.length || !web.perRound) return 'off'
  const answer = (await deps.store.getSearchHints(userId)).webSearch
  // The switch in the app says the same as the card.
  if (typeof answer === 'boolean') return answer ? 'on' : 'declined'
  return (await deps.store.eventStats(userId, TOLD)).lastAt === null ? 'untold' : 'unanswered'
}

export const engineList = (engines: readonly WebEngine[]): string => engines.map((e) => WEB_ENGINE_NAMES[e]).join(' and ')

/** Puts the card up, once. Nothing is searched there until they say yes. */
export async function askAboutWebSearch(deps: Pick<Deps, 'env' | 'store'>, userId: string): Promise<void> {
  if ((await webStanding(deps, userId)) !== 'untold') return
  const { engines } = deps.env.investigator.web
  const names = engineList(engines)
  await deps.store.addTask(userId, {
    ref: null,
    kind: 'question',
    title: `May we search ${names} for you?`,
    body: `Some people-search sites do not let us in, but ${names} can show their pages about you. If you say yes, we search there, and ${engines.length > 1 ? 'they see' : 'it sees'} your name and, where it helps, your cities, your age and the relatives you named. If you say no or do not answer, we leave ${engines.length > 1 ? 'them' : 'it'} out. You can change your answer later in Settings, under “Details for people-search sites”.`,
    options: [WEB_ANSWERS.yes, WEB_ANSWERS.no],
  })
  await deps.store.addEvent(userId, { actor: 'system', kind: TOLD, ref: null, summary: `We asked whether we may search ${names} for you.` })
}

export const isWebQuestion = (task: Pick<Task, 'kind' | 'options'>): boolean => task.kind === 'question' && task.options.includes(WEB_ANSWERS.no)

/** The person said yes or no in the app: the card that asks the same is answered with it. */
export async function closeWebQuestion(deps: Pick<Deps, 'store'>, userId: string, yes: boolean): Promise<void> {
  for (const t of (await deps.store.listTasks(userId, 'open')).filter(isWebQuestion)) await deps.store.resolveTask(userId, t.id, yes ? WEB_ANSWERS.yes : WEB_ANSWERS.no)
}

/** For the app: which engines, and what the person said. Null: not used here. */
export async function webChoice(deps: Pick<Deps, 'env' | 'store'>, userId: string): Promise<CaseNow['web']> {
  const { web } = deps.env.investigator
  if (!web.on || !web.engines.length || !web.perRound) return null
  return { engines: web.engines.map((e) => WEB_ENGINE_NAMES[e]), answer: (await deps.store.getSearchHints(userId)).webSearch ?? null }
}

/** The answer to the card. True when the card was this one. */
export async function applyWebAnswer(deps: Pick<Deps, 'env' | 'store'>, userId: string, task: Pick<Task, 'kind' | 'options'>, answer: string | null): Promise<boolean> {
  if (!isWebQuestion(task)) return false
  if (answer !== WEB_ANSWERS.yes && answer !== WEB_ANSWERS.no) return true
  await deps.store.saveSearchHints(userId, { ...(await deps.store.getSearchHints(userId)), webSearch: answer === WEB_ANSWERS.yes })
  return true
}
