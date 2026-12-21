// When the customer answers a task, the answers that have a fixed legal meaning are applied here, by code, through
// core.transition(). The agent never has to interpret "Skip this broker" or "I submitted it myself".

import { applyEffects } from '@brokerhub/agent'
import type { Task } from '@brokerhub/contracts'
import { transition, type Event } from '@brokerhub/core'
import { BROKERS } from './views.ts'
import type { Deps } from './wiring.ts'

const MEANING: Record<string, (at: number) => Event> = {
  'Skip this broker': (at) => ({ type: 'skip', at }),
  'I submitted it myself': (at) => ({ type: 'form_submitted', at }),
  'I confirmed it': (at) => ({ type: 'verified', at }),
}

/** Returns a short summary when the answer changed a request, otherwise null (the agent's next turn sees the answer). */
export async function applyTaskAnswer(deps: Deps, userId: string, task: Task, answer: string | null): Promise<string | null> {
  const make = answer ? MEANING[answer] : undefined
  if (!make || !task.ref) return null
  const { store, mail } = deps
  const [request, profile] = await Promise.all([store.getRequest(userId, task.ref), store.getProfile(userId)])
  const broker = request ? BROKERS.get(request.brokerId) : undefined
  if (!request || !profile || !broker) return null
  const now = Date.now()
  const result = transition(request, make(now))
  if (result.request === request) return null
  await store.saveRequest(userId, result.request)
  await applyEffects(result.effects, { userId, store, mail, profile, broker, request: result.request, now })
  const summary = `${broker.name}: ${answer === 'Skip this broker' ? 'skipped at your request' : answer === 'I confirmed it' ? 'you confirmed the request' : 'you submitted their form'}`
  await store.addEvent(userId, { actor: 'user', kind: 'request_updated', ref: request.ref, summary })
  return summary
}
