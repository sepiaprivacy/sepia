// The site's only always-on script (~1 KB): reveals on scroll, numbers that count once, and the camouflage toggle.
// Everything is visible without it; with prefers-reduced-motion it jumps straight to the end state.

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches

function countUp(el: HTMLElement) {
  const to = Number(el.dataset.count)
  if (!Number.isFinite(to)) return
  const fmt = (v: number) => Math.round(v).toLocaleString('en-US')
  if (reduced) { el.textContent = fmt(to); return }
  const dur = 1600
  const t0 = performance.now()
  const step = (t: number) => {
    const p = Math.min(1, (t - t0) / dur)
    el.textContent = fmt(to * (1 - Math.pow(1 - p, 4)))
    if (p < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

// Numbers start at zero (the real value is in the HTML for crawlers and no-JS readers) and count once when seen.
if (!reduced) document.querySelectorAll<HTMLElement>('[data-count]').forEach((el) => (el.textContent = '0'))

const io = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue
      const el = e.target as HTMLElement
      el.classList.add('is-in')
      el.querySelectorAll<HTMLElement>('[data-count]').forEach(countUp)
      if (el.dataset.count) countUp(el)
      io.unobserve(el)
    }
  },
  { rootMargin: '0px 0px -12% 0px', threshold: 0.15 },
)

document.querySelectorAll('[data-reveal], [data-observe]').forEach((el) => io.observe(el))

// Camouflage: a real button, so it works with a keyboard and says what it does.
document.querySelectorAll<HTMLButtonElement>('[data-camo-toggle]').forEach((btn) => {
  const stage = document.getElementById(btn.getAttribute('aria-controls') ?? '')
  if (!stage) return
  btn.hidden = false
  btn.addEventListener('click', () => {
    stage.classList.add('is-in')
    const shown = stage.classList.toggle('is-shown')
    btn.setAttribute('aria-pressed', String(shown))
    btn.textContent = shown ? 'Let Sepia hide' : 'Find Sepia'
  })
})
