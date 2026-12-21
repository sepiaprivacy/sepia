// The motion engine: one requestAnimationFrame loop for the whole page. Lenis smooths the wheel; every scene registers
// a frame callback and is only called while it is on screen. With prefers-reduced-motion there is no smooth scrolling
// and no loop: scenes paint one composed frame and stay still.

import Lenis from 'lenis'

export const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
export const motion = !reduced

export type Frame = (time: number, dt: number) => void

const active = new Set<Frame>()
let lenis: Lenis | null = null
let last = 0
let running = false

function loop(time: number) {
  const dt = Math.min(64, last ? time - last : 16)
  last = time
  lenis?.raf(time)
  for (const f of active) f(time, dt)
  requestAnimationFrame(loop)
}

export function start() {
  if (running || reduced) return
  running = true
  document.documentElement.classList.add('motion')
  lenis = new Lenis({ lerp: 0.11, wheelMultiplier: 0.9, anchors: { offset: -96 } })
  requestAnimationFrame(loop)
}

/** Run `frame` every animation frame while `el` is within (or near) the viewport. */
export function whileVisible(el: Element, frame: Frame, margin = '15% 0px') {
  if (reduced) return
  new IntersectionObserver(
    ([e]) => (e!.isIntersecting ? active.add(frame) : active.delete(frame)),
    { rootMargin: margin },
  ).observe(el)
}

/** How far a tall track has scrolled past the top of the viewport: 0 when its top meets the top, 1 when its bottom meets the bottom. */
export function trackProgress(el: Element) {
  const r = el.getBoundingClientRect()
  const span = r.height - innerHeight
  return span <= 0 ? 0 : clamp(-r.top / span)
}

/** Progress of an element passing through the viewport: 0 when its top is at `from` (share of the viewport height), 1 when it is at `to`. */
export function passProgress(el: Element, from = 0.9, to = 0.2) {
  const top = el.getBoundingClientRect().top / innerHeight
  return clamp((from - top) / (from - to))
}

export const clamp = (v: number, a = 0, b = 1) => (v < a ? a : v > b ? b : v)
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
/** Map v from [a, b] to [0, 1], clamped. */
export const seg = (v: number, a: number, b: number) => clamp((v - a) / (b - a))
export const smooth = (t: number) => t * t * (3 - 2 * t)
export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)

/** Size a canvas to its box at the device pixel ratio (capped), and call back on every resize. */
export function fit(canvas: HTMLCanvasElement, onResize: (w: number, h: number, dpr: number) => void, maxDpr = 2) {
  const ctx = canvas.getContext('2d', { alpha: true })!
  let w = 0, h = 0, dpr = 1
  const apply = () => {
    const r = canvas.getBoundingClientRect()
    const nw = Math.round(r.width), nh = Math.round(r.height)
    const nd = Math.min(maxDpr, devicePixelRatio || 1)
    if (nw === w && nh === h && nd === dpr) return
    w = nw; h = nh; dpr = nd
    canvas.width = Math.max(1, Math.round(w * dpr))
    canvas.height = Math.max(1, Math.round(h * dpr))
    onResize(w, h, dpr)
  }
  // The observer's first callback is the initial sizing, after the caller has the context in hand.
  new ResizeObserver(apply).observe(canvas)
  return ctx
}

/** Fonts the canvases draw with. Canvases wait for them so the first frame is set in Geist Mono, not a fallback. */
export const monoReady = document.fonts?.load('500 12px "Geist Mono Variable"').catch(() => []) ?? Promise.resolve([])
