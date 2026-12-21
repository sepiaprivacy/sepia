// The smaller scroll scenes on the home page: the four steps, the letter typing itself, the request's clock, the live
// activity feed, and the empty globe at the end. Each falls back to its finished state without motion.

import { box, clamp, fit, lerp, monoReady, motion, passProgress, seg, sy, trackProgress, vh, whileVisible } from './engine'
import { field } from './field'
import { PAPER, SEPIA_HI } from './glyphs'

export function steps(root: HTMLElement) {
  const canvas = root.querySelector<HTMLCanvasElement>('canvas[data-shapes]')!
  const items = [...root.querySelectorAll<HTMLElement>('[data-step]')]
  const fl = field(canvas, canvas.dataset.shapes!.split(','), { x: 0.72, y: 0.5 })
  let lastActive = -1
  const update = () => {
    // Page coordinates throughout: cached boxes plus this frame's scroll position, no layout reads.
    const mid = sy + vh * 0.55
    const c = items.map((el) => { const b = box(el); return b.top + Math.min(b.height, vh * 0.5) / 2 })
    let f = 0
    if (mid <= c[0]!) f = 0
    else if (mid >= c[c.length - 1]!) f = c.length - 1
    else for (let i = 0; i < c.length - 1; i++) if (mid >= c[i]! && mid < c[i + 1]!) f = i + (mid - c[i]!) / (c[i + 1]! - c[i]!)
    // Hold on each shape, then morph quickly between them.
    const i = Math.floor(f), k = f - i
    fl.set(i + clamp((k - 0.35) / 0.3))
    const active = Math.round(f)
    if (active !== lastActive) { items.forEach((el, j) => el.classList.toggle('is-on', j === active)); lastActive = active }
  }
  if (!motion) { fl.set(items.length - 1); items.forEach((el) => el.classList.add('is-on')); return }
  whileVisible(root, update, '0px')
}

export function letter(root: HTMLElement) {
  const pre = root.querySelector<HTMLElement>('[data-typed]')!
  const full = pre.textContent ?? ''
  const tl = [...root.querySelectorAll<HTMLElement>('[data-tl]')]
  const fill = root.querySelector<HTMLElement>('[data-tl-fill]')
  const dayEl = root.querySelector<HTMLElement>('[data-day]')
  const dateEl = root.querySelector<HTMLElement>('[data-date]')
  const clock = root.querySelector<HTMLElement>('[data-clock]')!
  const track = root.querySelector<HTMLElement>('[data-track]')!
  const last = Number(tl[tl.length - 1]?.dataset.tl ?? 0)
  if (!motion) return

  // The untyped rest of the letter stays in the layout, invisible, so the sheet never changes size while it types.
  const typed = document.createElement('span')
  const caret = document.createElement('span')
  const rest = document.createElement('span')
  caret.className = 'caret'
  rest.className = 'rest'
  rest.setAttribute('aria-hidden', 'true')
  pre.textContent = ''
  pre.append(typed, caret, rest)
  let n = -1, lastDay = -1, lastFill = -1

  // Pinned on wide screens (CSS: min-width 1000px); on small screens it types as it scrolls past.
  const wide = matchMedia('(min-width: 1000px)')

  whileVisible(root, () => {
    let pt: number, pl: number
    if (wide.matches) {
      const p = trackProgress(track)
      pt = seg(p, 0.0, 0.62)
      pl = seg(p, 0.64, 0.98)
    } else {
      // Keep the caret about 80% down the screen: type as much of the letter as has scrolled into view.
      const b = box(pre)
      pt = clamp((sy + vh * 0.8 - b.top) / b.height)
      pl = passProgress(clock, 0.85, 0.3)
    }
    const k = Math.round(full.length * pt)
    if (k !== n) {
      n = k
      typed.textContent = full.slice(0, k)
      rest.textContent = full.slice(k)
      caret.hidden = k >= full.length
    }
    const day = Math.round(lerp(0, last, pl))
    if (day !== lastDay) {
      lastDay = day
      if (dayEl) dayEl.textContent = String(day).padStart(2, '0')
      let cur = 0
      tl.forEach((el, i) => { const on = day >= Number(el.dataset.tl) && pl > 0; el.classList.toggle('is-on', on); if (on) cur = i })
      if (dateEl) dateEl.textContent = tl[cur]?.dataset.date ?? ''
    }
    if (fill && pl !== lastFill) { lastFill = pl; fill.style.transform = `scaleY(${pl.toFixed(4)})` }
  }, '0px')
}

