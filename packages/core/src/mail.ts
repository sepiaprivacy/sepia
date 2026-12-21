// Deciding whether an inbound message really comes from the broker about one of our requests. A reply that fails
// this never changes a request: it goes to the person. This is what stops a spoofed "we deleted you" or a phishing
// "click to verify" from steering anything.

import type { Broker } from './types.ts'

export interface InboundMeta {
  from: string
  subject: string
  inReplyTo?: string
  references?: string[]
  spf?: 'pass' | 'fail' | 'none' | string
  dkim?: 'pass' | 'fail' | 'none' | string
}

const REF = /\breq-[0-9a-f]{8}\b/gi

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
  | { ok: true; ref: string; via: 'subject' | 'thread' }
  | { ok: false; reason: 'no_reference' | 'sender_mismatch' | 'auth_failed'; refs: string[] }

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
  const allowed = [...(broker?.domains ?? []), ...PRIVACY_VENDORS]
  if (!broker || !allowed.some((d) => domainMatches(sender, d))) return { ok: false, reason: 'sender_mismatch', refs: [ref] }
  return { ok: true, ref, via: threadRef ? 'thread' : 'subject' }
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
