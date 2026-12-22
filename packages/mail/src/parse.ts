// Raw RFC 822 source -> InboundMail. Every driver ends here, so the agent sees the same shape whatever the transport.

import { createHash } from 'node:crypto'
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser'
import type { InboundMail } from '@sepia/contracts'
import { verdictsFromAuthenticationResults, type Verdict } from './auth-results.ts'
import { messageIdList, normalizeMessageId } from './common.ts'

export interface ParseOptions {
  /** Picks which recipient is "our mailbox" (first match wins). Defaults to the first To address. */
  isOurs?: (address: string) => boolean
  /** Our mailbox when the transport knows it better than the headers (SES receipt recipients, IMAP account). */
  to?: string
  receivedAt?: number
  /**
   * Where SPF/DKIM come from: fixed verdicts (Mailpit, the SES receipt) or the provider's Authentication-Results
   * header (IMAP), or a function of the parsed mail.
   */
  auth: { spf: Verdict; dkim: Verdict } | 'authentication-results' | ((parsed: ParsedMail, fromDomain: string) => { spf: Verdict; dkim: Verdict })
}

function addresses(obj: AddressObject | AddressObject[] | undefined): string[] {
  if (!obj) return []
  const list = Array.isArray(obj) ? obj : [obj]
  const out: string[] = []
  const walk = (items: { address?: string | undefined; group?: unknown[] | undefined }[]) => {
    for (const a of items) {
      if (a.address) out.push(a.address.toLowerCase())
      if (Array.isArray(a.group)) walk(a.group as { address?: string }[])
    }
  }
  for (const o of list) walk(o.value)
  return out
}

/** Header values by lowercase name, with the header's position (top first). */
export function headerValues(parsed: ParsedMail, name: string): { value: string; index: number }[] {
  const key = name.toLowerCase()
  const out: { value: string; index: number }[] = []
  parsed.headerLines.forEach((h, index) => {
    if (h.key.toLowerCase() !== key) return
    const colon = h.line.indexOf(':')
    out.push({ value: h.line.slice(colon + 1).replace(/\r?\n[ \t]+/g, ' ').trim(), index })
  })
  return out
}

export async function parseInbound(raw: Buffer | string, opts: ParseOptions): Promise<InboundMail> {
  const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw
  const parsed = await simpleParser(buf, { skipImageLinks: true })
  const from = addresses(parsed.from)[0] ?? ''
  const fromDomain = from.includes('@') ? from.slice(from.lastIndexOf('@') + 1) : ''
  const recipients = [...addresses(parsed.to), ...addresses(parsed.cc)]
  const to = opts.to?.toLowerCase() ?? (opts.isOurs ? recipients.find(opts.isOurs) : undefined) ?? recipients[0] ?? ''

  let auth: { spf: Verdict; dkim: Verdict }
  if (opts.auth === 'authentication-results') auth = verdictsFromAuthenticationResults(headerValues(parsed, 'authentication-results'), fromDomain)
  else if (typeof opts.auth === 'function') auth = opts.auth(parsed, fromDomain)
  else auth = opts.auth

  const messageId = normalizeMessageId(parsed.messageId) ?? `<sha256-${createHash('sha256').update(buf).digest('hex').slice(0, 32)}@missing-message-id>`
  const inReplyTo = messageIdList(parsed.inReplyTo)[0]
  const html = typeof parsed.html === 'string' ? parsed.html : undefined
  const mail: InboundMail = {
    to,
    from,
    subject: parsed.subject ?? '',
    text: parsed.text ?? '',
    messageId,
    references: messageIdList(parsed.references),
    spf: auth.spf,
    dkim: auth.dkim,
    receivedAt: opts.receivedAt ?? parsed.date?.getTime() ?? Date.now(),
    raw: buf.toString('utf8'),
  }
  if (html) mail.html = html
  if (inReplyTo) mail.inReplyTo = inReplyTo
  // A ticket system answers from a per-case address in Reply-To: our answer has to go there to reach the case.
  const replyTo = addresses(parsed.replyTo)[0]
  if (replyTo && replyTo !== from) mail.replyTo = replyTo
  const attachments = parsed.attachments.filter((a) => a.contentDisposition === 'attachment' || !a.related).map((a) => (a.filename ?? a.contentType ?? 'file').slice(0, 120))
  if (attachments.length) mail.attachments = attachments.slice(0, 10)
  return mail
}
