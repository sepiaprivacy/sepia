// The drawing of one person's list: the globe of records from the front of sepiaprivacy.com, with one word on it for
// each company and the ring around it for people-search pages. It empties as companies say they deleted the person and as
// pages are found gone. The email (a picture made on the server) and the progress page in the app (an SVG) both come
// from here, so they are the same drawing.
//
// It can never show more than the numbers: every company and every page has exactly one place on the near side, where it
// is seen. The words are kinds of data that brokers trade, the same for everybody. None of them is anybody's.

import { MONO } from './mono.ts'

/** The counts it is drawn from (contracts `PageMarks`). */
export interface ListMarks {
  open: number
  struck: number
  gone: number
  faint: number
  pagesUp: number
  pagesGone: number
}
export type Mark = 'open' | 'struck' | 'gone' | 'faint'

const mix = (n: number) => {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b)
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35)
  return (x ^ (x >>> 16)) >>> 0
}

/**
 * What stands in each place. The order in which places empty is fixed, so the drawing of month three is the drawing of
 * day one with holes in it: a place that is empty stays empty while the numbers go up.
 */
export function placesOf(m: ListMarks): { list: Mark[]; pages: ('up' | 'gone')[] } {
  const total = m.open + m.struck + m.gone + m.faint
  const order = Array.from({ length: total }, (_, i) => i).sort((a, b) => mix(a + 101) - mix(b + 101) || a - b)
  const list = new Array<Mark>(total)
  order.forEach((place, i) => (list[place] = i < m.gone ? 'gone' : i < m.gone + m.faint ? 'faint' : i < m.gone + m.faint + m.struck ? 'struck' : 'open'))
  const pages = m.pagesUp + m.pagesGone
  const turn = Array.from({ length: pages }, (_, i) => i).sort((a, b) => mix(a + 7001) - mix(b + 7001) || a - b)
  const ring = new Array<'up' | 'gone'>(pages)
  turn.forEach((place, i) => (ring[place] = i < m.pagesGone ? 'gone' : 'up'))
  return { list, pages: ring }
}

const WORDS = [
  'NAME', 'AGE', 'PHONE', 'ADDRESS', 'EMAIL', 'RELATIVES', 'INCOME', 'RENTER', 'VOTER', 'SPOUSE', 'CELL', 'ZIP', 'EMPLOYER', 'CREDIT', 'ALIAS',
  'HOMEOWNER', 'PETS', 'CAR', 'BIRTHDAY', 'PHOTO', 'SCHOOL', 'NEIGHBORS', 'LOAN', 'MOVED', 'HOBBIES', 'WORK', 'STREET', 'KIDS', 'DEVICE', 'LOCATION',
] as const
const wordAt = (place: number) => WORDS[mix(place + 40_009) % WORDS.length]!

export interface Ink {
  /** One SVG path. */
  d: string
  tone: 'paper' | 'sepia'
  opacity: number
}
export interface Drawing {
  /** The drawing is square: its viewBox is `0 0 size size`. */
  size: number
  inks: Ink[]
  /** What it really holds, counted while it was drawn. The same numbers it was asked for, or it is not shown. */
  drawn: ListMarks
}

const PITCH = -0.3
const ROLL = -0.14
const [CP, SP, CR, SR] = [Math.cos(PITCH), Math.sin(PITCH), Math.cos(ROLL), Math.sin(ROLL)]
/** Nothing stands closer to the rim than this: there a word is too narrow to be seen, and every mark has to be. Large type needs more. */
const rim = (font: number, R: number) => Math.min(0.62, 0.2 + (2.4 * font) / R)
/** A character's cell and a line, in type sizes. */
const CELL = 0.6
const LINE = 1.32
const LEVELS = 5

interface Band {
  lat: number
  /** Half the angle that can be seen. */
  half: number
  words: number[]
  /** Type sizes between two words. */
  gap: number
}

function bandsFor(font: number, R: number): Omit<Band, 'words' | 'gap'>[] {
  const step = (LINE * font) / R
  const n = Math.floor(Math.PI / step)
  return Array.from({ length: n }, (_, k) => ((n - 1) / 2 - k) * step).flatMap((lat) => {
    const c = (rim(font, R) - Math.sin(lat) * SP) / (Math.cos(lat) * CP)
    return c < 1 && Math.cos(lat) > 0.05 ? [{ lat, half: Math.acos(Math.max(-1, c)) }] : []
  })
}

