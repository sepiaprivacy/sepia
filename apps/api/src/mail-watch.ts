// Watches what the mail provider does with our email, in front of every send (wiring.ts).
//
// Two things the operator must hear before the customers do:
//   - the plan is nearly used up: every email sent is counted per calendar month (UTC), and the health check compares
//     the count with MAIL_PLAN_PER_MONTH (ops.ts);
//   - the provider refuses to send at all: its limit is reached, or the account is blocked or not approved yet. Then
//     nobody can sign in, because a sign-in link is an email. It is kept on record until an email to somebody outside
//     goes out again. Mail to the operator and to our own domains proves nothing: an account that is not approved yet
//     may send exactly there, and the alert about it would clear itself.
// Counts and times only: never an address or a subject.

import type { MailDriver } from '@sepia/contracts'
import type { AppStore } from '@sepia/db'
import { MailSendError, neverConnected } from '@sepia/mail'
import type { Env } from './env.ts'
import type { Logger } from './log.ts'

/** ops_state: `{ at, why }`, the last time the provider refused to send anything. */
export const MAIL_REFUSED_KEY = 'mail_refused'

/** Has the provider refused since the last email to somebody outside that went out? Then when and why, else null. */
export async function mailRefused(store: Pick<AppStore, 'getOpsState' | 'mailSent'>): Promise<{ at: number; why: Refusal } | null> {
  const [state, sent] = await Promise.all([store.getOpsState(MAIL_REFUSED_KEY), store.mailSent()])
  const { at, why } = (state?.value ?? {}) as { at?: unknown; why?: unknown }
  return typeof at === 'number' && at > (sent.lastOutsideAt ?? 0) ? { at, why: why === 'blocked' ? 'blocked' : 'limit' } : null
}

export type Refusal = 'limit' | 'blocked'

/**
 * What the mail plan leaves room for this month. At the limit the provider stops everything, and a sign-in link is an
 * email: so progress email stops at four fifths of the plan, letters to brokers at nine tenths, and the last tenth is
 * for signing in, security and plans. Nothing is lost: both go on when there is room. No MAIL_PLAN_PER_MONTH: no limit.
 */
export const MAIL_SHARE = { updates: 0.8, letters: 0.9 } as const
export async function mailRoom(deps: { env: Pick<Env, 'mailPlanPerMonth'>; store: Pick<AppStore, 'mailSent'> }): Promise<{ updates: boolean; letters: boolean }> {
  const plan = deps.env.mailPlanPerMonth
  if (!plan) return { updates: true, letters: true }
  const { n } = await deps.store.mailSent()
  return { updates: n < plan * MAIL_SHARE.updates, letters: n < plan * MAIL_SHARE.letters }
}

/** Does this failure say that no email goes out now, whoever it is for? null: it is about one message or a hiccup. */
export function refusalOf(err: unknown): Refusal | null {
  if (err instanceof MailSendError) return err.code === 'sending_limit' || err.code === 'rate_limited' ? 'limit' : err.code === 'account_blocked' ? 'blocked' : null
  // Amazon SES (when it sends): the daily quota, the send rate after the SDK's own retries, a paused account.
  const { name, message } = (err ?? {}) as { name?: unknown; message?: unknown }
  if (/^(LimitExceeded(Exception)?|Throttling(Exception)?|TooManyRequestsException)$/.test(String(name)) || /(daily message|sending) quota/i.test(String(message))) return 'limit'
  if (/^(SendingPausedException|AccountSuspendedException|AccountSendingPausedException)$/.test(String(name))) return 'blocked'
  return null
}

/**
 * Could this message have gone out although sending it failed? Only a clear refusal, or a connection that never came
 * about, says no. Whatever must not arrive twice is not sent again after a yes.
 */
export function mayHaveLeft(err: unknown): boolean {
  if (err instanceof MailSendError) return err.maybeSent
  if ((err as { held?: unknown } | null)?.held === true || refusalOf(err) || neverConnected(err)) return false
  // Amazon SES answers a request it did not take with a 4xx.
  const status = (err as { $metadata?: { httpStatusCode?: unknown } } | null)?.$metadata?.httpStatusCode
  return !(typeof status === 'number' && status >= 400 && status < 500)
}

/** Was only this message refused, while mail to everybody else goes out? A dead or mistyped address, mostly. */
export const aboutOneAddress = (err: unknown): boolean => err instanceof MailSendError && refusalOf(err) === null && err.code !== 'unavailable'

const parentOf = (domain: string) => domain.split('.').slice(1).join('.')

/** Is this address the operator's, or on one of our own domains (the sending ones and the domain above them)? */
export function isOurs(to: string, env: Pick<Env, 'operatorEmail' | 'notifyDomain' | 'mailDomain'>): boolean {
  const address = (to.match(/<([^<>]+)>\s*$/)?.[1] ?? to).trim().toLowerCase()
  if (address === env.operatorEmail?.trim().toLowerCase()) return true
  const own = [env.notifyDomain, env.mailDomain].map((d) => d.toLowerCase())
  return [...own, ...own.map(parentOf)].includes(address.split('@').pop()!)
}

export function watchMail(mail: MailDriver, deps: { env: Pick<Env, 'operatorEmail' | 'notifyDomain' | 'mailDomain'>; store: () => Pick<AppStore, 'countMailSent' | 'setOpsState'>; log: Logger; now?: () => number }): MailDriver {
  const now = deps.now ?? Date.now
  return {
    kind: mail.kind,
    async send(m) {
      try {
        const sent = await mail.send(m)
        // Counting never stops an email that has gone out.
        await deps.store().countMailSent(!isOurs(m.to, deps.env)).catch((err) => deps.log.warn('could not count a sent email', { err }))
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
