// The operator's decision about a domain a broker was seen answering from, or linking to, that is not on its list.
// Approve it once and it counts as that broker's own for every customer: replies held because of it are applied (by
// code, from the classification already recorded, no model), and later mail and links from it are accepted.
//
//   pnpm --filter @sepia/api removals senders                    what is waiting, most seen first
//   pnpm --filter @sepia/api removals approve <broker id> <domain>
//   pnpm --filter @sepia/api removals reject <broker id> <domain>
//
// Check the domain before approving: is it the broker's helpdesk, parent company or privacy vendor? A rejected
// domain's held replies are dropped, and the requests go on as if they had never arrived.

import { applyTransition, linksIn, tellOutcomes } from '@sepia/agent'
import { CLOSED, domainMatches, domainOf, linkAllowed, senderAccepted, STATE_WORDS, transition, type Event } from '@sepia/core'
import { withApproved } from './inbound.ts'
import { BROKERS } from './views.ts'
import type { Deps } from './wiring.ts'

export class SenderDomainError extends Error {}

const cleanDomain = (d: string) => d.trim().toLowerCase().replace(/^\.+|\.+$/g, '')

export interface Decision {
  brokerId: string
  domain: string
  status: 'approved' | 'rejected'
  /** Held replies applied (approve) or dropped (reject). */
  replies: number
  customers: number
}

export async function decideSenderDomain(deps: Deps, brokerId: string, rawDomain: string, status: 'approved' | 'rejected', now = Date.now()): Promise<Decision> {
  const { store, mail } = deps
  const record = BROKERS.get(brokerId)
  if (!record) throw new SenderDomainError(`No broker with id ${brokerId}`)
  const domain = cleanDomain(rawDomain)
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) throw new SenderDomainError(`"${rawDomain}" is not a domain`)
  // The operator may decide about a domain before any mail came from it.
  if (!(await store.decideSenderDomain(brokerId, domain, status))) {
    await store.noteSenderDomain(brokerId, domain, 'mail')
    await store.decideSenderDomain(brokerId, domain, status)
  }
  // The decision covers the domain's subdomains (held replies are matched that way): a row seen under one is settled
  // with it, so it does not stay on the waiting list.
  for (const d of await store.listSenderDomains('pending')) if (d.brokerId === brokerId && d.domain !== domain && domainMatches(d.domain, domain)) await store.decideSenderDomain(brokerId, d.domain, status)
  const broker = withApproved(record, await store.approvedDomains())
  const held = await store.heldMessages(brokerId, domain)
  const customers = new Set<string>()
  let replies = 0
  for (const h of held) {
    const [request, profile] = await Promise.all([store.getRequest(h.userId, h.ref), store.getProfile(h.userId)])
    if (!request || !profile || status === 'rejected' || (CLOSED.has(request.state) && h.kind !== 'deleted')) {
      await store.releaseHeld(h.userId, h.id)
      if (status === 'rejected' && request) {
        await store.addEvent(h.userId, { actor: 'system', kind: 'reply_dropped', ref: h.ref, summary: `Sepia could not confirm that a held reply about ${broker.name} came from them. It is not counted, and the request goes on.` })
        replies++
        customers.add(h.userId)
      }
      continue
    }
    // The reply as it would have been applied had the sender been accepted then.
    const stored = (await store.listMessages(h.userId, { ref: h.ref })).find((m) => m.id === h.id)
    const event: Event & { type: 'reply' } = { type: 'reply', at: now, kind: h.kind }
    if (h.kind === 'verify_link' && stored) event.links = linksIn({ text: stored.text }).filter((u) => linkAllowed(u, broker))
    const answerAt = stored?.replyTo ?? h.from
    if (h.kind !== 'auto_reply' && senderAccepted(answerAt, broker) && !/no-?reply|do-?not-?reply/i.test(answerAt.split('@')[0] ?? '')) {
      event.replyTo = answerAt.toLowerCase()
      if (stored) event.messageId = stored.messageId
    }
    const done = await applyTransition({ userId: h.userId, store, mail, profile, broker, request, now }, transition(request, event))
    // A letter that could not be sent leaves the reply held: the next approve run, or the operator, tries again.
    if (!done.applied) continue
    await store.releaseHeld(h.userId, h.id)
    await store.addEvent(h.userId, {
      actor: 'system',
      kind: 'reply_released',
      ref: h.ref,
      summary: [`Sepia checked the address ${broker.name}'s reply came from (${domainOf(h.from)}): it is theirs. The reply now counts${h.quote ? `: "${h.quote.slice(0, 160)}"` : ''}.`, STATE_WORDS[done.request.state], tellOutcomes(done.outcomes)].filter(Boolean).join(' '),
      data: { messageId: h.id, kind: h.kind },
    })
    // A confirmation link is opened by the agent: wake it.
    if (done.request.state === 'verify_needed' || done.request.state === 'form_needed') await deps.jobs.enqueueTurn(h.userId, { type: 'tick' })
    replies++
    customers.add(h.userId)
  }
  return { brokerId, domain, status, replies, customers: customers.size }
}

/**
 * What is waiting for the operator, most seen first. Names no customer. Also lists a domain that is already approved
 * while replies from it are still held (the answer letter could not be sent during `approve`): they wait until
 * `approve` is run again, so the report has to say so.
 */
export async function senderReport(deps: Deps): Promise<string> {
  const row = async (d: { brokerId: string; domain: string; mails: number; links: number }) => {
    const held = await deps.store.heldMessages(d.brokerId, d.domain)
    const name = BROKERS.get(d.brokerId)?.name ?? d.brokerId
    return { held: held.length, text: `  ${name.slice(0, 32).padEnd(33)} ${d.domain.padEnd(36)} replies ${d.mails}, links ${d.links}, held ${held.length} (${new Set(held.map((h) => h.userId)).size} customers)   id: ${d.brokerId}` }
  }
  const [pending, approved] = await Promise.all([deps.store.listSenderDomains('pending'), deps.store.listSenderDomains('approved')])
  const waiting = await Promise.all(pending.map(row))
  // A subdomain approved along with its parent is the parent's row: one line, one command.
  const parents = approved.filter((d) => !approved.some((p) => p.brokerId === d.brokerId && p.domain !== d.domain && domainMatches(d.domain, p.domain)))
  const unfinished = (await Promise.all(parents.map(row))).filter((r) => r.held > 0)
  return [
    waiting.length ? `${waiting.length} domains waiting. Approve one with: removals approve <broker id> <domain>` : 'No sender or link domain is waiting for a decision.',
    ...waiting.map((r) => r.text),
    ...(unfinished.length ? [`${unfinished.length} approved domains still have held replies (an answer could not be sent). Run the same approve command again:`, ...unfinished.map((r) => r.text)] : []),
  ].join('\n')
}