/** Sets `total` words on the near side in the largest type they all fit in, spread evenly from top to bottom. */
function lay(total: number, R: number): { font: number; bands: Band[] } {
  const widths = Array.from({ length: total }, (_, i) => wordAt(i).length * CELL)
  const attempt = (font: number): Band[] | null => {
    const bands = bandsFor(font, R)
    const room = bands.map((b) => (2 * b.half * Math.cos(b.lat) * R) / font)
    const all = room.reduce((a, b) => a + b, 0)
    let at = 0
    let share = 0
    const out: Band[] = []
    for (const [k, b] of bands.entries()) {
      share += room[k]!
      const upTo = k === bands.length - 1 ? total : Math.round((total * share) / all)
      const words: number[] = []
      let used = 0
      while (at < upTo) {
        const w = widths[at]! + (words.length ? CELL : 0)
        if (used + w > room[k]!) break
        used += w
        words.push(at++)
      }
      const text = words.reduce((n, i) => n + widths[i]!, 0)
      out.push({ ...b, words, gap: words.length > 1 ? Math.min(4, (room[k]! - text) / (words.length - 1)) : 0 })
    }
    return at === total ? out : null
  }
  for (let font = R * 0.12; font > R * 0.004; font *= 0.985) {
    const bands = attempt(font)
    if (bands) return { font, bands }
  }
  return { font: R * 0.004, bands: [] }
}

const glyphs = new Map<string, (string | number)[]>()
function glyph(ch: string): (string | number)[] {
  let g = glyphs.get(ch)
  if (!g) glyphs.set(ch, (g = (MONO[ch] ?? '').match(/[A-Z]|-?\d+/g)?.map((t) => (/[A-Z]/.test(t) ? t : Number(t))) ?? []))
  return g
}
/** The same with straight lines for curves: at the size of a phone nobody sees the difference, and it is a fifth of the data. */
const plains = new Map<string, (string | number)[]>()
function plain(ch: string): (string | number)[] {
  let g = plains.get(ch)
  if (!g) {
    const d = (MONO[ch] ?? '').replace(/Q-?\d+ -?\d+ /g, 'L').replace(/C-?\d+ -?\d+ -?\d+ -?\d+ /g, 'L')
    plains.set(ch, (g = d.match(/[A-Z]|-?\d+/g)?.map((t) => (/[A-Z]/.test(t) ? t : Number(t))) ?? []))
  }
  return g
}

class Paper {
  private readonly by = new Map<string, { d: string[]; tone: Ink['tone']; opacity: number }>()
  constructor(private readonly light: boolean) {}
  /** Puts an outline down: `right` and `down` are the character's own axes on the page, for one thousandth of the type. */
  put(outline: (string | number)[], x: number, y: number, right: [number, number], down: [number, number], tone: Ink['tone'], opacity: number) {
    const o = Math.max(1, Math.round(opacity * LEVELS * 2)) / (LEVELS * 2)
    const key = `${tone}${o}`
    let ink = this.by.get(key)
    if (!ink) this.by.set(key, (ink = { d: [], tone, opacity: o }))
    let s = ''
    if (this.light) {
      let [lx, ly] = [0, 0]
      let first = true
      for (let i = 0; i < outline.length; i++) {
        const t = outline[i]!
        if (typeof t === 'string') {
          s += t === 'M' ? 'M' : t === 'Z' ? 'z' : ''
          first = t === 'M'
          continue
        }
        const v = outline[++i] as number
        const [px, py] = [Math.round(x + t * right[0] + v * down[0]), Math.round(y + t * right[1] + v * down[1])]
        if (first) s += `${px} ${py}l`
        else if (px !== lx || py !== ly) s += `${/[lz]$/.test(s) || px < lx ? '' : ' '}${px - lx}${py < ly ? '' : ' '}${py - ly}`
        ;[lx, ly, first] = [px, py, false]
      }
      ink.d.push(s.replace(/lz/g, 'z'))
      return
    }
    for (let i = 0; i < outline.length; i++) {
      const t = outline[i]!
      if (typeof t === 'string') s += t
      else {
        const v = outline[++i] as number
        const [px, py] = [x + t * right[0] + v * down[0], y + t * right[1] + v * down[1]]
        const a = String(Math.round(px * 10) / 10)
        const b = String(Math.round(py * 10) / 10)
        s += `${/[A-Z]$/.test(s) ? '' : ' '}${a} ${b}`
      }
    }
    ink.d.push(s)
  }
  inks(): Ink[] {
    return [...this.by.values()].sort((a, b) => a.opacity - b.opacity).map((i) => ({ d: i.d.join(''), tone: i.tone, opacity: i.opacity }))
  }
}

const bar = (half: number, thick: number) => ['M', -half, -thick, 'L', half, -thick, 'L', half, thick, 'L', -half, thick, 'Z']
const STRIKE = bar(330, 48)
const DOT = bar(60, 60)

