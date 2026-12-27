#!/usr/bin/env node
// Draws the two pictures of the store reviewers' demo account (src/review-data.ts): a listing on a people-search site
// that does not exist, and its opt-out page. Made up on purpose: a real site's page would show a real company and
// somebody's data. Uses the marketing site's satori, sharp and fonts, so nothing new is installed.
//
//   node apps/api/scripts/review-pictures.mjs     (the output, apps/api/assets/review-*.png, is committed)

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const site = createRequire(resolve(import.meta.dirname, '../../site/package.json'))
const satori = await import(site.resolve('satori')).then((m) => m.default?.default ?? m.default)
const sharp = (await import(site.resolve('sharp'))).default
const font = (file) => readFileSync(site.resolve(`@fontsource/geist/files/${file}`))
const fonts = [
  { name: 'Geist', data: font('geist-latin-400-normal.woff'), weight: 400, style: 'normal' },
  { name: 'Geist', data: font('geist-latin-600-normal.woff'), weight: 600, style: 'normal' },
]
const el = (style, children) => ({ type: 'div', props: { style: { display: 'flex', ...style }, children } })
const text = (s, style = {}) => el({ fontSize: 17, color: '#333', ...style }, s)
const bar = (w) => el({ width: w, height: 12, backgroundColor: '#E3E3E3', marginTop: 12 })

const page = (children) =>
  el({ width: 900, height: 560, flexDirection: 'column', backgroundColor: '#fff', fontFamily: 'Geist' }, [
    el({ height: 56, alignItems: 'center', padding: '0 32px', borderBottom: '1px solid #ddd', justifyContent: 'space-between' }, [text('People search (example)', { fontWeight: 600, fontSize: 19 }), text('Made up for this demo', { fontSize: 14, color: '#777' })]),
    el({ flexDirection: 'column', padding: 32 }, children),
  ])

const pictures = {
  listing: page([
    text('Jordan Kim', { fontSize: 34, fontWeight: 600, color: '#111' }),
    text('California', { marginTop: 6, color: '#666' }),
    el({ marginTop: 28 }, [
      el({ flexDirection: 'column', width: 400 }, [text('Lives in', { fontWeight: 600 }), bar(260), text('Has lived in', { fontWeight: 600, marginTop: 28 }), bar(300), bar(220)]),
      el({ flexDirection: 'column', width: 400 }, [text('Phone numbers', { fontWeight: 600 }), bar(200), bar(200), text('Related to', { fontWeight: 600, marginTop: 28 }), bar(180), bar(240)]),
    ]),
    el({ marginTop: 40, padding: '14px 24px', border: '1px solid #999', width: 220, justifyContent: 'center' }, [text('Open full report', { fontWeight: 600 })]),
  ]),
  'opted-out': page([
    text('Your request was received', { fontSize: 34, fontWeight: 600, color: '#111' }),
    text('The listing will be removed from this site. This can take up to 72 hours.', { marginTop: 14 }),
    bar(420),
    bar(360),
  ]),
}

const out = resolve(import.meta.dirname, '../assets')
mkdirSync(out, { recursive: true })
for (const [name, tree] of Object.entries(pictures)) {
  const svg = await satori(tree, { width: 900, height: 560, fonts })
  const png = await sharp(Buffer.from(svg)).png({ palette: true, compressionLevel: 9 }).toBuffer()
  writeFileSync(`${out}/review-${name}.png`, png)
  console.log(`assets/review-${name}.png ${png.length} bytes`)
}
