// The picture on a phone. There is no canvas in the app, and a globe that turns all day would cost battery for nothing:
// a phone shows each scene as one still picture and fades from one to the next. The globe comes as a few outlines, one
// for each brightness; a wall as lines of text, which is what a phone draws best.

import { BRIGHT, CARET, companyGlobe, drawGlobe, drawOrbit, recordGlobe, STRUCK, type Globe, type Put } from './globe'
import { MONO } from './glyphs'
import { plain } from './records'
import { cellOf, drawable, lineFont, lookOf, type Panel, type Scene, type Wall } from './scene'

export interface Ink {
  d: string
  /** In the accent, or in paper. */
  accent?: boolean
  opacity: number
}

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

const LEVELS = [0.12, 0.2, 0.32, 0.5, 0.72, 0.98]
const short = (v: number) => String(Math.round(v * 10) / 10)

/** Collects what a globe says, glyph by glyph, into one outline for each brightness. */
function collect(size: number, draw: (put: Put) => void): Ink[] {
  const paper: string[] = LEVELS.map(() => '')
  let accent = ''
  let strokes = ''
  const k = size / 1000
  draw((ch, x, y, a, kind, rx, ry, ux, uy) => {
    if (a < 0.07) return
    const point = (gx: number, gy: number) => `${short(x + (gx * rx + gy * ux) * k)} ${short(y - (gx * ry + gy * uy) * k)}`
    if (kind === CARET) {
      accent += `M${point(-290, -400)}L${point(290, -400)}L${point(290, 520)}L${point(-290, 520)}Z`
      return
    }
    let d = ''
    for (const [op, ...p] of opsOf(ch)) d += p.length === 4 ? `Q${point(p[0]!, p[1]!)} ${point(p[2]!, p[3]!)}` : `${op}${point(p[0]!, p[1]!)}`
    const level = kind === BRIGHT ? LEVELS.length - 1 : LEVELS.reduce((best, v, i) => (Math.abs(v - a) < Math.abs(LEVELS[best]! - a) ? i : best), 0)
    paper[level] += d
    if (kind === STRUCK) strokes += `M${point(-340, -70)}L${point(340, -70)}L${point(340, 70)}L${point(-340, 70)}Z`
  })
  const inks: Ink[] = paper.flatMap((d, i) => (d ? [{ d, opacity: LEVELS[i]! }] : []))
  if (strokes) inks.push({ d: strokes, accent: true, opacity: 0.85 })
  if (accent) inks.push({ d: accent, accent: true, opacity: 1 })
  return inks
}

/** The moment every still is taken at: the globe is a little into its turn and no field stands cut at the front. */
const T = 7

/** While somebody types, only their own line may change: how near the globe is goes by steps, not by each letter. */
const STEPS = [14, 20, 26, 34, 46, 64]
export const nearness = (text: string) => STEPS.find((n) => text.length <= n) ?? STEPS.at(-1)!

export function globeInk(scene: Scene, p: Panel, only: 'name' | 'others'): Ink[] {
  if (scene.kind === 'companies') {
    if (only === 'name') return []
    const globe: Globe = companyGlobe(p, scene.bright)
    const struck = new Set(scene.bright.flatMap((n, i) => (scene.struck.map(plain).includes(plain(n)) ? [i] : [])))
    const look = lookOf(scene, p)
    return collect(lineFont(p) * look.zoom, (put) => drawGlobe(globe, p, { ...look, t: 0, text: '', caret: false, struck }, put))
  }
  const text = scene.kind === 'line' && drawable(scene.text) ? scene.text : ''
  const look = lookOf(scene.kind === 'line' ? { kind: 'line', text: 'x'.repeat(nearness(scene.text)) } : scene, p)
  const hole = scene.kind === 'line' && scene.text && !text ? 16 : undefined
  const globe = recordGlobe(p)
  return collect(lineFont(p) * look.zoom, (put) => {
    drawGlobe(globe, p, { ...look, t: T, text, caret: true, hole, only }, put)
    if (only === 'others' && look.zoom < 1.2) drawOrbit(p, { ...look, t: T }, put)
  })
}

export interface Run {
  text: string
  opacity: number
}
const TONES = [0, 0.085, 0.18, 0.26, 0.34, 0.6, 0.97]
/** A wall as lines of text: neighbours of about the same brightness are one run. */
export function wallRows(w: Wall): Run[][] {
  return Array.from({ length: w.rows }, (_, r) => {
    const runs: Run[] = []
    for (let c = 0; c < w.cols; c++) {
      const { ch, a } = cellOf(w, r * w.cols + c, r * 13)
      const opacity = TONES.reduce((best, v) => (Math.abs(v - a) < Math.abs(best - a) ? v : best))
      const last = runs.at(-1)
      // A blank is as good in one tone as in another.
      if (last && (last.opacity === opacity || ch === ' ')) last.text += ch
      else runs.push({ text: ch, opacity })
    }
    return runs
  })
}
