// When the customer answers a card, the answer is applied here, by code, through core.transition(). Every button on
// every card the letters pipeline creates has an effect listed in this file; a card never offers an answer that does
// nothing, and the agent never has to interpret one.
//
//   Skip this broker        the request closes as skipped
//   I will handle it        the same: they take this one over, Sepia stops
//   I submitted it myself   the web form counts as submitted; the deadline runs
//   I confirmed it          the broker's confirmation counts as done
//   They deleted my data, They hold nothing on me, They refused, They want more information, They want an ID
//   document, They want their web form used
//                           their reading of a reply the agent could not classify (REPLY_ANSWERS): each is one of
//                           core's fixed reply kinds, so what follows is what follows a reply the agent classified
//   Keep asking them        the request goes on as it was (reminders and the rest still follow)
//   It is genuine           the message the card was raised for goes to the agent's inbox, on their word
//   Ignore it               that message stays set aside
//   I filed it / Not now    the regulator complaint packet (complaints.ts)
//
// Answers to a question the agent itself asked are free text: the next agent turn is shown them (agent runner).
//
// Some answers make Sepia write to the broker at once ("They refused" is answered with a letter). Those are new work
// in the person's name, done outside an agent turn, so the agent's own locks are checked here too (`workRefusal`):
// nothing is sent while the agent is paused, after the authorization is withdrawn, or without a plan that includes
// removal. Answers that only close or record ("They deleted my data", "Skip this broker") are always accepted.

import { applyTransition } from '@sepia/agent'
import type { Task } from '@sepia/contracts'
import { CLOSED, transition, type Effect, type Event, type ReplyKind, type Request } from '@sepia/core'
import { AUDIT_ONLY_REFUSAL } from './audit-only.ts'
import { mayAct } from './authorization.ts'
import { removalAccess } from './billing.ts'
import { applyComplaintAnswer } from './complaints.ts'
import { withApproved } from './inbound.ts'
import { DEMO_REFUSAL, isReviewProfile } from './review-ids.ts'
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

export const ANSWERS = { skip: 'Skip this broker', submitted: 'I submitted it myself', confirmed: 'I confirmed it', mine: 'I will handle it', keepAsking: 'Keep asking them', genuine: 'It is genuine', ignore: 'Ignore it' } as const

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
  [ANSWERS.mine]: 'you took this one over, so Sepia stopped',
  [ANSWERS.submitted]: 'you submitted their form',
  [ANSWERS.confirmed]: 'you confirmed the request',
  'They deleted my data': 'you read their reply as saying your data is deleted',
  'They hold nothing on me': 'you read their reply as saying they hold nothing on you',
  'They refused': 'you read their reply as a refusal',
  'They want more information': 'you read their reply as asking for more information',
  'They want an ID document': 'you read their reply as asking for an ID document, which Sepia never sends',
  'They want their web form used': 'you read their reply as asking for their web form to be used',
}

/** Effects that write to a broker, fill its form or open its link: work done in the person's name. */
const WORK: ReadonlySet<Effect['type']> = new Set(['send', 'form', 'verify'])

/** What an answer would do to a request, decided by core. null: it changes nothing. */
async function plan(deps: Deps, userId: string, ref: string, answer: string, now: number) {
  const make = MEANING[answer]
  if (!make) return null
  const [request, profile] = await Promise.all([deps.store.getRequest(userId, ref), deps.store.getProfile(userId)])
  const record = request ? BROKERS.get(request.brokerId) : undefined
  if (!request || !profile || !record) return null
  const result = transition(request, make(now))
  if (result.request === request || (!result.effects.length && result.request.state === request.state)) return null
  return { request, profile, broker: withApproved(record, await deps.store.approvedDomains()), result }
}

/** Would this answer make Sepia send a letter, fill a form or open a link? Asked before the card is closed. */
export async function answerStartsWork(deps: Deps, userId: string, task: Pick<Task, 'ref' | 'kind'>, answer: string | null): Promise<boolean> {
  if (!answer || !task.ref || task.kind === 'complaint') return false
  const p = await plan(deps, userId, task.ref, answer, Date.now())
  return !!p && p.result.effects.some((e) => WORK.has(e.type))
}

export interface WorkRefusal {
  error: 'authorization_required' | 'paused' | 'no_plan' | 'audit_only' | 'letters_held' | 'demo_account'
  message: string
}

/** Answers that make Sepia write at once wait while letters are held: the card stays, and nothing is sent or lost. */
export const LETTERS_HELD: WorkRefusal = { error: 'letters_held', message: 'Letters are on hold for everyone right now, so this answer cannot be sent yet. The question stays here. You can still close or skip the request.' }

/**
 * Why Sepia may not start work for this profile right now, or null when it may. The same three locks an agent turn
 * has (runtime.ts, wiring.ts `agentMayAct`): an authorization in force, not paused, a plan that includes removal.
 * And the operator's hold on everything that goes out.
 */
