// What the ink shows at each step of sign-up and setup, and how it is laid out. Two pictures carry all of it: a globe
// whose lines are records (or companies), and a wall of characters in which some shape stands out by brightness alone.
// stage.ts draws them on a canvas in a browser, still.ts as text and outlines on a phone. No drawing happens here.

import { SEAM, SEAM_FOOT } from './edge'
import { MONO, SANS } from './glyphs'
import { HERE, LAND_TONE, mapCells, onMap } from './map'
import { coverage, covers, glyphRings, lineWidth, TIGHT, type Ring } from './outline'
import { hash, LEGAL_TEXT, LINES, NAME_LINE, noise, plain, RECORD_TEXT } from './records'

/** The words a shape is built from. `mine` is something the person gave: their name, their place. `text`: a document. */
export type Words = 'records' | 'legal' | { mine: string } | { text: string }
/** `torn`: an envelope whose corner has come apart. `ring`: the place of something that is gone, with the site's one dot in it. */
export type Shape = 'envelope' | 'torn' | 'lens' | 'ring' | 'page' | 'none'

export type Scene =
  /** The site's globe of made-up records, whole. */
  | { kind: 'globe' }
  /** Closer: one line has opened a gap, and a caret stands in it. */
  | { kind: 'gap' }
  /** Closer still: the line itself, with what was typed (or an address) written into the gap. `alone`: without any record around it. */
  | { kind: 'line'; text: string; alone?: true }
  /** The place, bright and made of `mine`; the land around it made of words of the law. */
  | { kind: 'map'; place: string; mine: string }
  | { kind: 'shape'; shape: Shape; words: Words }
  /** Letters or a number, as large as the panel allows. `fine`: out of smaller characters, for a whole name. */
  | { kind: 'large'; lines: readonly string[]; words: Words; fine?: boolean }
  /** A globe of companies: those written to first are bright, and struck through once their letter has gone. */
  | { kind: 'companies'; bright: readonly string[]; struck: readonly string[] }

export interface Panel {
  w: number
  h: number
  /** Beside the page, not above it. */
  wide: boolean
  /** At the foot, what the seam covers on a phone. */
  foot: number
  /** A read-out stands at the left of a small panel: the shape moves to the right of it. */
  aside: boolean
}

/** Are made-up records in this picture? Then it must say so (read.ts, captionOf). */
export const showsRecords = (s: Scene) => s.kind === 'globe' || s.kind === 'gap' || (s.kind === 'line' && !s.alone) || (s.kind === 'shape' && s.words === 'records')

/** Too low for a shape: a line of the globe, or a few large letters, is all a strip of ink can hold. */
export const isStrip = (p: Panel) => !p.wide && p.h < 120
/** The same picture for such a strip. What is made of somebody's own name stays their name: a record made up beside it could be taken for a finding. */
export function forStrip(s: Scene): Scene {
  if (s.kind === 'shape') return typeof s.words === 'object' && 'mine' in s.words ? { kind: 'line', text: s.words.mine.trim().replace(/\s+/g, ' ').toUpperCase(), alone: true } : { kind: 'globe' }
  if (s.kind === 'large' && s.fine) return { kind: 'line', text: s.lines.join(' '), alone: true }
  return s
}

export const isGlobe = (s: Scene) => s.kind === 'globe' || s.kind === 'gap' || s.kind === 'line' || s.kind === 'companies'

/** Can this be set in the outlines and in a grid of equal cells? Geist has Latin letters; other scripts are not in it. */
export const drawable = (text: string) => covers(MONO, text)

// ── the globe ──

export const lineFont = (p: Panel) => (p.wide ? 11.5 : 9.5)
export const globeRadius = (p: Panel) => {
  if (p.wide) return Math.min(p.w, p.h) * 0.4
  const h = p.h - p.foot
  // Where the ink is high enough for a whole globe it is whole; where it is not, only the top of a large one is seen.
  return Math.min(p.w * (p.aside ? 0.36 : 0.42), h >= 300 ? h * 0.47 : Infinity)
}
/** The middle of the panel, or of what a read-out leaves of a small one. */
export const middle = (p: Panel) => p.w * (p.aside ? 0.68 : 0.5)
/** A cell of a line, as a share of the type size: Geist Mono's 0.6 and a little air. */
export const PITCH = 0.64

