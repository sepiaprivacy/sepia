// Local-disk FileStore (FILES_DIR) for raw mail and screenshots. Contents are already encrypted by the store.
// INTEGRATION: in cloud, swap for an S3-backed FileStore when S3_BUCKET is set.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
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
