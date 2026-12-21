// Open Graph cards, drawn at build time with satori (text to SVG paths) and rasterised by sharp.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import satori from 'satori'
import sharp from 'sharp'
import { brand, color, type Pose } from '@sepia/brand'
import { posePath } from './poses'

const req = createRequire(join(process.cwd(), 'package.json'))
const font = (spec: string) => readFileSync(req.resolve(spec))

let fonts: Parameters<typeof satori>[1]['fonts'] | undefined
const loadFonts = () =>
  (fonts ??= [
    { name: 'Fraunces', data: font('@fontsource/fraunces/files/fraunces-latin-400-normal.woff'), weight: 400, style: 'normal' },
    { name: 'Fraunces', data: font('@fontsource/fraunces/files/fraunces-latin-300-italic.woff'), weight: 300, style: 'italic' },
    { name: 'Inter', data: font('@fontsource/inter/files/inter-latin-500-normal.woff'), weight: 500, style: 'normal' },
  ])

export interface Card { title: string; kicker: string; pose: Pose }

export const CARDS: Record<string, Card> = {
  home: { title: 'Make data brokers forget you.', kicker: 'Data broker removal, with proof', pose: 'writing' },
  pricing: { title: 'Find out free. Pay to make it go away.', kicker: 'Pricing', pose: 'envelope' },
  'how-it-works': { title: 'Letters, forms, deadlines. Then it keeps you gone.', kicker: 'How it works', pose: 'determined' },
  security: { title: 'No ID. Encrypted. Yours to delete.', kicker: 'Security', pose: 'shield' },
  'self-host': { title: 'Run the whole thing yourself. Free.', kicker: 'Open source', pose: 'proud' },
  legal: { title: 'The fine print, in plain words.', kicker: 'Legal', pose: 'thinking' },
}

const el = (type: string, style: Record<string, unknown>, children?: unknown) => ({ type, props: { style, children } })

export async function renderCard(card: Card): Promise<Buffer> {
  const mascot = `data:image/png;base64,${(await sharp(posePath(card.pose)).resize(440).png().toBuffer()).toString('base64')}`
  const tree = el('div', { width: 1200, height: 630, display: 'flex', background: color.paper, fontFamily: 'Inter', color: color.ink, padding: 64, position: 'relative' }, [
    el('div', { position: 'absolute', left: 64, right: 64, top: 112, height: 1, background: color.ink, opacity: 0.8 }),
    el('div', { position: 'absolute', left: 64, right: 64, bottom: 96, height: 1, background: color.ink, opacity: 0.15 }),
    el('div', { display: 'flex', flexDirection: 'column', width: 700, height: 502 }, [
      el('div', { display: 'flex', alignItems: 'baseline', gap: 10, fontFamily: 'Fraunces', fontSize: 34, letterSpacing: -1 }, [
        el('span', {}, 'Sepia'),
        el('span', { fontStyle: 'italic', fontWeight: 300, color: color.sepia }, 'Privacy'),
      ]),
      el('div', { marginTop: 70, fontSize: 20, letterSpacing: 2, textTransform: 'uppercase', color: color.sepia }, card.kicker),
      el('div', { marginTop: 18, fontFamily: 'Fraunces', fontSize: card.title.length > 34 ? 68 : 82, lineHeight: 1.0, letterSpacing: -3 }, card.title),
      el('div', { marginTop: 'auto', fontSize: 22, color: color.inkSoft, display: 'flex', gap: 24 }, [
        el('span', {}, brand.domain),
        el('span', { color: color.green }, 'Free audit, no card'),
      ]),
    ]),
    { type: 'img', props: { src: mascot, width: 400, height: 400, style: { position: 'absolute', left: 752, top: 150 } } },
  ])
  const svg = await satori(tree as never, { width: 1200, height: 630, fonts: loadFonts() })
  return sharp(Buffer.from(svg)).png({ compressionLevel: 9, palette: true, quality: 90 }).toBuffer()
}

/** A square icon: Sepia on paper. */
export async function renderIcon(size: number, pad = 0.08): Promise<Buffer> {
  const inner = Math.round(size * (1 - pad * 2))
  const m = await sharp(posePath('neutral')).resize(inner, inner).toBuffer()
  return sharp({ create: { width: size, height: size, channels: 4, background: color.paper } })
    .composite([{ input: m, gravity: 'centre' }])
    .png()
    .toBuffer()
}
