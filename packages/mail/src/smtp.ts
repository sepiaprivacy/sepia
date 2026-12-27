// Self-hosted: the person's own mailbox. Letters go out over their provider's SMTP; replies are read over IMAP from
// INBOX and the Junk/Spam folder (brokers' replies often land there). Reading is strictly read-only (EXAMINE, BODY.PEEK),
// so nothing is marked seen in the person's mail client. How far we have read is kept per folder (UIDVALIDITY + last
// UID) in a small JSON file, by default `${FILES_DIR}/mail-imap-state.json`.
//
// The first read of a folder returns what arrived since Sepia first started, not what was there before, unless
// IMAP_BACKFILL_DAYS is set. That moment is written down before the first login is tried: letters can go out while
// reading still fails (a wrong IMAP setting), and their answers must not be skipped once it works.
// If the server resets UIDVALIDITY, mail since the previous poll (minus a day) is re-read; callers should de-duplicate
// on messageId.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import nodemailer from 'nodemailer'
import { ImapFlow } from 'imapflow'
import type { InboundMail, MailDriver, OutboundMail } from '@sepia/contracts'
import { addressOf, assertOwnSender, compose } from './common.ts'
import { parseInbound } from './parse.ts'
import type { DriverDeps, ImapPollState, Limiter, PollStateStore } from './types.ts'

export interface SmtpConfig {
  smtp: { host: string; port: number; secure: boolean; user?: string | undefined; pass?: string | undefined }
  imap: { host: string; port: number; secure: boolean; user: string; pass: string }
  selfMailbox: string
  messageIdDomain: string
  redirectTo?: string | undefined
  backfillDays: number
  stateFile: string
}

export function fileStateStore(path: string): PollStateStore {
  return {
    async load() {
      try {
        return JSON.parse(await readFile(path, 'utf8')) as ImapPollState
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
      }
    },
    async save(state) {
      await mkdir(dirname(path), { recursive: true })
      const tmp = `${path}.${process.pid}.tmp`
      await writeFile(tmp, JSON.stringify(state, null, 2), { mode: 0o600 })
      await rename(tmp, path)
    },
  }
}

/**
 * Is this host the computer itself? Only then may a connection skip certificate checks and forced TLS: local bridges
 * (Proton Mail Bridge) use self-signed certificates, and the traffic never leaves the machine.
 * `host.docker.internal` is the name Docker gives the host computer from inside a container.
 */
export function isLoopback(host: string): boolean {
  const h = host.trim().toLowerCase()
  return h === 'localhost' || h === '::1' || h === '[::1]' || h.startsWith('127.') || h === 'host.docker.internal'
}

export interface MailProblem {
  /** Which half of the mailbox settings failed. */
  side: 'smtp' | 'imap'
  kind: 'auth' | 'connect' | 'tls' | 'other'
  /** One plain sentence naming the settings to look at. Never contains a password. */
  message: string
}

/** Turns a nodemailer or imapflow error into the settings the person should check. */
export function describeMailError(side: 'smtp' | 'imap', host: string, port: number, err: unknown): MailProblem {
  const e = err as { code?: string; authenticationFailed?: boolean; responseCode?: number; message?: string; cause?: { code?: string } }
  const code = String(e?.code ?? e?.cause?.code ?? '')
  const text = String(e?.message ?? '')
  const P = side.toUpperCase()
  if (e?.authenticationFailed || code === 'EAUTH' || e?.responseCode === 535 || (/auth|credentials|login/i.test(text) && !/ECONN|ENOTFOUND|certificate/i.test(code + text))) {
    return { side, kind: 'auth', message: `${host} did not accept ${P}_USER and ${P}_PASS. Use an app password, not your main password${side === 'imap' ? ', and check that IMAP is turned on for the mailbox' : ''}.` }
  }
  if (/CERT|SELF_SIGNED|ERR_TLS|SSL|wrong version number|certificate/i.test(code + ' ' + text)) {
    return { side, kind: 'tls', message: `The connection to ${host}:${port} could not be secured. Check ${P}_PORT and ${P}_SECURE (true for port ${side === 'smtp' ? '465' : '993'}, false for a STARTTLS port).` }
  }
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ESOCKET|ECONNECTION|EDNS|ETIMEOUT|NoConnection|timeout/i.test(code + ' ' + text)) {
    return { side, kind: 'connect', message: `Could not reach ${P}_HOST ${host} on ${P}_PORT ${port}. Check both, and that this computer is online.` }
  }
  return { side, kind: 'other', message: `${P === 'SMTP' ? 'Sending through' : 'Reading from'} ${host}:${port} failed. Check the ${P}_* settings.` }
}

export function defaultStateFile(filesDir: string | undefined): string {
  return join(filesDir || './data/files', 'mail-imap-state.json')
}

function smtpTransport(cfg: SmtpConfig, timeouts: { connectionTimeout?: number; greetingTimeout?: number; socketTimeout?: number } = {}) {
  // Local bridges (Proton Mail Bridge on 127.0.0.1) use self-signed certificates; anything else must verify.
  const smtpLocal = isLoopback(cfg.smtp.host)
  return nodemailer.createTransport({
    host: cfg.smtp.host,
    port: cfg.smtp.port,
    secure: cfg.smtp.secure,
    requireTLS: !cfg.smtp.secure && !smtpLocal,
    ...(smtpLocal ? { tls: { rejectUnauthorized: false } } : {}),
    ...(cfg.smtp.user && cfg.smtp.pass ? { auth: { user: cfg.smtp.user, pass: cfg.smtp.pass } } : {}),
    ...timeouts,
  })
}

