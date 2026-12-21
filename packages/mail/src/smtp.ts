// Self-hosted: the person's own mailbox. Letters go out over their provider's SMTP; replies are read over IMAP from
// INBOX and the Junk/Spam folder (brokers' replies often land there). Reading is strictly read-only (EXAMINE, BODY.PEEK),
// so nothing is marked seen in the person's mail client. How far we have read is kept per folder (UIDVALIDITY + last
// UID) in a small JSON file, by default `${FILES_DIR}/mail-imap-state.json`.
//
// On the very first poll of a folder we start from "now" (only mail arriving afterwards is returned), unless
// IMAP_BACKFILL_DAYS is set. If the server resets UIDVALIDITY, mail since the previous poll (minus a day) is re-read;
// callers should de-duplicate on messageId.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import nodemailer from 'nodemailer'
import { ImapFlow } from 'imapflow'
import type { InboundMail, MailDriver, OutboundMail } from '@brokerhub/contracts'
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

export function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || host.startsWith('127.')
}

export function defaultStateFile(filesDir: string | undefined): string {
  return join(filesDir || './data/files', 'mail-imap-state.json')
}

export function createSmtpDriver(cfg: SmtpConfig, limiter: Limiter, deps: DriverDeps = {}): MailDriver {
  const self = addressOf(cfg.selfMailbox)
  const now = deps.now ?? Date.now
  const state = deps.pollState ?? fileStateStore(cfg.stateFile)
  // Local bridges (Proton Mail Bridge on 127.0.0.1) use self-signed certificates; anything else must verify.
  const smtpLocal = isLoopback(cfg.smtp.host)
  const transport = nodemailer.createTransport({
    host: cfg.smtp.host,
    port: cfg.smtp.port,
    secure: cfg.smtp.secure,
    requireTLS: !cfg.smtp.secure && !smtpLocal,
    ...(smtpLocal ? { tls: { rejectUnauthorized: false } } : {}),
    ...(cfg.smtp.user && cfg.smtp.pass ? { auth: { user: cfg.smtp.user, pass: cfg.smtp.pass } } : {}),
  })
  let polling: Promise<InboundMail[]> | null = null

  async function pollOnce(): Promise<InboundMail[]> {
    const st: ImapPollState = (await state.load()) ?? { folders: {}, lastPollAt: 0 }
    const startedAt = now()
    const client = new ImapFlow({
      host: cfg.imap.host,
      port: cfg.imap.port,
      secure: cfg.imap.secure,
      auth: { user: cfg.imap.user, pass: cfg.imap.pass },
      logger: false,
      ...(isLoopback(cfg.imap.host) ? { tls: { rejectUnauthorized: false } } : {}),
    })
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
          if (!prev || prev.uidValidity !== validity) {
            const sinceMs = prev ? Math.max(0, st.lastPollAt - 86_400_000) : cfg.backfillDays > 0 ? startedAt - cfg.backfillDays * 86_400_000 : null
            if (sinceMs === null) {
              st.folders[path] = { uidValidity: validity, lastUid: Math.max(0, mb.uidNext - 1) }
              continue
            }
            const found = await client.search({ since: new Date(sinceMs) }, { uid: true })
            uids = Array.isArray(found) ? found : []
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

