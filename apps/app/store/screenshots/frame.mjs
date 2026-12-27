#!/usr/bin/env node
// Puts captured screens on brand paper with one line of text above, at the sizes the stores take.
//
//   node frame.mjs <raw folder> <output folder> --size 1320x2868 [--cut-bars]
//
// --cut-bars takes the iPhone's clock and home bar off a capture, for the drafts of the Google Play pictures.
// Uses the marketing site's satori, sharp and Geist, so nothing new is installed. shots.sh calls it.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

/** In the order of the listing. Each line is one the picture shows to be true; test/store.test.ts reads them. */
export const LINES = [
  // The free audit first. App Review 2.3.2: a picture of something that has to be bought says so. Without a price (2.3.7).
  ['people-search', 'See where people-search\nsites list you.'],
  ['home', 'With a plan: see which companies\nsay they deleted you.'],
  ['question', 'With a plan: answer the questions\nonly you can.'],
  ['letter', 'With a plan: read every letter\nand every reply.'],
  ['requests', 'With a plan: follow every company\non one list.'],
  ['progress', 'With a plan: see what was done\nand what came of it.'],
  ['people', 'With a plan: do it for the people\nyou care for.'],
]

const PAPER = '#F1EEE7'
const INK = '#1F1B18'

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { size: { type: 'string' }, 'cut-bars': { type: 'boolean' } } })
  const [raw, out] = positionals
  const [width, height] = (values.size ?? '').split('x').map(Number)
  if (!raw || !out || !width || !height) throw new Error('usage: node frame.mjs <raw folder> <output folder> --size 1320x2868 [--cut-bars]')
  const site = createRequire(resolve(import.meta.dirname, '../../../site/package.json'))
  const satori = await import(site.resolve('satori')).then((m) => m.default?.default ?? m.default)
  const sharp = (await import(site.resolve('sharp'))).default
  const fonts = [{ name: 'Geist', data: readFileSync(site.resolve('@fontsource/geist/files/geist-latin-500-normal.woff')), weight: 500, style: 'normal' }]
  mkdirSync(out, { recursive: true })
  // The old set goes: a picture that changed its place would stay beside the new one.
  for (const old of readdirSync(out)) if (/^\d\d-[\w-]+\.png$/.test(old)) rmSync(join(out, old))

  // Everything is a share of the width, so all sizes look the same.
  const margin = Math.round(width * 0.068)
  const top = Math.round(height * 0.135)
  const line = Math.max(2, Math.round(width / 660))
  const radius = Math.round(width * 0.02)
  const inner = width - margin * 2
  let n = 0
  for (const [name, text] of LINES) {
    const file = join(raw, `${name}.png`)
    if (!existsSync(file)) throw new Error(`${file} is missing: run the capture again`)
    let shot = sharp(file)
    const meta = await shot.metadata()
    if (values['cut-bars']) {
      // Points of the iPhone 17 and its Pro Max: 62 above, 34 below, at three pixels each.
      const [above, below] = [62 * 3, 34 * 3]
      shot = shot.extract({ left: 0, top: above, width: meta.width, height: meta.height - above - below })
    }
    const room = height - top + radius
    const body = await shot.resize({ width: inner - line * 2 }).png().toBuffer()
    const { height: tall } = await sharp(body).metadata()
    const visible = Math.min(tall, room - line)
    const cropped = await sharp(body).extract({ left: 0, top: 0, width: inner - line * 2, height: visible }).toBuffer()
    const frame = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${inner}" height="${visible + line * 2}"><rect x="${line / 2}" y="${line / 2}" width="${inner - line}" height="${visible + line}" rx="${radius}" fill="none" stroke="${INK}" stroke-opacity="0.35" stroke-width="${line}"/></svg>`)
    const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${inner - line * 2}" height="${visible}"><rect width="100%" height="100%" rx="${radius - line}" fill="#fff"/></svg>`)
    const rounded = await sharp(cropped).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer()
    const words = await satori(
      { type: 'div', props: { style: { display: 'flex', width, height: top, position: 'relative' }, children: { type: 'div', props: { style: { display: 'flex', position: 'absolute', left: margin, bottom: Math.round(top * 0.16), width: inner, fontFamily: 'Geist', fontSize: Math.round(width * 0.054), lineHeight: 1.12, letterSpacing: '-0.03em', color: INK, whiteSpace: 'pre-wrap' }, children: text } } } },
      { width, height: top, fonts },
    )
    // What reaches past the bottom edge is cut there, as the page below a fold.
    const full = Math.max(height, top + visible + line * 2)
    const page = await sharp({ create: { width, height: full, channels: 3, background: PAPER } })
      .composite([{ input: Buffer.from(words), top: 0, left: 0 }, { input: rounded, top: top + line, left: margin + line }, { input: frame, top, left: margin }])
      .png()
      .toBuffer()
    n++
    const target = join(out, `${String(n).padStart(2, '0')}-${name}.png`)
    // No transparency: both stores refuse it.
    writeFileSync(target, await sharp(page).extract({ left: 0, top: 0, width, height }).removeAlpha().png({ compressionLevel: 9, palette: true, quality: 95, colours: 256 }).toBuffer())
    console.log(target)
  }
}

if (process.argv[1] === import.meta.filename) await main()
