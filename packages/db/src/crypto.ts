// AES-256-GCM for the columns schema.ts marks PII (and raw mail / screenshots kept as evidence). Ciphertext is a
// self-describing string `enc:v1:<iv>:<tag>:<data>` (base64url parts), so a plaintext value written before
// encryption was switched on still reads back unchanged.

import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto'

/** How every encrypted text value starts. */
export const ENCRYPTED_PREFIX = 'enc:v1:'
const PREFIX = ENCRYPTED_PREFIX

export interface Cipher {
  encrypt(plain: string): string
  decrypt(stored: string): string
  encryptBytes(plain: Uint8Array): Buffer
  decryptBytes(stored: Uint8Array): Buffer
  /** Keyed one-way digest (HMAC-SHA256, hex) for values we must recognise but never read back (tombstones). */
  digest(value: string): string
}

/** Parse ENCRYPTION_KEY: 32 bytes, base64 (standard or url-safe). */
export function parseKey(keyB64: string): Buffer {
  const key = Buffer.from(keyB64.trim(), 'base64')
  if (key.length !== 32) throw new Error(`ENCRYPTION_KEY must be 32 bytes, base64-encoded (got ${key.length} bytes)`)
  return key
}

export function createCipher(keyB64: string): Cipher {
  const key = parseKey(keyB64)
  // A separate key for digests, derived from ENCRYPTION_KEY, so the HMAC never reuses the encryption key directly.
  const digestKey = Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), 'sepia/digest/v1', 32))

  const seal = (plain: Uint8Array) => {
    const iv = randomBytes(12)
    const c = createCipheriv('aes-256-gcm', key, iv)
    const data = Buffer.concat([c.update(plain), c.final()])
    return { iv, tag: c.getAuthTag(), data }
  }
  const open = (iv: Buffer, tag: Buffer, data: Buffer) => {
    const d = createDecipheriv('aes-256-gcm', key, iv)
    d.setAuthTag(tag)
    return Buffer.concat([d.update(data), d.final()])
  }

  return {
    encrypt(plain) {
      const { iv, tag, data } = seal(Buffer.from(plain, 'utf8'))
      return PREFIX + [iv, tag, data].map((b) => b.toString('base64url')).join(':')
    },
    decrypt(stored) {
      if (!stored.startsWith(PREFIX)) return stored
      const [iv, tag, data] = stored.slice(PREFIX.length).split(':').map((p) => Buffer.from(p, 'base64url'))
      if (!iv || !tag || !data) throw new Error('Malformed ciphertext')
      return open(iv, tag, data).toString('utf8')
    },
    // Binary layout: 'BHE1' | iv(12) | tag(16) | data
    encryptBytes(plain) {
      const { iv, tag, data } = seal(plain)
      return Buffer.concat([Buffer.from('BHE1'), iv, tag, data])
    },
    decryptBytes(stored) {
      const buf = Buffer.from(stored)
      if (buf.subarray(0, 4).toString() !== 'BHE1') return buf
      return open(buf.subarray(4, 16), buf.subarray(16, 32), buf.subarray(32))
    },
    digest(value) {
      return createHmac('sha256', digestKey).update(value, 'utf8').digest('hex')
    },
  }
}

/** A cipher that stores plaintext: only for tests that do not care, never wired in by the API. */
export const plaintextCipher: Cipher = {
  encrypt: (s) => s,
  decrypt: (s) => s,
  encryptBytes: (b) => Buffer.from(b),
  decryptBytes: (b) => Buffer.from(b),
  digest: (v) => createHash('sha256').update(v, 'utf8').digest('hex'),
}

export function isEncrypted(value: string): boolean {
  return value.startsWith(PREFIX)
}
