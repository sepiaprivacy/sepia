// Inbound mail pipeline, shared by mail-poll (pull drivers), POST /api/inbound/ses (push) and POST /api/dev/reply:
// find the customer by mailbox → core.authenticate() against our sent Message-IDs and the broker's domains → store
// with the verdict → activity event → enqueue an agent turn { type: 'inbound' }.

import { randomUUID } from 'node:crypto'
import type { InboundMail } from '@sepia/contracts'
import { authenticate, domainMatches, domainOf, refsIn, type Broker } from '@sepia/core'
import { peopleSearchSites } from '@sepia/broker-data/people-search'
import { parseBounce } from '@sepia/mail'
import { handleMailEvent } from './mail-events.ts'
import { peopleSearchRefFor } from './people-search.ts'
import { BROKERS } from './views.ts'
import type { Deps } from './wiring.ts'

export type InboundOutcome =
  | { status: 'unknown_mailbox' }
  | { status: 'discarded' }
  | { status: 'ignored' }
  | { status: 'bounce'; userId: string; ref: string; permanent: boolean }
  | { status: 'stored'; userId: string; id: string; ref: string | null; authentic: boolean; reason?: string; duplicate: boolean }

export async function handleInbound(deps: Deps, mail: InboundMail): Promise<InboundOutcome> {
  // The mailbox of a deleted profile: drop the mail without storing or logging anything about it.
  if (await deps.store.isMailboxTombstoned(mail.to)) {
    deps.log.info('inbound mail for a deleted mailbox dropped')
    return { status: 'discarded' }
  }
  const customer = await deps.store.findCustomerByMailbox(mail.to)
  if (!customer) {
    deps.log.warn('inbound mail for unknown mailbox', { toDomain: domainOf(mail.to) })
    return { status: 'unknown_mailbox' }
  }
  const userId = customer.userId
  const [sent, requests] = await Promise.all([deps.store.sentMessageIds(userId), deps.store.listRequests(userId)])
  const brokerOfRef = new Map(requests.map((r) => [r.ref, r.brokerId]))
  const brokerFor = (ref: string): Broker | undefined => {
    const id = brokerOfRef.get(ref)
    return id ? BROKERS.get(id) : undefined
  }

  const meta = { from: mail.from, subject: mail.subject, references: mail.references, spf: mail.spf, dkim: mail.dkim, ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo } : {}) }
  const letterVerdict = authenticate(meta, sent, brokerFor)
  // Not about a letter: maybe a people-search site confirming an opt-out we submitted (sender, SPF/DKIM and a
  // pending opt-out on that site are all checked). Tagged `ps-<listingId>`; the agent may open its link.
  const psRef = !letterVerdict.ok && letterVerdict.reason === 'no_reference' ? await peopleSearchRefFor(deps, userId, mail) : null
  const verdict = psRef ? ({ ok: true, ref: psRef, via: 'people_search' } as const) : letterVerdict
  const ref = verdict.ok ? verdict.ref : null
  const reason = verdict.ok ? undefined : verdict.reason

  // A mailbox we only read has no provider webhook to report a dead address: the failure notice arrives as mail
  // (self mode always; any setup without mail events). One that names a letter this mailbox sent is handled like a
  // provider bounce. It is not a reply, so it is not stored and the agent never reads it.
  if (!verdict.ok && !deps.mailEvents) {
    const bounced = await bounceNotice(deps, userId, mail, sent)
    if (bounced) return bounced
  }

  // Self mode reads the person's own inbox. Their private mail is none of our business: keep only mail that names one
  // of their requests or comes from a known broker domain, and never store or log anything else.
  if (deps.env.mode === 'self' && !verdict.ok && !refsIn(mail.subject).length) {
    const sender = domainOf(mail.from)
    const known = [...BROKERS.values(), ...peopleSearchSites].some((b) => b.domains.some((d) => domainMatches(sender, d)))
    if (!known) return { status: 'ignored' }
  }

  const stored = await deps.store.addInbound(userId, { mail, ref, authentic: verdict.ok, ...(reason ? { reason } : {}) })
  if (stored.duplicate) {
    deps.log.info('inbound duplicate ignored', { userId, id: stored.id })
    return { status: 'stored', userId, id: stored.id, ref, authentic: verdict.ok, ...(reason ? { reason } : {}), duplicate: true }
  }

  const brokerName = psRef ? 'a people-search site' : ref ? brokerFor(ref)?.name : undefined
  await deps.store.addEvent(userId, {
    actor: verdict.ok ? 'broker' : 'system',
    kind: psRef ? 'ps_mail_received' : verdict.ok ? 'mail_received' : 'mail_unverified',
    ref: psRef ? null : ref,
    summary: verdict.ok ? `Reply from ${brokerName ?? 'the broker'}` : `Mail that could not be verified as from a broker (${reason})`,
    data: { messageId: stored.id, via: verdict.ok ? verdict.via : null, senderDomain: domainOf(mail.from) },
  })
  await deps.jobs.enqueueTurn(userId, { type: 'inbound', messageId: stored.id })
  deps.log.info('inbound stored', { userId, id: stored.id, ref, authentic: verdict.ok, reason })
  return { status: 'stored', userId, id: stored.id, ref, authentic: verdict.ok, ...(reason ? { reason } : {}), duplicate: false }
}

