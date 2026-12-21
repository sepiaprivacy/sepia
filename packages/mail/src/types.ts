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
}
