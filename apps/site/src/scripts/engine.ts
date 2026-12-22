// The motion engine: one requestAnimationFrame loop for the whole page, running only while some scene is on screen.
// With a mouse, Lenis smooths the wheel. On touch screens there is no Lenis at all (it listens to touch and wheel
// with passive: false), so the browser's own momentum scrolling is untouched.
//
// Nothing in the loop reads layout. Element positions are measured once, cached as page offsets, and re-measured only
// when the layout really changes. The viewport height used for scroll maths is the small viewport (100svh), which
// stays put while iOS Safari's address bar slides in and out; on touch screens, resizes that only change the height
// are ignored entirely. Each frame works from window.scrollY and writes transforms and opacity.
// With prefers-reduced-motion there is no loop: scenes paint one composed frame.

import Lenis from 'lenis'

export const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
export const motion = !reduced
/** Touch-first devices: no smooth-scroll library, lighter canvases. */
export const coarse = matchMedia('(pointer: coarse)').matches
/** Device pixel ratio cap for the canvases. */
export const dprCap = (max = 2) => Math.min(max, coarse ? 1.5 : max)

export type Frame = (time: number, dt: number) => void

const active = new Set<Frame>()
let lenis: Lenis | null = null
let last = 0
let running = false
let ticking = false
/** Scroll position for this frame. */
export let sy = 0

// The small-viewport height, read from a 100svh probe: unlike innerHeight it doesn't change with the address bar.
const probe = document.createElement('div')
probe.setAttribute('aria-hidden', 'true')
probe.style.cssText = 'position:absolute;top:0;left:0;width:0;height:100vh;height:100svh;visibility:hidden;pointer-events:none'
document.documentElement.append(probe)
/** Viewport height (small viewport), cached. */
export let vh = probe.offsetHeight || innerHeight
export let vw = innerWidth

function loop(time: number) {
  const dt = Math.min(64, last ? time - last : 16)
  last = time
  lenis?.raf(time)
  sy = window.scrollY
  for (const f of active) f(time, dt)
  // Idle when nothing is on screen and nothing is smoothing.
  if (active.size || lenis) requestAnimationFrame(loop)
  else { ticking = false; last = 0 }
}
const kick = () => { if (!ticking && running) { ticking = true; requestAnimationFrame(loop) } }

export function start() {
  if (running || reduced) return
  running = true
  document.documentElement.classList.add('motion')
  if (!coarse) {
    lenis = new Lenis({ lerp: 0.085, smoothWheel: true, syncTouch: false, wheelMultiplier: 0.85, anchors: { offset: -96 }, autoRaf: false })
  }
  kick()
}

/** Hold smooth scrolling still while a modal is open (the waitlist dialog), and let it go after. */
export function holdScroll(hold: boolean) {
  if (hold) lenis?.stop()
  else lenis?.start()
}

/** Run `frame` every animation frame while `el` is within (or near) the viewport. */
export function whileVisible(el: Element, frame: Frame, margin = '15% 0px') {
  if (reduced) return
  new IntersectionObserver(
    ([e]) => { if (e!.isIntersecting) { active.add(frame); kick() } else active.delete(frame) },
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
  vh = probe.offsetHeight || innerHeight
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
let lastW = innerWidth
addEventListener('resize', () => {
  // On touch screens the address bar changes only the height: nothing on the page depends on it, so do nothing.
  if (coarse && innerWidth === lastW) return
  lastW = innerWidth
  schedule()
}, { passive: true })
// Content height changes (a FAQ answer opening, fonts arriving) still re-measure, on every device.
let lastDocH = 0
new ResizeObserver(([e]) => {
  const hgt = Math.round(e!.contentRect.height)
  if (hgt === lastDocH) return
  lastDocH = hgt
  schedule()
}).observe(document.body)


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
    const nd = Math.min(dprCap(maxDpr), devicePixelRatio || 1)
    if (nw === w && nh === h && nd === dpr) return
    // On touch screens a height-only change (the address bar) keeps the backing store: the canvas stretches by a few
    // pixels for a moment rather than being reallocated and redrawn from scratch mid-scroll.
    if (coarse && w && nw === w && nd === dpr) return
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