/** `light`: for a phone, which has to take the whole drawing as text: whole units and no curves. Give it a `size` of about 1500. */
export function listGlobe(m: ListMarks, size = 600, light = false): Drawing {
  const { list, pages } = placesOf(m)
  const paper = new Paper(light)
  const shape = light ? plain : glyph
  const drawn: ListMarks = { open: 0, struck: 0, gone: 0, faint: 0, pagesUp: 0, pagesGone: 0 }
  const c = size / 2
  const R = size * (pages.length ? 0.408 : 0.46)

  const { font, bands } = lay(list.length, R)
  const k = font / 1000
  for (const b of bands) {
    const [cl, sl] = [Math.cos(b.lat), Math.sin(b.lat)]
    const step = (CELL * font) / (R * cl)
    const length = b.words.reduce((n, i) => n + wordAt(i).length, 0) * step + (b.words.length - 1) * (b.gap / CELL) * step
    let th = -length / 2 + step / 2
    for (const place of b.words) {
      const mark = list[place]!
      drawn[mark]++
      const word = wordAt(place)
      for (const ch of word) {
        const [ct, st] = [Math.cos(th), Math.sin(th)]
        th += step
        if (mark === 'gone') continue
        const z = sl * SP + cl * ct * CP
        const y0 = sl * CP - cl * ct * SP
        const x0 = cl * st
        // East and up on the sphere, seen from the front.
        const east: [number, number] = [ct, st * SP]
        const up: [number, number] = [-sl * st, cl * CP + sl * ct * SP]
        const turn = ([x, y]: [number, number]): [number, number] => [x * CR - y * SR, -(x * SR + y * CR)]
        const [px, py] = turn([x0, y0])
        const right = turn(east).map((v) => v * k) as [number, number]
        const down = turn(up).map((v) => -v * k) as [number, number]
        const near = 0.42 + 0.58 * Math.min(1, z * 1.15)
        const [X, Y] = [c + px * R, c + py * R]
        if (mark === 'struck') {
          paper.put(shape(ch), X, Y, right, down, 'sepia', 0.85 * near)
          paper.put(STRIKE, X, Y, right, down, 'sepia', Math.min(1, 1.15 * near))
        } else paper.put(shape(ch), X, Y, right, down, 'paper', mark === 'open' ? near : 0.26 * near)
      }
      th += (b.gap / CELL) * step
    }
  }

  // The ring: one solid stretch for each page that shows the person. Of a page that is gone a row of dots is left. Plain
  // marks and no words, so that it can still be counted in the width of a phone.
  if (pages.length) {
    const [a, bb] = [1.185 * R, 1.115 * R]
    const roll = -0.42
    const at = (t: number): [number, number, number, number] => {
      const [x, y] = [a * Math.cos(t), bb * Math.sin(t)]
      const [dx, dy] = [-a * Math.sin(t), bb * Math.cos(t)]
      const n = Math.hypot(dx, dy)
      const [cr, sr] = [Math.cos(roll), Math.sin(roll)]
      return [c + x * cr - y * sr, c + x * sr + y * cr, (dx * cr - dy * sr) / n, (dx * sr + dy * cr) / n]
    }
    const share = (Math.PI * 2) / pages.length
    /** Half of a stretch as an angle: a gap as wide as a third of it, and never a whole half circle for a single page. */
    const half = Math.min(share * 0.37, 0.2)
    const thick = size * 0.0052
    pages.forEach((p, i) => {
      drawn[p === 'up' ? 'pagesUp' : 'pagesGone']++
      const middle = (i + 0.5) * share - Math.PI / 2
      if (p === 'up') {
        // Short straight pieces, close enough together to be one curve.
        const steps = Math.max(2, Math.ceil((half * 2) / 0.05))
        const edge = (side: number) => Array.from({ length: steps + 1 }, (_, j) => middle - half + (j / steps) * half * 2).map((t) => {
          const [x, y, tx, ty] = at(t)
          return [x - ty * thick * side, y + tx * thick * side]
        })
        const outline = [...edge(1), ...edge(-1).reverse()]
        paper.put([...outline.flatMap(([x, y], j) => [j ? 'L' : 'M', x!, y!]), 'Z'], 0, 0, [1, 0], [0, 1], 'paper', 1)
        return
      }
      const dots = Math.max(1, Math.min(7, Math.floor((half * 2 * R * 1.15) / (size * 0.017))))
      const k = (size * 0.0028) / 60
      for (let j = 0; j < dots; j++) {
        const [x, y, tx, ty] = at(middle + (dots === 1 ? 0 : (j / (dots - 1) - 0.5) * half * 2))
        paper.put(DOT, x, y, [tx * k, ty * k], [-ty * k, tx * k], 'paper', 0.4)
      }
    })
  }
  return { size, inks: paper.inks(), drawn }
}

/** Whether the drawing holds exactly what the numbers say. */
export const isTrue = (d: Drawing, m: ListMarks): boolean => (Object.keys(d.drawn) as (keyof ListMarks)[]).every((k) => d.drawn[k] === m[k])

export const TONES = { paper: '#F1EEE7', sepia: '#C99B76' } as const

export function drawingSvg(d: Drawing, ground?: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${d.size} ${d.size}" width="${d.size}" height="${d.size}">${ground ? `<rect width="${d.size}" height="${d.size}" fill="${ground}"/>` : ''}${d.inks.map((i) => `<path d="${i.d}" fill="${TONES[i.tone]}" fill-opacity="${i.opacity}"/>`).join('')}</svg>`
}
