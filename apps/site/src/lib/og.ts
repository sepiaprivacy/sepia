// Open Graph cards, drawn at build time with satori (text to SVG paths) and rasterised by sharp. The same split as the
// home hero: words on paper, and an ink panel of broker data with sepia ink running through it.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import satori from 'satori'
import sharp from 'sharp'
import { brand } from '@sepia/brand'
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

export interface Card { title: string; kicker: string }

export const CARDS: Record<string, Card> = {
  home: { title: 'Disappear. Let Sepia do the paperwork.', kicker: 'Stop being sold · data broker removal' },
  pricing: { title: 'A free audit. Then Sepia writes to the brokers.', kicker: 'Pricing' },
  'how-it-works': { title: 'Letters, replies, deadlines. Every step on record.', kicker: 'How it works' },
  security: { title: 'No ID asked. Nothing sold. Yours to delete.', kicker: 'Security' },
  'self-host': { title: 'Run the whole thing yourself. Free.', kicker: 'Open source · MIT' },
  blog: { title: 'Notes on not being sold.', kicker: 'Blog' },
  legal: { title: 'The fine print, in plain words.', kicker: 'Legal' },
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
    return el('div', { display: 'flex', whiteSpace: 'pre', height: 30, alignItems: 'center' }, spans.map((s) => el('span', { color: s.ink ? '#b07a55' : 'rgba(241,238,231,0.55)' }, s.text)))
  })
  const tree = el('div', { width: 1200, height: 630, display: 'flex', background: palette.paper, fontFamily: 'Geist', color: palette.ink }, [
    el('div', { display: 'flex', flexDirection: 'column', width: 600, height: 630, boxSizing: 'border-box', padding: '56px 56px 52px 64px' }, [
      el('div', { display: 'flex', alignItems: 'center', gap: 12, fontFamily: 'Geist Mono', fontSize: 20, letterSpacing: 1, textTransform: 'uppercase' }, [
        { type: 'img', props: { src: dataUri(logo('logo-mark')), width: 40, height: 40, style: { marginLeft: -8 } } },
        el('span', {}, brand.name),
      ]),
      el('div', { marginTop: 'auto', fontFamily: 'Geist Mono', fontSize: 19, textTransform: 'uppercase', color: '#5f5852' }, card.kicker),
      el('div', { marginTop: 18, fontSize: card.title.length > 36 ? 50 : 60, lineHeight: 1.04, letterSpacing: -2.2, fontWeight: 500 }, card.title),
      el('div', { marginTop: 40, fontFamily: 'Geist Mono', fontSize: 18, color: '#8d857d', textTransform: 'uppercase', display: 'flex' }, `${brand.domain} · free audit, no card`),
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
