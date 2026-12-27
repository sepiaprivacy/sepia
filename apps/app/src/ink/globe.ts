// The globe, one glyph at a time: the site's (apps/site/src/scripts/hero.ts), with a line that can open for a name and
// companies that can be struck through. It says where each character stands; the caller draws it.

import { companyLines, hash, lineOf, LINES, NAME_LINE, orbitText, plain, RECORDS, SEP } from './records'
import { globeRadius, latOf, lineFont, middle, PITCH, TILT, type Look, type Panel } from './scene'

const [CT, ST] = [Math.cos(TILT), Math.sin(TILT)]

export interface Line {
  n: number
  text: string
  /** For each character, the company it belongs to (its place in `bright`), or -1. */
  marks?: Int16Array
  /** How many characters from its start face the reader, with their middle in front. */
  lead: number
}
export interface Globe {
  lines: Line[]
  /** Companies only sway, so that the bright ones stay in sight for as long as somebody looks. */
  sways: boolean
}

/** Sets each line round the globe: whole fields only, and what is left of the line goes between them. */
function lay(fields: readonly (readonly string[])[], p: Panel, bright?: readonly string[]): Line[] {
  const R = globeRadius(p)
  return fields.map((all, k) => {
    const n = Math.max(12, Math.floor((2 * Math.PI * R * Math.cos(latOf(k))) / (lineFont(p) * PITCH)))
    const own: string[] = []
    let length = 0
    for (const f of all) {
      if (length + f.length + SEP.length > n) break
      own.push(f)
      length += f.length + SEP.length
    }
    const air = n - own.join('').length
    const one = Math.floor(air / Math.max(1, own.length))
    const text = own.map((f, i) => f + '·'.padStart(Math.ceil((one + (i < air - one * own.length ? 1 : 0)) / 2), ' ').padEnd(one + (i < air - one * own.length ? 1 : 0), ' ')).join('').slice(0, n).padEnd(n, ' ')
    if (!bright) return { n, text, lead: 0 }
    const marks = new Int16Array(n).fill(-1)
    bright.forEach((name, i) => {
      // Only the line it was put on: a name can also be part of another one.
      if (k !== lineOf(i) || !own.includes(name)) return
      const at = text.indexOf(name)
      if (at >= 0) marks.fill(i, at, at + name.length)
    })
    return { n, text, marks, lead: marks.findLastIndex((m) => m >= 0) + 1 || 32 }
  })
}
export const recordGlobe = (p: Panel): Globe => ({ lines: lay(RECORDS, p), sways: false })
export const companyGlobe = (p: Panel, bright: readonly string[]): Globe => ({ lines: lay(companyLines(bright), p, bright.map(plain)), sways: true })

export const PLAIN = 0
export const BRIGHT = 1
export const CARET = 2
export const STRUCK = 3
export type Kind = typeof PLAIN | typeof BRIGHT | typeof CARET | typeof STRUCK

/** x and y in the panel; the unit vectors (right, up) the character stands on; `order` is a fixed random number of its own. */
export type Put = (ch: string, x: number, y: number, a: number, kind: Kind, rx: number, ry: number, ux: number, uy: number, order: number) => void

export interface View extends Look {
  t: number
  /** Written into the gap. */
  text: string
  caret: boolean
  /** Characters the gap is wide when nothing is written into it by the picture itself. */
  hole?: number
  /** Nothing but what is written: no record beside it. */
  alone?: boolean
  /** By place in `bright`. */
  struck?: ReadonlySet<number>
  /** Of those, the ones whose letter has only just gone: they stay bright for a moment. */
  fresh?: ReadonlySet<number>
  /** Draw only this line, or every line but it. */
  only?: 'name' | 'others'
}

/** Under the read-out at the foot of a panel beside the page, the lines of a globe that is close fade out. */
const veil = (p: Panel, zoom: number, y: number) => (p.wide && zoom > 1 ? 1 - Math.min(1, (zoom - 1) / 0.4) * Math.max(0, Math.min(1, (y - (p.h - 128)) / 72)) : 1)

/** Between which characters the line opens: whole fields go, so that no word is cut in two, and a dot stays on either side. */
function opening(text: string, half: number, from: number, to: number): [number, number] {
  const n = text.length
  const dot = (at: number) => text[((at % n) + n) % n] === '·'
  while (from > -half && !dot(from)) from--
  while (to < n - half && !dot(to)) to++
  return [from, to]
}

