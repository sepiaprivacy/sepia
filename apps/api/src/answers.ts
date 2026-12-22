// When the customer answers a task, the answers that have a fixed legal meaning are applied here, by code, through
// core.transition(). The agent never has to interpret "Skip this broker" or "I submitted it myself".
//
// Some answers make Sepia write to the broker at once ("They refused" is answered with a letter). Those are new work
// in the person's name, done outside an agent turn, so the agent's own locks are checked here too (`workRefusal`):
// nothing is sent while the agent is paused, after the authorization is withdrawn, or without a plan that includes
// removal. Answers that only close or record ("They deleted my data", "Skip this broker") are always accepted.

import { applyEffects } from '@sepia/agent'
import type { Task } from '@sepia/contracts'
import { CLOSED, transition, type Effect, type Event, type ReplyKind, type Request } from '@sepia/core'
import { mayAct } from './authorization.ts'
import { removalAccess } from './billing.ts'
import { BROKERS } from './views.ts'
import type { Deps } from './wiring.ts'

/** What a person can say a broker's reply meant. Each is one of core's fixed reply kinds, so code decides what follows. */
export const REPLY_ANSWERS: Record<string, ReplyKind> = {
  'They deleted my data': 'deleted',
  'They hold nothing on me': 'no_record',
  'They refused': 'refused',
  'They want more information': 'wants_more_info',
  'They want an ID document': 'wants_id',
  'They want their web form used': 'wants_form',
}

export const ANSWERS = { skip: 'Skip this broker', submitted: 'I submitted it myself', confirmed: 'I confirmed it', mine: 'I will handle it', filed: 'I filed the complaint', notNow: 'Not now' } as const

const MEANING: Record<string, (at: number) => Event> = {
  [ANSWERS.skip]: (at) => ({ type: 'skip', at }),
  // "I will handle it" (a form that demands an ID): Sepia has nothing more it can do there, so it stops.
  [ANSWERS.mine]: (at) => ({ type: 'skip', at }),
  [ANSWERS.submitted]: (at) => ({ type: 'form_submitted', at }),
  [ANSWERS.confirmed]: (at) => ({ type: 'verified', at }),
  ...Object.fromEntries(Object.entries(REPLY_ANSWERS).map(([text, kind]) => [text, (at: number): Event => ({ type: 'reply', at, kind })])),
}

const SUMMARY: Record<string, string> = {
  [ANSWERS.skip]: 'skipped at your request',
  [ANSWERS.mine]: 'left to you at your request',
  [ANSWERS.submitted]: 'you submitted their form',
  [ANSWERS.confirmed]: 'you confirmed the request',
  'They deleted my data': 'you read their reply: they deleted your data',
  'They hold nothing on me': 'you read their reply: they hold nothing on you',
  'They refused': 'you read their reply: they refused',
  'They want more information': 'you read their reply: they want more information',
  'They want an ID document': 'you read their reply: they want an ID document, which Sepia never sends',
  'They want their web form used': 'you read their reply: they want their web form used',
}

/** Effects that write to a broker, fill its form or open its link: work done in the person's name. */
const WORK: ReadonlySet<Effect['type']> = new Set(['send', 'form', 'verify'])

/** What an answer would do to a request, decided by core. null: it changes nothing. */
async function plan(deps: Deps, userId: string, ref: string, answer: string, now: number) {
  const make = MEANING[answer]
  if (!make) return null
  const [request, profile] = await Promise.all([deps.store.getRequest(userId, ref), deps.store.getProfile(userId)])
  const broker = request ? BROKERS.get(request.brokerId) : undefined
  if (!request || !profile || !broker) return null
  const result = transition(request, make(now))
  return result.request === request ? null : { request, profile, broker, result }
}

/** Would this answer make Sepia send a letter, fill a form or open a link? Asked before the card is closed. */
export async function answerStartsWork(deps: Deps, userId: string, task: Pick<Task, 'ref' | 'kind'>, answer: string | null): Promise<boolean> {
  if (!answer || !task.ref || task.kind === 'complaint') return false
  const p = await plan(deps, userId, task.ref, answer, Date.now())
  return !!p && p.result.effects.some((e) => WORK.has(e.type))
}

export interface WorkRefusal {
  error: 'authorization_required' | 'paused' | 'no_plan'
  message: string
}

/**
 * Why Sepia may not start work for this profile right now, or null when it may. The same three locks an agent turn
 * has (runtime.ts, wiring.ts `agentMayAct`): an authorization in force, not paused, a plan that includes removal.
 */
