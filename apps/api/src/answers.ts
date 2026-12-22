// When the customer answers a task, the answers that have a fixed legal meaning are applied here, by code, through
// core.transition(). The agent never has to interpret "Skip this broker" or "I submitted it myself".

import { applyEffects } from '@sepia/agent'
import type { Task } from '@sepia/contracts'
import { transition, type Event, type ReplyKind } from '@sepia/core'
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

/** Returns a short summary when the answer changed a request, otherwise null (the agent's next turn sees the answer). */
export async function applyTaskAnswer(deps: Deps, userId: string, task: Task, answer: string | null): Promise<string | null> {
  if (!answer || !task.ref) return null
  const { store, mail } = deps
  // A complaint the person filed themselves: recorded on the request. Sepia never files one.
  if (task.kind === 'complaint') {
    if (answer !== ANSWERS.filed) return null
    await store.addEvent(userId, { actor: 'user', kind: 'complaint_filed', ref: task.ref, summary: 'You told us you filed a complaint with the regulator yourself.' })
    return 'complaint filed by you'
  }
  const make = MEANING[answer]
  if (!make) return null
  const [request, profile] = await Promise.all([store.getRequest(userId, task.ref), store.getProfile(userId)])
  const broker = request ? BROKERS.get(request.brokerId) : undefined
  if (!request || !profile || !broker) return null
  const now = Date.now()
  const result = transition(request, make(now))
  if (result.request === request) return null
  await store.saveRequest(userId, result.request)
  // What the person read is recorded on the message too, so the request page says how the reply was understood.
  const kind = REPLY_ANSWERS[answer]
  if (kind && task.messageId) await store.classifyMessage(userId, task.messageId, kind, '')
  await applyEffects(result.effects, { userId, store, mail, profile, broker, request: result.request, now })
  const summary = `${broker.name}: ${SUMMARY[answer] ?? 'updated at your request'}`
  await store.addEvent(userId, { actor: 'user', kind: 'request_updated', ref: request.ref, summary })
  return summary
}
