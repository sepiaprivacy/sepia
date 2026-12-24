// Watches what the mail provider does with our email, in front of every send (wiring.ts).
//
// Two things the operator must hear before the customers do:
//   - the plan is nearly used up: every email sent is counted per calendar month (UTC), and the health check compares
//     the count with MAIL_PLAN_PER_MONTH (ops.ts);
//   - the provider refuses to send at all: its limit is reached, or the account is blocked or not approved yet. Then
//     nobody can sign in, because a sign-in link is an email. It is kept on record until an email goes out again.
// Counts and times only: never an address or a subject.

import type { MailDriver } from '@sepia/contracts'
import type { AppStore } from '@sepia/db'
import { MailSendError } from '@sepia/mail'
import type { Logger } from './log.ts'

/** ops_state: `{ at, why }`, the last time the provider refused to send anything. */
export const MAIL_REFUSED_KEY = 'mail_refused'

/** Has the provider refused since the last email that went out? Then when and why, else null. */
export async function mailRefused(store: Pick<AppStore, 'getOpsState' | 'mailSent'>): Promise<{ at: number; why: Refusal } | null> {
  const [state, sent] = await Promise.all([store.getOpsState(MAIL_REFUSED_KEY), store.mailSent()])
  const { at, why } = (state?.value ?? {}) as { at?: unknown; why?: unknown }
  return typeof at === 'number' && at > (sent.lastAt ?? 0) ? { at, why: why === 'blocked' ? 'blocked' : 'limit' } : null
}

export type Refusal = 'limit' | 'blocked'

/** Does this failure say that no email goes out now, whoever it is for? null: it is about one message or a hiccup. */
export function refusalOf(err: unknown): Refusal | null {
  if (err instanceof MailSendError) return err.code === 'sending_limit' || err.code === 'rate_limited' ? 'limit' : err.code === 'account_blocked' ? 'blocked' : null
  // Amazon SES (when it sends): the daily quota, the send rate after the SDK's own retries, a paused account.
  const { name, message } = (err ?? {}) as { name?: unknown; message?: unknown }
  if (/^(LimitExceeded(Exception)?|Throttling(Exception)?|TooManyRequestsException)$/.test(String(name)) || /(daily message|sending) quota/i.test(String(message))) return 'limit'
  if (/^(SendingPausedException|AccountSuspendedException|AccountSendingPausedException)$/.test(String(name))) return 'blocked'
  return null
}

export function watchMail(mail: MailDriver, deps: { store: () => Pick<AppStore, 'countMailSent' | 'setOpsState'>; log: Logger; now?: () => number }): MailDriver {
  const now = deps.now ?? Date.now
  return {
    kind: mail.kind,
    async send(m) {
      try {
        const sent = await mail.send(m)
        // Counting never stops an email that has gone out.
        await deps.store().countMailSent().catch((err) => deps.log.warn('could not count a sent email', { err }))
        return sent
      } catch (err) {
        const why = refusalOf(err)
        if (why) {
          deps.log.error('the mail provider refuses to send', { why })
          await deps.store().setOpsState(MAIL_REFUSED_KEY, { at: now(), why }).catch(() => {})
        }
        throw err
      }
    },
    provisionMailbox: (hint) => mail.provisionMailbox(hint),
    poll: () => mail.poll(),
    ...(mail.parseWebhook ? { parseWebhook: (body: unknown, headers: Record<string, string>) => mail.parseWebhook!(body, headers) } : {}),
  }
}
