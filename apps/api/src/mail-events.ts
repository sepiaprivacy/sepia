// Delivery events from the outbound provider (POST /api/mail/postmark): bounces, spam complaints and deliveries.
//
// Tenancy: an event names our sending address and our Message-ID (both from the metadata every message carries).
// It touches a customer only when that address is their mailbox AND that Message-ID is a letter they sent, so a
// forged or misrouted event can never reach another profile's requests. Everything else is logged (without
// addresses) and acknowledged, so the provider does not retry it.
//
// - Permanent bounce: the same path as a send refused for a dead address (agent `bounceRequest`): core.transition()
//   moves the request to the broker's web form, or closes it as bounced; an events row records it.
// - Temporary bounce, complaint, delivery: an events row on the request's timeline (a delivery is evidence for a
//   later regulator complaint); no state change. After a complaint the provider deactivates the address, so the next
//   letter to it is refused with a dead-recipient error and handled as a bounce then.

import { bounceRequest } from '@sepia/agent'
import { domainOf, type Broker } from '@sepia/core'
import type { MailEvent } from '@sepia/mail'
import { knownBroker } from './playbook.ts'
import { BROKERS } from './views.ts'
import type { Deps } from './wiring.ts'

export type MailEventOutcome =
  | { status: 'unmatched'; reason: 'no_metadata' | 'unknown_mailbox' | 'unknown_message' | 'unknown_request' }
  | { status: 'recorded'; userId: string; ref: string; type: MailEvent['type'] }
  | { status: 'bounced'; userId: string; ref: string; state: string }

const KIND: Record<Exclude<MailEvent['type'], 'subscription'>, string> = { bounce: 'letter_soft_bounce', complaint: 'letter_complaint', delivery: 'letter_delivered' }

export async function handleMailEvent(deps: Deps, event: MailEvent): Promise<MailEventOutcome> {
  const { store, log } = deps
  // Suppression-list changes belong to the marketing stream (marketing.ts); letters learn from bounces instead.
  if (event.type === 'subscription') return { status: 'unmatched', reason: 'no_metadata' }
  const ctxLog = { provider: event.provider, type: event.type, permanent: event.permanent, recipientDomain: domainOf(event.recipient), stream: event.stream }
  if (!event.messageId || !event.from) {
    log.info('mail event without our metadata ignored', ctxLog)
    return { status: 'unmatched', reason: 'no_metadata' }
  }
  if (await store.isMailboxTombstoned(event.from)) return { status: 'unmatched', reason: 'unknown_mailbox' }
  const customer = await store.findCustomerByMailbox(event.from)
  if (!customer) {
    // Customer email from NOTIFY_DOMAIN (sign-in links, invites) lands here too: nothing to update.
    log.info('mail event for a sender that is not a customer mailbox', { ...ctxLog, fromDomain: domainOf(event.from) })
    return { status: 'unmatched', reason: 'unknown_mailbox' }
  }
  const userId = customer.userId
  const ref = (await store.sentMessageIds(userId)).get(event.messageId)
  if (!ref) {
    log.warn('mail event for a Message-ID this mailbox never sent', { ...ctxLog, userId })
    return { status: 'unmatched', reason: 'unknown_message' }
  }
  const [request, profile] = await Promise.all([store.getRequest(userId, ref), store.getProfile(userId)])
  const broker = request ? await listedThen(deps, userId, ref, event, await knownBroker(deps, BROKERS.get(request.brokerId))) : undefined
  if (!request || !profile || !broker) {
    log.info('mail event for a letter without a broker request', { ...ctxLog, userId, ref })
    return { status: 'unmatched', reason: 'unknown_request' }
  }

  if (event.type === 'bounce' && event.permanent) {
    // The recipient tells a bounce of the address the broker answered from apart from one of its listed address.
    const outcomes = await bounceRequest({ userId, store, mail: deps.mail, profile, broker, request, now: event.at }, `${event.provider}: ${event.detail}`, event.recipient)
    const state = outcomes ? (await store.getRequest(userId, ref))!.state : request.state
    log.info('letter bounced', { ...ctxLog, userId, ref, state, changed: !!outcomes })
    return { status: 'bounced', userId, ref, state }
  }

  const summary =
    event.type === 'delivery'
      ? `Your letter was delivered to ${broker.name}'s mail server.`
      : event.type === 'complaint'
        ? `${broker.name} marked your letter as spam. Your request stands; further letters may have to go through their web form.`
        : `${broker.name}'s mail server did not take a letter this time (${event.detail || 'temporary failure'}).`
  await store.addEvent(userId, { actor: 'system', kind: KIND[event.type], ref, summary, data: { messageId: event.messageId, provider: event.provider, detail: event.detail, at: event.at } })
  log.info('mail event recorded', { ...ctxLog, userId, ref })
  return { status: 'recorded', userId, ref, type: event.type }
}

/**
 * The broker with the listed address its letter really went to. The playbook may know another one by the time the bounce comes, and
 * the register's own can be yet another. An address the broker once answered from is not a listed one: `bounceRequest` tells them apart.
 */
async function listedThen(deps: Deps, userId: string, ref: string, event: Pick<MailEvent, 'messageId' | 'recipient'>, broker: Broker | undefined): Promise<Broker | undefined> {
  const same = (a: string | undefined) => a?.trim().toLowerCase() === event.recipient.trim().toLowerCase()
  if (!broker || !event.recipient || same(broker.email)) return broker
  const went = await deps.store.letterAddresses(userId, ref)
  if (!same(went.get(event.messageId!.trim().replace(/^<|>$/g, '')))) return broker
  // The first letter of a request goes to the listed address: nobody has answered yet.
  const listed = same(BROKERS.get(broker.id)?.email) || same([...went.values()][0])
  return listed ? { ...broker, email: event.recipient.trim() } : broker
}