/** How the globe leans towards the reader, and how far above its middle the line for a name then stands, in radii. */
export const TILT = -0.38
export const latOf = (line: number) => -1.2 + (2.4 * (line + 0.5)) / LINES
const NAME_AT = Math.sin(latOf(NAME_LINE)) * Math.cos(TILT) - Math.cos(latOf(NAME_LINE)) * Math.sin(TILT)

/** How the globe is seen in a scene. The stage moves from one to the next; a phone shows it as it is. */
export interface Look {
  zoom: number
  /** How far the other lines step back. */
  dim: number
  gap: number
  /** How far the globe sinks below the panel's edge, in radii. */
  low: number
}
export function lookOf(s: Scene, p: Panel): Look {
  if (s.kind === 'gap') return { zoom: p.wide ? 1.7 : 1.5, dim: 0.25, gap: 1, low: 0 }
  if (s.kind === 'line') {
    const len = Math.max(s.text.length, 12) + 2
    const zoom = Math.max(1.05, Math.min(p.wide ? 3.3 : 3, (p.w * 0.88) / (len * lineFont(p) * PITCH)))
    // The line that is written into stands in the middle, however little of the globe there is room for.
    return { zoom, dim: 0.72, gap: 1, low: NAME_AT * zoom }
  }
  if (isStrip(p)) return { zoom: 1.5, dim: 0, gap: 0, low: 0 }
  // A globe that is higher than the ink over the page shows its top, and the companies on the line in its middle too.
  const [h, R] = [p.h - p.foot, globeRadius(p)]
  const low = p.wide ? 0 : Math.max(0, (14 + R - h / 2) / R)
  return { zoom: 1, dim: 0, gap: 0, low: s.kind === 'companies' ? Math.min(low, Math.max(0, (h / 2 - 34) / R)) : low }
}

// ── the wall ──

export interface Wall {
  /** The same key is the same shape on the same grid; its words may still differ. */
  key: string
  cell: number
  cols: number
  rows: number
  /** 0 to 1 a cell. */
  shape?: Float32Array
  /** Values of map.ts. */
  map?: Uint8Array
  /** What the shape and the rest are made of. */
  bright: string
  dim: string
  /** The edge of the shape flickers, cell by cell, as on the site. A number or a name keeps an even one. */
  flicker?: boolean
  /** The one dot in a place that has become empty, in the panel. */
  dot?: { x: number; y: number }
}

/** `packed`: without spaces, for letters whose strokes are only a few cells wide. */
const wordsOf = (w: Words, packed?: boolean): { bright: string; dim: string } => {
  if (w === 'legal') return { bright: LEGAL_TEXT, dim: LEGAL_TEXT }
  if (w === 'records') return { bright: RECORD_TEXT, dim: RECORD_TEXT }
  if ('text' in w) {
    const text = `${plain(w.text.replace(/[’‘]/g, "'").replace(/\s+/g, ' '))} `
    return { bright: packed ? text.replace(/[^A-Z]/g, '') || 'X' : text, dim: text }
  }
  const mine = w.mine.trim().replace(/\s+/g, '·').toUpperCase()
  // Around something of theirs stand words of the law and never a record: beside a real result nobody may take a made-up
  // one for a finding. A name in a script the grid cannot hold stands in the page, and the picture keeps to those words.
  return { bright: mine && drawable(mine) ? `${mine}·` : LEGAL_TEXT.replace(/ · /g, '·'), dim: LEGAL_TEXT }
}

