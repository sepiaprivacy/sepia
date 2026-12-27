#!/usr/bin/env node
// Writes the app's brand assets from the shared sources, so the app matches sepiaprivacy.com:
//
//   - assets/fonts/Geist-*.ttf and GeistMono-*.ttf, converted from the @fontsource WOFF files the marketing site
//     already depends on (WOFF 1 is zlib-compressed TrueType, so node:zlib is the whole converter).
//   - assets/icon.png, adaptive-icon.png, notification-icon.png, splash-icon.png and favicon.png, rendered from
//     packages/brand/assets/logo-tile.svg (and the mark) with the site's sharp.
//   - packages/brand/src/logo.ts: the mark and lockup geometry, for drawing the logo with react-native-svg.
//
//   node apps/app/scripts/build-brand-assets.mjs
//
// Run `pnpm install` first. The output is committed; re-run only if the logo or the fonts change.

import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'

const APP = join(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = join(APP, '..', '..')
const BRAND = join(REPO, 'packages', 'brand')
const site = createRequire(join(REPO, 'apps', 'site', 'package.json'))
const sharp = (await import(site.resolve('sharp'))).default

const INK = '#1F1B18'
const PAPER = '#F1EEE7'

// ---- Fonts ----------------------------------------------------------------------------------------------------------

/** WOFF 1 to TrueType: inflate each table and write a plain sfnt with the same tables. */
function woffToTtf(woff) {
  if (woff.toString('ascii', 0, 4) !== 'wOFF') throw new Error('not a WOFF 1 file')
  const flavor = woff.readUInt32BE(4)
  const numTables = woff.readUInt16BE(12)
  const tables = []
  for (let i = 0; i < numTables; i++) {
    const at = 44 + i * 20
    const tag = woff.toString('ascii', at, at + 4)
    const offset = woff.readUInt32BE(at + 4)
    const compLength = woff.readUInt32BE(at + 8)
    const origLength = woff.readUInt32BE(at + 12)
    const checksum = woff.readUInt32BE(at + 16)
    const raw = woff.subarray(offset, offset + compLength)
    const data = compLength < origLength ? inflateSync(raw) : Buffer.from(raw)
    if (data.length !== origLength) throw new Error(`table ${tag}: bad length`)
    tables.push({ tag, checksum, data })
  }
  tables.sort((a, b) => (a.tag < b.tag ? -1 : 1))
  const pow = 2 ** Math.floor(Math.log2(numTables))
  const header = Buffer.alloc(12 + numTables * 16)
  header.writeUInt32BE(flavor, 0)
  header.writeUInt16BE(numTables, 4)
  header.writeUInt16BE(pow * 16, 6)
  header.writeUInt16BE(Math.log2(pow), 8)
  header.writeUInt16BE(numTables * 16 - pow * 16, 10)
  const chunks = [header]
  let offset = header.length
  tables.forEach((t, i) => {
    const rec = 12 + i * 16
    header.write(t.tag, rec, 'ascii')
    header.writeUInt32BE(t.checksum, rec + 4)
    header.writeUInt32BE(offset, rec + 8)
    header.writeUInt32BE(t.data.length, rec + 12)
    const padded = Buffer.alloc((t.data.length + 3) & ~3)
    t.data.copy(padded)
    chunks.push(padded)
    offset += padded.length
  })
  return Buffer.concat(chunks)
}

const FONTS = [
  ['@fontsource/geist/files/geist-latin-400-normal.woff', 'Geist-Regular.ttf'],
  ['@fontsource/geist/files/geist-latin-500-normal.woff', 'Geist-Medium.ttf'],
  ['@fontsource/geist/files/geist-latin-600-normal.woff', 'Geist-SemiBold.ttf'],
  ['@fontsource/geist-mono/files/geist-mono-latin-400-normal.woff', 'GeistMono-Regular.ttf'],
  ['@fontsource/geist-mono/files/geist-mono-latin-500-normal.woff', 'GeistMono-Medium.ttf'],
]
for (const [from, to] of FONTS) {
  writeFileSync(join(APP, 'assets', 'fonts', to), woffToTtf(readFileSync(site.resolve(from))))
  console.log('wrote assets/fonts/' + to)
}

// ---- Icons ----------------------------------------------------------------------------------------------------------

const tile = readFileSync(join(BRAND, 'assets', 'logo-tile.svg'), 'utf8')
// The mark's drawing, lifted out of the tile so it can be re-framed (square icon, adaptive-icon safe zone).
const markInner = tile.slice(tile.indexOf('<g transform'), tile.lastIndexOf('</svg>'))
const svg = (body, bg) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="1024" height="1024">${bg ? `<rect width="32" height="32" fill="${bg}"/>` : ''}${body}</svg>`
// Centre of the mark's drawn box inside the tile's own transform is about (16, 16.3); scale around the centre.
const framed = (scale) => `<g transform="translate(16 16) scale(${scale}) translate(-16 -16)">${markInner}</g>`

// Android's status bar shows only the shape of this one, in white, about 24 points high: the mark's own drawing (without the
// tile's margins) as large as Android's margin of one point allows.
const statusBarMark = `<g transform="translate(16 16) scale(1.1) translate(-16 -15.8)">${markInner.replace(/^<g transform="[^"]+">/, '<g>').replaceAll(PAPER, '#FFFFFF')}</g>`

const png = (src, size) => sharp(Buffer.from(src), { density: 600 }).resize(size, size).png({ compressionLevel: 9 }).toBuffer()
const out = {
  // iOS masks its own corners, so the store icon is a full-bleed ink square (as the site's apple-touch-icon).
  // Without an alpha channel: the App Store refuses an icon that has one.
  'icon.png': await sharp(await png(svg(markInner, INK), 1024)).removeAlpha().png({ compressionLevel: 9 }).toBuffer(),
  // Android adaptive icon: the mark alone. A phone shows the middle two thirds (72 of 108 points), so at two thirds of its
  // size the mark sits in a round or square mask exactly as it does in the tile. It is inside the 66 point safe zone; app.json sets the ink background.
  // The themed icon (Android 13) is the same picture: Android keeps its shape and brings the colours.
  'adaptive-icon.png': await png(svg(framed(2 / 3)), 1024),
  'notification-icon.png': await png(svg(statusBarMark), 96),
  // Splash and favicon: the tile as drawn, rounded corners and all.
  'splash-icon.png': await png(tile, 512),
  'favicon.png': await png(tile, 64),
}
for (const [name, buf] of Object.entries(out)) {
  writeFileSync(join(APP, 'assets', name), buf)
  console.log('wrote assets/' + name)
}

// ---- Logo geometry for react-native-svg -----------------------------------------------------------------------------

const mark = readFileSync(join(BRAND, 'assets', 'logo-mark.svg'), 'utf8')
const lockup = readFileSync(join(BRAND, 'assets', 'logo-lockup.svg'), 'utf8')
const paths = (s) => [...s.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1])
const eyes = [...mark.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)].map((m) => m.slice(1).map(Number))
const markPaths = paths(mark)
const [, lw, lh] = lockup.match(/viewBox="0 0 (\d+) (\d+)"/).map(Number)
const transforms = [...lockup.matchAll(/<g transform="([^"]+)"/g)].map((m) => m[1])
const wordPaths = paths(lockup).slice(markPaths.length)
const parse = (t) => {
  const tr = t.match(/translate\(([-\d.]+) ([-\d.]+)\)/)
  const sc = t.match(/scale\(([-\d.]+)\)/)
  return { x: Number(tr?.[1] ?? 0), y: Number(tr?.[2] ?? 0), scale: Number(sc?.[1] ?? 1) }
}

const ts = `// Generated by apps/app/scripts/build-brand-assets.mjs from assets/logo-mark.svg and assets/logo-lockup.svg.
// Don't edit by hand: change packages/brand/scripts/build-logo.mjs, run it, then run the app script again.

/** The mark on its 32 x 32 grid: stroked paths (round caps and joins) and two filled eyes. */
export const logoMark = {
  viewBox: '0 0 32 32',
  strokeWidth: 1.6,
  paths: ${JSON.stringify(markPaths)},
  eyes: ${JSON.stringify(eyes.map(([cx, cy, r]) => ({ cx, cy, r })))},
} as const

/** The horizontal lockup: the mark (placed by \`mark\`) and the outlined "Sepia Privacy" wordmark (filled paths). */
export const logoLockup = {
  width: ${lw},
  height: ${lh},
  mark: ${JSON.stringify(parse(transforms[0]))},
  word: ${JSON.stringify(parse(transforms.find((t) => !t.includes('scale')) ?? transforms[1]))},
  wordPaths: ${JSON.stringify(wordPaths)},
} as const
`
writeFileSync(join(BRAND, 'src', 'logo.ts'), ts)
console.log('wrote packages/brand/src/logo.ts')
