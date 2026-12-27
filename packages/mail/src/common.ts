// Shared pieces of every driver: ids, mailbox names, composing the raw letter, the staging redirect and the send
// rate limiter.

import { randomBytes } from 'node:crypto'
import nodemailer from 'nodemailer'
import type { OutboundMail } from '@sepia/contracts'

const B32 = 'abcdefghijklmnopqrstuvwxyz234567'

/** Lowercase RFC 4648 base32 of random bytes, `length` characters long. */
export function randomBase32(length: number): string {
  const bytes = randomBytes(length)
  let out = ''
  for (let i = 0; i < length; i++) out += B32[bytes[i]! & 31]
  return out
}

/** A safe local part from a free-form hint ("Jordan Lée" -> "jordan.lee"). */
export function slug(hint: string): string {
  const s = hint
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 24)
    .replace(/\.+$/g, '')
  return s || 'user'
}

export function mailboxFor(hint: string, domain: string): string {
  return `${slug(hint)}.${randomBase32(4)}@${domain.toLowerCase()}`
}

/** `<random@domain>`, the form Message-ID, In-Reply-To and References use. */
export function newMessageId(domain: string): string {
  return `<${randomBase32(26)}@${domain.toLowerCase()}>`
}

/** The bare address of "Name <a@b>" or "a@b", lowercased. */
export function addressOf(value: string): string {
  const m = value.match(/<([^<>]+)>\s*$/)
  return (m ? m[1]! : value).trim().toLowerCase()
}

export function domainOf(address: string): string {
  const a = addressOf(address)
  const at = a.lastIndexOf('@')
  return at < 0 ? '' : a.slice(at + 1)
}

/** Normalises a Message-ID to the bracketed form `<id@host>`; null if it is not one. */
export function normalizeMessageId(id: string | undefined | null): string | null {
  if (!id) return null
  const m = id.match(/<[^<>\s]+>/)
  if (m) return m[0]
  const bare = id.trim()
  return bare && !/\s/.test(bare) ? `<${bare}>` : null
}

/** Every Message-ID in a References / In-Reply-To value. */
export function messageIdList(value: string | string[] | undefined | null): string[] {
  if (!value) return []
  const parts = Array.isArray(value) ? value : [value]
  const out: string[] = []
  for (const p of parts) {
    const found = p.match(/<[^<>\s]+>/g)
    if (found) out.push(...found)
    else for (const t of p.split(/\s+/).filter(Boolean)) out.push(`<${t}>`)
  }
  return [...new Set(out)]
}

/** In-Reply-To (normalised) and References (deduplicated, ending with In-Reply-To) for an outgoing letter. */
export function threadingOf(mail: Pick<OutboundMail, 'inReplyTo' | 'references'>): { inReplyTo: string | null; references: string[] } {
  const inReplyTo = normalizeMessageId(mail.inReplyTo)
  const references = messageIdList(mail.references ?? [])
  if (inReplyTo && !references.includes(inReplyTo)) references.push(inReplyTo)
  return { inReplyTo, references }
}

/**
 * A letter to a broker is plain text, always: no HTML, no picture, no unsubscribe header. Only email to our own
 * customers may carry them, and that comes from no-reply@ on our own domain (no customer mailbox is called that).
 */
export function assertPlainLetter(mail: OutboundMail): void {
  if (/^no-reply@/.test(addressOf(mail.from))) return
  if (mail.html !== undefined || mail.inline?.length || mail.unsubscribeUrl || mail.stream) throw new Error('mail: a letter is plain text; html, pictures, unsubscribe links and the updates stream are for email to customers')
}

/** RFC 8058: the mail program shows its own unsubscribe button and POSTs to the address when it is pressed. */
export const unsubscribeHeaders = (url: string): Record<string, string> => ({ 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' })

export interface ComposedMail {
  messageId: string
  /** Where SMTP actually delivers it (the redirect address on staging). */
  envelopeTo: string
  envelopeFrom: string
  raw: Buffer
}

const composer = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'crlf' })

