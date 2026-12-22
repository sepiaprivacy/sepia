// Against a real Mailpit in Docker (axllent/mailpit:v1.34.1, released 2026-11-30). Skipped when Docker is not
// available. The container uses random host ports so it never collides with a dev Mailpit on 1025/8025.

import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import nodemailer from 'nodemailer'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMailDriver } from '../src/index.ts'

const IMAGE = 'axllent/mailpit:v1.34.1'
const NAME = `bh-mailpit-test-${randomBytes(3).toString('hex')}`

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
let apiUrl = ''

function hostPort(container: string): number {
  const out = execFileSync('docker', ['port', NAME, container], { encoding: 'utf8' }).trim().split('\n')[0]!
  return Number(out.slice(out.lastIndexOf(':') + 1))
}

describe.skipIf(!hasDocker)('mailpit driver against a real Mailpit', () => {
  beforeAll(async () => {
    execFileSync('docker', ['run', '-d', '--name', NAME, '-p', '127.0.0.1::1025', '-p', '127.0.0.1::8025', IMAGE], { stdio: 'ignore', timeout: 120_000 })
    smtpPort = hostPort('1025/tcp')
    apiUrl = `http://127.0.0.1:${hostPort('8025/tcp')}`
    for (let i = 0; i < 60; i++) {
      try {
        if ((await fetch(`${apiUrl}/api/v1/info`)).ok) return
      } catch {}
      await new Promise((r) => setTimeout(r, 250))
    }
    throw new Error('Mailpit did not start')
  }, 150_000)

  afterAll(() => {
    try {
      execFileSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' })
    } catch {}
  })

  const env = () => ({ MAIL_DRIVER: 'mailpit', MAIL_DOMAIN: 'mail.localhost', MAILPIT_SMTP_HOST: '127.0.0.1', MAILPIT_SMTP_PORT: String(smtpPort), MAILPIT_API_URL: apiUrl })

  it('sends a letter, then returns the broker reply exactly once', async () => {
    const driver = createMailDriver(env())
    const mailbox = await driver.provisionMailbox('Jordan Lee')
    expect(mailbox).toMatch(/^jordan\.lee\.[a-z2-7]{4}@mail\.localhost$/)

    const { messageId } = await driver.send({ from: `Jordan Lee <${mailbox}>`, to: 'privacy@acme-data.com', subject: 'Deletion request req-0000abcd', text: 'Please delete my personal information.' })
    expect(messageId).toMatch(/^<[a-z2-7]{26}@mail\.localhost>$/)

    // The letter is in Mailpit with our Message-ID, as plain text, but it is ours, so poll() skips it.
    const list = (await (await fetch(`${apiUrl}/api/v1/messages`)).json()) as { messages: { ID: string; MessageID: string }[] }
    const letter = list.messages.find((m) => `<${m.MessageID}>` === messageId)
    expect(letter).toBeDefined()
    const letterRaw = await (await fetch(`${apiUrl}/api/v1/message/${letter!.ID}/raw`)).text()
    expect(letterRaw).toMatch(/^Content-Type: text\/plain/m)
    expect(await driver.poll()).toEqual([])

    // The broker replies.
    const broker = nodemailer.createTransport({ host: '127.0.0.1', port: smtpPort, secure: false, ignoreTLS: true })
    await broker.sendMail({ from: 'Acme Privacy <privacy@acme-data.com>', to: mailbox, subject: 'Re: Deletion request req-0000abcd', text: 'We have deleted your data.', inReplyTo: messageId, references: [messageId], messageId: '<reply-1@acme-data.com>' })
    // Unrelated mail for someone else's domain is ignored.
    await broker.sendMail({ from: 'x@acme-data.com', to: 'someone@elsewhere.example', subject: 'nope', text: 'nope' })

    const got = await driver.poll()
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({
      to: mailbox,
      from: 'privacy@acme-data.com',
      subject: 'Re: Deletion request req-0000abcd',
      messageId: '<reply-1@acme-data.com>',
      inReplyTo: messageId,
      references: [messageId],
      spf: 'pass',
      dkim: 'pass',
    })
    expect(got[0]!.text.trim()).toBe('We have deleted your data.')
    expect(got[0]!.raw).toContain('Message-ID: <reply-1@acme-data.com>')
    expect(got[0]!.receivedAt).toBeGreaterThan(Date.now() - 60_000)

    // Exactly once: not again from this driver, nor from a fresh one (a restarted process).
    expect(await driver.poll()).toEqual([])
    expect(await createMailDriver(env()).poll()).toEqual([])
  }, 30_000)

  it('redirects every letter on staging', async () => {
    const driver = createMailDriver({ ...env(), MAIL_REDIRECT_TO: 'staging@team.example' })
    const mailbox = await driver.provisionMailbox('Sam')
    const { messageId } = await driver.send({ from: mailbox, to: 'privacy@acme-data.com', subject: 'Deletion request', text: 'Hi' })
    const list = (await (await fetch(`${apiUrl}/api/v1/messages`)).json()) as { messages: { ID: string; MessageID: string; To: { Address: string }[] }[] }
    const m = list.messages.find((x) => `<${x.MessageID}>` === messageId)!
    expect(m.To.map((t) => t.Address)).toEqual(['staging@team.example'])
    const raw = await (await fetch(`${apiUrl}/api/v1/message/${m.ID}/raw`)).text()
    expect(raw).toMatch(/^X-Original-To: privacy@acme-data\.com$/m)
    expect(raw).toMatch(/for <staging@team\.example>/)
  }, 30_000)
})
