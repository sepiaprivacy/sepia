// The notices are written in the formats real providers send (Gmail's multipart/report, Postfix's as used by Fastmail
// and many others, a delay notice, qmail's plain text), with example names and domains throughout.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseBounce } from '../src/bounce.ts'

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name))

describe('parseBounce', () => {
  it('reads a Gmail-style failure report: which letter, which address, and that it is final', async () => {
    const b = await parseBounce(fixture('bounce-gmail-style.eml'))
    expect(b).toEqual({
      messageIds: ['<aaaaaaaaaaaaaaaaaaaaaaaaaa@example.org>'],
      recipient: 'privacy@gone-broker.example',
      permanent: true,
      detail: '5.1.1 550 5.1.1 <privacy@gone-broker.example>: Recipient address rejected: User unknown',
    })
  })

  it('reads a Postfix-style report whose only link to the letter is the returned headers', async () => {
    const b = await parseBounce(fixture('bounce-postfix-style.eml'))
    expect(b?.messageIds).toEqual(['<bbbbbbbbbbbbbbbbbbbbbbbbbb@example.org>'])
    expect(b?.recipient).toBe('privacy@closed-broker.example')
    expect(b?.permanent).toBe(true)
    expect(b?.detail).toBe('5.4.4 Host or domain name not found. Name service error for name=closed-broker.example type=MX: Host not found')
  })

  it('a delay notice is not a failure yet', async () => {
    const b = await parseBounce(fixture('bounce-delayed.eml'))
    expect(b).toMatchObject({ messageIds: ['<cccccccccccccccccccccccccc@example.org>'], recipient: 'privacy@slow-broker.example', permanent: false })
    expect(b?.detail).toMatch(/^4\.4\.1 /)
  })

  it('reads the older plain-text kind from a mailer-daemon', async () => {
    const b = await parseBounce(fixture('bounce-plain-text.eml'))
    expect(b).toMatchObject({ messageIds: ['<dddddddddddddddddddddddddd@example.org>'], recipient: 'privacy@old-broker.example', permanent: true })
  })

  it('never reports the notice itself as the failed letter', async () => {
    for (const name of ['bounce-gmail-style.eml', 'bounce-postfix-style.eml', 'bounce-delayed.eml', 'bounce-plain-text.eml']) {
      const b = await parseBounce(fixture(name))
      expect(b?.messageIds.some((id) => /mailhost|oldhost/.test(id)), name).toBe(false)
    }
  })

  it('ordinary mail is not a bounce, even when it talks about one or comes from a postmaster', async () => {
    const reply = ['From: Privacy Team <privacy@broker.example>', 'To: jordan.privacy@example.org', 'Subject: Re: Request to delete [req-1a2b3c4d]', 'Message-ID: <r1@broker.example>', 'In-Reply-To: <aaaaaaaaaaaaaaaaaaaaaaaaaa@example.org>', '', 'Your message could not be delivered to the right team, so we forwarded it. Status: 5.1.1 is not relevant here.'].join('\r\n')
    expect(await parseBounce(reply)).toBeNull()
    const notice = ['From: postmaster@mailhost.example', 'To: jordan.privacy@example.org', 'Subject: Your mailbox is almost full', 'Message-ID: <n1@mailhost.example>', '', 'You have used 95% of your storage.'].join('\r\n')
    expect(await parseBounce(notice)).toBeNull()
  })
})