export async function workRefusal(deps: Deps, profileId: string): Promise<WorkRefusal | null> {
  const customer = await deps.store.getCustomer(profileId)
  if (!customer || !mayAct(deps, customer)) {
    const message = customer?.authorizationRevokedAt != null ? 'The authorization was withdrawn, so nothing is sent in your name. Sign a new one in Settings, then answer again.' : 'Nothing is sent in your name before the authorization is signed. Sign it, then answer again.'
    return { error: 'authorization_required', message }
  }
  if (customer.status === 'paused') return { error: 'paused', message: 'The agent is paused, so nothing is sent. Resume it in Settings, then answer again.' }
  if (!(await removalAccess(deps, profileId)).removal) return { error: 'no_plan', message: 'This answer makes Sepia write to the company, and removal needs a paid plan. You can still close or skip the request.' }
  return null
}

/** Apply an answer with a fixed meaning to a request. Returns a short summary when it changed, otherwise null. */
async function applyMeaning(deps: Deps, userId: string, ref: string, answer: string, messageId: string | null): Promise<string | null> {
  const { store, mail } = deps
  const now = Date.now()
  const p = await plan(deps, userId, ref, answer, now)
  if (!p) return null
  await store.saveRequest(userId, p.result.request)
  // What the person read is recorded on the message too, so the request page says how the reply was understood.
  const kind = REPLY_ANSWERS[answer]
  if (kind && messageId) await store.classifyMessage(userId, messageId, kind, '')
  await applyEffects(p.result.effects, { userId, store, mail, profile: p.profile, broker: p.broker, request: p.result.request, now })
  const summary = `${p.broker.name}: ${SUMMARY[answer] ?? 'updated at your request'}`
  await store.addEvent(userId, { actor: 'user', kind: 'request_updated', ref, summary })
  return summary
}

/** A complaint the person filed themselves: recorded on the request. Sepia never files one. */
async function recordFiled(deps: Deps, userId: string, ref: string): Promise<string> {
  await deps.store.addEvent(userId, { actor: 'user', kind: 'complaint_filed', ref, summary: 'You told us you filed a complaint with the regulator yourself.' })
  return 'complaint filed by you'
}

/** Returns a short summary when the answer changed a request, otherwise null (the agent's next turn sees the answer). */
export async function applyTaskAnswer(deps: Deps, userId: string, task: Task, answer: string | null): Promise<string | null> {
  if (!answer || !task.ref) return null
  if (task.kind === 'complaint') return answer === ANSWERS.filed ? recordFiled(deps, userId, task.ref) : null
  return applyMeaning(deps, userId, task.ref, answer, task.messageId ?? null)
}

// ───────────── the request page: an answer that reached the person some other way ─────────────

const CLOSING = ['They deleted my data', 'They hold nothing on me'] as const

/**
 * What the request page offers besides its open cards, each with what follows. A broker may answer by post, by phone
 * or to the person's own inbox, and a complaint card may have been put aside with "Not now": both can be recorded
 * later from here. Only answers that close or record are offered, so none of them sends anything.
 */
export function requestAnswers(r: Request, filed: boolean): Record<string, string> {
  const out: Record<string, string> = {}
  if (r.sentAt != null && !CLOSED.has(r.state) && r.state !== 'opted_out') {
    out[CLOSING[0]] = 'The request is closed as deleted.'
    out[CLOSING[1]] = 'The request is closed as "no data held". That is not counted as a deletion.'
  }
  if (r.state === 'complaint_ready' && !filed) out[ANSWERS.filed] = 'Sepia records on the request that you filed it. Sepia never files in your name.'
  return out
}

export const complaintFiled = async (deps: Deps, userId: string, ref: string) => (await deps.store.listEvents(userId, { ref, limit: 500 })).some((e) => e.kind === 'complaint_filed')

/** POST /api/requests/:ref/answer. Returns false when the answer is not one the page offers for this request now. */
export async function applyRequestAnswer(deps: Deps, userId: string, ref: string, answer: string): Promise<boolean> {
  const request = await deps.store.getRequest(userId, ref)
  if (!request || !(answer in requestAnswers(request, await complaintFiled(deps, userId, ref)))) return false
  const open = (await deps.store.listTasks(userId, 'open')).filter((t) => t.ref === ref)
  if (answer === ANSWERS.filed) {
    await recordFiled(deps, userId, ref)
    // The card that asked is answered by this too.
    for (const t of open) if (t.kind === 'complaint') await deps.store.resolveTask(userId, t.id, ANSWERS.filed)
    return true
  }
  await applyMeaning(deps, userId, ref, answer, null)
  // The request is closed: cards that still asked about it have nothing left to ask.
  for (const t of open) await deps.store.resolveTask(userId, t.id, null, 'dismissed')
  return true
}