/** The app preview's activity feed ticks while it's on screen: the newest entry slides in at the top. */
export function feed(root: HTMLElement) {
  const list = root.querySelector<HTMLElement>('[data-feed]')
  const progress = root.querySelector<HTMLElement>('[data-removed]')
  if (!list || !motion) return
  let next = performance.now() + 1800
  let removed = Number(progress?.textContent ?? 0)
  whileVisible(root, (time) => {
    if (time < next) return
    next = time + 2600
    const items = list.children
    const lastItem = items[items.length - 1] as HTMLElement
    list.prepend(lastItem)
    lastItem.classList.remove('is-new')
    void lastItem.offsetWidth
    lastItem.classList.add('is-new')
    if (lastItem.dataset.tone === 'ok' && progress) progress.textContent = String(++removed)
  })
}

/** The globe again, with nothing on it: dotted latitudes and one sepia dot in orbit. */
export function emptyGlobe(canvas: HTMLCanvasElement) {
  let w = 0, h = 0, dpr = 1
  let ctx: CanvasRenderingContext2D | undefined
  const draw = (time: number) => {
    if (!ctx) return
    const t = time / 1000
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    const cx = w / 2, cy = h / 2
    const R = Math.min(w, h) * (w < 700 ? 0.42 : 0.36)
    const tilt = -0.38, ct = Math.cos(tilt), st = Math.sin(tilt)
    const sz = Math.max(1.2, dpr * 1.1)
    ctx.fillStyle = PAPER
    const proj = (lat: number, th: number) => {
      const cl = Math.cos(lat)
      const x = cl * Math.sin(th), y0 = Math.sin(lat), z0 = cl * Math.cos(th)
      return [x, y0 * ct - z0 * st, y0 * st + z0 * ct] as const
    }
    for (let k = 0; k < 13; k++) {
      const lat = lerp(-1.2, 1.2, (k + 0.5) / 13)
      const n = Math.round(96 * Math.cos(lat)) + 12
      for (let i = 0; i < n; i++) {
        const [x, y, z] = proj(lat, (i / n) * Math.PI * 2 + t * 0.05)
        ctx.globalAlpha = z > 0 ? 0.16 + 0.42 * z : 0.08
        ctx.fillRect((cx + x * R) * dpr, (cy - y * R) * dpr, sz, sz)
      }
    }
    for (let m = 0; m < 12; m++) {
      const th = (m / 12) * Math.PI * 2 + t * 0.05
      for (let i = 0; i < 48; i++) {
        const [x, y, z] = proj(lerp(-1.45, 1.45, i / 47), th)
        ctx.globalAlpha = z > 0 ? 0.1 + 0.24 * z : 0.05
        ctx.fillRect((cx + x * R) * dpr, (cy - y * R) * dpr, sz, sz)
      }
    }
    // The one thing still moving: Sepia, keeping watch.
    const a = t * 0.35
    const ox = Math.cos(a) * R * 1.18, oy = Math.sin(a) * R * 0.34
    const front = Math.sin(a) > 0
    ctx.globalAlpha = front || Math.hypot(ox, oy) > R ? 1 : 0.25
    ctx.fillStyle = SEPIA_HI
    ctx.beginPath()
    ctx.arc((cx + ox) * dpr, (cy + oy - R * 0.1) * dpr, 4 * dpr, 0, Math.PI * 2)
    ctx.fill()
    ctx.globalAlpha = 1
  }
  monoReady.then(() => {
    ctx = fit(canvas, (nw, nh, nd) => { w = nw; h = nh; dpr = nd; if (!motion) draw(4000) }, 2)
    whileVisible(canvas, draw)
  })
}
