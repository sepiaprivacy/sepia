// The hero: a slowly turning globe of the personal data brokers trade, set in Geist Mono and wrapped on a sphere.
// Scrolling drops sepia ink into it. The ink blooms through the field (noise-warped fronts from three drops), every
// character it reaches turns sepia and dissolves, then the ink itself dries back until the panel is clean. A paper
// circle then opens from the centre onto the registry numbers.

import { atlas, fbm, PAPER, rng, SEPIA, SEPIA_HI, RAMP, sstep, type Atlas } from './glyphs'
import { clamp, easeInOut, fit, lerp, monoReady, motion, seg, trackProgress, whileVisible } from './engine'

const FIRST = ['JORDAN', 'MARIA', 'DAVID', 'PRIYA', 'JAMES', 'LINDA', 'KEVIN', 'ANA', 'ROBERT', 'MEI', 'CARLOS', 'SARAH', 'DANIEL', 'AISHA', 'THOMAS', 'EMILY', 'MARCUS', 'NINA', 'PAUL', 'GRACE']
const LAST = ['KIM', 'GARCIA', 'NGUYEN', 'PATEL', 'SMITH', 'JOHNSON', 'LOPEZ', 'CHEN', 'BROWN', 'DAVIS', 'MARTINEZ', 'WILSON', 'TAYLOR', 'REYES', 'MOORE', 'LEE', 'WALKER', 'HALL', 'YOUNG', 'OKAFOR']
const PLACES: [string, string][] = [['OAKLAND, CA', '510'], ['AUSTIN, TX', '512'], ['DENVER, CO', '720'], ['PORTLAND, OR', '503'], ['RICHMOND, VA', '804'], ['TAMPA, FL', '813'], ['COLUMBUS, OH', '614'], ['TUCSON, AZ', '520'], ['BOISE, ID', '208'], ['RALEIGH, NC', '919'], ['MADISON, WI', '608'], ['SPOKANE, WA', '509'], ['FRESNO, CA', '559'], ['OMAHA, NE', '402']]
const STREETS = ['ALDER ST', 'W 3RD AVE', 'LINCOLN WAY', 'OAK KNOLL DR', 'MARKET ST', 'CEDAR LN', 'PARK BLVD', 'HILLCREST RD']
const EXTRA = ['INCOME 75-100K', 'HOMEOWNER', 'RENTER', 'VOTER: REG.', 'PET OWNER', 'NEW MOVER', 'CREDIT TIER B', 'IN-MARKET: AUTO', 'MARRIED', '2 CHILDREN', 'COLLEGE GRAD', 'SUBSCRIBER: FITNESS']

/** One person's listing, as a run of fields. Every name pairs, phone numbers are 555-01xx (reserved for fiction). */
function record(r: () => number): string[] {
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)]!
  const f = pick(FIRST), l = pick(LAST)
  const [city, area] = pick(PLACES)
  const hex = () => Math.floor(r() * 0xffffffff).toString(16).padStart(8, '0')
  return [
    `${l}, ${f}`,
    `AGE ${22 + Math.floor(r() * 54)}`,
    city,
    `(${area}) 555-01${String(Math.floor(r() * 100)).padStart(2, '0')}`,
    `${f[0]!.toLowerCase()}${'*'.repeat(3)}${Math.floor(r() * 90 + 10)}@${pick(['gmail.com', 'yahoo.com', 'icloud.com', 'outlook.com'])}`,
    `REL: ${pick(FIRST)[0]}. ${l}`,
    `${100 + Math.floor(r() * 9800)} ${pick(STREETS)}`,
    pick(EXTRA),
    `req-${hex()}`,
  ].filter(() => r() > 0.18)
}

const ORBIT = 'SOLD TO 214 BUYERS · MATCH RATE 97% · REFRESHED DAILY · SEGMENT: NEW MOVERS · LOOKALIKE AUDIENCE · '

interface Glyph { band: number; j: number; code: number; jit: number }

