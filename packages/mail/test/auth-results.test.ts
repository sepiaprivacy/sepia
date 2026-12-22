import { describe, expect, it } from 'vitest'
import { parseAuthenticationResults, verdictsFromAuthenticationResults } from '../src/auth-results.ts'
import { parseInbound } from '../src/parse.ts'

const body = (from: string) =>
  [`From: Acme Privacy <${from}>`, 'To: jordan@example.com', 'Subject: Re: Deletion request req-0000abcd', 'Message-ID: <reply-1@acme-data.com>', 'In-Reply-To: <letter-1@mail.example>', 'References: <letter-0@mail.example> <letter-1@mail.example>', 'Date: Mon, 21 Dec 2026 10:00:00 +0000', 'Content-Type: text/plain; charset=utf-8', '', 'We have deleted your data.', ''].join('\r\n')

async function verdicts(top: string[], from = 'privacy@acme-data.com', lower: string[] = []) {
  const raw = [...top, ...lower, body(from)].join('\r\n')
  const m = await parseInbound(raw, { auth: 'authentication-results' })
  return { spf: m.spf, dkim: m.dkim }
}

const GMAIL = [
  'Delivered-To: jordan@example.com',
  'Received: by 2002:a05:6a10:1234 with SMTP id abc; Mon, 21 Dec 2026 02:00:01 -0800 (PST)',
  'ARC-Authentication-Results: i=1; mx.google.com; dkim=pass header.i=@evil.example; spf=pass smtp.mailfrom=evil.example',
  'Return-Path: <bounce@acme-data.com>',
  'Received: from mail.acme-data.com (mail.acme-data.com. [192.0.2.10]) by mx.google.com with ESMTPS id x; Mon, 21 Dec 2026 02:00:00 -0800 (PST)',
  'Received-SPF: pass (google.com: domain of bounce@acme-data.com designates 192.0.2.10 as permitted sender) client-ip=192.0.2.10;',
  'Authentication-Results: mx.google.com;\r\n       dkim=pass header.i=@acme-data.com header.s=s1 header.b=AbCdEf12;\r\n       spf=pass (google.com: domain of bounce@acme-data.com designates 192.0.2.10 as permitted sender) smtp.mailfrom=bounce@acme-data.com;\r\n       dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=acme-data.com',
]

const FASTMAIL = [
  'Return-Path: <bounces+123@em.acme-data.com>',
  'Received: from compute1.internal (compute1.nyi.internal [10.202.2.41]) by sloti1 (Cyrus) with LMTPA; Mon, 21 Dec 2026 05:00:01 -0500',
  'X-Spam-score: 0.0',
  'Authentication-Results: mx4.messagingengine.com;\r\n    dkim=pass (2048-bit rsa key sha256) header.d=acme-data.com header.i=@acme-data.com header.b=XyZ header.a=rsa-sha256 header.s=s1 x-bits=2048;\r\n    dkim=pass (2048-bit rsa key sha256) header.d=sendgrid.info header.i=@sendgrid.info header.b=QwE header.a=rsa-sha256 header.s=smtpapi x-bits=2048;\r\n    dmarc=pass policy.published-domain-policy=reject policy.applied-disposition=none policy.evaluated-disposition=none (p=reject,d=none,d.eval=none) policy.policy-from=p header.from=acme-data.com;\r\n    iprev=pass smtp.remote-ip=192.0.2.20 (o1.em.acme-data.com);\r\n    spf=pass smtp.mailfrom=bounces+123@em.acme-data.com smtp.helo=o1.em.acme-data.com',
]

const PROTON = [
  'Return-Path: <privacy@acme-data.com>',
  'X-Original-To: jordan@proton.me',
  'Delivered-To: jordan@proton.me',
  'Authentication-Results: mail.protonmail.ch; dkim=pass (Good 2048 bit\r\n    rsa-sha256 signature) header.d=acme-data.com header.i=@acme-data.com\r\n    header.a=rsa-sha256',
  'Authentication-Results: mail.protonmail.ch; dmarc=pass (p=reject dis=none)\r\n header.from=acme-data.com',
  'Authentication-Results: mail.protonmail.ch; spf=pass smtp.mailfrom=acme-data.com',
  'Authentication-Results: mail.protonmail.ch; arc=none smtp.remote-ip=192.0.2.10',
  'Received: from mail.acme-data.com (mail.acme-data.com [192.0.2.10]) by mailin.protonmail.ch; Mon, 21 Dec 2026 10:00:00 +0000 (UTC)',
]

