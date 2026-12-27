// The picture on a phone. There is no canvas in the app, and a globe that turns all day would cost battery for nothing:
// a phone shows each scene as one still picture and fades from one to the next. The globe comes as a few outlines, one
// for each brightness; a wall as lines of text, which is what a phone draws best.

import { BRIGHT, CARET, companyGlobe, drawGlobe, drawOrbit, recordGlobe, STRUCK, type Globe, type Put } from './globe'
import { MONO } from './glyphs'
import { plain } from './records'
import { cellOf, drawable, isStrip, lineFont, lookOf, type Panel, type Scene, type Wall } from './scene'

/** `d` is in tenths of a point: whole numbers, which are shorter to write and quicker to read. */
export interface Ink {
  d: string
  /** In the accent, or in paper. */
  accent?: boolean
  opacity: number
}
export const TENTHS = 10

type Op = readonly [op: string, ...points: number[]]
const ops = new Map<string, readonly Op[]>()
/** A glyph's outline as numbers, around the middle of its cell. */
function opsOf(ch: string): readonly Op[] {
  let found = ops.get(ch)
  if (!found) {
    const d = MONO[ch]?.[1] ?? ''
    const out: Op[] = []
    const at = (i: number) => parseInt(d.slice(i, i + 2), 36) - 300
    for (let i = 0; i < d.length; ) {
      const n = d[i] === 'Q' ? 4 : 2
      out.push([d[i]!, ...Array.from({ length: n }, (_, k) => at(i + 1 + k * 2) - (k % 2 ? 355 : 300))])
      i += 1 + n * 2
    }
    ops.set(ch, (found = out))
  }
  return found
}

const LEVELS = [0.15, 0.24, 0.36, 0.52, 0.72, 0.98]

/** Collects what a globe says, glyph by glyph, into one outline for each brightness. What is hardly seen is left out: it cost as much as the rest. */
function collect(size: number, draw: (put: Put) => void): Ink[] {
  const paper: string[] = LEVELS.map(() => '')
  let accent = ''
  let strokes = ''
  const k = (size / 1000) * TENTHS
  // Small type needs no curves: its points are less than a point apart.
  const small = size < 13
  draw((ch, x, y, a, kind, rx, ry, ux, uy) => {
    if (a < 0.11) return
    let px = 0
    let py = 0
    const to = (gx: number, gy: number): [number, number] => [Math.round(x * TENTHS + (gx * rx + gy * ux) * k), Math.round(y * TENTHS - (gx * ry + gy * uy) * k)]
    /** From where the pen is, except for the first point. */
    const move = (gx: number, gy: number) => {
      const [nx, ny] = to(gx, gy)
      const d = `${nx} ${ny}`
      ;[px, py] = [nx, ny]
      return d
    }
    const step = (gx: number, gy: number, stay?: boolean) => {
      const [nx, ny] = to(gx, gy)
      const [dx, dy] = [nx - px, ny - py]
      if (!stay) [px, py] = [nx, ny]
      return `${dx}${dy < 0 ? '' : ' '}${dy}`
    }
    const quad = (x0: number, y0: number, x1: number, y1: number) => `M${move(x0, y0)}l${step(x1, y0)}l${step(x1, y1)}l${step(x0, y1)}Z`
    if (kind === CARET) {
      accent += quad(-290, -400, 290, 520)
      return
    }
    let d = ''
    for (const [op, ...p] of opsOf(ch)) {
      if (op === 'M') d += `${d ? 'Z' : ''}M${move(p[0]!, p[1]!)}`
      else if (p.length === 2) d += `l${step(p[0]!, p[1]!)}`
      else if (small) d += `l${step(p[2]!, p[3]!)}`
      else d += `q${step(p[0]!, p[1]!, true)} ${step(p[2]!, p[3]!)}`
    }
    const level = kind === BRIGHT ? LEVELS.length - 1 : LEVELS.reduce((best, v, i) => (Math.abs(v - a) < Math.abs(LEVELS[best]! - a) ? i : best), 0)
    if (d) paper[level] += `${d}Z`
    if (kind === STRUCK) strokes += quad(-340, -95, 340, 95)
  })
  const inks: Ink[] = []
  // Behind the letters: over them it turned one letter into another.
  if (strokes) inks.push({ d: strokes, accent: true, opacity: 0.85 })
  paper.forEach((d, i) => d && inks.push({ d, opacity: LEVELS[i]! }))
  if (accent) inks.push({ d: accent, accent: true, opacity: 1 })
  return inks
}

/** The moment every still is taken at: the globe is a little into its turn and no field stands cut at the front. */
const T = 7

/** While somebody types, only their own line may change: how near the globe is goes by steps, not by each letter. */
const STEPS = [14, 20, 26, 34, 46, 64]
export const nearness = (text: string) => STEPS.find((n) => text.length <= n) ?? STEPS.at(-1)!

export function globeInk(scene: Scene, p: Panel, only: 'name' | 'others', fresh?: ReadonlySet<string>): Ink[] {
  if (scene.kind === 'companies') {
    if (only === 'name') return []
    const globe: Globe = companyGlobe(p, scene.bright)
    const struck = new Set(scene.bright.flatMap((n, i) => (scene.struck.map(plain).includes(plain(n)) ? [i] : [])))
    const look = lookOf(scene, p)
    return collect(lineFont(p) * look.zoom, (put) => drawGlobe(globe, p, { ...look, t: 0, text: '', caret: false, struck, fresh: new Set([...struck].filter((i) => fresh?.has(scene.bright[i]!))) }, put))
  }
  const text = scene.kind === 'line' && drawable(scene.text) ? scene.text : ''
  const look = lookOf(scene.kind === 'line' ? { kind: 'line', text: 'x'.repeat(nearness(scene.text)) } : scene, p)
  const hole = scene.kind === 'line' && scene.text && !text ? 16 : undefined
  const alone = scene.kind === 'line' && !!scene.alone
  if (alone && only === 'others') return []
  const globe = recordGlobe(p)
  return collect(lineFont(p) * look.zoom, (put) => {
    drawGlobe(globe, p, { ...look, t: T, text, caret: true, alone, hole, only }, put)
    if (only === 'others' && !isStrip(p) && look.zoom < 1.2) drawOrbit(p, { ...look, t: T }, put)
  })
}

export interface Run {
  text: string
  opacity: number
  accent?: boolean
}
const TONES = [0, 0.085, 0.18, 0.26, 0.34, 0.62, 0.97]
/** A wall as lines of text: neighbours of about the same brightness are one run. */
export function wallRows(w: Wall): Run[][] {
  return Array.from({ length: w.rows }, (_, r) => {
    const runs: Run[] = []
    for (let c = 0; c < w.cols; c++) {
      const { ch, a, accent } = cellOf(w, r * w.cols + c, r * 13)
      const opacity = TONES.reduce((best, v) => (Math.abs(v - a) < Math.abs(best - a) ? v : best))
      const last = runs.at(-1)
      // A blank is as good in one tone as in another.
      if (last && (ch === ' ' || (last.opacity === opacity && !last.accent === !accent))) last.text += ch
      else runs.push({ text: ch, opacity, ...(accent ? { accent } : {}) })
    }
    return runs
  })
}
