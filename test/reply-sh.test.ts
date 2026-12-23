// scripts/reply.sh is how a developer sees a broker's answer arrive in dev mode. It has no sign-in to offer the API, so
// it answers through Mailpit, where the letters are. These tests run the real script against a stand-in Mailpit.

import { spawn } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ROOT } from './env-scan.ts'

const REF = 'req-1234567890abcdef'
const SUBJECT = 'CCPA deletion and opt-out request: Jordan "JT" Testperson [' + REF + ']'
/** Newest first, as Mailpit lists them, with fields in Mailpit's order: a reply faked earlier, then the letter it answered. */
const MESSAGES = [
  { ID: 'b2', MessageID: 'earlier@broker.example', Read: false, From: { Name: '', Address: 'privacy@broker.example' }, To: [{ Name: '', Address: 'm1@mail.localhost' }], Cc: null, Bcc: null, ReplyTo: null, Subject: `Re: ${SUBJECT}`, Created: '2026-12-23T00:00:01Z', Tags: [], Size: 1, Attachments: 0, Snippet: '' },
  { ID: 'a1', MessageID: 'letter-1@mail.localhost', Read: false, From: { Name: '', Address: 'm1@mail.localhost' }, To: [{ Name: '', Address: 'privacy@broker.example' }], Cc: null, Bcc: null, ReplyTo: null, Subject: SUBJECT, Created: '2026-12-23T00:00:00Z', Tags: [], Size: 1, Attachments: 0, Snippet: 'To the privacy team' },
]

describe('scripts/reply.sh', () => {
  let server: Server | null = null
  afterEach(() => server?.close())

  async function run(args: string[], messages: unknown[] = MESSAGES) {
    const sent: { path: string; body: Record<string, unknown> }[] = []
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        if (req.method === 'POST') sent.push({ path: req.url!, body: JSON.parse(body) })
        else expect(decodeURIComponent(req.url!)).toContain(`subject:"${REF}"`)
        res.end(JSON.stringify(req.method === 'POST' ? { ID: 'c3' } : { total: messages.length, messages }))
      })
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
    const child = spawn('bash', [join(ROOT, 'scripts/reply.sh'), ...args], { env: { ...process.env, MAILPIT_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    const code = await new Promise<number | null>((r) => child.on('close', r))
    return { code, out, sent }
  }

  it("answers the letter as the broker would: its address, the customer's mailbox, on the letter's own thread", async () => {
    const { code, sent } = await run([REF, 'We have "deleted" it.\nAll of it.'])
    expect(code).toBe(0)
    expect(sent).toEqual([
      {
        path: '/api/v1/send',
        body: { From: { Email: 'privacy@broker.example' }, To: [{ Email: 'm1@mail.localhost' }], Subject: `Re: ${SUBJECT}`, Text: 'We have "deleted" it.\nAll of it.', Headers: { 'In-Reply-To': '<letter-1@mail.localhost>', References: '<letter-1@mail.localhost>' } },
      },
    ])
  })

  it('can answer from another address, to see a sender held for the operator', async () => {
    const { sent } = await run([REF, 'Deleted.', 'desk@helpdesk.example'])
    expect(sent[0]!.body.From).toEqual({ Email: 'desk@helpdesk.example' })
  })

  it('says so when there is no such letter, and sends nothing', async () => {
    const { code, out, sent } = await run([REF, 'Deleted.'], [])
    expect(code).toBe(1)
    expect(out).toContain(`No letter with the reference ${REF}`)
    expect(sent).toEqual([])
  })
})
