// The smtp driver's IMAP side against a real IMAP server (GreenMail 2.1.16 in Docker, released 2026-12-01). Skipped
// when Docker is not available.

import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMailCheck, createMailDriver } from '../src/index.ts'

const IMAGE = 'greenmail/standalone:2.1.16'
const NAME = `bh-greenmail-test-${randomBytes(3).toString('hex')}`
const ME = 'me@example.org'

function dockerAvailable(): boolean {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 15_000 })
    return true
  } catch {
    // Skipping is fine on a laptop without Docker. In CI it would hide that the real mail driver was never tested.
    if (process.env.CI) throw new Error('Docker is not available in CI: the tests against a real mail server would all be skipped')
    return false
  }
}

const hasDocker = dockerAvailable()
let smtpPort = 0
let imapPort = 0
let filesDir = ''

function hostPort(container: string): number {
  const out = execFileSync('docker', ['port', NAME, container], { encoding: 'utf8' }).trim().split('\n')[0]!
  return Number(out.slice(out.lastIndexOf(':') + 1))
}

async function waitForImap(): Promise<void> {
  for (let i = 0; i < 120; i++) {
    const c = new ImapFlow({ host: '127.0.0.1', port: imapPort, secure: false, auth: { user: ME, pass: 'pw' }, logger: false, tls: { rejectUnauthorized: false } })
    try {
      await c.connect()
      await c.logout()
      return
    } catch {
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  throw new Error('GreenMail did not start')
}

describe.skipIf(!hasDocker)('smtp driver: IMAP polling against a real server', () => {
  beforeAll(async () => {
    filesDir = mkdtempSync(join(tmpdir(), 'bh-mail-imap-'))
    execFileSync('docker', ['run', '-d', '--name', NAME, '-e', 'GREENMAIL_OPTS=-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.auth.disabled', '-p', '127.0.0.1::3025', '-p', '127.0.0.1::3143', IMAGE], { stdio: 'ignore', timeout: 180_000 })
    smtpPort = hostPort('3025/tcp')
    imapPort = hostPort('3143/tcp')
    await waitForImap()
  }, 240_000)

  afterAll(() => {
    try {
      execFileSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' })
    } catch {}
    rmSync(filesDir, { recursive: true, force: true })
  })

  const env = () => ({ MAIL_DRIVER: 'smtp', SELF_MAILBOX: ME, SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtpPort), SMTP_SECURE: 'false', IMAP_HOST: '127.0.0.1', IMAP_PORT: String(imapPort), IMAP_SECURE: 'false', IMAP_USER: ME, IMAP_PASS: 'pw', FILES_DIR: filesDir })

  it('returns new mail once, read-only, remembering its place across restarts', async () => {
    const smtp = nodemailer.createTransport({ host: '127.0.0.1', port: smtpPort, secure: false, ignoreTLS: true })
    // Mail that was there before we started is not ours to read.
    await smtp.sendMail({ from: 'friend@example.net', to: ME, subject: 'old personal mail', text: 'hi' })

    const driver = createMailDriver(env())
    expect(await driver.poll()).toEqual([])
    expect(existsSync(join(filesDir, 'mail-imap-state.json'))).toBe(true)

    // Our own letter, sent through the driver (lands in our INBOX here because GreenMail is local), is skipped.
    const { messageId } = await driver.send({ from: ME, to: ME, subject: 'Deletion request req-0000abcd', text: 'Please delete.' })
    const reply = [
      'Authentication-Results: mx.example.org; spf=pass smtp.mailfrom=bounce@acme-data.com; dkim=pass header.d=acme-data.com',
      'From: Acme Privacy <privacy@acme-data.com>',
      `To: ${ME}`,
      'Subject: Re: Deletion request req-0000abcd',
      'Message-ID: <reply-2@acme-data.com>',
      `In-Reply-To: ${messageId}`,
      `References: ${messageId}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Deleted.',
      '',
    ].join('\r\n')
    await smtp.sendMail({ envelope: { from: 'bounce@acme-data.com', to: [ME] }, raw: reply })

    let got: Awaited<ReturnType<typeof driver.poll>> = []
    for (let i = 0; i < 20 && !got.length; i++) {
      got = await driver.poll()
      if (!got.length) await new Promise((r) => setTimeout(r, 250))
    }
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({ to: ME, from: 'privacy@acme-data.com', messageId: '<reply-2@acme-data.com>', inReplyTo: messageId, spf: 'pass', dkim: 'pass' })

    expect(await driver.poll()).toEqual([])
    expect(await createMailDriver(env()).poll()).toEqual([])

    // Nothing was marked \Seen.
    const c = new ImapFlow({ host: '127.0.0.1', port: imapPort, secure: false, auth: { user: ME, pass: 'pw' }, logger: false, tls: { rejectUnauthorized: false } })
    await c.connect()
    const lock = await c.getMailboxLock('INBOX')
    const flags: string[][] = []
    for await (const m of c.fetch('1:*', { flags: true })) flags.push([...(m.flags ?? [])])
    lock.release()
    await c.logout()
    expect(flags.length).toBe(3)
    expect(flags.flat()).not.toContain('\\Seen')
  }, 60_000)

  it('an answer that arrives before the mailbox was first read is not skipped, also when reading failed at first', async () => {
    const box = 'late@example.org'
    const settings = { ...env(), SELF_MAILBOX: box, IMAP_USER: box, IMAP_STATE_FILE: join(filesDir, 'late.json') }
    const smtp = nodemailer.createTransport({ host: '127.0.0.1', port: smtpPort, secure: false, ignoreTLS: true })
    await smtp.sendMail({ from: 'friend@example.net', to: box, subject: 'old personal mail', text: 'hi' })
    // The mail server notes arrival to the second.
    await new Promise((r) => setTimeout(r, 1100))

    // Sending works and reading does not (a wrong IMAP setting): letters go out, and a broker answers.
    const broken = createMailDriver({ ...settings, IMAP_PORT: '1' })
    await expect(broken.poll()).rejects.toThrow()
    await new Promise((r) => setTimeout(r, 1100))
    await smtp.sendMail({ from: 'privacy@acme-data.com', to: box, subject: 'Re: Deletion request req-0000abcd', text: 'Deleted.', messageId: '<early@acme-data.com>' })

    // The setting is fixed and Sepia is started again.
    const fixed = createMailDriver(settings)
    expect((await fixed.poll()).map((m) => m.messageId)).toEqual(['<early@acme-data.com>'])
    expect(await fixed.poll()).toEqual([])
  }, 60_000)

  it('a search the mail server refuses is an error, not an empty mailbox', async () => {
    const box = 'refused@example.org'
    const driver = createMailDriver({ ...env(), SELF_MAILBOX: box, IMAP_USER: box, IMAP_STATE_FILE: join(filesDir, 'refused.json') })
    await new Promise((r) => setTimeout(r, 1100))
    const smtp = nodemailer.createTransport({ host: '127.0.0.1', port: smtpPort, secure: false, ignoreTLS: true })
    await smtp.sendMail({ from: 'privacy@acme-data.com', to: box, subject: 'Re: Deletion request req-0000abcd', text: 'Deleted.', messageId: '<searched@acme-data.com>' })

    // What imapflow returns, without throwing, when the server answers SEARCH with NO.
    const search = vi.spyOn(ImapFlow.prototype, 'search').mockResolvedValueOnce(false)
    try {
      await expect(driver.poll()).rejects.toThrow('refused to search INBOX')
    } finally {
      search.mockRestore()
    }
    expect((await driver.poll()).map((m) => m.messageId)).toEqual(['<searched@acme-data.com>'])
  }, 60_000)

  it('the login check passes with working settings and names the setting that is wrong', async () => {
    expect(await createMailCheck(env())!()).toEqual([])

    const wrongImapPort = await createMailCheck({ ...env(), IMAP_PORT: '1' })!()
    expect(wrongImapPort).toHaveLength(1)
    expect(wrongImapPort[0]).toMatchObject({ side: 'imap', kind: 'connect' })
    expect(wrongImapPort[0]!.message).toContain('IMAP_HOST 127.0.0.1 on IMAP_PORT 1')

    const wrongSmtpPort = await createMailCheck({ ...env(), SMTP_PORT: '1' })!()
    expect(wrongSmtpPort.map((p) => [p.side, p.kind])).toEqual([['smtp', 'connect']])
    // The password is never part of what is reported.
    expect(JSON.stringify([...wrongImapPort, ...wrongSmtpPort])).not.toContain('pw')
  }, 60_000)
})
