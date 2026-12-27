// Outlines on a character grid: which cells a letter, a figure or a state covers, and how much of each. No canvas and no
// font engine, so a phone, a browser and a test all get the same picture.

import type { Outlines } from './glyphs'

/** x and y by turns. */
export type Ring = number[]

const num = (s: string, i: number) => parseInt(s.slice(i, i + 2), 36) - 300

/** A glyph as closed rings, placed at x, y (its baseline) at `size`. Curves become three straight pieces: a cell is coarser than that. */
export function glyphRings(font: Outlines, ch: string, x: number, y: number, size: number): Ring[] {
  const d = font[ch]?.[1] ?? ''
  const k = size / 1000
  const rings: Ring[] = []
  let ring: Ring = []
  let px = 0
  let py = 0
  for (let i = 0; i < d.length; ) {
    const op = d[i]!
    const ax = x + num(d, i + 1) * k
    const ay = y - num(d, i + 3) * k
    i += 5
    if (op === 'M') rings.push((ring = [ax, ay]))
    else if (op === 'L') ring.push(ax, ay)
    else {
      const bx = x + num(d, i) * k
      const by = y - num(d, i + 2) * k
      i += 4
      for (const t of [1 / 3, 2 / 3, 1]) {
        const u = 1 - t
        ring.push(u * u * px + 2 * u * t * ax + t * t * bx, u * u * py + 2 * u * t * ay + t * t * by)
      }
      px = bx
      py = by
      continue
    }
    px = ax
    py = ay
  }
  return rings
}

/** Is every character of this text in the font? A name in another script is set in the phone's own type instead. */
export const covers = (font: Outlines, text: string) => [...text].every((ch) => ch === ' ' || ch in font)

/** How wide a line is at size 1, set as tight as the site's headings. */
export const TIGHT = -0.03
export const lineWidth = (font: Outlines, line: string) => [...line].reduce((w, ch) => w + (ch === ' ' ? 0.24 : (font[ch]?.[0] ?? 0) / 1000) + TIGHT, -TIGHT)

/**
 * Calls `put` for every sample inside the rings (non-zero winding), scanning `rows` lines of `cols` samples. A ring is in
 * samples, and a sample is asked at its middle.
 */
export function fill(rings: readonly Ring[], cols: number, rows: number, put: (index: number) => void) {
  const lines: [x: number, turn: number][][] = Array.from({ length: rows }, () => [])
  for (const ring of rings) {
    const n = ring.length
    for (let i = 0; i < n; i += 2) {
      const x0 = ring[i]!, y0 = ring[i + 1]!, x1 = ring[(i + 2) % n]!, y1 = ring[(i + 3) % n]!
      if (y0 === y1) continue
      const [top, bottom] = y0 < y1 ? [y0, y1] : [y1, y0]
      for (let r = Math.max(0, Math.ceil(top - 0.5)); r < rows && r + 0.5 < bottom; r++) lines[r]!.push([x0 + ((r + 0.5 - y0) / (y1 - y0)) * (x1 - x0), y0 < y1 ? 1 : -1])
    }
  }
  lines.forEach((hits, r) => {
    hits.sort((a, b) => a[0] - b[0])
    let turn = 0
    hits.forEach(([x, by], i) => {
      turn += by
      const next = hits[i + 1]
      if (!turn || !next) return
      for (let c = Math.max(0, Math.ceil(x - 0.5)); c < cols && c + 0.5 < next[0]; c++) put(r * cols + c)
    })
  })
}

/** How much of each cell the rings cover, 0 to 1, from sixteen samples a cell. The rings are in cells. */
export function coverage(rings: readonly Ring[], cols: number, rows: number): Float32Array {
  const S = 4
  const out = new Float32Array(cols * rows)
  const wide = cols * S
  fill(rings.map((r) => r.map((v) => v * S)), wide, rows * S, (i) => {
    out[Math.floor(i / wide / S) * cols + Math.floor((i % wide) / S)]! += 1 / (S * S)
  })
  return out
}
