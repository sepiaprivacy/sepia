// Whether the investigator works for a person, and whether search engines may be asked about them. Its settings are read in
// env.ts; what it does is case-work.ts.

import { WEB_ENGINE_NAMES, type CaseNow, type InvestigatorMode, type Task, type WebEngine } from '@sepia/contracts'
import { removalAccess } from './billing.ts'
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

// ───────────── search engines: on, until the person turns them off ─────────────

/** The answers of the card that asked for this before 2026-12-28. Nobody gets it any more; one that is still open can be answered. */
export const WEB_ANSWERS = { yes: 'Yes, search there', no: 'No, leave search engines out' } as const
/** The event that said such a card went up. */
const ASKED = 'web_search_told'
/** The event that says that search engines are asked too, and where to turn that off. It stands before the first query about somebody. */
export const WEB_NOTE = 'web_search_note'
/** The person turned them on again after a no. */
export const WEB_ON_AGAIN = 'web_search_on_again'

export type WebStanding = 'on' | 'off' | 'declined'

/** WEB_SEARCH is on, with an engine and a query to spare. Before that the privacy policy has to name the engines (docs/deploy.md). */
const webUsed = (env: Pick<Deps['env'], 'investigator'>): boolean => {
  const { web } = env.investigator
  return web.on && web.engines.length > 0 && web.perRound > 0
}

/**
 * May search engines be asked about this person now? Yes for everybody with removal, unless they said no. A no holds for good, also one
 * given on the old card. The free audit asks none.
 */
export async function webStanding(deps: Pick<Deps, 'env' | 'store'>, userId: string): Promise<WebStanding> {
  if (!webUsed(deps.env) || !(await removalAccess(deps, userId)).removal) return 'off'
  return (await deps.store.getSearchHints(userId)).webSearch === false ? 'declined' : 'on'
}

export const engineList = (engines: readonly WebEngine[]): string => engines.map((e) => WEB_ENGINE_NAMES[e]).join(' and ')

export const isWebQuestion = (task: Pick<Task, 'kind' | 'options'>): boolean => task.kind === 'question' && task.options.includes(WEB_ANSWERS.no)
const openCards = async (deps: Pick<Deps, 'store'>, userId: string) => (await deps.store.listTasks(userId, 'open')).filter(isWebQuestion)

/** Says once, in the record the person reads, that search engines are asked too. Called before the first query, and when an old card is closed. */
export async function tellAboutWebSearch(deps: Pick<Deps, 'env' | 'store'>, userId: string): Promise<void> {
  for (const t of await openCards(deps, userId)) await deps.store.resolveTask(userId, t.id, null, 'dismissed')
  if ((await webStanding(deps, userId)) !== 'on' || (await deps.store.eventStats(userId, WEB_NOTE)).lastAt !== null) return
  const { engines } = deps.env.investigator.web
  const many = engines.length > 1
  await deps.store.addEvent(userId, {
    actor: 'system', kind: WEB_NOTE, ref: null,
    summary: `We search ${engineList(engines)} for you too, because some people-search sites do not let us look. ${many ? 'They see' : 'It sees'} your name and, where it helps, your cities, your age and the relatives you named. You can turn this off under Information.`,
  })
}

/** Cards that still ask: closed with the note, since there is nothing left to answer. Run when the service starts. */
export async function closeWebQuestions(deps: Pick<Deps, 'env' | 'store' | 'log'>, now = Date.now()): Promise<number> {
  let closed = 0
  for (const userId of await deps.store.usersWithEvent(ASKED, 0, now)) {
    // One account that is gone or broken keeps nobody else's card open.
    try {
      const open = (await openCards(deps, userId)).length
      if (!open) continue
      // The investigator may be off for them now: then no engine is asked, and nothing is said about one.
      if ((await investigatorFor(deps, userId)) === 'on') await tellAboutWebSearch(deps, userId)
      else for (const t of await openCards(deps, userId)) await deps.store.resolveTask(userId, t.id, null, 'dismissed')
      closed += open
    } catch (err) {
      deps.log.warn('a card about search engines could not be closed', { userId, err })
    }
  }
  return closed
}

/** The person turned search engines on or off in the app: an old card that asks the same is answered with it. */
export async function webSwitched(deps: Pick<Deps, 'store'>, userId: string, yes: boolean, before: boolean | null | undefined): Promise<void> {
  for (const t of await openCards(deps, userId)) await deps.store.resolveTask(userId, t.id, yes ? WEB_ANSWERS.yes : WEB_ANSWERS.no)
  if (yes && before === false) await deps.store.addEvent(userId, { actor: 'user', kind: WEB_ON_AGAIN, ref: null, summary: 'You turned the search on search engines on again.' })
}

/** For the app: which engines, and whether they are asked about this person. Null: none are, whatever the person says. */
export async function webChoice(deps: Pick<Deps, 'env' | 'store'>, userId: string): Promise<CaseNow['web']> {
  if ((await investigatorFor(deps, userId)) !== 'on') return null
  const standing = await webStanding(deps, userId)
  return standing === 'off' ? null : { engines: deps.env.investigator.web.engines.map((e) => WEB_ENGINE_NAMES[e]), answer: standing === 'on' }
}

/** The answer to an old card. True when the card was this one. */
export async function applyWebAnswer(deps: Pick<Deps, 'env' | 'store'>, userId: string, task: Pick<Task, 'kind' | 'options'>, answer: string | null): Promise<boolean> {
  if (!isWebQuestion(task)) return false
  if (answer !== WEB_ANSWERS.yes && answer !== WEB_ANSWERS.no) return true
  const before = await deps.store.getSearchHints(userId)
  await deps.store.saveSearchHints(userId, { ...before, webSearch: answer === WEB_ANSWERS.yes })
  await webSwitched(deps, userId, answer === WEB_ANSWERS.yes, before.webSearch)
  return true
}
