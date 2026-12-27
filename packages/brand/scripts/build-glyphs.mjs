#!/usr/bin/env node
// Writes src/mono.ts: the outlines of the few Geist Mono characters the drawing of a person's list is made of
// (src/list-globe.ts). An email is drawn on the server and the same picture in the app on a phone; outlines need no font
// in either place.
//
//   node packages/brand/scripts/build-glyphs.mjs
//
// The outlines come from satori and the Geist Mono files among the marketing site's dependencies (apps/site), so run
// `pnpm install` first. The output is committed.

import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const site = createRequire(join(ROOT, '..', '..', 'apps', 'site', 'package.json'))
const satoriMod = await import(pathToFileURL(site.resolve('satori')).href)
const satori = satoriMod.default?.default ?? satoriMod.default ?? satoriMod.satori
const data = readFileSync(site.resolve('@fontsource/geist-mono/files/geist-mono-latin-500-normal.woff'))

const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ*#%@=+-:.;x'
const SIZE = 1000
const out = {}
for (const ch of CHARS) {
  const svg = await satori(
    { type: 'div', props: { style: { display: 'flex', fontFamily: 'Mono', fontSize: SIZE, lineHeight: 1, color: '#000' }, children: ch } },
    { width: 1200, height: 1200, fonts: [{ name: 'Mono', data, weight: 500, style: 'normal' }] },
  )
  const d = svg.match(/<path[^>]*\sd="([^"]+)"/)[1]
  // Around the middle of the cell (the advance is 600), whole units, y down as in SVG. The middle of a capital is 0.
  let i = 0
  out[ch] = d
    .replace(/([MLQCZ])/g, ' $1 ')
    .trim()
    .split(/[\s,]+/)
    .map((t) => {
      if (/^[A-Z]$/.test(t)) return (i = 0), t
      const v = Math.round(Number(t)) - (i++ % 2 ? 0 : 300)
      return v
    })
    .join(' ')
    .replace(/ ?([A-Z]) ?/g, '$1')
}
// Put the middle of a capital H at 0.
const ys = [...out.H.matchAll(/-?\d+ (-?\d+)/g)].map((m) => Number(m[1]))
const mid = Math.round((Math.min(...ys) + Math.max(...ys)) / 2)
for (const ch of CHARS) out[ch] = out[ch].replace(/(-?\d+) (-?\d+)/g, (_, x, y) => `${x} ${Number(y) - mid}`)

writeFileSync(
  join(ROOT, 'src', 'mono.ts'),
  `// Written by scripts/build-glyphs.mjs. Don't edit by hand.
// Geist Mono, SIL Open Font License (apps/app/assets/fonts/OFL-Geist.txt).

/** SVG outlines in thousandths of the type size, around the middle of the character's cell. Every cell is 600 wide. */
export const MONO: Readonly<Record<string, string>> = {
${Object.entries(out).map(([c, d]) => `  '${c}': '${d}',`).join('\n')}
}
`,
)
console.log(`${CHARS.length} characters`)