const ICLOUD = [
  'Return-Path: <bounce@acme-data.com>',
  'Authentication-Results: bimi.icloud.com; bimi=skipped reason="insufficient dmarc"',
  'Authentication-Results: dmarc.icloud.com; dmarc=pass header.from=acme-data.com',
  'Authentication-Results: dkim-verifier.icloud.com;\r\n\tdkim=pass (2048-bit key) header.d=acme-data.com header.i=@acme-data.com header.b=Zm9v',
  'Authentication-Results: spf.icloud.com; spf=pass (spf.icloud.com: domain of bounce@acme-data.com designates 192.0.2.10 as permitted sender) smtp.mailfrom=bounce@acme-data.com',
  'Received-SPF: pass (spf.icloud.com: domain of bounce@acme-data.com designates 192.0.2.10 as permitted sender) receiver=spf.icloud.com; client-ip=192.0.2.10; helo=mail.acme-data.com; envelope-from=bounce@acme-data.com',
  'Received: from mail.acme-data.com by p00-icloudmta-asmtp-us-west-1a-10-percent-1 (mx.icloud.com) with ESMTPS; Mon, 21 Dec 2026 10:00:00 +0000 (UTC)',
]

const OUTLOOK = [
  'Received: from BN8NAM12HT123.eop-nam12.prod.protection.outlook.com (2603:10b6:208::1) by SA1P222MB0123.NAMP222.PROD.OUTLOOK.COM with HTTPS; Mon, 21 Dec 2026 10:00:01 +0000',
  'Authentication-Results: spf=pass (sender IP is 192.0.2.10)\r\n smtp.mailfrom=acme-data.com; dkim=pass (signature was verified)\r\n header.d=acme-data.com;dmarc=pass action=none\r\n header.from=acme-data.com;compauth=pass reason=100',
  'Received-SPF: Pass (protection.outlook.com: domain of acme-data.com designates 192.0.2.10 as permitted sender) receiver=protection.outlook.com; client-ip=192.0.2.10; helo=mail.acme-data.com; pr=C',
]

describe('Authentication-Results by provider', () => {
  it('Gmail (header.i only, comments with semicolons, ARC ignored)', async () => {
    expect(await verdicts(GMAIL)).toEqual({ spf: 'pass', dkim: 'pass' })
  })
  it('Fastmail (several DKIM signatures, ESP subdomain envelope)', async () => {
    expect(await verdicts(FASTMAIL)).toEqual({ spf: 'pass', dkim: 'pass' })
  })
  it('Proton (one header per method, same authserv-id)', async () => {
    expect(await verdicts(PROTON)).toEqual({ spf: 'pass', dkim: 'pass' })
  })
  it('iCloud (one header per method, different authserv-ids on icloud.com)', async () => {
    expect(await verdicts(ICLOUD)).toEqual({ spf: 'pass', dkim: 'pass' })
  })
  it('Outlook (no authserv-id, no spaces after semicolons)', async () => {
    expect(await verdicts(OUTLOOK)).toEqual({ spf: 'pass', dkim: 'pass' })
    expect(parseAuthenticationResults(OUTLOOK[1]!.slice('Authentication-Results:'.length)).authservId).toBe('')
  })
})

