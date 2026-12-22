// The hero: a slowly turning globe of the personal data brokers trade, set in Geist Mono and wrapped on a sphere.
// Scrolling drops sepia ink into it. The ink blooms through the field (noise-warped fronts from three drops), every
// character it reaches turns sepia and dissolves, then the ink itself dries back until the panel is clean. A paper
// circle opens from the centre onto the registry numbers, which count up once, when they arrive.
//
// Layout: the panel is a full-stage layer whose starting offset comes from CSS (--split in index.astro), so the first
// paint needs no script. It is revealed by transforms alone: the panel slides, the canvas inside slides back.

import { atlas, fbm, noise, PAPER, rng, SEPIA, SEPIA_HI, RAMP, sstep, type Atlas } from './glyphs'
import { clamp, coarse, easeInOut, easeOut, fit, lerp, monoReady, motion, onMeasure, seg, trackProgress, whileVisible } from './engine'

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
  const pin = root.querySelector<HTMLElement>('[data-pin]')!
  const canvas = pin.querySelector<HTMLCanvasElement>('canvas')!
  const copy = root.querySelector<HTMLElement>('[data-copy]')!
  const reveal = root.querySelector<HTMLElement>('[data-reveal-circle]')
  const disc = root.querySelector<HTMLElement>('[data-disc]')
  const revealIn = root.querySelector<HTMLElement>('[data-reveal-in]')
  const countEls = [...root.querySelectorAll<HTMLElement>('[data-points]')]
  const statusEl = root.querySelector<HTMLElement>('[data-status]')
  const cleanEl = root.querySelector<HTMLElement>('[data-clean]')
  const bigEl = root.querySelector<HTMLElement>('[data-big]')
  const rows = [...root.querySelectorAll<HTMLElement>('[data-row]')]
  const bigTarget = Number(bigEl?.dataset.big ?? 0)
  /** How many brokers on Sepia's list take a letter by email (the page computes it from the broker data). */
  const letters = Number(countEls[0]?.dataset.points ?? 0)

  const r = rng(1798)
  const BANDS = 26
  const bands: { lat: number; text: string; speed: number }[] = []
  for (let k = 0; k < BANDS; k++) {
    const parts: string[] = []
    while (parts.join(' · ').length < 260) parts.push(...record(r))
    bands.push({
      lat: lerp(-1.2, 1.2, (k + 0.5) / BANDS),
      text: parts.join(' · ') + ' · ',
      speed: 0.055 * (0.75 + 0.5 * Math.sin(k * 1.7)) * (k % 3 === 0 ? -0.6 : 1),
    })
  }

  let w = 0, h = 0, dpr = 1, A: Atlas | undefined, wide = true, fontPx = 11
  // Where the panel starts (px from the left on wide screens, from the top on narrow ones), cached on resize.
  let split0 = 0
  let glyphs: Glyph[] = []
  let per: number[] = []
  let ctx!: CanvasRenderingContext2D
  // Per-frame ink field on the character grid, the ramp's atlas codes, and how faint a far-side glyph may be before
  // it is skipped (more aggressively on small screens, where the far side is a blur anyway).
  let fv = new Float32Array(0), fd = new Float32Array(0)
  let rampCodes: number[] = []
  let backCut = 0.035

  const measure = () => {
    w = stage.clientWidth
    h = stage.clientHeight
    wide = w >= 900 || (w > h && w >= 640)
    split0 = motion ? (wide ? w / 2 : copy.offsetTop + copy.offsetHeight) : 0
    if (disc) {
      const d = Math.ceil(Math.hypot(w, h) * 1.1)
      disc.style.width = disc.style.height = `${d}px`
      disc.style.marginLeft = disc.style.marginTop = `${-d / 2}px`
    }
  }

  const size = () => (ctx = fit(canvas, (nw, nh, nd) => {
    dpr = nd
    measure()
    if (!motion) { w = nw; h = nh; wide = w >= 640 && w >= h }
    fontPx = wide ? 11.5 : 9.5
    A = atlas(RAMP + ORBIT + bands.map((b) => b.text).join('') + '·', [PAPER, SEPIA, SEPIA_HI], fontPx, dpr, 460)
    rampCodes = [...RAMP].map((c) => A!.index(c))
    backCut = wide ? 0.035 : 0.075
    build()
    lastSplit = -1
    draw(performance.now(), motion ? s : staticS)
  }, innerWidth < 900 ? 1.5 : 2))

  // Characters around each band, spaced by arc length on the sphere at its starting size.
  let Rb = 1
  function build() {
    const R = (Rb = radius(0))
    glyphs = []
    per = []
    bands.forEach((b, k) => {
      const n = Math.max(12, Math.floor((2 * Math.PI * R * Math.cos(b.lat)) / (fontPx * 0.64)))
      per.push(n)
      // A small globe can't hold 26 lines of type legibly, and phones have less to spare.
      // Touch screens draw every other band (half the glyphs); other small screens drop every third.
      if (coarse ? k % 2 === 1 : !wide && k % 3 === 1) return
      for (let j = 0; j < n; j++) glyphs.push({ band: k, j, code: A!.index(b.text[j % b.text.length]!), jit: Math.random() })
    })
  }

  /** Globe radius for a given widening: it grows with the panel. */
  function radius(widen: number) {
    const pw = wide ? lerp(w - split0, w, widen) : w
    const ph = wide ? h : lerp(h - split0, h, widen)
    return Math.min(pw, ph) * (wide ? 0.4 : 0.44)
  }

  // The scroll timeline, in screens of scroll (the track is 2.8 screens tall, so 1.8 of them scroll). Each beat hands
  // straight to the next: the ink is gone as the line lands, and the disc opens while the line is still on screen.
  const SPAN = 1.8
  const T = { widen: [0, 0.55], ink: [0.04, 0.86], clean: [0.68, 0.76, 0.98, 1.06], disc: [0.96, 1.34], content: [1.18, 1.32] } as const
  let s = 0
  const staticS = 0.17
  let lastCount = -1, lastStatus = '', lastSplit = -1, lastC = -1
  let counted = false, countStart = 0

  function draw(time: number, sNow: number) {
    if (!A) return
    const t = time / 1000
    // Without motion the canvas fills its own panel and nothing on the page moves.
    const widen = motion ? easeInOut(seg(sNow, T.widen[0], T.widen[1])) : 1
    const split = motion ? lerp(split0, 0, widen) : 0
    if (motion && split !== lastSplit) {
      lastSplit = split
      const a = split.toFixed(1)
      panel.style.transform = wide ? `translate3d(${a}px,0,0)` : `translate3d(0,${a}px,0)`
      pin.style.transform = wide ? `translate3d(${-split}px,0,0)` : `translate3d(0,${-split}px,0)`
      copy.style.opacity = String(1 - seg(widen, 0.3, 0.8))
      copy.style.transform = `translate3d(${wide ? -widen * 40 : 0}px,${wide ? 0 : -widen * 32}px,0)`
    }

    const cx = wide ? (split + w) / 2 : w / 2
    const cy = wide ? h / 2 : (split + h) / 2
    const R = radius(widen)
    const zk = R / Rb
    const L = Math.hypot(w, h) * 0.55

    // Ink: q runs the bloom, then the drying. The dry front overtakes every drop well before q = 1, so the panel is
    // clean the moment the ink is done: no stretch of stray ink.
    const q = seg(sNow, T.ink[0], T.ink[1])
    const ease = (x: number) => Math.pow(clamp(x), 1.2)
    const drops = [
      { x: cx, y: cy, f: L * 1.2 * ease(q / 0.58) },
      { x: lerp(cx, w * 0.12, 0.8), y: h * 0.26, f: L * 0.5 * ease((q - 0.1) / 0.4) },
      { x: lerp(cx, w * 0.95, 0.7), y: h * 0.8, f: L * 0.55 * ease((q - 0.18) / 0.36) },
    ]
    const dry = L * 1.9 * Math.pow(seg(q, 0.42, 0.94), 1.05)
    const drift = t * 0.035
    // The ink field is evaluated once per frame on the character grid; glyphs and ink both read from it.
    const cell = wide ? 12 : 10
    const cols = Math.ceil(w / cell), rows = Math.ceil(h / cell)
    const inking = q > 0 && q < 1
    if (inking) {
      if (fv.length < cols * rows) { fv = new Float32Array(cols * rows); fd = new Float32Array(cols * rows) }
      const reach = drops.map((d) => d.f + 160)
      for (let r = 0, i = 0; r < rows; r++) {
        const y = r * cell + cell / 2
        for (let c = 0; c < cols; c++, i++) {
          const x = c * cell + cell / 2
          let near = false
          for (let k = 0; k < 3; k++) if (drops[k]!.f > 0 && Math.abs(x - drops[k]!.x) < reach[k]! && Math.abs(y - drops[k]!.y) < reach[k]!) near = true
          if (!near) { fv[i] = -1; fd[i] = -1; continue }
          const wx = x + (noise(x / 210 + drift, y / 210) - 0.5) * 190
          const wy = y + (noise(x / 210 + 9.1, y / 210 - drift) - 0.5) * 190
          let v = -1e9
          for (const d of drops) if (d.f > 0) v = Math.max(v, d.f - Math.hypot(wx - d.x, wy - d.y))
          fv[i] = v / L
          fd[i] = dry > 0 ? (dry - Math.hypot(wx - cx, wy - cy)) / L : -1
        }
      }
    }
    const inkAt = (x: number, y: number) => {
      const c = Math.min(cols - 1, Math.max(0, (x / cell) | 0)), r = Math.min(rows - 1, Math.max(0, (y / cell) | 0))
      return fv[r * cols + c]!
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
      if (alpha < backCut) continue
      seen++
      const x = cx + px * R, y = cy - py * R
      let col = 0
      if (q > 0) {
        const v = q >= 1 ? 1 : inkAt(x, y)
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
        const v = q >= 1 ? 1 : inkAt(sx, sy)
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
    if (inking) {
      for (let r = 0, i = 0; r < rows; r++) {
        const gy = r * cell + cell / 2
        for (let c = 0; c < cols; c++, i++) {
          const v = fv[i]!, dv = fd[i]!
          if (v < -0.02 || dv > 0.06) continue
          const gx = c * cell + cell / 2
          // Like a drop in water: a dense rim at the front, diffuse tendrils behind it, a soft trailing edge as it dries.
          const front = sstep(-0.012, 0.004, v) * (1 - sstep(0.004, 0.05, v))
          const nx = gx / 95 + 1.8 * noise(gx / 170 + t * 0.02, gy / 170)
          const ny = gy / 95 + 1.8 * noise(gx / 170 + 5.2, gy / 170 - t * 0.02)
          const tendril = sstep(0.47, 0.72, fbm(nx, ny))
          const body = sstep(0, 0.03, v) * tendril * (1 - 0.75 * sstep(0.06, 0.32, v))
          const dryEdge = sstep(-0.05, 0, dv) * (1 - sstep(0, 0.05, dv))
          let D = Math.max(front * 0.95, body, dryEdge * 0.7 * tendril) * (1 - sstep(-0.005, 0.05, dv) * (1 - dryEdge))
          if (D < 0.07) continue
          D = Math.min(1, D * (0.8 + 0.4 * noise(gx / 30 + t * 0.3, gy / 30)))
          const idx = Math.min(RAMP.length - 1, Math.floor(D * RAMP.length))
          ctx.globalAlpha = Math.min(1, 0.35 + D * 0.8)
          A.stamp(ctx, rampCodes[idx]!, D > 0.7 ? 2 : 1, gx * dpr, gy * dpr)
        }
      }
    }

    // The first drop, before it spreads.
    const drop = seg(sNow, 0.02, 0.12) * (1 - seg(sNow, 0.16, 0.3))
    if (motion && drop > 0) {
      ctx.globalAlpha = 1
      ctx.fillStyle = SEPIA_HI
      ctx.beginPath()
      ctx.arc(cx * dpr, cy * dpr, (2 + 5 * drop) * dpr, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1

    // Read-outs.
    // The number is letters Sepia still has to send, which does reach 0. It once counted the person's data down to 0,
    // which promised that brokers delete. The ink only sets the pace.
    const shown = q === 0 ? letters : q >= 0.95 ? 0 : Math.round((letters * alive) / Math.max(1, seen))
    if (shown !== lastCount) { for (const el of countEls) el.textContent = shown.toLocaleString('en-US'); lastCount = shown }
    const status = q === 0 ? 'For sale' : q < 0.2 ? 'Sepia is writing' : q < 0.9 ? 'Reading replies' : 'Every letter sent'
    if (statusEl && status !== lastStatus) { statusEl.textContent = status; lastStatus = status }
    if (!motion) return
    if (cleanEl) cleanEl.style.opacity = String(seg(sNow, T.clean[0], T.clean[1]) * (1 - seg(sNow, T.clean[2], T.clean[3])))

    // A paper disc opens from the globe's centre and fills the screen; then the registry numbers fade up on it.
    if (reveal && disc && revealIn) {
      const c = easeInOut(seg(sNow, T.disc[0], T.disc[1]))
      if (c !== lastC) {
        lastC = c
        reveal.style.visibility = c > 0 ? 'visible' : 'hidden'
        disc.style.transform = `translate3d(${cx.toFixed(1)}px,${cy.toFixed(1)}px,0) scale(${Math.max(0.0001, c).toFixed(4)})`
      }
      const o = seg(sNow, T.content[0], T.content[1])
      revealIn.style.opacity = String(o)
      countUp(time, o)
    }
  }

  /** The big number counts once, from the moment the scene is on screen, and then stays put. */
  function countUp(time: number, visible: number) {
    if (!bigEl || counted) return
    if (!countStart) {
      if (visible <= 0) return
      countStart = time
    }
    const k = Math.min(1, (time - countStart) / 1500)
    bigEl.textContent = Math.round(bigTarget * easeOut(k)).toLocaleString('en-US')
    const row = Math.min(rows.length - 1, Math.floor(k * rows.length * 0.999))
    rows.forEach((el, i) => el.classList.toggle('is-on', k < 1 ? i === row : i === 0))
    if (k >= 1) { counted = true; bigEl.textContent = bigTarget.toLocaleString('en-US') }
  }

  if (motion) onMeasure(() => { measure(); lastSplit = -1; lastC = -1 })

  monoReady.then(() => {
    if (motion) {
      // Arriving already past the scene (a reload mid-page, a back navigation): the number is simply final.
      if (trackProgress(root) * SPAN > T.content[1]) { counted = true; rows[0]?.classList.add('is-on') }
    }
    size()
    if (!motion) return
    whileVisible(stage, (time) => {
      s = trackProgress(root) * SPAN
      draw(time, s)
    }, '0px')
  })
}
