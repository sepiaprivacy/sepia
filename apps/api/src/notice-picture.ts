// The pictures inside an email to a customer: the logo, the edge where paper runs into ink, and the drawing of the
// person's list as it stands (packages/brand list-globe.ts), made at the moment of sending from their own counts. All of
// them travel in the message. Nothing is loaded when it is opened, so nobody learns that it was.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { deflate } from 'node:zlib'
import { color, drawingSvg, isTrue, listGlobe, TONES } from '@sepia/brand'
import type { InlineImage, PageMarks } from '@sepia/contracts'

const fixed = new Map<string, InlineImage>()
/** Drawn once by scripts/email-pictures.ts. File names say nothing: some mail programs list them. */
export function picture(name: 'logo' | 'logo-light' | 'edge'): InlineImage {
  let p = fixed.get(name)
  if (!p) fixed.set(name, (p = { contentId: `sepia-${name}`, filename: `${name}.png`, contentType: 'image/png', content: readFileSync(join(import.meta.dirname, `../assets/email/${name}.png`)).toString('base64') }))
  return p
}

// ───────────── the drawing ─────────────

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
const INK = rgb(color.ink)
/** Sixteen colors are all the drawing has: ink, and paper and sepia in steps on it. Chosen by hand, because a chosen-by-count palette drops the sepia on day one. */
const PALETTE: [number, number, number][] = [INK, ...[0.13, 0.22, 0.33, 0.46, 0.6, 0.74, 0.87, 1].map((a) => over(rgb(TONES.paper), a)), ...[0.18, 0.32, 0.46, 0.6, 0.74, 0.87, 1].map((a) => over(rgb(TONES.sepia), a))]
function over(c: [number, number, number], a: number): [number, number, number] {
  return c.map((v, i) => Math.round(INK[i]! + (v - INK[i]!) * a)) as [number, number, number]
}

const squeeze = promisify(deflate)
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  let crc = 0xffffffff
  for (const b of body) crc = CRC[(crc ^ b) & 0xff]! ^ (crc >>> 8)
  const out = Buffer.alloc(8 + body.length)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 4 + body.length)
  return out
}
/** A PNG with sixteen colors, two pixels to a byte: a third of the size of a full one. */
async function png16(rgbPixels: Buffer, width: number, height: number): Promise<Buffer> {
  const nearest = new Map<number, number>()
  // Most pixels are the one before them again: ink.
  let [lastKey, lastIndex] = [-1, 0]
  const indexOf = (at: number) => {
    const key = (rgbPixels[at]! << 16) | (rgbPixels[at + 1]! << 8) | rgbPixels[at + 2]!
    if (key === lastKey) return lastIndex
    let i = nearest.get(key)
    if (i === undefined) {
      const [r, g, b] = [key >> 16, (key >> 8) & 255, key & 255]
      let best = Infinity
      PALETTE.forEach((p, k) => {
        const d = (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2
        if (d < best) [best, i] = [d, k]
      })
      nearest.set(key, i!)
    }
    lastKey = key
    return (lastIndex = i!)
  }
  const stride = Math.ceil(width / 2) + 1
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    // The API answers people in the same process: it gets a turn every hundred lines.
    if (y && y % 100 === 0) await breath()
    for (let x = 0; x < width; x++) raw[y * stride + 1 + (x >> 1)]! |= indexOf((y * width + x) * 3) << (x % 2 ? 0 : 4)
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head[8] = 4
  head[9] = 3
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('PLTE', Buffer.from(PALETTE.flat())), chunk('IDAT', await squeeze(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

const breath = () => new Promise<void>((r) => setImmediate(r))

/** The last drawings made: people who began on the same day often have the same numbers, and everybody's day one is one of a few. */
const made = new Map<string, Promise<Buffer>>()
const KEEP = 40
/** `width`: in pixels of the file, about twice what it is shown at. */
export function drawList(marks: PageMarks, width: number): Promise<Buffer> {
  const key = [width, marks.open, marks.struck, marks.gone, marks.faint, marks.pagesUp, marks.pagesGone].join()
  let png = made.get(key)
  if (png) made.delete(key)
  else {
    png = draw(marks, width)
    png.catch(() => made.delete(key))
  }
  made.set(key, png)
  if (made.size > KEEP) made.delete(made.keys().next().value!)
  return png
}

async function draw(marks: PageMarks, width: number): Promise<Buffer> {
  await breath()
  const drawing = listGlobe(marks, width)
  if (!isTrue(drawing, marks)) throw new Error('the drawing does not hold what the numbers say')
  const { default: sharp } = await import('sharp')
  const { data, info } = await sharp(Buffer.from(drawingSvg(drawing, color.ink)))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return png16(data, info.width, info.height)
}

export interface Drawings {
  now: InlineImage
  before?: InlineImage
}
const inline = (contentId: string, content: Buffer): InlineImage => ({ contentId, filename: `${contentId.replace('sepia-', '')}.png`, contentType: 'image/png', content: content.toString('base64') })

const empty = (m: PageMarks) => m.open + m.struck + m.gone + m.faint + m.pagesUp + m.pagesGone === 0
/** The drawings a message calls for. null when it has none, or when drawing fails: the words are complete without it. */
export async function drawingsFor(m: { marks: PageMarks | null; before?: PageMarks | null }, onError?: (err: unknown) => void): Promise<Drawings | null> {
  if (!m.marks || empty(m.marks)) return null
  try {
    if (!m.before) return { now: inline('sepia-list', await drawList(m.marks, 1120)) }
    return { now: inline('sepia-list', await drawList(m.marks, 760)), before: inline('sepia-list-before', await drawList(m.before, 760)) }
  } catch (err) {
    onError?.(err)
    return null
  }
}
