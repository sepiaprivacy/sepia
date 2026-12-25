#!/usr/bin/env node
// The two drawings Google Play wants besides the pictures, from the brand's own files (packages/brand/docs/LOGO.md):
//
//   node apps/app/store/screenshots/graphics.mjs
//
//   android/icon-512.png          the app icon, full square: Google rounds it (512 x 512, 32-bit PNG)
//   android/feature-graphic.png   the lockup in ink on paper (1024 x 500, no transparency)
// https://support.google.com/googleplay/android-developer/answer/9866151

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const site = createRequire(resolve(import.meta.dirname, '../../../site/package.json'))
const sharp = (await import(site.resolve('sharp'))).default
const APP = resolve(import.meta.dirname, '../..')
const out = join(import.meta.dirname, 'android')
mkdirSync(out, { recursive: true })

writeFileSync(join(out, 'icon-512.png'), await sharp(join(APP, 'assets/icon.png')).resize(512, 512).ensureAlpha().png({ compressionLevel: 9 }).toBuffer())

const lockup = readFileSync(resolve(APP, '../../packages/brand/assets/logo-lockup.svg'))
const logo = await sharp(lockup, { density: 1200 }).resize({ width: 560 }).png().toBuffer()
const { width, height } = await sharp(logo).metadata()
writeFileSync(
  join(out, 'feature-graphic.png'),
  await sharp({ create: { width: 1024, height: 500, channels: 3, background: '#F1EEE7' } })
    .composite([{ input: logo, left: Math.round((1024 - width) / 2), top: Math.round((500 - height) / 2) }])
    .removeAlpha()
    .png({ compressionLevel: 9 })
    .toBuffer(),
)
console.log('wrote android/icon-512.png and android/feature-graphic.png')
