// The motion engine: one requestAnimationFrame loop for the whole page. Lenis smooths the mouse wheel only (touch keeps
// the platform's own momentum); every scene registers a frame callback that runs only while it is on screen.
//
// Nothing in the loop reads layout. Element positions are measured once, cached as page offsets, and re-measured only
// when the window or the page height changes; each frame works from window.scrollY alone and writes transforms and
// opacity. With prefers-reduced-motion there is no smooth scrolling and no loop: scenes paint one composed frame.

import Lenis from 'lenis'

export const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
export const motion = !reduced

export type Frame = (time: number, dt: number) => void

const active = new Set<Frame>()
let lenis: Lenis | null = null
let last = 0
let running = false
/** Scroll position for this frame, read once after Lenis has moved the page. */
export let sy = 0
/** Viewport height, cached. */
export let vh = innerHeight
export let vw = innerWidth

function loop(time: number) {
  const dt = Math.min(64, last ? time - last : 16)
  last = time
  lenis?.raf(time)
  sy = window.scrollY
  for (const f of active) f(time, dt)
  requestAnimationFrame(loop)
}

export function start() {
  if (running || reduced) return
  running = true
  document.documentElement.classList.add('motion')
  lenis = new Lenis({
    lerp: 0.085,
    smoothWheel: true,
    syncTouch: false,
    wheelMultiplier: 0.85,
    anchors: { offset: -96 },
    autoRaf: false,
  })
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

// ── Cached geometry ────────────────────────────────────────────────────────────
interface Box { top: number; height: number }
const boxes = new Map<Element, Box>()
const listeners = new Set<() => void>()
const read = (el: Element): Box => {
  const r = el.getBoundingClientRect()
  return { top: r.top + window.scrollY, height: r.height }
}
function remeasure() {
  vh = innerHeight
  vw = innerWidth
  sy = window.scrollY
  for (const el of boxes.keys()) boxes.set(el, read(el))
  for (const f of listeners) f()
}
let queued = 0
const schedule = () => {
  if (queued) return
  queued = requestAnimationFrame(() => { queued = 0; remeasure() })
}
addEventListener('resize', schedule)
new ResizeObserver(schedule).observe(document.documentElement)

/** An element's page offset and height, measured once and kept current on resize. Don't use on sticky elements. */
export function box(el: Element): Box {
  let b = boxes.get(el)
  if (!b) { b = read(el); boxes.set(el, b) }
  return b
}
/** Called after every re-measure, for scenes that cache their own sizes. */
export function onMeasure(f: () => void) { listeners.add(f) }

/** How far a tall track has scrolled: 0 when its top meets the top of the viewport, 1 when its bottom meets the bottom. */
export function trackProgress(el: Element) {
  const b = box(el)
  const span = b.height - vh
  return span <= 0 ? 0 : clamp((sy - b.top) / span)
}
/** Progress of an element through the viewport: 0 when its top is at `from` (share of viewport height), 1 at `to`. */
export function passProgress(el: Element, from = 0.9, to = 0.2) {
  const top = (box(el).top - sy) / vh
  return clamp((from - top) / (from - to))
}

export const clamp = (v: number, a = 0, b = 1) => (v < a ? a : v > b ? b : v)
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
/** Map v from [a, b] to [0, 1], clamped. */
export const seg = (v: number, a: number, b: number) => clamp((v - a) / (b - a))
export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
export const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)

/** Size a canvas to its box at the device pixel ratio (capped), and call back on every resize. */
export function fit(canvas: HTMLCanvasElement, onResize: (w: number, h: number, dpr: number) => void, maxDpr = 2) {
  const ctx = canvas.getContext('2d', { alpha: true })!
  let w = 0, h = 0, dpr = 1
  const apply = (entries: ResizeObserverEntry[]) => {
    const r = entries[0]!.contentRect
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
