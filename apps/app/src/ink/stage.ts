// The picture in a browser. Each page brings its own canvas and stage, and a stage starts where the one before it stood:
// the globe of one step becomes the map of the next without a cut. Characters are stamped from a prepared sheet, which is far cheaper than setting type thousands of times a frame (the site does the same).
//
// It costs nothing while nobody looks: no frame is drawn when the canvas is out of sight, and the slow turning runs
// down to a standstill a while after the last thing that happened. With reduced motion every scene is one still frame.

import { color } from '@sepia/brand'
import { fonts } from '../theme/tokens'
import { BRIGHT, CARET, companyGlobe, drawGlobe, drawOrbit, recordGlobe, STRUCK, type Globe, type Kind } from './globe'
import { hash, LINES, plain } from './records'
import { cellOf, drawable, globeRadius, isGlobe, lineFont, lookOf, latOf, middle, TILT, wallOf, type Panel, type Scene, type Wall } from './scene'

const COLORS = [color.onInk, color.onInk, color.sepiaOnInk, color.onInk]
/** How long the picture keeps moving by itself after the last change. */
const AWAKE_MS = 40_000
const MIX_MS = 700
/** How long a company stays bright under its line once its letter has gone. */
export const FRESH_MS = 4000

class Sheet {
  private canvas = document.createElement('canvas')
  private at = new Map<string, number>()
  private cw: number
  private ch: number
  private fpx: number
  private static COLS = 32
  private static ROWS = 14
  constructor(px: number, dpr: number) {
    this.fpx = Math.round(px * dpr)
    this.cw = Math.ceil(this.fpx * 0.68)
    this.ch = Math.ceil(this.fpx * 1.3)
    this.canvas.width = Sheet.COLS * this.cw
    this.canvas.height = Sheet.ROWS * this.ch
  }
  /** Each character is set once, the first time it is asked for: plain and in the caret's colour. */
  stamp(g: CanvasRenderingContext2D, ch: string, kind: Kind, x: number, y: number, k = 1) {
    const key = kind === CARET ? `accent ${ch}` : ch
    let i = this.at.get(key)
    if (i === undefined) {
      i = this.at.size
      if (i >= Sheet.COLS * Sheet.ROWS) return
      this.at.set(key, i)
      const s = this.canvas.getContext('2d')!
      s.font = `${this.fpx}px "${fonts.monoMedium}", monospace`
      s.textAlign = 'center'
      s.textBaseline = 'middle'
      s.fillStyle = COLORS[kind]!
      s.fillText(ch, (i % Sheet.COLS) * this.cw + this.cw / 2, Math.floor(i / Sheet.COLS) * this.ch + this.ch / 2 + this.fpx * 0.04)
    }
    g.drawImage(this.canvas, (i % Sheet.COLS) * this.cw, Math.floor(i / Sheet.COLS) * this.ch, this.cw, this.ch, x - (this.cw * k) / 2, y - (this.ch * k) / 2, this.cw * k, this.ch * k)
  }
}

export class Stage {
  private canvas: HTMLCanvasElement | null = null
  private g: CanvasRenderingContext2D | null = null
  private scene: Scene = { kind: 'globe' }
  private panel: Panel = { w: 0, h: 0, wide: true, foot: 0, aside: false }
  private dpr = 1
  private still = false
  private sheets = new Map<string, Sheet>()
  /** Where the globe is on its way to what the scene asks for; it outlives the canvas. */
  private now: { records: number; companies: number; wall: number; zoom: number; dim: number; gap: number; low: number } | null = null
  private records: Globe | null = null
  private companies: Globe | null = null
  private bright = ''
  /** When each company was first seen struck through. */
  private gone = new Map<string, number>()
  private from: Wall | null = null
  private to: Wall | null = null
  private mixAt = 0
  private stale = true
  private time = 7
  private pace = 1
  private awake = 0
  private last = 0
  private drawn = 0
  /** What one frame has cost lately, in milliseconds. */
  private cost = 0
  private frame = 0
  private inSight = true
  private watch: IntersectionObserver | null = null
  private static before: Stage | null = null

  constructor() {
    const b = Stage.before
    if (b) {
      const { now, time, panel, dpr, sheets, records, companies, bright, gone, to } = b
      Object.assign(this, { now: now && { ...now }, time, panel, dpr, sheets, records, companies, bright, gone, to })
    }
    Stage.before = this
  }

