export interface Limiter {
  run<T>(fn: () => Promise<T>): Promise<T>
}

/** Where the IMAP driver remembers how far it has read. Default: a JSON file under FILES_DIR. */
export interface PollStateStore {
  load(): Promise<ImapPollState | null>
  save(state: ImapPollState): Promise<void>
}

export interface ImapPollState {
  /** Per mailbox path: the UIDVALIDITY seen and the highest UID already returned. */
  folders: Record<string, { uidValidity: string; lastUid: number }>
  lastPollAt: number
  /** When Sepia first tried to read this mailbox. A folder read for the first time returns mail from then on. */
  since?: number
}

/** Optional injection points (tests, or an API that wants to share clients). */
export interface DriverDeps {
  fetch?: typeof fetch
  /** Fetches the PEM of an SNS signing certificate. Only called with URLs that passed the host check. */
  fetchCert?: (url: string) => Promise<string>
  /** Reads an object from S3 (SES inbound mail). */
  getObject?: (bucket: string, key: string) => Promise<Buffer>
  /** Sends a raw MIME message through SES; returns the SES MessageId. */
  sesSendRaw?: (input: { raw: Buffer; from: string; to: string; configurationSet?: string | undefined }) => Promise<{ MessageId?: string | undefined }>
  /** Poll state for the IMAP driver. */
  pollState?: PollStateStore
  now?: () => number
  /** Waits before a retry (Postmark rate limits). Tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>
}

/**
 * A delivery outcome, matched to the letter by our own Message-ID: reported by the sending provider (Postmark
 * webhooks, read through createMailEvents()), or read from a failure notice that arrived in the mailbox (`dsn`,
 * bounce.ts). Not part of the MailDriver contract (packages/contracts).
 */
export interface MailEvent {
  /**
   * `subscription`: Postmark's SubscriptionChange (an address added to or removed from a stream's suppression list:
   * an unsubscribe through Postmark's link, a hard bounce, a spam complaint, a manual change). Only the marketing
   * broadcast stream acts on it (apps/api/src/marketing.ts).
   */
  type: 'bounce' | 'complaint' | 'delivery' | 'subscription'
  provider: 'postmark' | 'dsn'
  /** The Message-ID `send()` returned, from the metadata we attach to every message; null if missing. */
  messageId: string | null
  /** Our sending address (the customer's mailbox), from the same metadata or the provider's From. */
  from: string | null
  recipient: string
  /** bounce only: the address will never accept mail (hard bounce, invalid address, deactivated by the provider). */
  permanent: boolean
  at: number
  /** Provider's bounce type and description, for the activity feed and logs. */
  detail: string
  stream: string | null
  /** subscription only: true = the address is now suppressed (SuppressSending), false = reactivated. */
  suppress?: boolean
  /** subscription only: HardBounce | SpamComplaint | ManualSuppression (null on reactivation). */
  suppressionReason?: string | null
  /** subscription only: who made the change: Recipient | Customer | Admin. */
  origin?: string | null
}

/** Turns an authenticated provider webhook into events. Throws WebhookError (401 when not authenticated, 400 when malformed). */
export interface MailEventSource {
  readonly provider: 'postmark'
  parse(body: unknown, headers: Record<string, string>): MailEvent[]
}