// Signed distances after the site's field.ts: below zero is inside.
type P = readonly [number, number]
const circle = ([x, y]: P, cx: number, cy: number, r: number) => Math.hypot(x - cx, y - cy) - r
const box = ([x, y]: P, cx: number, cy: number, bx: number, by: number) => Math.max(Math.abs(x - cx) - bx, Math.abs(y - cy) - by)
const segment = ([x, y]: P, ax: number, ay: number, bx: number, by: number, r: number) => {
  const h = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)))
  return Math.hypot(x - ax - (bx - ax) * h, y - ay - (by - ay) * h) - r
}
/** `cell`: the size of a character. A crease or a line of text is never thinner than one, or it is lost on a phone. */
const SHAPES: Record<Exclude<Shape, 'none' | 'torn'>, (p: P, cell: number) => number> = {
  envelope: (p, cell) => Math.max(box(p, 0, 0.02, 0.92, 0.6), -Math.min(segment(p, -0.98, -0.62, 0, 0.16, Math.max(0.06, cell * 1.45)), segment(p, 0.98, -0.62, 0, 0.16, Math.max(0.06, cell * 1.45)))),
  lens: (p) => Math.min(Math.abs(circle(p, -0.18, -0.18, 0.52)) - 0.1, segment(p, 0.22, 0.22, 0.78, 0.78, 0.11)),
  ring: (p) => Math.abs(circle(p, 0, 0, 0.7)) - 0.05,
  page: (p, cell) => {
    const line = Math.max(0.045, cell * 0.95)
    const lines = cell > 0.07 ? [0, 1, 2] : [0, 1, 2, 3]
    return Math.max(box(p, 0, 0, 0.68, 0.84), -Math.min(...lines.map((i) => box(p, i === lines.length - 1 ? -0.17 : 0, -0.52 + (i * 0.62) / (lines.length - 1), i === lines.length - 1 ? 0.25 : 0.42, line)), box(p, 0, 0.55, 0.42, line * 0.6)))
  },
}

/** Outlines of these lines, centred in the panel and as large as it allows, in cells. */
function large(lines: readonly string[], p: Panel, cell: number, share: number): Ring[] {
  const h = p.h - p.foot
  const widest = Math.max(...lines.map((l) => lineWidth(SANS, l)))
  const w = p.aside ? p.w * 0.5 : p.w * 0.84
  const size = Math.min(w / widest, (h * share) / lines.length / 0.92)
  const step = size * 0.94
  const cx = middle(p)
  const top = h / 2 - (step * lines.length) / 2
  return lines.flatMap((line, i) => {
    let x = cx - (lineWidth(SANS, line) * size) / 2
    const y = top + step * (i + 0.5) + size * 0.355
    return [...line].flatMap((ch) => {
      const rings = glyphRings(SANS, ch, x / cell, y / cell, size / cell)
      x += (ch === ' ' ? 0.24 : (SANS[ch]?.[0] ?? 0) / 1000) * size + TIGHT * size
      return rings
    })
  })
}

