#!/usr/bin/env node
// Writes the Sepia Privacy logo files into assets/: the mark, the horizontal lockup (mark + "Sepia Privacy" in Geist
// 500, outlined to paths so it needs no font), and the app/favicon tile. Each in an ink version for light backgrounds
// and a paper version for dark ones.
//
//   node packages/brand/scripts/build-logo.mjs
//
// The wordmark is outlined with satori and the Geist font from the marketing site's dependencies (apps/site), so run
// `pnpm install` first. The output is committed; this only needs re-running if the mark or the wordmark changes.

import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'assets')
const site = createRequire(join(ROOT, '..', '..', 'apps', 'site', 'package.json'))
const satoriMod = await import(pathToFileURL(site.resolve('satori')).href)
const satori = satoriMod.default?.default ?? satoriMod.default ?? satoriMod.satori

const INK = '#1F1B18'
const PAPER = '#F1EEE7'

/** The mark, on a 32 x 32 grid: mantle, scalloped fins, three tentacles, two eyes. Strokes are round-capped. */
const MARK = [
  'M16 3.2C20.6 6.6 23.6 11.4 23.6 16.4c0 4.3-3.3 6.9-7.6 6.9s-7.6-2.6-7.6-6.9C8.4 11.4 11.4 6.6 16 3.2Z',
  'M8.9 10.6c-1.9.5-2 2.1-.9 2.9-1.6.6-1.5 2.4-.1 3-1.3.8-1 2.5.6 2.9',
  'M23.1 10.6c1.9.5 2 2.1.9 2.9 1.6.6 1.5 2.4.1 3 1.3.8 1 2.5-.6 2.9',
  'M12.4 23c-.4 2.2-1.4 3.8-3 4.9M16 23.4v5M19.6 23c.4 2.2 1.4 3.8 3 4.9',
]
const EYES = [[13.2, 16.9], [18.8, 16.9]]

const markGroup = (color, stroke = 1.6) =>
  `<g fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${MARK.map((d) => `<path d="${d}"/>`).join('')}</g>` +
  `<g fill="${color}">${EYES.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.05"/>`).join('')}</g>`

const markSvg = (color) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><title>Sepia Privacy</title>${markGroup(color)}</svg>\n`

// The tile: the mark in paper on a rounded ink square, with a heavier stroke so it holds up at 16 px.
const tileSvg = () =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><title>Sepia Privacy</title><rect width="32" height="32" rx="7" fill="${INK}"/><g transform="translate(3.2 2.6) scale(0.8)">${markGroup(PAPER, 2.3)}</g></svg>\n`

// Outline the wordmark.
const font = readFileSync(site.resolve('@fontsource/geist/files/geist-latin-500-normal.woff'))
const SIZE = 24
const raw = await satori(
  { type: 'div', props: { style: { display: 'flex', fontFamily: 'Geist', fontSize: SIZE, letterSpacing: -0.5, color: '#000', lineHeight: 1 }, children: 'Sepia Privacy' } },
  { width: 400, height: 40, fonts: [{ name: 'Geist', data: font, weight: 500, style: 'normal' }] },
)
const paths = [...raw.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((m) => m[1])
const nums = paths.flatMap((d) => [...d.matchAll(/-?\d*\.?\d+(?:e-?\d+)?/g)].map((m) => Number(m[0])))
let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
for (let i = 0; i + 1 < nums.length; i += 2) {
  minX = Math.min(minX, nums[i]); maxX = Math.max(maxX, nums[i])
  minY = Math.min(minY, nums[i + 1]); maxY = Math.max(maxY, nums[i + 1])
}
const textW = maxX - minX, textH = maxY - minY

// Lockup: the mark at 40 high, trimmed to its drawn width (fins at x 6.4 to 25.6 on the grid, plus the stroke), then
// a gap of a third of the mark's height, then the wordmark, optically centred on the mark's body.
const MH = 40, K = MH / 32
const markL = 5 * K, markR = 27 * K
const GAP = 12
const W = Math.ceil(markR - markL + GAP + textW + 2), H = MH
const tx = markR - markL + GAP - minX, ty = (H - textH) / 2 - minY + 1
const lockupSvg = (color) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><title>Sepia Privacy</title>` +
  `<g transform="translate(${(-markL).toFixed(2)} 0) scale(${K})">${markGroup(color)}</g>` +
  `<g transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)})" fill="${color}">${paths.map((d) => `<path d="${d}"/>`).join('')}</g></svg>\n`

const files = {
  'logo-mark.svg': markSvg(INK),
  'logo-mark-light.svg': markSvg(PAPER),
  'logo-lockup.svg': lockupSvg(INK),
  'logo-lockup-light.svg': lockupSvg(PAPER),
  'logo-tile.svg': tileSvg(),
}
for (const [name, svg] of Object.entries(files)) {
  writeFileSync(join(OUT, name), svg)
  console.log(`assets/${name}  ${svg.length} bytes`)
}
