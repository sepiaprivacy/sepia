// Whether the investigator works for a person, and whether search engines may be asked about them. Its settings are read in
// env.ts; what it does is case-work.ts.

import { WEB_ENGINE_NAMES, type CaseNow, type InvestigatorMode, type Task, type WebEngine } from '@sepia/contracts'
import { listed } from './env.ts'
import { loginsFor } from './notices.ts'
import { isReviewProfile } from './review-ids.ts'
import type { Deps } from './wiring.ts'

const HOUR = 3_600_000

/** INVESTIGATOR for this person: `on` for an account on INVESTIGATOR_ALLOW, else what the switch says. */
export async function investigatorFor(deps: Pick<Deps, 'env' | 'store'>, userId: string): Promise<InvestigatorMode> {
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

// ───────────── search engines: told first, and free to say no ─────────────

export const WEB_ANSWERS = { yes: 'OK, search the web too', no: 'Leave search engines out' } as const
/** The event that says the card went up. */
export const TOLD = 'web_search_told'

export type WebStanding = 'on' | 'off' | 'untold' | 'waiting' | 'declined'

/**
 * May search engines be asked about this person now? Only with WEB_SEARCH on, after they said yes or were told, and never once they
 * said no. Somebody who has not answered had WEB_SEARCH_NOTICE_HOURS to do so.
 */
export async function webStanding(deps: Pick<Deps, 'env' | 'store'>, userId: string, now = Date.now()): Promise<WebStanding> {
  const { web } = deps.env.investigator
  if (!web.on || !web.engines.length || !web.perRound) return 'off'
  const answer = (await deps.store.getSearchHints(userId)).webSearch
  if (answer === false) return 'declined'
  // A yes given in the app: the switch there says the same as the card.
  if (answer === true) return 'on'
  const told = (await deps.store.eventStats(userId, TOLD)).lastAt
  if (told === null) return 'untold'
  return now - told >= web.noticeHours * HOUR ? 'on' : 'waiting'
}

export const engineList = (engines: readonly WebEngine[]): string => engines.map((e) => WEB_ENGINE_NAMES[e]).join(' and ')

/** Puts the card up, once, before the first web search. */
export async function tellAboutWebSearch(deps: Pick<Deps, 'env' | 'store'>, userId: string): Promise<void> {
  if ((await webStanding(deps, userId)) !== 'untold') return
  const { engines, noticeHours } = deps.env.investigator.web
  const names = engineList(engines)
  const when = noticeHours > 0 ? ` We start ${noticeHours >= 24 && noticeHours % 24 === 0 ? (noticeHours === 24 ? 'in a day' : `in ${noticeHours / 24} days`) : `in ${noticeHours} hours`} unless you say no.` : ''
  await deps.store.addTask(userId, {
    ref: null,
    kind: 'question',
    title: 'May we search the web for you too?',
    body: `Some people-search sites do not let us in. ${names} can show their pages about you. We would search there with your name, and where it helps your cities, your age and the relatives you named. ${names} then ${engines.length > 1 ? 'see' : 'sees'} those words, but not that they come from you.${when} Without it we do everything else as before.`,
    options: [WEB_ANSWERS.yes, WEB_ANSWERS.no],
  })
  await deps.store.addEvent(userId, { actor: 'system', kind: TOLD, ref: null, summary: `We asked whether we may search ${names} for you.` })
}

export const isWebQuestion = (task: Pick<Task, 'kind' | 'options'>): boolean => task.kind === 'question' && task.options.includes(WEB_ANSWERS.no)

/** The person said yes or no in the app: the card that asks the same is answered with it. */
export async function closeWebQuestion(deps: Pick<Deps, 'store'>, userId: string, yes: boolean): Promise<void> {
  for (const t of (await deps.store.listTasks(userId, 'open')).filter(isWebQuestion)) await deps.store.resolveTask(userId, t.id, yes ? WEB_ANSWERS.yes : WEB_ANSWERS.no)
}

/** For the app: which engines, what the person said, and from when they are asked without an answer. Null: not used here. */
export async function webChoice(deps: Pick<Deps, 'env' | 'store'>, userId: string): Promise<CaseNow['web']> {
  const { web } = deps.env.investigator
  if (!web.on || !web.engines.length || !web.perRound) return null
  const answer = (await deps.store.getSearchHints(userId)).webSearch ?? null
  const told = answer === null ? (await deps.store.eventStats(userId, TOLD)).lastAt : null
  return { engines: web.engines.map((e) => WEB_ENGINE_NAMES[e]), answer, startsAt: told === null ? null : told + web.noticeHours * HOUR }
}

/** The answer to the card. True when the card was this one. */
export async function applyWebAnswer(deps: Pick<Deps, 'env' | 'store'>, userId: string, task: Pick<Task, 'kind' | 'options'>, answer: string | null): Promise<boolean> {
  if (!isWebQuestion(task)) return false
  if (answer !== WEB_ANSWERS.yes && answer !== WEB_ANSWERS.no) return true
  await deps.store.saveSearchHints(userId, { ...(await deps.store.getSearchHints(userId)), webSearch: answer === WEB_ANSWERS.yes })
  return true
}
