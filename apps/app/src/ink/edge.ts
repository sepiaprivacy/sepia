// Where ink gives way to paper on a phone: the site's seam (apps/site/src/scripts/edge.ts), standing still. The page's own
// colour comes up into the ink in cells, and the last of the ink is left behind as characters, dense ones first. It stays
// low under the middle, where the picture stands, and each page has an edge of its own.

import { MONO } from './glyphs'
import { glyphRings } from './outline'
import { hash, noise } from './records'

export const CELL = 7
/** How deep it cuts, in cells: `deep` under a picture, `flat` under a strip. */
const DEPTH = { deep: 11, flat: 5 } as const
/** How high it may come under the middle. */
const LOW = { deep: 5, flat: 3 } as const
export const SEAM = CELL * DEPTH.deep
export const seamHeight = (flat?: boolean) => CELL * DEPTH[flat ? 'flat' : 'deep']
/** How much of the ink it takes from a picture that stands in the middle. */
export const SEAM_FOOT = { deep: 40, flat: 18 } as const
const RAMP = '·:;-=+*x%#@'

/** A whole number for the name of a page, so that it always gets the same edge. */
export const seedOf = (name: string) => [...name].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 9973, 7)

export interface SeamShape {
  cols: number
  rows: number
  /** 1 where the page stands, 0 where ink is left. */
  page: Uint8Array
  /** How dense the character is that stands on a cell of the page, 0 to 1. */
  dense: Float32Array
}

/** `right`: the picture stands at the right, beside a read-out, so the edge stays low there and lower than usual under those words. */
export function seamShape(width: number, { flat, seed = 0, right }: { flat?: boolean; seed?: number; right?: boolean } = {}): SeamShape {
  const cols = Math.ceil(width / CELL)
  const rows = DEPTH[flat ? 'flat' : 'deep']
  const low = LOW[flat ? 'flat' : 'deep']
  const page = new Uint8Array(cols * rows)
  const dense = new Float32Array(cols * rows)
  const off = 93.5 + seed * 7.31
  for (let c = 0; c < cols; c++) {
    const x = (c + 0.5) / cols
    // 0 where the edge stays low, 1 at a side where it may stand high.
    let out = right && x > 0.5 ? 0 : Math.max(0, Math.min(1, (Math.abs(2 * x - 1) - 0.6) / 0.4))
    if (right) out *= 0.5
    const free = 0.35 + 0.65 * out * out * (3 - 2 * out)
    const front = rows - low * 0.62 - (rows * 0.54 - low * 0.62) * out
    for (let r = 0; r < rows; r++) {
      const i = r * cols + c
      const warp = ((noise(c * 0.085 + off, r * 0.11 + seed) - 0.5) * rows * 1.35 + (noise(c * 0.34 + off, r * 0.34) - 0.5) * 3.4) * free
      // Above zero is still ink; the last row is always page.
      const v = r === rows - 1 ? -9 : !out && r < rows - low ? 9 : (front + warp - r) / 1.7
      if (v > 0.25) continue
      page[i] = 1
      dense[i] = Math.max(0, Math.min(1, (v + 1.3) / 1.55))
    }
  }
  // Ink that hangs on nothing would be a hole in the page (a doorway, a window): it is page.
  const hangs = flood(page, cols, rows, 0, (i) => i < cols)
  for (let i = 0; i < page.length; i++) if (!page[i] && !hangs[i]) page[i] = 1
  // Of the page that has come loose in the ink, at most two small pieces stay, as on the site.
  const joined = flood(page, cols, rows, 1, (i) => i >= (rows - 1) * cols)
  let kept = 0
  const seen = new Uint8Array(page.length)
  for (let i = 0; i < page.length; i++) {
    if (!page[i] || joined[i] || seen[i]) continue
    const piece = flood(page, cols, rows, 1, (k) => k === i)
    const cells = Array.from(piece.keys()).filter((k) => piece[k])
    const stays = cells.length > 1 && cells.length < 6 && kept < 2
    if (stays) kept++
    for (const k of cells) {
      seen[k] = 1
      if (!stays) page[k] = 0
    }
  }
  return { cols, rows, page, dense }
}

/** The cells of one kind that can be reached from where `from` says, by their sides. */
function flood(page: Uint8Array, cols: number, rows: number, kind: 0 | 1, from: (i: number) => boolean): Uint8Array {
  const out = new Uint8Array(page.length)
  const next: number[] = []
  const visit = (i: number) => {
    if (page[i] !== kind || out[i]) return
    out[i] = 1
    next.push(i)
  }
  for (let i = 0; i < page.length; i++) if (from(i)) visit(i)
  while (next.length) {
    const i = next.pop()!
    const c = i % cols
    if (c) visit(i - 1)
    if (c < cols - 1) visit(i + 1)
    if (i >= cols) visit(i - cols)
    if (i < (rows - 1) * cols) visit(i + cols)
  }
  return out
}

/** The same as two outlines: the page, and the characters on it. */
export function seamPaths(width: number, how: Parameters<typeof seamShape>[1]): { page: string; marks: string } {
  const { cols, rows, page, dense } = seamShape(width, how)
  let cells = ''
  let marks = ''
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!page[r * cols + c]) continue
      let end = c
      while (end < cols && page[r * cols + end]) end++
      cells += `M${c * CELL} ${r * CELL}H${end * CELL}V${(r + 1) * CELL}H${c * CELL}Z`
      for (; c < end; c++) {
        const d = dense[r * cols + c]!
        if (d < 0.12 || hash(c, r) < 0.1) continue
        for (const ring of glyphRings(MONO, RAMP[Math.min(RAMP.length - 1, Math.floor(d * RAMP.length))]!, c * CELL + 1.3, r * CELL + 5.9, 7.4)) {
          marks += ring.reduce((path, n, i) => path + (i ? (i % 2 ? ' ' : 'L') : 'M') + Math.round(n * 10) / 10, '') + 'Z'
        }
      }
    }
  }
  return { page: cells, marks }
}
