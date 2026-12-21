// Local development: letters go to Mailpit over SMTP and are never delivered anywhere; "broker replies" are whatever
// lands in Mailpit for one of our mailboxes (sent from Mailpit's UI, `pnpm reply`, or any SMTP client).
//
// SPF and DKIM are reported as `pass` here and ONLY here. Mailpit accepts anything from anyone on localhost and does
// no sender authentication, so there is nothing to verify; reporting `pass` lets the full reply flow (thread matching,
// sender-domain check, state transitions) be exercised locally. The sender-domain check in core still applies.

import nodemailer from 'nodemailer'
import type { InboundMail, MailDriver, OutboundMail } from '@sepia/contracts'
import { assertOwnSender, compose, domainOf, mailboxFor } from './common.ts'
import { parseInbound } from './parse.ts'
import type { DriverDeps, Limiter } from './types.ts'

export const MAILPIT_POLLED_TAG = 'bh-polled'

interface Summary {
  ID: string
  From: { Address: string } | null
  To: { Address: string }[] | null
  Cc: { Address: string }[] | null
  Bcc: { Address: string }[] | null
  Created: string
  Tags: string[] | null
}

export interface MailpitConfig {
  smtpHost: string
  smtpPort: number
  apiUrl: string
  domain: string
  notifyDomain?: string | undefined
  redirectTo?: string | undefined
}

export function createMailpitDriver(cfg: MailpitConfig, limiter: Limiter, deps: DriverDeps = {}): MailDriver {
  const fetchFn = deps.fetch ?? fetch
  const transport = nodemailer.createTransport({ host: cfg.smtpHost, port: cfg.smtpPort, secure: false, ignoreTLS: true })
  const domain = cfg.domain.toLowerCase()
  const api = cfg.apiUrl.replace(/\/+$/, '')
  const isOurs = (a: string) => domainOf(a) === domain
  const notify = cfg.notifyDomain?.toLowerCase()
  const canSendAs = (a: string) => isOurs(a) || (!!notify && domainOf(a) === notify)
  const seen = new Set<string>()
  let polling: Promise<InboundMail[]> | null = null

  async function json<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetchFn(api + path, init)
    if (!res.ok) throw new Error(`mailpit: ${init?.method ?? 'GET'} ${path} -> ${res.status}`)
    return (await res.json()) as T
  }

  async function tag(m: Summary): Promise<void> {
    const tags = [...new Set([...(m.Tags ?? []), MAILPIT_POLLED_TAG])]
    const res = await fetchFn(api + '/api/v1/tags', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ IDs: [m.ID], Tags: tags }) })
    if (!res.ok) throw new Error(`mailpit: tagging ${m.ID} -> ${res.status}`)
  }

  async function pollOnce(): Promise<InboundMail[]> {
    const out: InboundMail[] = []
    for (let round = 0; round < 50; round++) {
      const page = await json<{ messages: Summary[] }>(`/api/v1/search?limit=100&query=${encodeURIComponent(`-tag:${MAILPIT_POLLED_TAG}`)}`)
      const fresh = page.messages.filter((m) => !seen.has(m.ID))
      if (!fresh.length) break
      // Mailpit lists newest first; hand mail over in arrival order.
      for (const m of fresh.reverse()) {
        const recipients = [...(m.To ?? []), ...(m.Cc ?? []), ...(m.Bcc ?? [])].map((r) => r.Address.toLowerCase())
        const ours = recipients.find(isOurs)
        const fromUs = m.From ? isOurs(m.From.Address) : false
        if (ours && !fromUs) {
          const res = await fetchFn(`${api}/api/v1/message/${encodeURIComponent(m.ID)}/raw`)
          if (!res.ok) throw new Error(`mailpit: raw ${m.ID} -> ${res.status}`)
          const raw = Buffer.from(await res.arrayBuffer())
          out.push(await parseInbound(raw, { to: ours, receivedAt: Date.parse(m.Created) || Date.now(), auth: { spf: 'pass', dkim: 'pass' } }))
        }
        seen.add(m.ID)
        await tag(m)
      }
    }
    return out
  }

  return {
    kind: 'mailpit',
    async send(mail: OutboundMail) {
      assertOwnSender(mail.from, canSendAs)
      const composed = await compose(mail, { messageIdDomain: domain, redirectTo: cfg.redirectTo })
      await limiter.run(() => transport.sendMail({ envelope: { from: composed.envelopeFrom, to: [composed.envelopeTo] }, raw: composed.raw }))
      return { messageId: composed.messageId }
    },
    async provisionMailbox(hint: string) {
      return mailboxFor(hint, domain)
    },
    poll() {
      // One poll at a time, so concurrent callers never get the same message twice.
      const run = (polling ?? Promise.resolve([])).catch(() => []).then(pollOnce)
      polling = run
      return run
    },
  }
}
