// ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
// LOCAL STUBS — stand-ins for @sepia/mail and @sepia/agent, which are being built in parallel and do not
// exist in this branch. wiring.ts uses these; the integrator swaps them for the real factories (see wiring.ts).
// Tests keep using them because they are deterministic and record what they were asked to do.
// ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

import { randomBytes, randomUUID } from 'node:crypto'
import type { AgentRunner, AgentTrigger, AgentTurnResult, BrowserClient, FillRequest, FillResult, InboundMail, MailDriver, OutboundMail, Store } from '@sepia/contracts'
import type { Logger } from './log.ts'

/** In-memory MailDriver: `send` records to `outbox` and logs; `poll` returns whatever was `inject`ed. */
export class StubMailDriver implements MailDriver {
  readonly kind = 'mailpit' as const
  readonly outbox: (OutboundMail & { messageId: string; at: number })[] = []
  private inbox: InboundMail[] = []

  constructor(
    private readonly opts: { domain: string; selfMailbox?: string | null; log?: Logger },
  ) {}

  async send(mail: OutboundMail) {
    // Like the real own-mailbox driver (packages/mail/src/smtp.ts): in self mode it sends as that mailbox only.
    const sender = (mail.from.match(/<([^<>]+)>\s*$/)?.[1] ?? mail.from).trim().toLowerCase()
    if (this.opts.selfMailbox && sender !== this.opts.selfMailbox.toLowerCase()) throw new Error(`mail: refusing to send from ${sender}, which is not one of our mailboxes`)
    const messageId = `<stub-${randomUUID()}@${this.opts.domain}>`
    this.outbox.push({ ...mail, messageId, at: Date.now() })
    // Stub only: print the body so magic links / confirmation links can be clicked from the console in dev.
    this.opts.log?.info('stub mail sent', { to: mail.to, subject: mail.subject, messageId, text: mail.text })
    return { messageId }
  }

  async provisionMailbox(localPartHint: string) {
    if (this.opts.selfMailbox) return this.opts.selfMailbox
    const base = localPartHint.toLowerCase().replace(/[^a-z0-9.]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 30) || 'user'
    return `${base}.${randomBytes(2).toString('hex')}@${this.opts.domain}`
  }

  async poll() {
    const mail = this.inbox
    this.inbox = []
    return mail
  }

  /** Accepts `{ mails: InboundMail[] }` so the SES route can be exercised without AWS. */
  async parseWebhook(body: unknown): Promise<InboundMail[]> {
    const mails = (body as { mails?: InboundMail[] } | null)?.mails
    return Array.isArray(mails) ? mails : []
  }

  /** Test/dev helper: queue mail for the next poll(). */
  inject(mail: InboundMail) {
    this.inbox.push(mail)
  }

  lastTo(address: string) {
    return [...this.outbox].reverse().find((m) => m.to.toLowerCase() === address.toLowerCase())
  }
}

/** No-op BrowserClient: never touches a browser, always reports `failed`. */
export class StubBrowserClient implements BrowserClient {
  readonly calls: FillRequest[] = []
  async fill(req: FillRequest): Promise<FillResult> {
    this.calls.push(req)
    return { outcome: 'failed', finalUrl: null, screenshot: null, notes: 'stub browser: no form was filled', steps: 0, model: 'stub', seconds: 0 }
  }
}

/** AgentRunner that only logs the turn and records it in `calls`. */
export class StubAgentRunner implements AgentRunner {
  readonly calls: { userId: string; trigger: AgentTrigger; at: number }[] = []
  constructor(private readonly deps: { store: Store; log?: Logger }) {}

  async runTurn(userId: string, trigger: AgentTrigger): Promise<AgentTurnResult> {
    this.calls.push({ userId, trigger, at: Date.now() })
    this.deps.log?.info('stub agent turn', { userId, trigger })
    await this.deps.store.addEvent(userId, { actor: 'agent', kind: 'turn', ref: null, summary: `Stub agent woke up (${trigger.type})`, data: { trigger } })
    return { userId, trigger, toolCalls: [], model: 'stub', costUsd: null, nextWakeAt: null }
  }
}
