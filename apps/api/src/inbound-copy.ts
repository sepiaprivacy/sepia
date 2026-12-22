// The second copy of inbound mail. Amazon SES writes the original of every message for MAIL_DOMAIN into
// SES_INBOUND_BUCKET before the API hears of it, protected only by Amazon's own storage encryption. The API keeps its
// own copy encrypted with ENCRYPTION_KEY (store.addInbound), so once a message has been handled the original is
// deleted at once: stored, a duplicate, for a mailbox nobody has, or for the mailbox of a deleted account (that mail is
// read into memory by the mail driver, then dropped, and here its original goes too).
//
// An original that is still in the bucket is therefore one the API has not handled: it was down, or handling failed.
// Amazon delivers the notification again for about an hour (infra/tofu/ses.tf). After that nothing would ever tell
// the API about the message, so `collectUnhandled` (run with the health check, every 10 minutes) reads what is left
// in the bucket straight from there, handles it like any other inbound mail and deletes it. A broker's reply that
// arrived during an outage is picked up when the API is back. The bucket's lifecycle rule
// (`inbound_retention_days`, infra/tofu/variables.tf) is the outer limit for anything that cannot be handled at all.

import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3'
import { parseInbound } from '@sepia/mail'
import { handleInbound } from './inbound.ts'
import type { Deps } from './wiring.ts'

export interface InboundCopies {
  /** Delete the SES original named by this webhook body, if it names one in our inbound bucket. */
  remove(body: unknown): Promise<boolean>
  /** Originals written before `before` that are still there, oldest first. */
  leftBehind(before: number, limit: number): Promise<{ key: string; at: number }[]>
  read(key: string): Promise<Buffer | null>
  removeKey(key: string): Promise<void>
}

/** Amazon's retries last close to an hour. Anything older than this was not delivered and will not be. */
export const UNHANDLED_AFTER_MS = 90 * 60_000
/** SES writes this once when the receipt rule is created. It is not mail. */
const SETUP_OBJECT = 'AMAZON_SES_SETUP_NOTIFICATION'

/** The S3 object an SES "Received" notification points at, when it is in `bucket`. */
export function sesObjectOf(body: unknown, bucket: string): string | null {
  const envelope = body as { Type?: unknown; Message?: unknown } | null
  if (!envelope || envelope.Type !== 'Notification' || typeof envelope.Message !== 'string') return null
  try {
    const action = (JSON.parse(envelope.Message) as { receipt?: { action?: { type?: unknown; bucketName?: unknown; objectKey?: unknown } } }).receipt?.action
    return action?.type === 'S3' && action.bucketName === bucket && typeof action.objectKey === 'string' && action.objectKey ? action.objectKey : null
  } catch {
    return null
  }
}

/** null unless mail arrives through SES (MAIL_DRIVER=ses with SES_INBOUND_BUCKET). */
export function createInboundCopies(raw: NodeJS.ProcessEnv, deleteObject?: (bucket: string, key: string) => Promise<void>): InboundCopies | null {
  const bucket = raw.SES_INBOUND_BUCKET?.trim()
  if ((raw.MAIL_DRIVER ?? '').trim().toLowerCase() !== 'ses' || !bucket) return null
  let s3: S3Client | undefined
  const del =
    deleteObject ??
    (async (Bucket: string, Key: string) => {
      s3 ??= new S3Client({ region: raw.AWS_REGION || 'us-east-1' })
      await s3.send(new DeleteObjectCommand({ Bucket, Key }))
    })
  const client = () => (s3 ??= new S3Client({ region: raw.AWS_REGION || 'us-east-1' }))
  return {
    async remove(body) {
      const key = sesObjectOf(body, bucket)
      if (!key) return false
      await del(bucket, key)
      return true
    },
    async leftBehind(before, limit) {
      const out: { key: string; at: number }[] = []
      let ContinuationToken: string | undefined
      do {
        const page = await client().send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken }))
        for (const o of page.Contents ?? []) {
          const at = o.LastModified?.getTime()
          if (o.Key && at !== undefined && at < before) out.push({ key: o.Key, at })
        }
        ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
      } while (ContinuationToken && out.length < 10_000)
      return out.sort((a, b) => a.at - b.at).slice(0, limit)
    },
    async read(key) {
      try {
        const res = await client().send(new GetObjectCommand({ Bucket: bucket, Key: key }))
        return res.Body ? Buffer.from(await res.Body.transformToByteArray()) : null
      } catch (e) {
        if ((e as { name?: string }).name === 'NoSuchKey') return null
        throw e
      }
    },
    removeKey: (key) => del(bucket, key),
  }
}

/**
 * Handle the inbound mail Amazon stopped trying to deliver. Each message goes through the same pipeline as a
 * delivered one (`handleInbound`: mailbox lookup, the sender check, storage under our key, an agent turn). Who sent
 * it is judged from the Authentication-Results header SES puts on top of the stored message, the way the IMAP driver
 * does it: aligned with the visible sender, top-most header only. One message that cannot be handled is logged and
 * left for the next run; it does not stop the others.
 */
export async function collectUnhandled(deps: Deps, now = Date.now(), limit = 50): Promise<{ found: number; handled: number }> {
  const copies = deps.inboundCopies
  if (!copies) return { found: 0, handled: 0 }
  const domain = deps.env.mailDomain.toLowerCase()
  const left = await copies.leftBehind(now - UNHANDLED_AFTER_MS, limit)
  let handled = 0
  for (const { key, at } of left) {
    try {
      const raw = key.endsWith(SETUP_OBJECT) ? null : await copies.read(key)
      if (raw) {
        const mail = await parseInbound(raw, { isOurs: (a) => a.toLowerCase().endsWith(`@${domain}`), receivedAt: at, auth: 'authentication-results' })
        await handleInbound(deps, mail)
      }
      await copies.removeKey(key)
      handled++
    } catch (err) {
      deps.log.error('inbound mail left in the bucket could not be handled', { err })
    }
  }
  if (left.length) deps.log.warn('inbound mail the webhook never delivered was collected from the bucket', { found: left.length, handled })
  return { found: left.length, handled }
}
