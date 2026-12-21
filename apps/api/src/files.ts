// Local-disk FileStore (FILES_DIR) for raw mail and screenshots. Contents are already encrypted by the store.
// In cloud, createS3Files is used instead when S3_BUCKET is set.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import type { FileStore } from '@brokerhub/db'

export function createLocalFiles(dir: string): FileStore {
  const root = resolve(dir)
  const pathFor = (key: string) => {
    const p = resolve(join(root, key))
    if (!p.startsWith(root + sep)) throw new Error('file key escapes FILES_DIR')
    return p
  }
  return {
    async put(key, data) {
      const p = pathFor(key)
      await mkdir(dirname(p), { recursive: true })
      await writeFile(p, data, { mode: 0o600 })
    },
    async get(key) {
      try {
        return await readFile(pathFor(key))
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
      }
    },
  }
}

/** Cloud FileStore: one object per key in S3_BUCKET, under files/. Contents arrive already encrypted by the store. */
export function createS3Files(bucket: string, region: string): FileStore {
  const client = new S3Client({ region })
  const Key = (key: string) => `files/${key.replace(/^\/+/, '')}`
  return {
    async put(key, data) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: Key(key), Body: data, ServerSideEncryption: 'AES256' }))
    },
    async get(key) {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: Key(key) }))
        return res.Body ? Buffer.from(await res.Body.transformToByteArray()) : null
      } catch (e) {
        if ((e as { name?: string }).name === 'NoSuchKey') return null
        throw e
      }
    },
  }
}