describe('Authentication-Results trust rules', () => {
  it('reports unknown when there is no header', async () => {
    expect(await verdicts([])).toEqual({ spf: 'unknown', dkim: 'unknown' })
  })

  it('uses the top-most header and ignores lower, sender-written ones', async () => {
    const top = ['Authentication-Results: mx.google.com; spf=fail smtp.mailfrom=acme-data.com; dkim=none']
    const forged = ['X-Something: separator', 'Authentication-Results: mx.google.com; spf=pass smtp.mailfrom=acme-data.com; dkim=pass header.d=acme-data.com']
    expect(await verdicts(top, 'privacy@acme-data.com', forged)).toEqual({ spf: 'fail', dkim: 'none' })
  })

  it('lets fail win when an adjacent header with the same authserv-id claims pass', async () => {
    const top = ['Authentication-Results: mx.google.com; spf=softfail smtp.mailfrom=acme-data.com; dkim=fail header.d=acme-data.com']
    const forged = ['Authentication-Results: mx.google.com; spf=pass smtp.mailfrom=acme-data.com; dkim=pass header.d=acme-data.com']
    expect(await verdicts(top, 'privacy@acme-data.com', forged)).toEqual({ spf: 'fail', dkim: 'fail' })
  })

  it('does not count a pass for a domain other than From (spoofed From with the attacker own SPF/DKIM)', async () => {
    const top = ['Authentication-Results: mx.google.com; dkim=pass header.i=@evil.example; spf=pass smtp.mailfrom=bounce@evil.example; dmarc=fail (p=NONE) header.from=acme-data.com']
    expect(await verdicts(top)).toEqual({ spf: 'none', dkim: 'none' })
  })

  it('accepts subdomain alignment and two-level public suffixes', () => {
    const v = verdictsFromAuthenticationResults([{ value: 'mx.example; spf=pass smtp.mailfrom=b@mail.acme.co.uk; dkim=pass header.d=acme.co.uk', index: 0 }], 'acme.co.uk')
    expect(v).toMatchObject({ spf: 'pass', dkim: 'pass' })
    const w = verdictsFromAuthenticationResults([{ value: 'mx.example; dkim=pass header.d=other.co.uk', index: 0 }], 'acme.co.uk')
    expect(w.dkim).toBe('none')
  })

  it('downgrades passes when the provider says dmarc=fail', () => {
    const v = verdictsFromAuthenticationResults([{ value: 'mx.example; spf=pass smtp.mailfrom=acme-data.com; dkim=pass header.d=acme-data.com; dmarc=fail header.from=acme-data.com', index: 0 }], 'acme-data.com')
    expect(v).toMatchObject({ spf: 'none', dkim: 'none' })
  })
})

describe('parseInbound', () => {
  it('keeps threading headers, raw source and text', async () => {
    const raw = [...GMAIL, body('privacy@acme-data.com')].join('\r\n')
    const m = await parseInbound(raw, { auth: 'authentication-results', receivedAt: 123 })
    expect(m).toMatchObject({
      to: 'jordan@example.com',
      from: 'privacy@acme-data.com',
      subject: 'Re: Deletion request req-0000abcd',
      messageId: '<reply-1@acme-data.com>',
      inReplyTo: '<letter-1@mail.example>',
      references: ['<letter-0@mail.example>', '<letter-1@mail.example>'],
      receivedAt: 123,
      raw,
    })
    expect(m.text.trim()).toBe('We have deleted your data.')
    expect(m.html).toBeUndefined()
  })

  it('derives text from HTML-only mail and keeps the HTML', async () => {
    const raw = ['From: a@acme-data.com', 'To: x@mail.example', 'Subject: hi', 'Content-Type: text/html; charset=utf-8', '', '<p>Hello <b>there</b></p>'].join('\r\n')
    const m = await parseInbound(raw, { auth: { spf: 'none', dkim: 'none' } })
    expect(m.text).toContain('Hello')
    expect(m.html).toContain('<b>there</b>')
    expect(m.messageId).toMatch(/^<sha256-[0-9a-f]{32}@missing-message-id>$/)
  })

  it('keeps the Reply-To address and names attachments without opening them', async () => {
    const raw = [
      'From: Acme Support <noreply@acme-data.com>',
      'Reply-To: Case 771 <case-771@tickets.acme-data.com>',
      'To: x@mail.example',
      'Subject: Your request',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b1"',
      '',
      '--b1',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Please see the attached letter.',
      '--b1',
      'Content-Type: application/pdf; name="response.pdf"',
      'Content-Disposition: attachment; filename="response.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      'JVBERi0xLjQK',
      '--b1--',
      '',
    ].join('\r\n')
    const m = await parseInbound(raw, { auth: { spf: 'pass', dkim: 'pass' } })
    expect(m).toMatchObject({ from: 'noreply@acme-data.com', replyTo: 'case-771@tickets.acme-data.com', attachments: ['response.pdf'] })
    expect(m.text.trim()).toBe('Please see the attached letter.')
    // A Reply-To that only repeats From, or no attachment, adds nothing.
    const plain = await parseInbound(['From: a@acme-data.com', 'Reply-To: a@acme-data.com', 'To: x@mail.example', 'Subject: hi', '', 'Hello'].join('\r\n'), { auth: { spf: 'none', dkim: 'none' } })
    expect(plain.replyTo).toBeUndefined()
    expect(plain.attachments).toBeUndefined()
  })
})
