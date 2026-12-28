// A quiet field of legal vocabulary on ink, with a shape drawn into it by brightness alone. Shapes are signed distance
// functions, so one can morph into the next (the people on the home page) without any image assets.

import { atlas, LEGAL, PAPER, RECORDS, SEPIA, SEPIA_HI, type Atlas } from './glyphs'
import { fit, monoReady, motion, whileVisible } from './engine'

type V = [number, number]
const len = (x: number, y: number) => Math.hypot(x, y)
const circle = (p: V, cx: number, cy: number, r: number) => len(p[0] - cx, p[1] - cy) - r
const box = (p: V, cx: number, cy: number, bx: number, by: number, rad = 0) => {
  const qx = Math.abs(p[0] - cx) - bx + rad, qy = Math.abs(p[1] - cy) - by + rad
  return len(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad
}
const segment = (p: V, ax: number, ay: number, bx: number, by: number, r: number) => {
  const pax = p[0] - ax, pay = p[1] - ay, bax = bx - ax, bay = by - ay
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)))
  return len(pax - bax * h, pay - bay * h) - r
}
const cut = (a: number, b: number) => Math.max(a, -b)

/** Unit space: the shape fits in roughly [-1, 1]. */
export const SHAPES: Record<string, (p: V) => number> = {
  // 001 audit: a magnifying glass.
  lens: (p) => Math.min(Math.abs(circle(p, -0.18, -0.18, 0.52)) - 0.1, segment(p, 0.24, 0.24, 0.78, 0.78, 0.11)),
  // 002 authorize: one page, lines of text, a signature stroke.
  page: (p) => {
    let d = box(p, 0, 0, 0.56, 0.76, 0.04)
    for (let i = 0; i < 4; i++) d = cut(d, box(p, -0.06 + (i === 3 ? -0.14 : 0), -0.48 + i * 0.2, i === 3 ? 0.28 : 0.38, 0.032))
    d = cut(d, segment(p, -0.36, 0.5, 0.06, 0.42, 0.035))
    d = cut(d, segment(p, 0.06, 0.42, 0.34, 0.54, 0.035))
    return d
  },
  // 003 Sepia writes: an envelope.
  envelope: (p) => {
    const b = box(p, 0, 0.02, 0.86, 0.56, 0.03)
    const flap = Math.min(segment(p, -0.86, -0.54, 0, 0.12, 0.035), segment(p, 0.86, -0.54, 0, 0.12, 0.035))
    return cut(b, flap)
  },
  // 004 Sepia follows up: an empty ring.
  ring: (p) => Math.abs(circle(p, 0, 0, 0.7)) - 0.035,
  // Where you live: a roof, walls, a door.
  house: (p) => {
    const roof = Math.max((Math.abs(p[0]) * 0.64 - (p[1] + 0.76) * 0.82) / 1.04, p[1] + 0.06)
    return cut(Math.min(roof, box(p, 0, 0.32, 0.6, 0.42)), box(p, 0, 0.48, 0.15, 0.28))
  },
  // The call: a phone with an empty screen.
  phone: (p) => cut(cut(box(p, 0, 0, 0.44, 0.8, 0.12), box(p, 0, -0.06, 0.33, 0.56, 0.03)), circle(p, 0, 0.65, 0.05)),
  // The argument: a speech bubble with three dots.
  bubble: (p) => {
    let d = Math.min(box(p, 0, -0.12, 0.84, 0.5, 0.16), segment(p, -0.34, 0.3, -0.52, 0.66, 0.1))
    for (const x of [-0.38, 0, 0.38]) d = cut(d, circle(p, x, -0.12, 0.1))
    return d
  },
  lock: (p) => {
    const body = box(p, 0, 0.3, 0.62, 0.46, 0.05)
    const shackle = Math.max(Math.abs(circle(p, 0, -0.2, 0.4)) - 0.1, p[1] - (-0.12))
    const legs = Math.min(box(p, -0.4, -0.06, 0.1, 0.2), box(p, 0.4, -0.06, 0.1, 0.2))
    const hole = Math.min(circle(p, 0, 0.22, 0.11), box(p, 0, 0.38, 0.045, 0.14))
    return cut(Math.min(body, shackle, legs), hole)
  },
  terminal: (p) => {
    let d = box(p, 0, 0, 0.9, 0.62, 0.04)
    d = cut(d, box(p, 0, -0.5, 0.9, 0.025))
    d = cut(d, segment(p, -0.62, -0.14, -0.38, 0.06, 0.05))
    d = cut(d, segment(p, -0.38, 0.06, -0.62, 0.26, 0.05))
    d = cut(d, box(p, -0.06, 0.26, 0.2, 0.045))
    return d
  },
  coin: (p) => cut(circle(p, 0, 0, 0.72), Math.abs(circle(p, 0, 0, 0.54)) - 0.03),
}

