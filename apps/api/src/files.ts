// Local-disk FileStore (FILES_DIR) for raw mail and screenshots. Contents are already encrypted by the store.
// In cloud, createS3Files is used instead when S3_BUCKET is set.

import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { DeleteObjectsCommand, GetObjectCommand, ListObjectVersionsCommand, PutObjectCommand, S3Client, type ObjectIdentifier } from '@aws-sdk/client-s3'
import type { FileStore } from '@sepia/db'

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
    async delete(key) {
      await rm(pathFor(key), { force: true })
    },
    async deletePrefix(prefix) {
      // Only whole folders (`raw/<profile>/`): a key prefix that is not a folder would need a scan, and nothing uses one.
      if (!prefix.endsWith('/')) throw new Error('deletePrefix: prefix must end with /')
      const dir = pathFor(prefix.slice(0, -1))
      let n = 0
      try {
        n = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((d) => d.isFile()).length
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0
        throw e
      }
      await rm(dir, { recursive: true, force: true })
      return n
    },
  }
}

/** Cloud FileStore: one object per key in S3_BUCKET, under files/. Contents arrive already encrypted by the store. */
export function createS3Files(bucket: string, region: string): FileStore {
  const client = new S3Client({ region })
  const Key = (key: string) => `files/${key.replace(/^\/+/, '')}`
  /**
   * The files bucket is versioned, so a plain delete would only add a delete marker and keep the data for 30 days
   * as a noncurrent version. This removes every version and delete marker of the matching keys, which is permanent.
   * Needs s3:ListBucketVersions on the bucket and s3:DeleteObjectVersion on files/* (infra/tofu/iam.tf).
   * Returns how many object versions it removed.
   */
  async function deleteVersions(Prefix: string, match: (key: string) => boolean): Promise<number> {
    let n = 0
    let KeyMarker: string | undefined
    let VersionIdMarker: string | undefined
    do {
      const page = await client.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix, KeyMarker, VersionIdMarker }))
      const ids: ObjectIdentifier[] = [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]
        .filter((v) => v.Key && match(v.Key))
        .map((v) => ({ Key: v.Key!, ...(v.VersionId ? { VersionId: v.VersionId } : {}) }))
      n += (page.Versions ?? []).filter((v) => v.Key && match(v.Key)).length
      for (let i = 0; i < ids.length; i += 1000) {
        const res = await client.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: ids.slice(i, i + 1000), Quiet: true } }))
        if (res.Errors?.length) throw new Error(`S3 delete failed for ${res.Errors.length} objects (${res.Errors[0]?.Code})`)
      }
      KeyMarker = page.IsTruncated ? page.NextKeyMarker : undefined
      VersionIdMarker = page.IsTruncated ? page.NextVersionIdMarker : undefined
    } while (KeyMarker)
    return n
  }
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
    /** One file, every version of it (see deletePrefix for why versions matter). */
    async delete(key) {
      const exact = Key(key)
      await deleteVersions(exact, (k) => k === exact)
    },
    async deletePrefix(prefix) {
      if (!prefix.endsWith('/') || prefix.replace(/^\/+/, '').length < 3) throw new Error('deletePrefix: prefix must be a folder')
      const Prefix = Key(prefix)
      return deleteVersions(Prefix, (k) => k.startsWith(Prefix))
    },
  }
}
