// Live check against the real Postmark API. Skipped unless POSTMARK_LIVE_TEST=1.
//
//   POSTMARK_LIVE_TEST=1 POSTMARK_SERVER_TOKEN=... MAIL_DOMAIN=mail.sepiaprivacy.com \
//     POSTMARK_LIVE_FROM=live-test@mail.sepiaprivacy.com pnpm vitest run packages/mail/test/postmark.live.test.ts
//
// Sends one plain-text letter to Postmark's black hole (accepted, never delivered; POSTMARK_LIVE_TO overrides it),
// finds it by our metadata, and reads the raw message as Postmark sent it, to prove that Postmark kept our
// Message-ID, threading headers and plain-text body. Run it once before switching production (docs/deploy.md).

import { describe, expect, it } from 'vitest'
import { createMailDriver } from '../src/index.ts'
import { META_MESSAGE_ID, POSTMARK_API_URL } from '../src/postmark.ts'

const env = process.env
const enabled = env.POSTMARK_LIVE_TEST === '1' && !!env.POSTMARK_SERVER_TOKEN && !!env.MAIL_DOMAIN

describe.skipIf(!enabled)('postmark live', () => {
  it('keeps our Message-ID and threading headers on a real send', { timeout: 120_000 }, async () => {
    const token = env.POSTMARK_SERVER_TOKEN!
    const from = env.POSTMARK_LIVE_FROM || `live-test@${env.MAIL_DOMAIN}`
    const to = env.POSTMARK_LIVE_TO || 'test@blackhole.postmarkapp.com'
    const driver = createMailDriver({ ...env, MAIL_DRIVER: 'mailpit', MAIL_OUTBOUND_DRIVER: 'postmark', MAIL_REDIRECT_TO: '' })
    const parent = `<live-parent-${Date.now()}@${env.MAIL_DOMAIN}>`
    const { messageId } = await driver.send({ from: `Sepia live test <${from}>`, to, subject: `Postmark live test ${new Date().toISOString()}`, text: 'Plain text only.\n', inReplyTo: parent, references: [parent] })

    const api = (path: string) => fetch(`${POSTMARK_API_URL}${path}`, { headers: { accept: 'application/json', 'x-postmark-server-token': token } })
    let postmarkId: string | undefined
    for (let i = 0; i < 20 && !postmarkId; i++) {
      const res = await api(`/messages/outbound?count=1&offset=0&metadata_${META_MESSAGE_ID}=${encodeURIComponent(messageId)}`)
      const json = (await res.json()) as { Messages?: { MessageID: string }[] }
      postmarkId = json.Messages?.[0]?.MessageID
      if (!postmarkId) await new Promise((r) => setTimeout(r, 3000))
    }
    expect(postmarkId, 'message not found in Postmark activity').toBeTruthy()

    // The raw dump can lag the activity entry by a few seconds: wait until it has a body.
    let raw = ''
    for (let i = 0; i < 20 && !raw; i++) {
      const dump = (await (await api(`/messages/outbound/${postmarkId}/dump`)).json()) as { Body?: string }
      raw = dump.Body ?? ''
      if (!raw) await new Promise((r) => setTimeout(r, 3000))
    }
    const header = (name: string) => raw.match(new RegExp(`^${name}:\\s*(.+(?:\\r?\\n[ \\t].+)*)`, 'im'))?.[1]?.replace(/\s+/g, ' ').trim()
    expect(header('Message-ID')).toBe(messageId)
    expect(header('In-Reply-To')).toBe(parent)
    expect(header('References')).toContain(parent)
    expect(raw).not.toMatch(/text\/html/i)
    console.log(`postmark live: ${messageId} kept (Postmark id ${postmarkId})`)
  })
})
