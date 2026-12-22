// The second copy of inbound mail. Amazon SES writes the original of every message for MAIL_DOMAIN into
// SES_INBOUND_BUCKET before the API hears of it, protected only by Amazon's own storage encryption. The API keeps its
// own copy encrypted with ENCRYPTION_KEY (store.addInbound), so once a message has been handled the original is
// deleted at once: stored, a duplicate, for a mailbox nobody has, or for the mailbox of a deleted account (that mail is
// read into memory by the mail driver, then dropped, and here its original goes too).
//
// An original that is still in the bucket is therefore one the API has not handled (it was down, or handling
// failed and Amazon will deliver the notification again). The bucket's lifecycle rule removes those after
// `inbound_retention_days` (infra/tofu/variables.tf), which is the outer limit.

import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3'

export interface InboundCopies {
  /** Delete the SES original named by this webhook body, if it names one in our inbound bucket. */
  remove(body: unknown): Promise<boolean>
}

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
  return {
    async remove(body) {
      const key = sesObjectOf(body, bucket)
      if (!key) return false
      await del(bucket, key)
      return true
    },
  }
}
