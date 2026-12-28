// Open Graph cards, drawn at build time with satori (text to SVG paths) and rasterised by sharp. The same split as the
// home hero: words on paper, and an ink panel of broker data with sepia ink running through it.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import satori from 'satori'
import sharp from 'sharp'
import { brand, color as brandColor } from '@sepia/brand'
import { SEPIA_HI } from '../scripts/glyphs'
import { palette } from './site'

const req = createRequire(join(process.cwd(), 'package.json'))
const font = (spec: string) => readFileSync(req.resolve(spec))
/** The official logo files from @sepia/brand (packages/brand/assets, written by scripts/build-logo.mjs). */
export const logo = (name: 'logo-mark' | 'logo-mark-light' | 'logo-tile' | 'logo-lockup') => readFileSync(req.resolve(`@sepia/brand/assets/${name}.svg`), 'utf8')
const dataUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`

let fonts: Parameters<typeof satori>[1]['fonts'] | undefined
const loadFonts = () =>
  (fonts ??= [
    { name: 'Geist', data: font('@fontsource/geist/files/geist-latin-500-normal.woff'), weight: 500, style: 'normal' },
    { name: 'Geist Mono', data: font('@fontsource/geist-mono/files/geist-mono-latin-400-normal.woff'), weight: 400, style: 'normal' },
  ])

/** `rest` is the second half of the line, set in the quieter grey like the home page's headline. */
export interface Card { title: string; rest?: string }

export const CARDS: Record<string, Card> = {
  home: { title: 'Anyone can look up where you live.', rest: 'Stop being sold.' },
  pricing: { title: 'A free audit.', rest: 'Then Sepia writes to the brokers.' },
  'how-it-works': { title: 'Letters, replies, deadlines.', rest: 'Every step on record.' },
  security: { title: 'You’re trusting us with the thing you want hidden.' },
  'self-host': { title: 'Run the whole thing yourself.', rest: 'Free.' },
  blog: { title: 'Notes on not being sold.' },
  legal: { title: 'The fine print, in plain words.' },
}

const el = (type: string, style: Record<string, unknown>, children?: unknown) => ({ type, props: { style, children } })

const ROWS = [
  'KIM, JORDAN · AGE 34 · OAKLAND, CA · (510) 555-0141 · REL: D. KIM',
  'j***84@gmail.com · 1421 ALDER ST · HOMEOWNER · req-1a2b3c4d',
  'GARCIA, MARIA · AGE 52 · AUSTIN, TX · (512) 555-0187 · RENTER',
  'NGUYEN, DAVID · AGE 29 · DENVER, CO · INCOME 75-100K · NEW MOVER',
  'PATEL, PRIYA · AGE 41 · RALEIGH, NC · (919) 555-0112 · VOTER: REG.',
  'REL: S. LOPEZ · 88 CEDAR LN · IN-MARKET: AUTO · req-9c04e7b1',
  'CHEN, MEI · AGE 37 · MADISON, WI · m***19@icloud.com · MARRIED',
  'BROWN, JAMES · AGE 63 · TAMPA, FL · (813) 555-0170 · PET OWNER',
  'DAVIS, LINDA · AGE 45 · BOISE, ID · CREDIT TIER B · req-55d2a0fe',
  'WALKER, PAUL · AGE 31 · SPOKANE, WA · (509) 555-0163 · RENTER',
  'HALL, GRACE · AGE 58 · OMAHA, NE · g***72@yahoo.com · HOMEOWNER',
  'REYES, CARLOS · AGE 26 · FRESNO, CA · (559) 555-0108 · STUDENT',
  'OKAFOR, AISHA · AGE 39 · RICHMOND, VA · 2 CHILDREN · req-7d10ab44',
  'MOORE, THOMAS · AGE 47 · COLUMBUS, OH · (614) 555-0199 · VOTER',
]
const LOCKUP_H = 48
const RAMP = '·:-=+*#%@'

/** A row of data with a band of ink across it: characters inside the bloom become ink glyphs. */
function inkRow(text: string, i: number) {
  const cx = 300, cy = 7.5
  return [...text].map((c, j) => {
    const d = Math.hypot((j * 9.6 - cx) / 1.15, (i - cy) * 30) + Math.sin(j * 0.7 + i * 1.3) * 26
    if (d < 150) return { c: ' ', ink: false }
    if (d < 230) return { c: RAMP[Math.min(RAMP.length - 1, Math.floor(((230 - d) / 80) * RAMP.length))]!, ink: true }
    return { c, ink: false }
  })
}

export async function renderCard(card: Card): Promise<Buffer> {
  const panel = ROWS.map((r, i) => {
    const cells = inkRow(r, i)
    const spans: { text: string; ink: boolean }[] = []
    for (const x of cells) {
      const last = spans[spans.length - 1]
      if (last && last.ink === x.ink) last.text += x.c
      else spans.push({ text: x.c, ink: x.ink })
    }
    return el('div', { display: 'flex', whiteSpace: 'pre', height: 30, alignItems: 'center' }, spans.map((s) => el('span', { color: s.ink ? SEPIA_HI : brandColor.onInkMuted }, s.text)))
  })
  // The lockup is the official file (wordmark in Geist, outlined): only its height is chosen here.
  const [, , vbW, vbH] = logo('logo-lockup').match(/viewBox="([^"]+)"/)![1]!.split(' ').map(Number) as [number, number, number, number]
  const lockupWidth = Math.round((LOCKUP_H * vbW) / vbH)
  const length = card.title.length + (card.rest?.length ?? 0)
  const size = length <= 42 ? 68 : length <= 60 ? 60 : 52
  const tree = el('div', { width: 1200, height: 630, display: 'flex', background: palette.paper, fontFamily: 'Geist', color: palette.ink }, [
    el('div', { display: 'flex', flexDirection: 'column', width: 600, height: 630, boxSizing: 'border-box', padding: '56px 56px 52px 64px' }, [
      { type: 'img', props: { src: dataUri(logo('logo-lockup')), height: LOCKUP_H, width: lockupWidth, style: { marginLeft: -2 } } },
      el('div', { marginTop: 'auto', display: 'flex', flexDirection: 'column', fontSize: size, lineHeight: 1.04, letterSpacing: size * -0.034, fontWeight: 500 }, [
        el('div', {}, card.title),
        ...(card.rest ? [el('div', { color: brandColor.faint }, card.rest)] : []),
      ]),
      el('div', { marginTop: 40, fontFamily: 'Geist Mono', fontSize: 20, color: brandColor.muted, textTransform: 'uppercase', display: 'flex' }, brand.domain),
    ]),
    el('div', { display: 'flex', flexDirection: 'column', justifyContent: 'center', width: 600, height: 630, background: palette.ink, fontFamily: 'Geist Mono', fontSize: 16, padding: '0 0 0 28px', overflow: 'hidden' }, panel),
  ])
  const svg = await satori(tree as never, { width: 1200, height: 630, fonts: loadFonts() })
  return sharp(Buffer.from(svg)).png({ compressionLevel: 9, palette: true, quality: 90 }).toBuffer()
}

/** A square icon: the logo tile, the mark in paper on ink. `rounded: false` for Apple's touch icon, which iOS masks. */
export async function renderIcon(size: number, rounded = true): Promise<Buffer> {
  let svg = logo('logo-tile')
  if (!rounded) svg = svg.replace(/ rx="[^"]*"/, '')
  return sharp(Buffer.from(svg), { density: Math.ceil((72 * size) / 32) }).resize(size, size).png({ compressionLevel: 9 }).toBuffer()
}