/** The wall of a scene, or null for a globe. */
export function wallOf(s: Scene, p: Panel): Wall | null {
  if (isGlobe(s) || p.w < 1 || p.h < 1) return null
  const at = `${Math.round(p.w)}x${Math.round(p.h)}${p.aside ? 'a' : ''}`
  const grid = (cell: number) => ({ cell, cols: Math.ceil(p.w / cell), rows: Math.ceil(p.h / cell) })
  const pick = (wide: number, phone: number) => (p.wide ? wide : phone)
  // A small window gets smaller characters, so that a shape keeps its outline.
  const small = p.w < 620
  const h = p.h - p.foot
  const [cx, cy] = [middle(p), h / 2]
  if (s.kind === 'map') {
    const g = grid(pick(small ? 10 : 12, 5))
    const words = wordsOf({ mine: s.mine })
    if (!onMap(s.place)) return { key: `none|${at}`, ...g, shape: new Float32Array(g.cols * g.rows), ...words }
    // On a phone the whole place stands above the highest the seam can come, or it would be a smear and not a state.
    const seen = p.foot > SEAM_FOOT.flat ? p.h - SEAM : h
    const reach = p.wide ? Math.min(p.w, h) * 0.29 : Math.min(p.w * 0.42, (seen / 2) * 0.88)
    const mid = p.wide ? cy : seen / 2
    return { key: `map ${s.place}|${at}`, ...g, map: mapCells(s.place, g.cols, g.rows, cx / g.cell, mid / g.cell, reach / g.cell), ...words }
  }
  if (s.kind === 'large') {
    const lines = s.lines.filter((l) => l && covers(SANS, l))
    const g = grid(s.fine ? pick(small ? 6 : 8, 5) : pick(small ? 10 : 13, isStrip(p) ? 5 : 6))
    return { key: `large ${lines.join('/')}|${at}`, ...g, shape: coverage(large(lines.length ? lines : [''], p, g.cell, pick(0.8, 0.96)), g.cols, g.rows), ...wordsOf(s.words, true) }
  }
  if (s.kind !== 'shape') return null
  const g = grid(pick(small ? 10 : 13, 6))
  const shape = new Float32Array(g.cols * g.rows)
  if (s.shape !== 'none') {
    const inside = SHAPES[s.shape === 'torn' ? 'envelope' : s.shape]
    const unit = Math.min(p.w * pick(0.36, p.aside ? 0.27 : 0.32), h * pick(0.36, 0.5))
    for (let i = 0; i < shape.length; i++) {
      const x = ((i % g.cols) + 0.5) * g.cell - cx
      const y = (Math.floor(i / g.cols) + 0.5) * g.cell - cy
      // The edge is one cell soft, so that a slanted line does not come out as a stair.
      shape[i] = Math.max(0, Math.min(1, 0.5 - (inside([x / unit, y / unit], g.cell / unit) * unit) / g.cell))
      if (s.shape !== 'torn') continue
      // Below and to the right it comes apart, a little at first and then altogether.
      const gone = Math.min((x / unit - 0.05) / 0.87, (y / unit + 0.3) / 0.9)
      if (gone > 0 && noise((i % g.cols) * 0.45 + 11, Math.floor(i / g.cols) * 0.45) < gone * 1.25) shape[i] = 0
    }
  }
  const mine = typeof s.words === 'object' && 'mine' in s.words
  return { key: `${s.shape}|${at}`, ...g, shape, ...wordsOf(s.words), flicker: !mine, ...(s.shape === 'ring' ? { dot: { x: cx, y: cy } } : {}) }
}

export interface Cell {
  ch: string
  /** How bright, 0 to 1. */
  a: number
  /** The rare character in the accent. */
  accent?: boolean
}
const NOTHING: Cell = { ch: ' ', a: 0 }
/** What stands in one cell. `shift` moves the words along their row; with each `beat` the edge of a shape flickers. */
export function cellOf(w: Wall, i: number, shift: number, beat = 0): Cell {
  const c = i % w.cols
  const r = Math.floor(i / w.cols)
  const take = (s: string) => s[(((c + shift) % s.length) + s.length) % s.length]!
  if (w.map) {
    const v = w.map[i]!
    if (v === HERE) return { ch: take(w.bright), a: 0.97 }
    if (v >= LAND_TONE) return { ch: take(w.dim), a: 0.18 + (v - LAND_TONE) * 0.08 }
    return !v && (c + r) % 2 === 0 ? { ch: '·', a: 0.16 } : NOTHING
  }
  const v = w.shape?.[i] ?? 0
  if (w.flicker && v > 0 && v < 1) return { ch: take(w.bright), a: hash(c + beat * 31, r + 9) > 0.5 ? 0.64 : 0.18 }
  if (v > 0.36) return { ch: take(w.bright), a: 0.35 + 0.65 * v }
  return hash(c, r + 401) > 0.993 ? { ch: take(w.dim), a: 0.55, accent: true } : { ch: take(w.dim), a: 0.085 }
}

/**
 * A typed name as lines of its own words, for `large`. More than four words share lines. Empty when a character of it is
 * not in Geist: then there is nothing to draw.
 */
export function signatureLines(name: string): string[] {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (!words.length || !covers(SANS, words.join(''))) return []
  const per = Math.ceil(words.length / 4)
  return Array.from({ length: Math.ceil(words.length / per) }, (_, i) => words.slice(i * per, (i + 1) * per).join(' '))
}
