// Mail that answers a web form. A form has no letter to thread a reply on, so the broker's "click to confirm" and
// "we deleted your data" arrive with no Message-ID of ours behind them. They are matched to the request by what a form
// does leave behind: the reference typed into the form (brokers echo it), or the sender's own domain together with a
// form this customer sent that broker. Pure: the caller supplies the customer's requests and recorded runs.

import type { InboundMail } from '@sepia/contracts'
import { CLOSED, domainMatches, domainOf, PRIVACY_VENDORS, refsIn, type Broker, type Request } from '@sepia/core'
import type { FormAttempt } from './form-ladder.ts'

export interface FormMailMatch {
  ref: string
  /** `form_reference`: the mail names the request. `form_sender`: only the sender ties it to the request. */
  via: 'form_reference' | 'form_sender'
}

const hostOf = (url: string | null | undefined): string => {
  try {
    return url ? new URL(url).hostname.toLowerCase() : ''
  } catch {
    return ''
  }
}

/**
 * The request a mail belongs to, or null. Accepted only when all of these hold:
 * - SPF or DKIM passed and neither failed (the same bar as a reply to a letter);
 * - the customer has an open request whose form was sent (by Sepia's browser, or by the customer saying so);
 * - and either the mail names exactly one such request and comes from that broker's domains or a privacy vendor's,
 *   or the sender's domain belongs to exactly one such broker (for a vendor: the one whose form ran on that vendor).
 * Anything ambiguous matches nothing: it stays unverified and never steers a request.
 */
export function formRequestFor(
  mail: Pick<InboundMail, 'from' | 'subject' | 'text' | 'spf' | 'dkim'>,
  requests: readonly Request[],
  brokerFor: (brokerId: string) => Broker | undefined,
  attempts: readonly FormAttempt[],
): FormMailMatch | null {
  if (mail.spf === 'fail' || mail.dkim === 'fail' || (mail.spf !== 'pass' && mail.dkim !== 'pass')) return null
  const sender = domainOf(mail.from)
  if (!sender) return null
  // A form counts as sent only when a button press was recorded (or its result was lost after it ran). A run that
  // ended `unconfirmed` with nothing pressed never left the browser: mail from that broker is not about it.
  const sent = (r: Request) => (r.channel === 'form' && r.sentAt !== undefined) || attempts.some((a) => a.ref === r.ref && (a.outcome === 'submitted' || a.submitPressed === true))
  const pending = requests.filter((r) => !CLOSED.has(r.state) && sent(r))
  if (!pending.length) return null
  const vendor = PRIVACY_VENDORS.find((d) => domainMatches(sender, d))
  const fromBroker = (r: Request) => (brokerFor(r.brokerId)?.domains ?? []).some((d) => domainMatches(sender, d))

  const named = refsIn(`${mail.subject}\n${mail.text}`)
  const byRef = pending.filter((r) => named.includes(r.ref))
  if (byRef.length === 1 && (fromBroker(byRef[0]!) || vendor)) return { ref: byRef[0]!.ref, via: 'form_reference' }
  // It names a request of this customer that it cannot be accepted for: do not guess another one from the sender.
  if (named.some((ref) => requests.some((r) => r.ref === ref))) return null

  const bySender = vendor
    ? pending.filter((r) => attempts.some((a) => a.ref === r.ref && [a.finalUrl, a.startUrl].some((u) => domainMatches(hostOf(u), vendor))))
    : pending.filter(fromBroker)
  return bySender.length === 1 ? { ref: bySender[0]!.ref, via: 'form_sender' } : null
}