export interface Field {
  /** Morph position: 0 = first shape, 1 = second, ... */
  set(f: number): void
}

export function field(canvas: HTMLCanvasElement, shapes: string[], opts: { x?: number; y?: number; scale?: number; driven?: boolean; /** `records`: what a listing holds, instead of the legal vocabulary. */ words?: string } = {}): Field {
  let w = 0, h = 0, dpr = 1, A: Atlas | undefined, cell = 13
  let f = 0
  const fns = shapes.map((s) => SHAPES[s] ?? SHAPES.ring!)
  let ctx: CanvasRenderingContext2D | undefined
  const words = opts.words === 'records' ? RECORDS : LEGAL
  const text = words.repeat(3)

  const draw = (time: number) => {
    if (!A || !ctx) return
    const t = time / 1000
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    const narrow = w < 900
    const cx = w * (narrow ? 0.5 : opts.x ?? 0.7), cy = h * (opts.y ?? 0.5)
    const S = Math.min(w * (narrow ? 0.42 : 0.3), h * 0.36) * (opts.scale ?? 1)
    const i0 = Math.max(0, Math.min(fns.length - 1, Math.floor(f)))
    const i1 = Math.min(fns.length - 1, i0 + 1)
    const k = f - i0
    const mix = k * k * (3 - 2 * k)
    const p: V = [0, 0]
    const cols = Math.ceil(w / cell), rows = Math.ceil(h / cell)
    const inside = narrow ? 0.55 : 0.92
    for (let r = 0; r < rows; r++) {
      const speed = ((r * 7919) % 5) - 2
      const shift = Math.floor(t * speed * 1.2 + r * 13)
      const y = r * cell + cell / 2
      for (let c = 0; c < cols; c++) {
        const ch = text[(((c + shift) % text.length) + text.length) % text.length]!
        if (ch === ' ') continue
        const x = c * cell + cell / 2
        p[0] = (x - cx) / S; p[1] = (y - cy) / S
        const d0 = fns[i0]!(p)
        const d = mix > 0 ? d0 + (fns[i1]!(p) - d0) * mix : d0
        const px = d * S
        let a: number, col = 0
        if (px < -cell * 0.5) a = inside
        else if (px < cell * 0.6) {
          const flick = Math.sin(c * 12.9898 + r * 78.233 + Math.floor(t * 6)) * 43758.5453
          a = (flick - Math.floor(flick)) > 0.5 ? inside * 0.7 : 0.18
        } else {
          a = 0.075
          const hsh = Math.sin(c * 3.1 + r * 17.7) * 9137.13
          if (hsh - Math.floor(hsh) > 0.993) { col = 1; a = 0.55 }
        }
        ctx.globalAlpha = a
        A.stamp(ctx, A.index(ch), col, x * dpr, y * dpr)
      }
    }
    // The vacancy left by a removed listing gets the one sepia dot.
    const ringW = (shapes[i0] === 'ring' ? 1 - mix : 0) + (i1 !== i0 && shapes[i1] === 'ring' ? mix : 0)
    if (ringW > 0.01) {
      ctx.globalAlpha = ringW
      ctx.fillStyle = SEPIA_HI
      ctx.beginPath()
      ctx.arc(cx * dpr, cy * dpr, 5 * dpr, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }

  monoReady.then(() => {
    ctx = fit(canvas, (nw, nh, nd) => {
      w = nw; h = nh; dpr = nd
      cell = w < 900 ? 11 : 13
      A = atlas(words + '·', [PAPER, SEPIA], w < 900 ? 9.5 : 11, dpr, 440)
      if (!motion) draw(0)
    }, innerWidth < 900 ? 1.5 : 1.75)
    // The text drifts by whole cells a few times a second; repaint on a morph change, otherwise about 20 times a second.
    let lastF = -1, lastT = 0
    whileVisible(canvas, (time) => {
      if (f === lastF && time - lastT < 48) return
      lastF = f; lastT = time
      draw(time)
    })
  })

  return { set: (v) => { f = v } }
}

/** Every [data-field] canvas that is not driven by a scene. */
export function fields() {
  document.querySelectorAll<HTMLCanvasElement>('canvas[data-field]').forEach((c) => {
    field(c, c.dataset.field!.split(','), { x: Number(c.dataset.x ?? 0.5), y: Number(c.dataset.y ?? 0.5), scale: Number(c.dataset.scale ?? 1) })
  })
}