  attach(canvas: HTMLCanvasElement, still: boolean) {
    this.canvas = canvas
    this.g = canvas.getContext('2d')
    this.still = still
    this.inSight = true
    this.watch = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([e]) => {
      this.inSight = e?.isIntersecting ?? true
      if (this.inSight) this.wake()
    })
    this.watch?.observe(canvas)
  }
  detach(canvas: HTMLCanvasElement) {
    if (this.canvas !== canvas) return
    this.watch?.disconnect()
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.canvas = this.g = null
    // Only the next page may carry on from here. After that nothing of it (a name, a place) is kept.
    setTimeout(() => {
      if (Stage.before === this) Stage.before = null
    }, 2000)
  }
  size(p: Panel) {
    if (!this.canvas) return
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1)
    const same = p.w === this.panel.w && p.h === this.panel.h && p.wide === this.panel.wide && p.foot === this.panel.foot && p.aside === this.panel.aside
    if (dpr !== this.dpr) this.sheets.clear()
    if (!same) {
      this.records = this.companies = null
      // A wall drawn for another panel has no place in this one.
      this.from = this.to = null
    }
    this.panel = p
    this.dpr = dpr
    this.stale = true
    const [w, h] = [Math.round(p.w * dpr), Math.round(p.h * dpr)]
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
    this.draw(performance.now())
    this.wake()
  }
  show(scene: Scene) {
    this.scene = scene
    this.stale = true
    if (scene.kind === 'companies') for (const n of scene.struck) if (!this.gone.has(n)) this.gone.set(n, performance.now())
    this.wake()
  }
  /** The type has loaded: what was set before that is set again. */
  refresh() {
    this.sheets.clear()
    this.wake()
  }
  private wake() {
    this.awake = performance.now() + AWAKE_MS
    if (this.still) return this.draw(performance.now())
    if (this.canvas && !this.frame) {
      this.last = 0
      this.frame = requestAnimationFrame(this.tick)
    }
  }
  private tick = (at: number) => {
    this.frame = 0
    if (!this.canvas || !this.inSight) return
    const dt = Math.min(60, this.last ? at - this.last : 16)
    this.last = at
    this.pace += ((at < this.awake ? 1 : 0) - this.pace) * (1 - Math.exp(-dt / 900))
    this.time += (dt / 1000) * this.pace
    const moving = this.ease(dt)
    // While nothing changes from one scene to another, the site's own rates do: the globe 30 times a second, a wall 20.
    // A slow computer draws fewer, so that the picture never takes more than a small part of its time.
    const rest = moving ? this.cost * 1.5 : Math.max(isGlobe(this.scene) ? 30 : 48, this.cost * 6)
    if (at - this.drawn >= rest) {
      const from = performance.now()
      this.draw(at)
      this.cost += (performance.now() - from - this.cost) * 0.2
    }
    if (moving || this.pace > 0.004) this.frame = requestAnimationFrame(this.tick)
  }
  /** One step towards the scene. True while there is still some way to go. */
  private ease(dt: number): boolean {
    const { scene, panel } = this
    const look = lookOf(scene, panel)
    // The globe stays as it was seen while a wall takes its place, and is there when it comes back.
    const seen = isGlobe(scene) || !this.now ? look : this.now
    const goal = { records: Number(isGlobe(scene) && scene.kind !== 'companies'), companies: Number(scene.kind === 'companies'), wall: Number(!isGlobe(scene)), zoom: seen.zoom, dim: seen.dim, gap: seen.gap, low: seen.low }
    if (!this.now || this.still) {
      this.now = goal
      return false
    }
    const k = 1 - Math.exp(-dt / 210)
    let far = 0
    for (const key of Object.keys(goal) as (keyof typeof goal)[]) {
      const d = goal[key] - this.now[key]
      far = Math.max(far, Math.abs(d))
      this.now[key] = Math.abs(d) < 0.004 ? goal[key] : this.now[key] + d * (key === 'zoom' ? k * 0.75 : k)
    }
    return far >= 0.004 || (!!this.from && performance.now() - this.mixAt < MIX_MS)
  }
  private sheet(px: number): Sheet {
    const key = px.toFixed(1)
    let s = this.sheets.get(key)
    if (!s) this.sheets.set(key, (s = new Sheet(px, this.dpr)))
    return s
  }
  private draw(at: number) {
    const { g, panel: p } = this
    if (!g || p.w < 1 || p.h < 1) return
    if (!this.now || this.still) this.ease(0)
    this.drawn = at
    const now = this.now!
    if (this.stale) {
      this.stale = false
      const next = wallOf(this.scene, p)
      if (next && next.key !== this.to?.key) {
        this.from = this.to
        this.to = next
        this.mixAt = at
      } else if (next && this.to) Object.assign(this.to, { bright: next.bright, dim: next.dim, flicker: next.flicker })
    }
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.clearRect(0, 0, g.canvas.width, g.canvas.height)
    if (now.records > 0.02) this.globe((this.records ??= recordGlobe(p)), now.records, at)
    if (now.companies > 0.02) {
      const bright = this.scene.kind === 'companies' ? this.scene.bright.map(plain).join('|') : this.bright
      if (!this.companies || bright !== this.bright) this.companies = companyGlobe(p, this.scene.kind === 'companies' ? this.scene.bright : [])
      this.bright = bright
      this.globe(this.companies, now.companies, at)
    }
    if (now.wall > 0.02 && this.to) {
      const mix = this.from && !this.still ? Math.min(1, (at - this.mixAt) / MIX_MS) : 1
      const seen = now.wall > 0.98 ? 1.01 : now.wall
      if (this.from && mix < 1) this.wall(this.from, (o) => o <= seen && o >= mix)
      else this.from = null
      this.wall(this.to, (o) => o <= seen && (mix >= 1 || o < mix))
    }
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.globalAlpha = 1
  }
  private globe(globe: Globe, seen: number, at: number) {
    const { scene, panel: p, dpr } = this
    const g = this.g!
    const now = this.now!
    const size = lineFont(p)
    // Close up, the characters come from a sheet that was set larger.
    const big = now.zoom > 1.35
    const sheet = this.sheet(big ? size * 3 : size)
    const k = big ? now.zoom / 3 : now.zoom
    const cut = seen > 0.98 ? 1.01 : seen
    const alone = scene.kind === 'line' && !!scene.alone
    if (now.zoom < 1.4 && !alone) this.dots(cut)
    const text = scene.kind === 'line' && drawable(scene.text) ? scene.text : ''
    const struck = scene.kind === 'companies' ? new Set(scene.bright.flatMap((n, i) => (scene.struck.includes(n) ? [i] : []))) : undefined
    const fresh = scene.kind === 'companies' && !this.still ? new Set(scene.bright.flatMap((n, i) => (at - (this.gone.get(n) ?? -FRESH_MS) < FRESH_MS ? [i] : []))) : undefined
    const put = (ch: string, x: number, y: number, a: number, kind: Kind, rx: number, ry: number, ux: number, uy: number, order: number) => {
      if (order > cut) return
      g.globalAlpha = a
      g.setTransform(rx, -ry, -ux, uy, x * dpr, y * dpr)
      // The line runs behind the letters: over them it turned one letter into another.
      if (kind === STRUCK) {
        const w = size * 0.66 * now.zoom * dpr
        g.globalAlpha = Math.max(0.6, a)
        g.fillStyle = color.sepiaOnInk
        g.fillRect(-w / 2 - 0.5, -dpr, w + 1, 2 * dpr)
        g.globalAlpha = a
      }
      if (ch !== ' ') sheet.stamp(g, ch, kind === BRIGHT ? BRIGHT : kind === CARET ? CARET : 0, 0, 0, k)
    }
    // Seen for most of its turn, and never away for longer than a third of a second.
    const caret = this.still || this.pace < 0.5 || (at / 1000) % 1.1 < 0.77
    drawGlobe(globe, p, { ...now, t: this.time, text, caret, alone, struck, fresh, hole: scene.kind === 'line' && !text && scene.text ? 16 : undefined }, put)
    const ring = Math.min(1, Math.max(0, 1 - (now.zoom - 1) / 0.35)) * Math.min(1, seen)
    if (!globe.sways && !alone && ring > 0.02) drawOrbit(p, { ...now, t: this.time }, (ch, x, y, a, ...rest) => put(ch, x, y, a * ring, ...rest))
  }
  /** Bare latitudes behind the lines, as on the site. */
  private dots(seen: number) {
    const { panel: p, dpr } = this
    const g = this.g!
    const now = this.now!
    const R = globeRadius(p) * now.zoom
    const [cx, cy] = [middle(p), (p.h - p.foot) / 2 + now.low * globeRadius(p)]
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.fillStyle = color.onInk
    for (let k = 0; k < LINES; k += 2) {
      const lat = latOf(k)
      const [cl, sl] = [Math.cos(lat), Math.sin(lat)]
      for (let i = 0; i < 72; i++) {
        const th = (i / 72) * Math.PI * 2 + this.time * 0.03
        const z0 = cl * Math.cos(th)
        const z = sl * Math.sin(TILT) + z0 * Math.cos(TILT)
        g.globalAlpha = (z > 0 ? 0.16 : 0.06) * Math.min(1, seen)
        g.fillRect((cx + cl * Math.sin(th) * R) * dpr, (cy - (sl * Math.cos(TILT) - z0 * Math.sin(TILT)) * R) * dpr, dpr, dpr)
      }
    }
  }
  private wall(w: Wall, keep: (order: number) => boolean) {
    const g = this.g!
    const { dpr } = this
    const sheet = this.sheet(w.cell * (w.cell < 9 ? 1.04 : 0.87))
    const beat = this.still ? 0 : Math.floor(this.time * 3)
    g.setTransform(1, 0, 0, 1, 0, 0)
    for (let r = 0; r < w.rows; r++) {
      const shift = r * 13 + (this.still ? 0 : Math.floor(this.time * (((r * 7919) % 5) - 2) * 0.7))
      for (let c = 0; c < w.cols; c++) {
        const i = r * w.cols + c
        if (!keep(hash(c, r))) continue
        const { ch, a, accent } = cellOf(w, i, shift, beat)
        if (ch === ' ' || a < 0.02) continue
        g.globalAlpha = a
        sheet.stamp(g, ch, accent ? CARET : 0, (c + 0.5) * w.cell * dpr, (r + 0.5) * w.cell * dpr)
      }
    }
    if (!w.dot || !keep(0.5)) return
    g.globalAlpha = 1
    g.fillStyle = color.sepiaOnInk
    g.beginPath()
    g.arc(w.dot.x * dpr, w.dot.y * dpr, 5 * dpr, 0, Math.PI * 2)
    g.fill()
  }
}
