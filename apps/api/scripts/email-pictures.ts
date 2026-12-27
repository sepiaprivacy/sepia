// Draws the pictures every email to a customer carries inside itself: the logo in ink and in paper, and the edge where
// the paper runs into the ink, as on sepiaprivacy.com (apps/site/src/scripts/edge.ts, one still of it).
//
//   pnpm --filter @sepia/api exec tsx scripts/email-pictures.ts     (the output, apps/api/assets/email, is committed)
//
// Everything but the ink is transparent, so the same files stand on a light and on a dark page.

import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { color } from '@sepia/brand'
import { MONO } from '../../../packages/brand/src/mono.ts'

const OUT = join(import.meta.dirname, '../assets/email')
const BRAND = join(import.meta.dirname, '../../../packages/brand/assets')
mkdirSync(OUT, { recursive: true })
const png = (svg: string) => sharp(Buffer.from(svg), { density: 144 }).png({ palette: true, compressionLevel: 9, effort: 10 })

// ── the logo, twice the size it is shown at ──
for (const [file, name] of [['logo-lockup.svg', 'logo.png'], ['logo-lockup-light.svg', 'logo-light.png']] as const) await sharp(readFileSync(join(BRAND, file)), { density: 288 }).resize({ width: 298 }).png({ palette: true, compressionLevel: 9 }).toFile(join(OUT, name))

// ── the edge ──
const hash = (x: number, y: number) => {
  let h = (x * 374761393 + y * 668265263) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
const noise = (x: number, y: number) => {
  const [xi, yi] = [Math.floor(x), Math.floor(y)]
  const [xf, yf] = [x - xi, y - yi]
  const [u, v] = [xf * xf * (3 - 2 * xf), yf * yf * (3 - 2 * yf)]
  const [a, b, c, d] = [hash(xi, yi), hash(xi + 1, yi), hash(xi, yi + 1), hash(xi + 1, yi + 1)]
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}
const step = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const RAMP = '.:;-=+*x%#@'
const [W, CELL, ROWS, SEED] = [600, 8, 12, 65]
const COLS = W / CELL
const H = ROWS * CELL
const drops = Array.from({ length: 11 }, (_, i) => ({ c: hash(i, 3) * COLS, k: ROWS * (0.45 + hash(i, 5) * 0.5), r: 0.8 + hash(i, 9) ** 2 * 1.3 }))
let ink = ''
let glyphs = ''
let accent = ''
let through = ''
const put = (ch: string, x: number, y: number) => `<path transform="translate(${x} ${y}) scale(${CELL / 1000})" d="${MONO[ch] ?? ''}"`
const LAW = 'DELETE OPT OUT DO NOT SELL CONFIRM IN WRITING FINAL NOTICE REMOVED '
for (let k = 0; k < ROWS; k++) {
  const y = (ROWS - 1 - k) * CELL
  for (let c = 0; c < COLS; c++) {
    const front = ROWS * 0.3
    let v = (front + (noise(c * 0.075 + SEED, k * 0.12) - 0.5) * ROWS * 0.8 + (noise(c * 0.21, k * 0.24 + SEED) - 0.5) * 2.4 - k) / 1.6
    const drop = drops.reduce((m, d) => m + (d.r * d.r) / ((c - d.c) ** 2 + ((k - d.k) * 1.15) ** 2 + 0.01), 0)
    v = Math.max(v, Math.min(2, drop) - 1)
    const rnd = hash(c * 7, k * 13 + SEED)
    const [x, my] = [c * CELL + CELL / 2, y + CELL / 2]
    if (k === 0 || v > 0.25) {
      ink += `M${c * CELL} ${y}h${CELL}v${CELL}h-${CELL}z`
      if (v > 0.25 && v < 2 && rnd > 0.9) through += `${put(LAW[(c + k * 7) % LAW.length]!, x, my)}/>`
      continue
    }
    const D = step(-1.1, 0.25, v)
    if (D < 0.1) continue
    const g = `${put(RAMP[Math.min(RAMP.length - 1, Math.floor(D * RAMP.length))]!, x, my)} fill-opacity="${(0.35 + D * 0.65).toFixed(2)}"/>`
    if (rnd > 0.95) accent += g
    else glyphs += g
  }
}
await png(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><path d="${ink}" fill="${color.ink}" shape-rendering="crispEdges"/><g fill="${color.ink}">${glyphs}</g><g fill="${color.sepia}">${accent}</g><g fill="${color.paper}" fill-opacity="0.45">${through}</g></svg>`).toFile(join(OUT, 'edge.png'))
