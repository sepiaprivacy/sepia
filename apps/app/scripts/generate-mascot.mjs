#!/usr/bin/env node
// Generates Sepia mascot images with fal.ai Nano Banana 3, building every prompt from docs/SEPIA.md.
//
//   FAL_KEY=... node scripts/generate-mascot.mjs sheet                 4 candidate reference designs
//   FAL_KEY=... node scripts/generate-mascot.mjs poses                 every pose, consistent with assets/mascot/reference.png
//   FAL_KEY=... node scripts/generate-mascot.mjs poses --only sepia-writing,sepia-sad
//   FAL_KEY=... node scripts/generate-mascot.mjs icon                  the app icon
//
// Output: transparent PNGs in assets/mascot/. Cost is about $0.06 per image at 2K.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fal } from '@fal-ai/client'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'assets', 'mascot')
const BIBLE = readFileSync(join(ROOT, 'docs', 'SEPIA.md'), 'utf8')
const MODEL = 'google/nano-banana-3'

if (!process.env.FAL_KEY) {
  console.error('Set FAL_KEY (fal.ai dashboard → API keys). It is only read from the environment, never stored.')
  process.exit(1)
}
fal.config({ credentials: process.env.FAL_KEY })

/** The first fenced block after a heading in the bible. */
function block(heading) {
  const at = BIBLE.indexOf(heading)
  if (at < 0) throw new Error(`docs/SEPIA.md has no "${heading}" section`)
  const m = BIBLE.slice(at).match(/```\n([\s\S]*?)```/)
  return m[1].replace(/\s+/g, ' ').trim()
}

/** Rows of the poses table: [file, where, modifier]. */
function poses() {
  const section = BIBLE.slice(BIBLE.indexOf('## Poses'), BIBLE.indexOf('Also generated'))
  return section
    .split('\n')
    .filter((l) => l.startsWith('| `'))
    .map((l) => l.split('|').map((c) => c.trim()))
    .map(([, file, , modifier]) => ({ file: file.replaceAll('`', ''), modifier }))
}

const STYLE = block('### Style keywords')
const BASE = block('## Base prompt')
const prompt = (pose) => BASE.replace('[POSE]', pose).replace('[STYLE KEYWORDS]', STYLE)

async function save(url, path) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`download ${res.status}`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, Buffer.from(await res.arrayBuffer()))
  console.log('  saved', path.replace(ROOT + '/', ''))
}

async function run(endpoint, input) {
  const { data } = await fal.subscribe(endpoint, { input, logs: false })
  if (data.usage?.cost != null) console.log(`  cost $${data.usage.cost.toFixed(3)}`)
  return data.images
}

const args = process.argv.slice(2)
const command = args[0]
const only = (args[args.indexOf('--only') + 1] || '').split(',').filter((s) => args.includes('--only') && s)

if (command === 'sheet') {
  console.log('Generating 4 candidate reference designs…')
  const images = await run(MODEL, {
    prompt: prompt('neutral friendly expression, small smile, tentacles relaxed at sides, floating upright, front view'),
    num_images: 4,
    limit_generations: false,
    resolution: '2K',
    aspect_ratio: '1:1',
    background: 'transparent',
    output_format: 'png',
  })
  for (const [i, img] of images.entries()) await save(img.url, join(OUT, 'candidates', `candidate-${i + 1}.png`))
  console.log('\nPick the best one and copy it to assets/mascot/reference.png, then run: poses')
} else if (command === 'poses' || command === 'icon') {
  const ref = join(OUT, 'reference.png')
  if (!existsSync(ref)) throw new Error('assets/mascot/reference.png is missing: run "sheet" and pick one first')
  const refUrl = await fal.storage.upload(new Blob([readFileSync(ref)], { type: 'image/png' }))
  const keep = 'Keep exactly the same character design, proportions, colors, outline weight and style as the reference image. '
  if (command === 'icon') {
    const images = await run(`${MODEL}/edit`, {
      prompt: `${keep}App icon: only Sepia's face and upper mantle, big and centered, on a solid rounded-square background of Sepia green (#2F7D5B), bold simple shapes, readable at 64px, no text.`,
      image_urls: [refUrl],
      resolution: '2K',
      aspect_ratio: '1:1',
      background: 'opaque',
      output_format: 'png',
    })
    await save(images[0].url, join(OUT, 'app-icon.png'))
  } else {
    for (const p of poses()) {
      if (only.length && !only.includes(p.file)) continue
      console.log(`${p.file}…`)
      const images = await run(`${MODEL}/edit`, {
        prompt: `${keep}${prompt(p.modifier)}`,
        image_urls: [refUrl],
        resolution: '2K',
        aspect_ratio: '1:1',
        background: 'transparent',
        output_format: 'png',
      })
      await save(images[0].url, join(OUT, `${p.file}.png`))
    }
  }
} else {
  console.log('Usage: node scripts/generate-mascot.mjs sheet | poses [--only a,b] | icon')
  process.exit(1)
}
