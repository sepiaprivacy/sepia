// Deciding whether an inbound message really comes from the broker about one of our requests. This is what stops a
// spoofed "we deleted you" or a phishing "click to verify" from steering anything. Three outcomes:
//
// - verified: signed (SPF or DKIM, aligned with From), on our thread or naming one reference, from a domain accepted
//   for that broker. The agent reads it and it can do everything a reply can.
// - provisional: signed and on our thread or reference, but from a domain not accepted for the broker yet (a
//   helpdesk, a parent company). Only the broker, or someone it passed our letter to, knows the reference, so the
//   agent reads it. It can never close a request, open a link or move a deadline: those wait until the operator
//   approves that sender domain, once, for every customer (machine.ts `heldWhenProvisional`).
// - not verified: everything else. It never reaches the model and never changes a request.

import type { Broker } from './types.ts'

export interface InboundMeta {
  from: string
  subject: string
  inReplyTo?: string
  references?: string[]
  spf?: 'pass' | 'fail' | 'none' | string
  dkim?: 'pass' | 'fail' | 'none' | string
}

// 16 hex digits; requests written before references were lengthened have 8.
const REF = /\breq-(?:[0-9a-f]{16}|[0-9a-f]{8})\b/gi

export function refsIn(text: string): string[] {
  return [...new Set((text.match(REF) ?? []).map((r) => r.toLowerCase()))]
}

export function domainOf(address: string): string {
  const at = address.lastIndexOf('@')
  return at < 0 ? '' : address.slice(at + 1).replace(/[>\s]+$/, '').toLowerCase()
}

/** True when `domain` is `allowed` or one of its subdomains. */
export function domainMatches(domain: string, allowed: string): boolean {
  const a = allowed.toLowerCase()
  return domain === a || domain.endsWith('.' + a)
}

/** Privacy-request vendors that send mail on brokers' behalf. General helpdesks (Zendesk, Freshdesk, ...) are not
 * here: anyone can open an account on them. A broker that answers from one gets that subdomain added to its own
 * `domains` after review. */
export const PRIVACY_VENDORS = ['onetrust.com', 'trustarc.com', 'transcend.io', 'ketch.com', 'osano.com', 'privacy-center.org']

export type Authenticity =
  | { ok: true; ref: string; via: 'subject' | 'thread'; provisional?: false }
  /** `senderDomain` is the domain to approve for this request's broker. */
  | { ok: true; ref: string; via: 'subject' | 'thread'; provisional: true; senderDomain: string }
  | { ok: false; reason: 'no_reference' | 'sender_mismatch' | 'auth_failed'; refs: string[] }

/** True when `address` is on a domain accepted for the broker (its own, or a privacy vendor's). */
export function senderAccepted(address: string, broker: Broker): boolean {
  const sender = domainOf(address)
  return !!sender && [...broker.domains, ...PRIVACY_VENDORS].some((d) => domainMatches(sender, d))
}

/**
 * `knownMessageIds` maps the Message-IDs of letters we sent to their request reference. `brokerFor` looks up the
 * broker of a reference so its domains can be checked.
 */
export function authenticate(meta: InboundMeta, knownMessageIds: Map<string, string>, brokerFor: (ref: string) => Broker | undefined): Authenticity {
  const threadRef = [meta.inReplyTo, ...(meta.references ?? [])].map((id) => id && knownMessageIds.get(id)).find(Boolean)
  const subjectRefs = refsIn(meta.subject)
  const ref = threadRef ?? (subjectRefs.length === 1 ? subjectRefs[0] : undefined)
  if (!ref) return { ok: false, reason: 'no_reference', refs: subjectRefs }
  if (meta.spf === 'fail' || meta.dkim === 'fail' || (meta.spf !== 'pass' && meta.dkim !== 'pass')) return { ok: false, reason: 'auth_failed', refs: [ref] }
  const broker = brokerFor(ref)
  const sender = domainOf(meta.from)
  if (!broker || !sender) return { ok: false, reason: 'sender_mismatch', refs: [ref] }
  const via = threadRef ? 'thread' : 'subject'
  if (!senderAccepted(meta.from, broker)) return { ok: true, ref, via, provisional: true, senderDomain: sender }
  return { ok: true, ref, via }
}

/** A link in a verified broker mail may be opened by our browser only if it points at the broker or a known vendor. */
export function linkAllowed(url: string, broker: Broker): boolean {
  let host: string
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:') return false
    host = parsed.hostname.toLowerCase()
  } catch {
    return false
  }
  return [...broker.domains, ...PRIVACY_VENDORS].some((d) => domainMatches(host, d))
}
