// When the customer answers a card, the answer is applied here, by code. Every button on every card the letters
// pipeline creates has an effect listed in this file; a card never offers an answer that does nothing.
//
//   Skip this broker        the request closes as skipped
//   I will handle it        the same: they take this one over, Sepia stops
//   I submitted it myself   the web form counts as submitted; the deadline runs
//   I confirmed it          the broker's confirmation counts as done
//   They deleted my data    their reading of an unclear reply: the request closes as deleted
//   Keep asking them        the request goes on as it was (reminders and the rest still follow)
//   It is genuine           the message the card was raised for goes to the agent's inbox, on their word
//   Ignore it               that message stays set aside
//   I filed it / Not now    the regulator complaint packet (complaints.ts)
//
// Answers to a question the agent itself asked are free text: the next agent turn is shown them (agent runner).

import { applyTransition } from '@sepia/agent'
import type { Task } from '@sepia/contracts'
import { transition, type Event } from '@sepia/core'
import { applyComplaintAnswer } from './complaints.ts'
import { withApproved } from './inbound.ts'
import { BROKERS } from './views.ts'
import type { Deps } from './wiring.ts'

const MEANING: Record<string, { event: (at: number) => Event; summary: string }> = {
  'Skip this broker': { event: (at) => ({ type: 'skip', at }), summary: 'skipped at your request' },
  'I will handle it': { event: (at) => ({ type: 'skip', at }), summary: 'you took this one over, so Sepia stopped' },
  'I submitted it myself': { event: (at) => ({ type: 'form_submitted', at }), summary: 'you submitted their form' },
  'I confirmed it': { event: (at) => ({ type: 'verified', at }), summary: 'you confirmed the request' },
  'They deleted my data': { event: (at) => ({ type: 'reply', at, kind: 'deleted' }), summary: 'you read their reply as saying your data is deleted' },
}

/** Returns a short summary of what the answer did, or null when it was a free-text answer for the agent's next turn. */
export async function applyTaskAnswer(deps: Deps, userId: string, task: Task, answer: string | null): Promise<string | null> {
  const { store, mail } = deps
  if (task.kind === 'complaint') return applyComplaintAnswer(deps, userId, task, answer)
  if (!answer || !task.ref) return null
  const [request, profile] = await Promise.all([store.getRequest(userId, task.ref), store.getProfile(userId)])
  const record = request ? BROKERS.get(request.brokerId) : undefined
  if (!request || !profile || !record) return null
  const broker = withApproved(record, await store.approvedDomains())
  const note = (summary: string) => store.addEvent(userId, { actor: 'user', kind: 'request_updated', ref: request.ref, summary }).then(() => summary)

  if (answer === 'It is genuine') {
    // Their word puts the message in front of the agent. Links in it are still opened only on the broker's own domains.
    // Only what this card was raised for: the messages set aside since it was written. One they chose to ignore on
    // an earlier card stays ignored.
    let n = 0
    for (const id of await store.setAsideFor(userId, request.ref, task.createdAt)) if (await store.vouchForMessage(userId, id)) n++
    return note(n ? `${broker.name}: you said the message is genuine, so your agent will read it` : `${broker.name}: there was no set-aside message left to read`)
  }
  if (answer === 'Ignore it') return note(`${broker.name}: the message stays set aside`)
  if (answer === 'Keep asking them') return note(`${broker.name}: your agent keeps asking them`)

  const meaning = MEANING[answer]
  if (!meaning) return null
  const now = Date.now()
  const t = transition(request, meaning.event(now))
  if (t.request === request || (!t.effects.length && t.request.state === request.state)) return null
  const done = await applyTransition({ userId, store, mail, profile, broker, request, now }, t)
  if (!done.applied) return null
  return note(`${broker.name}: ${meaning.summary}`)
}