export async function workRefusal(deps: Deps, profileId: string): Promise<WorkRefusal | null> {
  if (deps.env.auditOnly) return AUDIT_ONLY_REFUSAL
  if (isReviewProfile(profileId)) return DEMO_REFUSAL
  const customer = await deps.store.getCustomer(profileId)
  if (!customer || !mayAct(deps, customer)) {
    const message = customer?.authorizationRevokedAt != null ? 'The authorization was withdrawn, so nothing is sent in your name. Sign a new one in Settings, then answer again.' : 'Nothing is sent in your name before the authorization is signed. Sign it, then answer again.'
    return { error: 'authorization_required', message }
  }
  if (customer.status === 'paused') return { error: 'paused', message: 'The agent is paused, so nothing is sent. Resume it in Settings, then answer again.' }
  if (!(await removalAccess(deps, profileId)).removal) return { error: 'no_plan', message: 'This answer makes Sepia write to the company, and removal needs a plan. You can still close or skip the request.' }
  // The operator's hold (ops.ts), last: it is the only one that ends by itself. Refused before the card is closed, so the answer is not lost.
  if (await deps.outbound.lettersWait()) return LETTERS_HELD
  return null
}

/**
 * Apply an answer with a fixed meaning to a request. Returns a short summary when it changed, otherwise null. A
 * letter the answer calls for is sent first and the new state saved after (applyTransition): when it cannot go, the
 * request stays as it was.
 */
async function applyMeaning(deps: Deps, userId: string, ref: string, answer: string, messageId: string | null): Promise<string | null> {
  const { store, mail } = deps
  const now = Date.now()
  const p = await plan(deps, userId, ref, answer, now)
  if (!p) return null
  const done = await applyTransition({ userId, store, mail, profile: p.profile, broker: p.broker, request: p.request, now }, p.result)
  if (!done.applied) return null
  // What the person read is recorded on the message too, so the request page says how the reply was understood.
  const kind = REPLY_ANSWERS[answer]
  if (kind && messageId) await store.classifyMessage(userId, messageId, kind, '')
  const summary = `${p.broker.name}: ${SUMMARY[answer] ?? 'updated at your request'}`
  await store.addEvent(userId, { actor: 'user', kind: 'request_updated', ref, summary })
  return summary
}

/** Returns a short summary of what the answer did, or null when it was a free-text answer for the agent's next turn. */
export async function applyTaskAnswer(deps: Deps, userId: string, task: Task, answer: string | null): Promise<string | null> {
  const { store } = deps
  // The regulator complaint packet has its own card and its own two answers (complaints.ts).
  if (task.kind === 'complaint') return applyComplaintAnswer(deps, userId, task, answer)
  if (!answer || !task.ref) return null
  const ref = task.ref
  const request = await store.getRequest(userId, ref)
  const name = (request && BROKERS.get(request.brokerId)?.name) ?? 'The broker'
  const note = (summary: string) => store.addEvent(userId, { actor: 'user', kind: 'request_updated', ref, summary }).then(() => summary)
  if (request && answer === ANSWERS.genuine) {
    // Their word puts the message in front of the agent. Links in it are still opened only on the broker's own domains.
    // Only what this card was raised for: the messages set aside since it was written. One they chose to ignore on
    // an earlier card stays ignored.
    let n = 0
    for (const id of await store.setAsideFor(userId, ref, task.createdAt)) if (await store.vouchForMessage(userId, id)) n++
    return note(n ? `${name}: you said the message is genuine, so your agent will read it` : `${name}: there was no set-aside message left to read`)
  }
  if (request && answer === ANSWERS.ignore) return note(`${name}: the message stays set aside`)
  if (request && answer === ANSWERS.keepAsking) return note(`${name}: your agent keeps asking them`)
  return applyMeaning(deps, userId, ref, answer, task.messageId ?? null)
}

// ───────────── the request page: an answer that reached the person some other way ─────────────

const CLOSING = ['They deleted my data', 'They hold nothing on me'] as const

/**
 * What the request page offers besides its open cards, each with what follows. A broker may answer by post, by phone
 * or to the person's own inbox: that can be recorded from here. Only answers that close are offered, so none of them
 * sends anything. (A complaint is not filed from here: it is filed per regulator, on its packet. complaints.ts.)
 */
export function requestAnswers(r: Request): Record<string, string> {
  const out: Record<string, string> = {}
  if (r.sentAt != null && !CLOSED.has(r.state) && r.state !== 'opted_out') {
    out[CLOSING[0]] = 'The request is closed as deleted.'
    out[CLOSING[1]] = 'The request is closed as "no record found". That is not counted as a deletion.'
  }
  return out
}

/** POST /api/requests/:ref/answer. Returns false when the answer is not one the page offers for this request now. */
export async function applyRequestAnswer(deps: Deps, userId: string, ref: string, answer: string): Promise<boolean> {
  const request = await deps.store.getRequest(userId, ref)
  if (!request || !(answer in requestAnswers(request))) return false
  const open = (await deps.store.listTasks(userId, 'open')).filter((t) => t.ref === ref)
  await applyMeaning(deps, userId, ref, answer, null)
  // The request is closed: cards that still asked about it have nothing left to ask.
  for (const t of open) await deps.store.resolveTask(userId, t.id, null, 'dismissed')
  return true
}