/**
 * Builds the RFC 822 message: our own Message-ID, threading headers, no tracking. A letter is plain text only; email to
 * our own customers may add an HTML part with its pictures inside (`assertPlainLetter`). And the
 * staging redirect (`redirectTo`): the letter then goes to that address only, and the intended recipient is kept in
 * `X-Original-To`.
 */
export async function compose(mail: OutboundMail, opts: { messageIdDomain: string; redirectTo?: string | undefined; date?: Date }): Promise<ComposedMail> {
  assertPlainLetter(mail)
  const messageId = newMessageId(opts.messageIdDomain)
  const { inReplyTo, references } = threadingOf(mail)
  const redirect = opts.redirectTo?.trim()
  const to = redirect ? redirect : mail.to
  const headers: Record<string, string> = {}
  if (redirect) headers['X-Original-To'] = mail.to
  if (mail.unsubscribeUrl) Object.assign(headers, unsubscribeHeaders(mail.unsubscribeUrl))
  const info = await composer.sendMail({
    from: mail.from,
    to,
    subject: mail.subject,
    text: mail.text,
    textEncoding: 'quoted-printable',
    ...(mail.html !== undefined ? { html: mail.html } : {}),
    ...(mail.inline?.length ? { attachments: mail.inline.map((a) => ({ filename: a.filename, content: Buffer.from(a.content, 'base64'), contentType: a.contentType, cid: a.contentId, contentDisposition: 'inline' as const })) } : {}),
    messageId,
    date: opts.date ?? new Date(),
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(references.length ? { references } : {}),
    headers,
    envelope: { from: addressOf(mail.from), to: addressOf(to) },
    disableFileAccess: true,
    disableUrlAccess: true,
  })
  return { messageId, envelopeTo: addressOf(to), envelopeFrom: addressOf(mail.from), raw: info.message as Buffer }
}

/** Throws unless `from` is one of our own addresses; a driver never sends as anyone else. */
export function assertOwnSender(from: string, ok: (address: string) => boolean): void {
  const a = addressOf(from)
  if (!ok(a)) throw new Error(`mail: refusing to send from ${a}, which is not one of our mailboxes`)
}

/** At most `perSecond` sends start within any rolling second, per process. */
export function createRateLimiter(perSecond: number, now: () => number = Date.now, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))) {
  const limit = Math.max(1, Math.floor(perSecond))
  const starts: number[] = []
  let chain: Promise<void> = Promise.resolve()
  async function slot(): Promise<void> {
    for (;;) {
      const t = now()
      while (starts.length && starts[0]! <= t - 1000) starts.shift()
      if (starts.length < limit) {
        starts.push(t)
        return
      }
      await sleep(starts[0]! + 1000 - t)
    }
  }
  return {
    /** Runs `fn` once a slot is free; callers are served in order. */
    run<T>(fn: () => Promise<T>): Promise<T> {
      const turn = chain.then(slot)
      chain = turn.catch(() => {})
      return turn.then(fn)
    },
  }
}

/** The outbound driver MAIL_OUTBOUND_DRIVER names, or null when MAIL_DRIVER also sends. */
export function outboundDriverOf(env: NodeJS.ProcessEnv): 'postmark' | null {
  const v = env.MAIL_OUTBOUND_DRIVER?.trim().toLowerCase()
  if (!v || v === (env.MAIL_DRIVER ?? 'mailpit').trim().toLowerCase()) return null
  if (v === 'postmark') return v
  throw new Error(`mail: unknown MAIL_OUTBOUND_DRIVER "${env.MAIL_OUTBOUND_DRIVER}" (expected postmark, or empty to send with MAIL_DRIVER)`)
}

export function intEnv(value: string | undefined, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export function required(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name]?.trim()
  if (!v) throw new Error(`mail: ${name} is required for MAIL_DRIVER=${env.MAIL_DRIVER}`)
  return v
}
