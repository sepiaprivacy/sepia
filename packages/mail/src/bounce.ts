// Delivery failure notices ("bounces") that arrive as ordinary mail.
//
// The hosted service learns about a dead broker address from its sending provider's webhook. A self-hosted mailbox
// has no such webhook: the person's own mail provider accepts the letter, fails to deliver it later and writes a
// notice back to the mailbox. This reads that notice (RFC 3464 multipart/report, as Gmail, Fastmail, Postfix and
// Exchange send it, and the older plain-text kind) so the API can treat it like a provider bounce.
//
// What comes out is only a claim. The caller must check that one of `messageIds` is a letter this mailbox really
// sent before acting on it (apps/api/src/inbound.ts does).

import { simpleParser, type AddressObject } from 'mailparser'
import { messageIdList, normalizeMessageId } from './common.ts'

export interface BounceReport {
  /**
   * Message-IDs the notice is about: from the returned copy of the letter, the report itself and the notice's
   * threading headers. Never the notice's own id.
   */
  messageIds: string[]
  /** The address that did not take the letter, when the notice names it. */
  recipient: string | null
  /** True: the provider gave up (Action: failed, or a 5.x.x status). False: it is still trying. */
  permanent: boolean
  /** Status code and the remote server's words, for the activity feed. */
  detail: string
}

const DAEMON = /^(mailer-daemon|postmaster)@/i
const FAILURE_WORDS = /permanent error|could not be delivered|wasn't able to deliver|was not delivered|wasn't delivered|undeliverable|delivery has failed|delivery failed|returned to sender|user unknown|no mailbox here|address not found/i

function firstAddress(obj: AddressObject | AddressObject[] | undefined): string {
  const one = Array.isArray(obj) ? obj[0] : obj
  return one?.value[0]?.address?.toLowerCase() ?? ''
}

/** The notice in `raw`, or null when the message is not a delivery failure notice. */
export async function parseBounce(raw: Buffer | string): Promise<BounceReport | null> {
  const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw
  const parsed = await simpleParser(buf, { skipImageLinks: true })
  const text = buf.toString('utf8')
  const contentType = parsed.headerLines.find((h) => h.key === 'content-type')?.line.replace(/\r?\n[ \t]+/g, ' ') ?? ''
  const isReport = /multipart\/report/i.test(contentType) && /report-type="?delivery-status/i.test(contentType)
  const fromDaemon = DAEMON.test(firstAddress(parsed.from))
  if (!isReport && !(fromDaemon && FAILURE_WORDS.test(text))) return null

  const own = normalizeMessageId(parsed.messageId)
  const named = [...text.matchAll(/^(?:X-Original-)?Message-ID:[ \t]*(<[^<>\s]+>)/gim)].map((m) => m[1]!)
  const messageIds = [...new Set([...named, ...messageIdList(parsed.inReplyTo), ...messageIdList(parsed.references)])].filter((id) => id !== own)

  const action = text.match(/^Action:[ \t]*([a-z]+)/im)?.[1]?.toLowerCase()
  const status = text.match(/^Status:[ \t]*([245]\.\d{1,3}\.\d{1,3})/im)?.[1] ?? text.match(/\(#([245]\.\d{1,3}\.\d{1,3})\)/)?.[1] ?? null
  const diagnostic = (text.match(/^Diagnostic-Code:[ \t]*([^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*)/im)?.[1] ?? '').replace(/\s+/g, ' ').replace(/^[a-z-]+;\s*/i, '').trim()
  const recipient =
    text.match(/^(?:Final|Original)-Recipient:[^;\r\n]*;[ \t]*<?([^\s<>]+@[^\s<>]+)>?/im)?.[1] ?? text.match(/^X-Failed-Recipients:[ \t]*([^\s,<>]+@[^\s,<>]+)/im)?.[1] ?? text.match(/^<([^\s<>]+@[^\s<>]+)>:/m)?.[1] ?? null

  // "delayed" (and the other non-failure actions) means the provider is still trying. Without a report, only an
  // explicit 5.x.x code or the word "permanent" counts as final.
  const permanent = action ? action === 'failed' : isReport ? !!status?.startsWith('5') : !!status?.startsWith('5') || /permanent error/i.test(text)
  const detail = [status, diagnostic].filter(Boolean).join(' ').slice(0, 300) || (permanent ? 'the address did not accept mail' : 'delivery is delayed')
  return { messageIds, recipient: recipient?.toLowerCase() ?? null, permanent, detail }
}