/**
 * A delivery failure notice about one of this mailbox's own letters, or null. The notice is only believed when it
 * names a Message-ID this mailbox sent: handleMailEvent checks the mailbox and that id again before anything changes.
 */
async function bounceNotice(deps: Deps, userId: string, mail: InboundMail, sent: ReadonlyMap<string, string>): Promise<InboundOutcome | null> {
  const report = await parseBounce(mail.raw).catch(() => null)
  const messageId = report?.messageIds.find((id) => sent.has(id))
  if (!report || !messageId) return null
  const outcome = await handleMailEvent(deps, {
    type: 'bounce',
    provider: 'dsn',
    messageId,
    from: mail.to,
    recipient: report.recipient ?? '',
    permanent: report.permanent,
    at: mail.receivedAt,
    detail: report.detail,
    stream: null,
  })
  if (outcome.status === 'unmatched') return null
  return { status: 'bounce', userId, ref: outcome.ref, permanent: report.permanent }
}

/** dev: a reply as the broker would send it — from its own domain, SPF/DKIM pass, threaded on our last letter. */
export async function buildDevReply(deps: Deps, userId: string, input: { ref: string; text: string; from?: string }): Promise<InboundMail | null> {
  const [request, customer] = await Promise.all([deps.store.getRequest(userId, input.ref), deps.store.getCustomer(userId)])
  if (!request || !customer?.mailbox) return null
  const broker = BROKERS.get(request.brokerId)
  const domain = broker?.domains[0] ?? 'broker.example'
  const from = input.from ?? (broker?.email && broker.email.endsWith('@' + domain) ? broker.email : `privacy@${domain}`)
  const last = await deps.store.lastOutbound(userId, request.ref)
  const subject = last ? (last.subject.startsWith('Re:') ? last.subject : `Re: ${last.subject}`) : `Re: Your privacy request [${request.ref}]`
  const messageId = `<dev-${randomUUID()}@${domain}>`
  const receivedAt = Date.now()
  const headers = [
    `From: ${from}`,
    `To: ${customer.mailbox}`,
    `Subject: ${subject}`,
    `Message-ID: ${messageId}`,
    ...(last ? [`In-Reply-To: ${last.messageId}`, `References: ${last.messageId}`] : []),
    `Date: ${new Date(receivedAt).toUTCString()}`,
    `Authentication-Results: dev.sepia; spf=pass smtp.mailfrom=${domain}; dkim=pass header.d=${domain}`,
    'Content-Type: text/plain; charset=utf-8',
  ]
  return {
    to: customer.mailbox,
    from,
    subject,
    text: input.text,
    messageId,
    ...(last ? { inReplyTo: last.messageId } : {}),
    references: last ? [last.messageId] : [],
    spf: 'pass',
    dkim: 'pass',
    receivedAt,
    raw: headers.join('\r\n') + '\r\n\r\n' + input.text,
  }
}