export function drawGlobe(g: Globe, p: Panel, v: View, put: Put) {
  const R = globeRadius(p) * v.zoom
  const cx = middle(p)
  const cy = (p.h - p.foot) / 2 + v.low * globeRadius(p)
  const edge = 20 * v.zoom
  for (let k = 0; k < LINES; k++) {
    const mine = !g.sways && k === NAME_LINE
    if ((v.only && (v.only === 'name') !== mine) || (v.alone && !mine)) continue
    const { n, text, marks } = g.lines[k]!
    const lat = latOf(k)
    const [cl, sl] = [Math.cos(lat), Math.sin(lat)]
    const speed = 0.055 * (0.75 + 0.5 * Math.sin(k * 1.7)) * (k % 3 === 0 ? -0.6 : 1)
    const turn = mine ? Math.sin(v.t * 0.22) * 0.025 : g.sways ? Math.sin(v.t * 0.09) * (k % 2 ? 0.2 : -0.2) - (g.lines[k]!.lead / n) * Math.PI : v.t * speed + k * 2.4
    const half = Math.floor(n / 2)
    const w = v.text.length || v.hole || 1
    const start = -Math.floor(w / 2)
    const [from, to] = mine && v.gap ? opening(text, half, start - 2, start + w + 1) : [0, 0]
    for (let j = 0; j < n; j++) {
      const at = mine ? ((j + half) % n) - half : j
      const th = turn + (at / n) * Math.PI * 2
      const [ct, st] = [Math.cos(th), Math.sin(th)]
      const z0 = cl * ct
      const z = sl * ST + z0 * CT
      let a = z > 0 ? 0.28 + 0.72 * z : 0.13 * (1 + z)
      if (a < 0.035) continue
      const x = cx + cl * st * R
      const y = cy - (sl * CT - z0 * ST) * R
      if (x < -edge || x > p.w + edge || y < -edge || y > p.h + edge) continue
      const order = hash(k * 613 + j * 7, 77)
      let ch = text[j]!
      let kind: Kind = PLAIN
      a *= (1 - v.dim) * veil(p, v.zoom, y)
      if (mine && v.gap) {
        const rel = at - start
        if (v.alone && (rel < 0 || rel > w)) continue
        if (at > from && at < to && v.gap >= order) {
          a = 1
          if (rel >= 0 && rel < v.text.length) {
            ch = v.text[rel]!
            kind = BRIGHT
          } else if (v.caret && !v.hole && rel === v.text.length) {
            ch = '█'
            kind = CARET
          } else continue
        }
      }
      if (marks) {
        const m = marks[j]!
        if (m < 0) a *= 0.5
        else if (v.struck?.has(m)) {
          a = v.fresh?.has(m) ? Math.min(1, a + 0.25) : a * 0.62
          kind = STRUCK
        } else {
          a = Math.min(1, a + 0.25)
          kind = BRIGHT
        }
      }
      if (ch === ' ' && kind !== STRUCK) continue
      put(ch, x, y, a, kind, ct, st * ST, -sl * st, cl * CT + sl * ct * ST, order)
    }
  }
}

/** The ring of words around the globe. */
export function drawOrbit(p: Panel, v: Pick<View, 't' | 'zoom' | 'low'>, put: Put) {
  const base = globeRadius(p) * 1.3
  const R = base * v.zoom
  const cx = middle(p)
  const cy = (p.h - p.foot) / 2 + v.low * globeRadius(p)
  // The ring closes between two words: they are set a little closer or wider for it.
  const words = orbitText((2 * Math.PI * base) / (lineFont(p) * 0.66))
  const n = words.length
  const [ca, sa, cb, sb] = [Math.cos(1.18), Math.sin(1.18), Math.cos(0.32), Math.sin(0.32)]
  for (let j = 0; j < n; j++) {
    const ch = words[j]!
    if (ch === ' ') continue
    const th = (j / n) * Math.PI * 2 - v.t * 0.09
    const [c, s] = [Math.cos(th), Math.sin(th)]
    const [y0, z] = [-s * sa, s * ca]
    const x = c * cb - y0 * sb
    const y = c * sb + y0 * cb
    const ty0 = -c * sa
    const tx = -s * cb - ty0 * sb
    const ty = -s * sb + ty0 * cb
    const len = Math.hypot(tx, ty) || 1
    const behind = z < 0 && Math.hypot(x, y) < 1 / 1.3
    const py = cy - y * R
    if (py > p.h + 20 || py < -20) continue
    put(ch, cx + x * R, py, behind ? 0.05 : z > 0 ? 0.75 : 0.3, PLAIN, tx / len, ty / len, -ty / len, tx / len, hash(j, 5))
  }
}