export function hero(root: HTMLElement) {
  const stage = root.querySelector<HTMLElement>('[data-stage]')!
  const panel = root.querySelector<HTMLElement>('[data-panel]')!
  const canvas = root.querySelector<HTMLCanvasElement>('canvas')!
  const copy = root.querySelector<HTMLElement>('[data-copy]')!
  const reveal = root.querySelector<HTMLElement>('[data-reveal-circle]')
  const countEl = root.querySelector<HTMLElement>('[data-points]')
  const statusEl = root.querySelector<HTMLElement>('[data-status]')
  const cleanEl = root.querySelector<HTMLElement>('[data-clean]')
  const bigEl = root.querySelector<HTMLElement>('[data-big]')
  const rows = [...root.querySelectorAll<HTMLElement>('[data-row]')]
  const bigTarget = Number(bigEl?.dataset.big ?? 0)

  const r = rng(1798)
  const BANDS = 26
  const bands: { lat: number; text: string; speed: number }[] = []
  let fields = 0
  for (let k = 0; k < BANDS; k++) {
    const parts: string[] = []
    while (parts.join(' · ').length < 260) parts.push(...record(r))
    fields += parts.length
    bands.push({
      lat: lerp(-1.2, 1.2, (k + 0.5) / BANDS),
      text: parts.join(' · ') + ' · ',
      speed: 0.055 * (0.75 + 0.5 * Math.sin(k * 1.7)) * (k % 3 === 0 ? -0.6 : 1),
    })
  }

  let w = 0, h = 0, dpr = 1, A: Atlas, desktop = true, fontPx = 11
  let glyphs: Glyph[] = []
  let per: number[] = []
  let ctx!: CanvasRenderingContext2D
  const size = () => (ctx = fit(canvas, (nw, nh, nd) => {
    w = nw; h = nh; dpr = nd
    desktop = w >= 900
    fontPx = desktop ? 11.5 : 9.5
    A = atlas(RAMP + ORBIT + bands.map((b) => b.text).join('') + '·', [PAPER, SEPIA, SEPIA_HI], fontPx, dpr, 460)
    build()
    if (!motion) draw(0, staticS)
  }))

  // Characters around each band, spaced by arc length on the sphere's largest projected radius.
  let Rb = 1
  function build() {
    const R = (Rb = radius(motion ? 0 : 1))
    glyphs = []
    per = []
    bands.forEach((b, k) => {
      const n = Math.max(12, Math.floor((2 * Math.PI * R * Math.cos(b.lat)) / (fontPx * 0.64)))
      per.push(n)
      for (let j = 0; j < n; j++) glyphs.push({ band: k, j, code: A.index(b.text[j % b.text.length]!), jit: Math.random() })
    })
  }

  function radius(widen: number) {
    const pw = desktop ? lerp(w * 0.5, w, widen) : w
    const ph = desktop ? h : lerp(h * 0.45, h, widen)
    return Math.min(pw, ph) * (desktop ? 0.4 : 0.42)
  }

  let s = 0
  const staticS = 0.55
  let lastCount = -1, lastStatus = '', lastRow = -2, lastBig = -1

  function draw(time: number, sNow: number) {
    if (!A) return
    const t = time / 1000
    // Without motion the canvas fills its own panel and nothing on the page moves.
    const widen = motion ? easeInOut(seg(sNow, 0.05, 0.95)) : 1
    let split = 0
    if (motion) {
      const copyBottom = copy.getBoundingClientRect().bottom - stage.getBoundingClientRect().top
      const split0 = desktop ? w * 0.5 : Math.max(copyBottom + 20, h * 0.6) // matches the CSS start, so nothing shifts on load
      split = lerp(split0, 0, widen)
      panel.style.clipPath = desktop ? `inset(0 0 0 ${split}px)` : `inset(${split}px 0 0 0)`
      stage.style.setProperty('--split', `${split}px`)
      copy.style.opacity = String(1 - seg(widen, 0.35, 0.85))
      copy.style.transform = `translate3d(${desktop ? -widen * 48 : 0}px, ${desktop ? 0 : -widen * 40}px, 0)`
    }

    const cx = desktop ? (split + w) / 2 : w / 2
    const cy = desktop ? h / 2 : (split + h) / 2 + (1 - widen) * 6
    const R = radius(widen)
    const zk = R / Rb
    const L = Math.hypot(w, h) * 0.55

    // Ink: q runs the bloom (0..0.55) and the drying (0.5..1).
    const q = seg(sNow, 0.15, 1.75)
    const ease = (x: number) => Math.pow(clamp(x), 1.25)
    const drops = [
      { x: cx, y: cy, f: L * 1.2 * ease(q / 0.72) },
      { x: lerp(cx, w * 0.12, 0.8), y: h * 0.26, f: L * 0.5 * ease((q - 0.16) / 0.5) },
      { x: lerp(cx, w * 0.95, 0.7), y: h * 0.8, f: L * 0.55 * ease((q - 0.26) / 0.45) },
    ]
    const dry = L * 1.3 * Math.pow(seg(q, 0.56, 1), 1.1)
    const drift = t * 0.035
    const inkAt = (x: number, y: number) => {
      const wx = x + (fbm(x / 210 + drift, y / 210) - 0.5) * 190
      const wy = y + (fbm(x / 210 + 9.1, y / 210 - drift) - 0.5) * 190
      let v = -1e9
      for (const d of drops) if (d.f > 0) v = Math.max(v, d.f - Math.hypot(wx - d.x, wy - d.y))
      const dv = dry > 0 ? dry - Math.hypot(wx - cx, wy - cy) : -1e9
      return [v / L, dv / L] as const
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)

    // Skeleton: faint dotted latitudes, the part of the structure that is left when the data is gone.
    const tilt = -0.38
    const ct = Math.cos(tilt), st = Math.sin(tilt)
    ctx.fillStyle = PAPER
    const dotR = Math.max(1, dpr * 0.9)
    for (let k = 0; k < BANDS; k += 2) {
      const lat = bands[k]!.lat
      const cl = Math.cos(lat), sl = Math.sin(lat)
      for (let i = 0; i < 72; i++) {
        const th = (i / 72) * Math.PI * 2 + t * 0.03
        const x = cl * Math.sin(th), y0 = sl, z0 = cl * Math.cos(th)
        const y = y0 * ct - z0 * st, z = y0 * st + z0 * ct
        ctx.globalAlpha = z > 0 ? 0.16 : 0.06
        ctx.fillRect((cx + x * R) * dpr, (cy - y * R) * dpr, dotR, dotR)
      }
    }

    // The data, wrapped on the sphere. Each glyph's x axis follows its band (east), its y axis the meridian (north),
    // so text foreshortens at the limb and reads mirrored on the far side.
    let alive = 0, seen = 0
    const rot = bands.map((b) => t * b.speed)
    for (const g of glyphs) {
      const b = bands[g.band]!
      const n = per[g.band]!
      const th = rot[g.band]! + (g.j / n) * Math.PI * 2
      const cl = Math.cos(b.lat), sl = Math.sin(b.lat), cth = Math.cos(th), sth = Math.sin(th)
      const px = cl * sth, py0 = sl, pz0 = cl * cth
      const py = py0 * ct - pz0 * st, pz = py0 * st + pz0 * ct
      const alpha = pz > 0 ? 0.28 + 0.72 * pz : 0.13 * (1 + pz)
      if (alpha < 0.035) continue
      seen++
      const x = cx + px * R, y = cy - py * R
      let col = 0
      if (q > 0) {
        const [v] = inkAt(x, y)
        // Each character holds on for a while inside the ink, then goes: the data dissolves one glyph at a time.
        const k = v - g.jit * 0.32
        if (k > 0) continue
        if (k > -0.06) col = 2
      }
      alive++
      const ex = cth, ey0 = 0, ez0 = -sth
      const ey = ey0 * ct - ez0 * st
      const nx = -sl * sth, ny0 = cl, nz0 = -sl * cth
      const ny = ny0 * ct - nz0 * st
      ctx.globalAlpha = col ? Math.min(1, alpha + 0.3) : alpha
      ctx.setTransform(ex * zk, -ey * zk, -nx * zk, ny * zk, x * dpr, y * dpr)
      A.stamp0(ctx, g.code, col)
    }

    // A ring of ad-tech jargon in orbit.
    const ringR = R * 1.32
    const nRing = Math.floor((2 * Math.PI * Rb * 1.32) / (fontPx * 0.66))
    const ia = 1.18, ib = 0.32
    const ca = Math.cos(ia), sa = Math.sin(ia), cb = Math.cos(ib), sb = Math.sin(ib)
    for (let j = 0; j < nRing; j++) {
      const th = (j / nRing) * Math.PI * 2 - t * 0.09
      // circle in XZ plane, tilted about X then rolled about Z
      let x = Math.cos(th), y = 0, z = Math.sin(th)
      let tx = -Math.sin(th), ty = 0, tz = Math.cos(th)
      ;[y, z] = [y * ca - z * sa, y * sa + z * ca]
      ;[ty, tz] = [ty * ca - tz * sa, ty * sa + tz * ca]
      ;[x, y] = [x * cb - y * sb, x * sb + y * cb]
      ;[tx, ty] = [tx * cb - ty * sb, tx * sb + ty * cb]
      const behind = z < 0 && Math.hypot(x, y) < 1 / 1.32
      const alpha = behind ? 0.05 : z > 0 ? 0.75 : 0.3
      const sx = cx + x * ringR, sy = cy - y * ringR
      let col = 0
      if (q > 0) {
        const [v] = inkAt(sx, sy)
        const k = v - ((j * 0.618) % 1) * 0.32
        if (k > 0) continue
        if (k > -0.06) col = 2
      }
      const tl = Math.hypot(tx, ty) || 1
      ctx.globalAlpha = alpha
      ctx.setTransform((tx / tl) * zk, (-ty / tl) * zk, (ty / tl) * zk, (tx / tl) * zk, sx * dpr, sy * dpr)
      A.stamp0(ctx, A.index(ORBIT[j % ORBIT.length]!), col)
    }

    // The ink itself, on a character grid.
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    if (q > 0 && q < 1) {
      const cell = desktop ? 12 : 10
      const reach = Math.max(...drops.map((d) => d.f)) + 140
      for (let gy = cell / 2; gy < h; gy += cell) {
        for (let gx = cell / 2; gx < w; gx += cell) {
          if (Math.hypot(gx - cx, gy - cy) > reach && Math.hypot(gx - drops[1]!.x, gy - drops[1]!.y) > drops[1]!.f + 140 && Math.hypot(gx - drops[2]!.x, gy - drops[2]!.y) > drops[2]!.f + 140) continue
          const [v, dv] = inkAt(gx, gy)
          if (v < -0.02 || dv > 0.06) continue
          // Like a drop in water: a dense rim at the front, diffuse tendrils behind it, a soft trailing edge as it dries.
          const front = sstep(-0.012, 0.004, v) * (1 - sstep(0.004, 0.05, v))
          const nx = gx / 95 + 1.8 * fbm(gx / 170 + t * 0.02, gy / 170)
          const ny = gy / 95 + 1.8 * fbm(gx / 170 + 5.2, gy / 170 - t * 0.02)
          const tendril = sstep(0.47, 0.72, fbm(nx, ny))
          const body = sstep(0, 0.03, v) * tendril * (1 - 0.75 * sstep(0.06, 0.32, v))
          const dryEdge = sstep(-0.05, 0, dv) * (1 - sstep(0, 0.05, dv))
          let D = Math.max(front * 0.95, body, dryEdge * 0.7 * tendril) * (1 - sstep(-0.005, 0.05, dv) * (1 - dryEdge))
          if (D < 0.07) continue
          D = Math.min(1, D * (0.8 + 0.4 * fbm(gx / 30 + t * 0.3, gy / 30)))
          const idx = Math.min(RAMP.length - 1, Math.floor(D * RAMP.length))
          ctx.globalAlpha = Math.min(1, 0.35 + D * 0.8)
          A.stamp(ctx, A.index(RAMP[idx]!), D > 0.7 ? 2 : 1, gx * dpr, gy * dpr)
        }
      }
    }

    // The first drop, before it spreads.
    const drop = seg(sNow, 0.02, 0.2) * (1 - seg(sNow, 0.25, 0.42))
    if (drop > 0) {
      ctx.globalAlpha = 1
      ctx.fillStyle = SEPIA_HI
      ctx.beginPath()
      ctx.arc(cx * dpr, cy * dpr, (2 + 5 * drop) * dpr, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1

    // Read-outs.
    const shown = q === 0 ? fields : Math.round((fields * alive) / Math.max(1, seen))
    if (countEl && shown !== lastCount) { countEl.textContent = shown.toLocaleString('en-US'); lastCount = shown }
    const status = q === 0 ? 'Listed' : q < 0.25 ? 'Sepia is writing' : q < 0.8 ? 'Deleting' : 'Clean'
    if (statusEl && status !== lastStatus) { statusEl.textContent = status; lastStatus = status; statusEl.dataset.state = status === 'Clean' ? 'clean' : '' }
    if (cleanEl) cleanEl.style.opacity = String(seg(sNow, 1.4, 1.55) * (1 - seg(sNow, 1.72, 1.85)))

    // Paper circle, then the number.
    if (reveal && motion) {
      const c = seg(sNow, 1.7, 2.3)
      const rad = c <= 0 ? 0 : lerp(0, Math.hypot(w, h) * 0.56, easeInOut(c))
      reveal.style.clipPath = `circle(${rad.toFixed(1)}px at ${cx.toFixed(1)}px ${cy.toFixed(1)}px)`
      reveal.style.visibility = c > 0 ? 'visible' : 'hidden'
      const n = seg(sNow, 2.25, 3.2)
      const val = Math.round(bigTarget * (1 - Math.pow(1 - n, 3)))
      if (bigEl && val !== lastBig) { bigEl.textContent = val.toLocaleString('en-US'); lastBig = val }
      const row = n <= 0 ? -1 : Math.min(rows.length - 1, Math.floor(n * rows.length * 0.999))
      if (row !== lastRow) { rows.forEach((el, i) => el.classList.toggle('is-on', i === row)); lastRow = row }
    }
  }

  monoReady.then(() => {
    size()
    if (!motion) return
    whileVisible(stage, (time) => {
      s = trackProgress(root) * 3.6
      draw(time, s)
    }, '0px')
  })
}
