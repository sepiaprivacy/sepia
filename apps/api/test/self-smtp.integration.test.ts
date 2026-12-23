// Self mode end to end with the real own-mailbox driver (SMTP out, IMAP in) against a throwaway mail server
// (GreenMail in Docker, the image packages/mail already tests with). The other self-mode tests use an in-memory mail
// stub, which is how a confirmation email the real driver refuses once went unnoticed. Needs DATABASE_URL and Docker.

import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Me } from '@sepia/contracts'
import { createMailCheck, createMailDriver } from '@sepia/mail'
import { checkMailbox } from '../src/mail-health.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const IMAGE = 'greenmail/standalone:2.1.16'
const NAME = `sepia-api-greenmail-test-${randomBytes(3).toString('hex')}`
const SELF = 'jordan.privacy@example.org'
const OTHER = 'jordan.old@example.org'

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

function hostPort(containerPort: string): number {
  const out = execFileSync('docker', ['port', NAME, containerPort], { encoding: 'utf8' }).trim().split('\n')[0]!
  return Number(out.slice(out.lastIndexOf(':') + 1))
}

describe.skipIf(!DATABASE_URL || !dockerAvailable())('self mode with a real mailbox (GreenMail)', () => {
  let h: Harness
  let stateDir = ''
  let mailEnv: Record<string, string> = {}

  beforeAll(async () => {
    stateDir = mkdtempSync(join(tmpdir(), 'sepia-self-smtp-'))
    execFileSync('docker', ['run', '-d', '--name', NAME, '-e', 'GREENMAIL_OPTS=-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.auth.disabled', '-p', '127.0.0.1::3025', '-p', '127.0.0.1::3143', IMAGE], { stdio: 'ignore', timeout: 180_000 })
    mailEnv = {
      MAIL_DRIVER: 'smtp',
      SELF_MAILBOX: SELF,
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(hostPort('3025/tcp')),
      SMTP_SECURE: 'false',
      IMAP_HOST: '127.0.0.1',
      IMAP_PORT: String(hostPort('3143/tcp')),
      IMAP_SECURE: 'false',
      IMAP_USER: SELF,
      IMAP_PASS: 'pw',
      IMAP_STATE_FILE: join(stateDir, 'self.json'),
    }
    // Wait until the mailbox accepts a login both ways.
    const check = createMailCheck(mailEnv)!
    for (let i = 0; i < 120 && (await check()).length; i++) await new Promise((r) => setTimeout(r, 500))
    h = await setup('self', { env: mailEnv, realMail: createMailDriver(mailEnv), mailCheck: check })
  }, 300_000)

  afterAll(async () => {
    await h?.close()
    try {
      execFileSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' })
    } catch {}
    rmSync(stateDir, { recursive: true, force: true })
  })

  it('the mailbox check passes and health says so', async () => {
    await checkMailbox(h.deps)
    expect((await h.call('GET', '/api/health')).json.mail).toMatchObject({ ok: true, problems: [] })
  })

  it('onboards through a confirmation email that really goes out from the own mailbox and really comes back', async () => {
    let me = (await h.call<Me>('POST', '/api/onboarding/profile', { legalName: 'Jordan Lee', jurisdiction: 'us-ca' })).json
    // No address is required to go on (which ones letters list is the person's choice), so setup is past emails.
    expect(me.customer?.onboardingStep).not.toBe('profile')

    const added = await h.call<Me>('POST', '/api/onboarding/emails', { address: OTHER })
    expect(added.status).toBe(200)
    expect(added.json.customer?.knownEmails).toEqual([{ address: OTHER, letters: true, verifiedAt: null }])

    // Read the other address's inbox the way a person would: over IMAP.
    const inbox = createMailDriver({ ...mailEnv, SELF_MAILBOX: OTHER, IMAP_USER: OTHER, IMAP_BACKFILL_DAYS: '1', IMAP_STATE_FILE: join(stateDir, 'other.json') })
    let mails: Awaited<ReturnType<typeof inbox.poll>> = []
    for (let i = 0; i < 40 && !mails.length; i++) {
      mails = await inbox.poll()
      if (!mails.length) await new Promise((r) => setTimeout(r, 250))
    }
    expect(mails).toHaveLength(1)
    expect(mails[0]).toMatchObject({ from: SELF, subject: 'Confirm this address for Sepia Privacy' })
    const link = mails[0]!.text.match(/https?:\/\/\S+/)![0]

    const res = await h.app.request(link)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('http://localhost:8081/email-confirmed?status=ok')

    me = (await h.call<Me>('GET', '/api/me')).json
    expect(me.customer?.knownEmails[0]?.verifiedAt).toEqual(expect.any(Number))
    expect(me.customer?.mailbox).toBe(SELF)
    expect(me.customer?.onboardingStep).toBe('approve')
  }, 60_000)

  it('says what to fix when the mailbox cannot send, instead of a bare server error', async () => {
    const broken = createMailDriver({ ...mailEnv, SMTP_PORT: '1' })
    const send = h.deps.mail.send
    h.deps.mail.send = (mail) => broken.send(mail)
    try {
      const res = await h.call('POST', '/api/onboarding/emails', { address: 'third@example.org' })
      expect(res.status).toBe(409)
      expect(res.json.error).toMatch(/could not send the confirmation email from your mailbox.*SMTP settings/i)
    } finally {
      h.deps.mail.send = send
    }
  }, 60_000)
})