function imapClient(cfg: SmtpConfig): ImapFlow {
  return new ImapFlow({
    host: cfg.imap.host,
    port: cfg.imap.port,
    secure: cfg.imap.secure,
    auth: { user: cfg.imap.user, pass: cfg.imap.pass },
    logger: false,
    ...(isLoopback(cfg.imap.host) ? { tls: { rejectUnauthorized: false } } : {}),
  })
}

/**
 * Logs in to the mailbox both ways, once, without sending or reading anything: can letters go out, can replies be
 * read? A wrong setting otherwise fails quietly in the background. Returns the problems found (none: all good).
 */
export async function checkMailbox(cfg: SmtpConfig): Promise<MailProblem[]> {
  const problems: MailProblem[] = []
  const transport = smtpTransport(cfg, { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 20_000 })
  try {
    await transport.verify()
  } catch (err) {
    problems.push(describeMailError('smtp', cfg.smtp.host, cfg.smtp.port, err))
  } finally {
    transport.close()
  }
  const client = imapClient(cfg)
  // imapflow reports a dropped connection as an 'error' event; without a listener that would crash the process.
  client.on('error', () => {})
  try {
    await client.connect()
    await client.logout().catch(() => client.close())
  } catch (err) {
    problems.push(describeMailError('imap', cfg.imap.host, cfg.imap.port, err))
    client.close()
  }
  return problems
}

export function createSmtpDriver(cfg: SmtpConfig, limiter: Limiter, deps: DriverDeps = {}): MailDriver {
  const self = addressOf(cfg.selfMailbox)
  const now = deps.now ?? Date.now
  const state = deps.pollState ?? fileStateStore(cfg.stateFile)
  const transport = smtpTransport(cfg)
  const createdAt = now()
  let polling: Promise<InboundMail[]> | null = null

  async function pollOnce(): Promise<InboundMail[]> {
    let st = await state.load()
    if (!st) {
      st = { folders: {}, lastPollAt: 0, since: createdAt }
      await state.save(st)
    }
    const startedAt = now()
    const client = imapClient(cfg)
    const out: InboundMail[] = []
    await client.connect()
    try {
      const boxes = await client.list()
      const junk = boxes.find((b) => b.specialUse === '\\Junk')
      const paths = ['INBOX', ...(junk && junk.path.toUpperCase() !== 'INBOX' ? [junk.path] : [])]
      for (const path of paths) {
        const lock = await client.getMailboxLock(path, { readOnly: true })
        try {
          const mb = client.mailbox
          if (!mb) continue
          const validity = String(mb.uidValidity)
          const prev = st.folders[path]
          let uids: number[] | null = null
          let lastUid = prev?.lastUid ?? 0
          /** First read of this folder: mail from before this is the person's own business and is left alone. */
          let notBefore = 0
          if (!prev || prev.uidValidity !== validity) {
            const sinceMs = prev ? Math.max(0, st.lastPollAt - 86_400_000) : cfg.backfillDays > 0 ? startedAt - cfg.backfillDays * 86_400_000 : (st.since ?? null)
            if (sinceMs === null) {
              st.folders[path] = { uidValidity: validity, lastUid: Math.max(0, mb.uidNext - 1) }
              continue
            }
            if (!prev && cfg.backfillDays <= 0) notBefore = sinceMs
            // IMAP searches by whole day, in the server's time zone: ask from the day before, and check the time below.
            const found = await client.search({ since: new Date(sinceMs - (notBefore ? 86_400_000 : 0)) }, { uid: true })
            // imapflow answers a refused search with false. That is not "no mail": going on would skip what is there.
            if (!Array.isArray(found)) throw new Error(`the mail server refused to search ${path}`)
            uids = found
            lastUid = 0
          }
          let maxUid = lastUid
          const range = uids ? (uids.length ? uids.join(',') : null) : `${lastUid + 1}:*`
          if (range) {
            for await (const msg of client.fetch(range, { uid: true, source: true, internalDate: true }, { uid: true })) {
              // "n:*" always matches the newest message, even when its UID is below n.
              if (!msg.source || msg.uid <= lastUid) continue
              maxUid = Math.max(maxUid, msg.uid)
              const internal = msg.internalDate ? new Date(msg.internalDate).getTime() : NaN
              if (notBefore && !(internal >= notBefore)) continue
              try {
                const mail = await parseInbound(msg.source, { to: self, receivedAt: Number.isFinite(internal) ? internal : now(), auth: 'authentication-results' })
                if (mail.from !== self && !out.some((m) => m.messageId === mail.messageId)) out.push(mail)
              } catch (e) {
                console.warn(`mail: skipping unparseable message uid ${msg.uid} in ${path}: ${(e as Error).message}`)
              }
            }
          }
          st.folders[path] = { uidValidity: validity, lastUid: Math.max(maxUid, lastUid, uids ? mb.uidNext - 1 : 0) }
        } finally {
          lock.release()
        }
      }
    } finally {
      await client.logout().catch(() => client.close())
    }
    st.lastPollAt = startedAt
    await state.save(st)
    return out.sort((a, b) => a.receivedAt - b.receivedAt)
  }

  return {
    kind: 'smtp',
    async send(mail: OutboundMail) {
      assertOwnSender(mail.from, (a) => a === self)
      // compose() refuses anything but plain text here: this is the person's own mailbox, never no-reply@.
      const composed = await compose(mail, { messageIdDomain: cfg.messageIdDomain, redirectTo: cfg.redirectTo })
      await limiter.run(() => transport.sendMail({ envelope: { from: composed.envelopeFrom, to: [composed.envelopeTo] }, raw: composed.raw }))
      return { messageId: composed.messageId }
    },
    async provisionMailbox() {
      return self
    },
    poll() {
      const run = (polling ?? Promise.resolve([])).catch(() => []).then(pollOnce)
      polling = run
      return run
    },
  }
}

