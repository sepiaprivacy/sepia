// A small streaming ZIP writer (PKZIP 2.0: deflate or store, UTF-8 names, no ZIP64), so the data export needs no
// dependency. Entries are produced one at a time by an async iterable and written as they come: only one entry is in
// memory at once, plus the central directory (a few dozen bytes per entry). Limits: 65,535 entries and 4 GiB, far
// beyond one person's export.

import { crc32, deflateRawSync } from 'node:zlib'

export interface ZipEntry {
  /** Path inside the archive, `/`-separated. */
  name: string
  data: Uint8Array | string
  mtime?: Date
}

function dosTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear())
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  }
}

/** Make a name safe for every unzip tool: no absolute paths, no `..`, no control or reserved characters. */
export function safeName(name: string): string {
  return name
    .split('/')
    .map((p) => p.replace(/[\u0000-\u001f<>:"\\|?*]+/g, '_').replace(/^\.+$/, '_').trim().slice(0, 120) || '_')
    .join('/')
}

export async function* zipStream(entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>): AsyncGenerator<Uint8Array> {
  const central: Buffer[] = []
  let offset = 0
  let count = 0
  for await (const entry of entries) {
    if (++count > 0xffff) throw new Error('zip: too many entries')
    const name = Buffer.from(safeName(entry.name), 'utf8')
    const raw = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : Buffer.from(entry.data)
    const crc = crc32(raw)
    const deflated = raw.length > 64 ? deflateRawSync(raw) : null
    const useDeflate = deflated !== null && deflated.length < raw.length
    const body = useDeflate ? deflated : raw
    const method = useDeflate ? 8 : 0
    const { time, date } = dosTime(entry.mtime ?? new Date())
    if (offset + 30 + name.length + body.length > 0xffffffff) throw new Error('zip: archive too large')

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // UTF-8 names
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)

    const dir = Buffer.alloc(46)
    dir.writeUInt32LE(0x02014b50, 0)
    dir.writeUInt16LE(0x0314, 4) // made by: unix, 2.0
    dir.writeUInt16LE(20, 6)
    dir.writeUInt16LE(0x0800, 8)
    dir.writeUInt16LE(method, 10)
    dir.writeUInt16LE(time, 12)
    dir.writeUInt16LE(date, 14)
    dir.writeUInt32LE(crc, 16)
    dir.writeUInt32LE(body.length, 20)
    dir.writeUInt32LE(raw.length, 24)
    dir.writeUInt16LE(name.length, 28)
    dir.writeUInt32LE((0o100644 << 16) >>> 0, 38) // -rw-r--r--
    dir.writeUInt32LE(offset, 42)
    central.push(dir, name)

    yield Buffer.concat([local, name])
    yield body
    offset += 30 + name.length + body.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(count, 8)
  end.writeUInt16LE(count, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  yield Buffer.concat([cd, end])
}

/** Read a ZIP produced by `zipStream` back into name -> bytes (tests, and a sanity check of the format). */
export async function unzip(buf: Buffer): Promise<Map<string, Buffer>> {
  const { inflateRawSync } = await import('node:zlib')
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (eocd < 0) throw new Error('not a zip')
  const n = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out = new Map<string, Buffer>()
  for (let i = 0; i < n; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory')
    const method = buf.readUInt16LE(p + 10)
    const crc = buf.readUInt32LE(p + 16)
    const size = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extra = buf.readUInt16LE(p + 30)
    const comment = buf.readUInt16LE(p + 32)
    const at = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28)
    const body = buf.subarray(start, start + size)
    const data = method === 8 ? inflateRawSync(body) : Buffer.from(body)
    if (crc32(data) !== crc) throw new Error(`crc mismatch for ${name}`)
    out.set(name, data)
    p += 46 + nameLen + extra + comment
  }
  return out
}
