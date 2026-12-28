// Shared drawing kit for the character fields: a glyph atlas (every character pre-rendered once per colour, then
// stamped with drawImage, which is far cheaper than fillText thousands of times a frame) and a small value noise.

import { color } from '@sepia/brand'

export const PAPER = '#f1eee7'
export const INK = '#1f1b18'
export const SEPIA = '#8a5a3b'
/** The ink at its densest, and the one dot: the accent as it is on dark panels (--sepia-on-ink). */
export const SEPIA_HI = color.sepiaOnInk

/** Light to dense, for ink. */
export const RAMP = '·:;-=+*x%#@'

export interface Atlas {
  /** Glyph cell size in device pixels. */
  cw: number
  ch: number
  /** Draw glyph `code` in colour `c` centred at device pixel (x, y), with the current transform. */
  stamp(ctx: CanvasRenderingContext2D, code: number, c: number, x: number, y: number): void
  /** Same, centred on the origin of the current transform (for rotated text). */
  stamp0(ctx: CanvasRenderingContext2D, code: number, c: number): void
  index(ch: string): number
}

export function atlas(chars: string, colors: string[], px: number, dpr: number, weight = 450): Atlas {
  const list = [...new Set([...chars])]
  const fpx = Math.round(px * dpr)
  const cw = Math.ceil(fpx * 0.68)
  const ch = Math.ceil(fpx * 1.3)
  const cols = 32
  const rows = Math.ceil(list.length / cols)
  const cv = document.createElement('canvas')
  cv.width = cols * cw
  cv.height = rows * ch * colors.length
  const g = cv.getContext('2d')!
  g.font = `${weight} ${fpx}px "Geist Mono Variable", ui-monospace, monospace`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  colors.forEach((col, ci) => {
    g.fillStyle = col
    list.forEach((c, i) => g.fillText(c, (i % cols) * cw + cw / 2, ci * rows * ch + Math.floor(i / cols) * ch + ch / 2 + fpx * 0.04))
  })
  const map = new Map(list.map((c, i) => [c, i]))
  const sx = (i: number) => (i % cols) * cw
  const sy = (i: number, c: number) => c * rows * ch + Math.floor(i / cols) * ch
  return {
    cw, ch,
    index: (c) => map.get(c) ?? map.get(' ') ?? 0,
    stamp(ctx, i, c, x, y) { ctx.drawImage(cv, sx(i), sy(i, c), cw, ch, x - cw / 2, y - ch / 2, cw, ch) },
    stamp0(ctx, i, c) { ctx.drawImage(cv, sx(i), sy(i, c), cw, ch, -cw / 2, -ch / 2, cw, ch) },
  }
}

/** A seeded pseudo-random generator, so every visit draws the same composition. */
export function rng(seed = 7) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const hash = (x: number, y: number) => {
  let h = (x * 374761393 + y * 668265263) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** 2D value noise in [0, 1]. */
export function noise(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y)
  const xf = x - xi, yf = y - yi
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf)
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

/** Three octaves of value noise in [0, 1]. */
export function fbm(x: number, y: number) {
  return (noise(x, y) * 0.57 + noise(x * 2.03 + 11.7, y * 2.03 - 3.1) * 0.29 + noise(x * 4.1 - 7.3, y * 4.1 + 5.9) * 0.14)
}

export const sstep = (a: number, b: number, v: number) => {
  const t = v <= a ? 0 : v >= b ? 1 : (v - a) / (b - a)
  return t * t * (3 - 2 * t)
}

/** Words the law and the paperwork are made of: the texture of every "clean" field on the site. */
export const LEGAL = 'DELETE · OPT OUT · § 1798.105 · § 1798.120 · DO NOT SELL · 45 DAYS · AUTHORIZED AGENT · ART. 17 GDPR · RIGHT TO ERASURE · CONFIRM IN WRITING · NO ID REQUIRED · REQ-1A2B3C4D · FINAL NOTICE · REMINDER · COMPLAINT PACKET · PIPEDA · UK GDPR · RE-SCAN · REMOVED · '
/** What a listing holds: the field behind the people who look you up. */
export const RECORDS = 'HOME ADDRESS · PHONE NUMBER · RELATIVES · AGE · PAST ADDRESSES · EMAIL · ASSOCIATES · ALSO KNOWN AS · NEIGHBORS · VIEW FULL REPORT · FOR SALE · '
