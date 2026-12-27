// The type pictures of sign-up and setup: what they may show, and that what somebody types is drawn as typed.

import { describe, expect, it, vi } from 'vitest'
import type { RequestRow } from '@sepia/contracts'
import { LAWS, shortName } from '@sepia/core'
import { allBrokers, lettersFor } from '../../../packages/broker-data/src/index.ts'
import { LETTER_COMPANIES, LETTER_COUNTS } from '../src/data/letterCompanies'
import { SEAM, SEAM_FOOT, seamShape, seedOf } from '../src/ink/edge'
import { companyGlobe, drawGlobe, recordGlobe, BRIGHT, CARET, PLAIN, STRUCK, type Globe, type View } from '../src/ink/globe'
import { MONO, SANS } from '../src/ink/glyphs'
import { HERE, mapCells, onMap } from '../src/ink/map'
import { coverage, fill, glyphRings } from '../src/ink/outline'
import { captionOf, inkName, lettersGone, lettersTo, searchedFor } from '../src/ink/read'
import { orbitText, plain, RECORD_TEXT } from '../src/ink/records'
import { cellOf, drawable, forStrip, isGlobe, lookOf, signatureLines, wallOf, type Panel, type Scene } from '../src/ink/scene'
import { globeInk, wallRows } from '../src/ink/still'
import { placesFor } from '../src/onboarding/places'
import { AUDIT_STEPS, phasesOf, stepsFor } from '../src/onboarding/state'

vi.mock('../src/lib/storage', () => ({ kv: {} }))
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

const DESK: Panel = { w: 720, h: 836, wide: true, foot: 0, aside: false }
const PHONE: Panel = { w: 390, h: 245, wide: false, foot: SEAM_FOOT.deep, aside: false }
const STRIP: Panel = { w: 320, h: 96, wide: false, foot: SEAM_FOOT.flat, aside: false }

/** What a globe says, by kind, each as it is read: from the left. */
function said(globe: Globe, panel: Panel, view: Partial<View>) {
  const glyphs: { ch: string; x: number; kind: number }[] = []
  drawGlobe(globe, panel, { ...lookOf({ kind: 'line', text: view.text ?? '' }, panel), t: 7, text: '', caret: true, ...view }, (ch, x, _y, _a, kind) => glyphs.push({ ch, x, kind }))
  glyphs.sort((a, b) => a.x - b.x)
  return (kind: number) => glyphs.flatMap((g) => (g.kind === kind ? [g.ch] : [])).join('')
}

describe('the records on the ink', () => {
  it('are made up, and cannot be anybody', () => {
    const phones = RECORD_TEXT.match(/\(\d{3}\) [\d-]+/g)!
    expect(phones.length).toBeGreaterThan(50)
    for (const p of phones) expect(p).toMatch(/^\(\d{3}\) 555-01\d\d$/)
    for (const m of RECORD_TEXT.match(/\S+@\S+/g)!) expect(m).toMatch(/^[a-z]\*{3}\d\d@example\.com$/)
  })
})

it('no made-up record stands beside a real result or a real place', () => {
  for (const scene of [{ kind: 'large', lines: ['3'], words: { mine: 'Jordan Rivera' } }, { kind: 'shape', shape: 'lens', words: { mine: 'Ольга Петрова' } }, { kind: 'map', place: 'CA', mine: 'Jordan Rivera, CA' }] as Scene[]) {
    const { bright, dim } = wallOf(scene, DESK)!
    expect(`${bright} ${dim}`).not.toMatch(/555-01|@|AGE \d/)
  }
})

describe('a name on the ink', () => {
  it('stands in its line as it was typed, in that order, with the caret after it', () => {
    for (const panel of [DESK, PHONE]) {
      const out = said(recordGlobe(panel), panel, { text: inkName('  Ana de la  Cruz-Montgomery ') })
      expect(out(BRIGHT)).toBe('ANADELACRUZ-MONTGOMERY')
      expect(out(CARET)).toBe('█')
    }
  })
  it('changes that line and no other while somebody types on a phone', () => {
    const others = (text: string) => JSON.stringify(globeInk({ kind: 'line', text }, PHONE, 'others'))
    expect(others('JORDAN R')).toBe(others('JORDAN RI'))
    const mine = (text: string) => JSON.stringify(globeInk({ kind: 'line', text }, PHONE, 'name'))
    expect(mine('JORDAN R')).not.toBe(mine('JORDAN RI'))
  })
  it('in a script Geist does not have is never drawn as something else', () => {
    const cyrillic = /\p{Script=Cyrillic}/u
    expect(drawable('ОЛЬГА')).toBe(false)
    expect(wallOf({ kind: 'large', lines: ['3'], words: { mine: 'Ольга Петрова' } }, DESK)!.bright).not.toMatch(cyrillic)
    expect(signatureLines('Ольга Петрова')).toEqual([])
    // The line keeps a gap open for it, and draws nothing in it: neither the name, nor a caret, nor a record.
    const top = (inks: { opacity: number; accent?: boolean }[]) => inks.filter((i) => i.accent || i.opacity > 0.9)
    expect(top(globeInk({ kind: 'line', text: 'ОЛЬГА' }, PHONE, 'name'))).toEqual([])
    expect(top(globeInk({ kind: 'line', text: 'OLGA' }, PHONE, 'name'))).toHaveLength(2)
  })
  it('is signed word by word where there is room, and whole on a phone, with no record beside it', () => {
    expect(signatureLines(' Jordan  Alexis Rivera')).toEqual(['Jordan', 'Alexis', 'Rivera'])
    expect(signatureLines('Ana María de la Cruz Montgomery')).toEqual(['Ana María', 'de la', 'Cruz Montgomery'])
    expect(signatureLines('')).toEqual([])
    const out = said(recordGlobe(STRIP), STRIP, { text: 'Jordan Alexis Rivera', alone: true })
    expect(out(BRIGHT)).toBe('JordanAlexisRivera')
    expect(out(PLAIN)).toBe('')
  })
  it('opens the line between two records and never in the middle of a word', () => {
    const fields = new Set(RECORD_TEXT.split('·').map((f) => f.replaceAll(' ', '')))
    for (const panel of [DESK, PHONE]) {
      for (const text of ['', 'ANA LEE', 'JORDAN ALEXIS RIVERA']) {
        const row: { ch: string; x: number }[] = []
        // What faces the reader: the back of the line runs behind it. The first and the last field may go round the edge.
        drawGlobe(recordGlobe(panel), panel, { ...lookOf({ kind: 'line', text }, panel), dim: 0, zoom: 1, low: 0, t: 7, text, caret: true, only: 'name' }, (ch, x, _y, a, kind) => a > 0.6 && kind === PLAIN && row.push({ ch, x }))
        const front = row.sort((a, b) => a.x - b.x).map((g) => g.ch).join('').split('·')
        expect(front.length).toBeGreaterThan(3)
        for (const f of front.slice(1, -1).filter(Boolean)) expect([...fields].some((x) => x === f), f).toBe(true)
      }
    }
  })
})

describe('letters and numbers made of letters', () => {
  it('fills an outline, and leaves its holes open', () => {
    const cells = new Set<number>()
    fill([[1, 1, 4, 1, 4, 4, 1, 4], [2, 2, 2, 3, 3, 3, 3, 2]], 5, 5, (i) => cells.add(i))
    expect(cells).toEqual(new Set([6, 7, 8, 11, 13, 16, 17, 18]))
    // An 0 has nothing in its middle, and something at its sides.
    const zero = coverage(glyphRings(SANS, '0', 0, 20, 27), 20, 21)
    expect(zero[10 * 20 + 9]).toBe(0)
    expect(Math.max(...zero)).toBeCloseTo(1)
  })
  it('has every letter of the languages Geist covers, in both faces', () => {
    for (const ch of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789@.,'-ÁÉÑÖÜßåçøþ") for (const face of [SANS, MONO]) expect(face[ch], ch).toBeDefined()
  })
  it('a number reads out of its wall: bright cells in the middle, none at the edge', () => {
    for (const panel of [DESK, { ...PHONE, aside: true }]) {
      const wall = wallOf({ kind: 'large', lines: ['12'], words: { mine: 'Jordan Rivera' } }, panel)!
      const lit = Array.from(wall.shape!, (v, i) => (v > 0.36 ? i : -1)).filter((i) => i >= 0)
      expect(lit.length).toBeGreaterThan(60)
      expect(lit.some((i) => i % wall.cols === 0 || i % wall.cols === wall.cols - 1 || i < wall.cols)).toBe(false)
      expect('JORDAN·RIVERA·').toContain(cellOf(wall, lit[0]!, 0).ch)
    }
  })
  it('a phone gets every character of a wall, and no more lines than fit', () => {
    const wall = wallOf({ kind: 'shape', shape: 'envelope', words: 'legal' }, PHONE)!
    const rows = wallRows(wall)
    expect(rows).toHaveLength(wall.rows)
    for (const runs of rows) expect(runs.map((r) => r.text).join('')).toHaveLength(wall.cols)
  })
})

describe('the place on the ink', () => {
  it('every place somebody can pick has one, whole and in the picture', () => {
    for (const p of placesFor('')) {
      expect(onMap(p.key), p.label).toBe(true)
      const map = mapCells(p.key, 60, 70, 30, 35, 18)
      const here = Array.from(map, (v, i) => (v === HERE ? i : -1)).filter((i) => i >= 0)
      expect(here.length, p.label).toBeGreaterThan(12)
      if (!['AK', 'canada', 'eu'].includes(p.key)) expect(here.some((i) => i % 60 === 0 || i % 60 === 59 || i < 60 || i >= 69 * 60), p.label).toBe(false)
    }
  })
  it('on a phone it stands whole between the bar and the edge of the page', () => {
    for (const h of [177, 245]) {
      for (const place of ['CA', 'TX', 'FL', 'HI', 'canada']) {
        const wall = wallOf({ kind: 'map', place, mine: 'Jordan Rivera' }, { ...PHONE, h })!
        const rows = Array.from(wall.map!, (v, i) => (v === HERE ? Math.floor(i / wall.cols) : -1)).filter((r) => r >= 0)
        expect(rows.length, `${place} ${h}`).toBeGreaterThan(12)
        // The far north of Canada runs off the globe's edge, not off the ink.
        expect(Math.min(...rows), `${place} ${h}`).toBeGreaterThan(0)
        expect((Math.max(...rows) + 1) * wall.cell, `${place} ${h}`).toBeLessThanOrEqual(h - SEAM)
      }
    }
  })
})

describe('the words beside the picture', () => {
  it('say that records are made up wherever there are any, and nowhere else', () => {
    for (const s of [{ kind: 'globe' }, { kind: 'gap' }, { kind: 'line', text: '' }, { kind: 'shape', shape: 'lens', words: 'records' }] as Scene[]) expect(captionOf(s)).toBe('Every record here is made up.')
    expect(captionOf({ kind: 'line', text: 'JORDAN RIVERA' })).toBe('Every other record is made up.')
    for (const s of [{ kind: 'line', text: 'Jordan', alone: true }, { kind: 'companies', bright: [], struck: [] }, { kind: 'shape', shape: 'page', words: 'legal' }, { kind: 'map', place: 'CA', mine: 'x' }] as Scene[]) expect(captionOf(s)).toBeNull()
  })
  it('name what the audit is really given: no country, and no "elsewhere"', () => {
    expect(searchedFor({ legalName: ' Jordan  Rivera ', city: 'Oakland ', region: 'CA' })).toBe('Jordan Rivera, Oakland, CA')
    expect(searchedFor({ legalName: 'Jordan Rivera', city: '', region: null })).toBe('Jordan Rivera')
  })
  it('count the companies of the place somebody lives in, as the server does', () => {
    for (const [id, n] of Object.entries(LETTER_COUNTS)) expect(n, id).toBe(lettersFor(allBrokers, id as keyof typeof LETTER_COUNTS).filter((b) => b.email).length)
    expect(Object.keys(LETTER_COUNTS)).toEqual(Object.keys(LAWS))
    expect(lettersTo('us-tx')!.value).toBe(String(LETTER_COUNTS['us-tx']))
    expect(lettersTo(null)).toBeUndefined()
  })
})

describe('a strip of ink', () => {
  it('holds a line or a large letter, and no shape', () => {
    const mine: Scene = { kind: 'shape', shape: 'lens', words: { mine: 'Jordan  Rivera' } }
    expect(forStrip(mine)).toEqual({ kind: 'line', text: 'JORDAN RIVERA', alone: true })
    // Beside a real search there is still no made-up record.
    expect(captionOf(forStrip(mine))).toBeNull()
    expect(forStrip({ kind: 'shape', shape: 'envelope', words: 'legal' })).toEqual({ kind: 'globe' })
    for (const s of [{ kind: 'large', lines: ['3'], words: { mine: 'x' } }, { kind: 'map', place: 'CA', mine: 'x' }, { kind: 'companies', bright: [], struck: [] }] as Scene[]) expect(forStrip(s)).toBe(s)
    expect(isGlobe(forStrip({ kind: 'large', lines: ['Jordan', 'Rivera'], words: 'legal', fine: true }))).toBe(true)
    // What stays has at least 14 lines of characters.
    const wall = wallOf({ kind: 'map', place: 'CA', mine: 'x' }, STRIP)!
    expect((STRIP.h - STRIP.foot) / wall.cell).toBeGreaterThan(14)
  })
})

describe('the edge of the page on a phone', () => {
  it('stays low under the picture, hangs together, and is another one on another page', () => {
    const shapes = Array.from({ length: 40 }, (_, seed) => ({ seed, flat: seed % 5 === 4, right: seed % 7 === 6 }))
    for (const w of [320, 390, 768]) {
      for (const how of shapes) {
        const { cols, rows, page } = seamShape(w, how)
        const low = how.flat ? 3 : 5
        const at = (c: number, r: number) => page[r * cols + c]
        for (let c = 0; c < cols; c++) {
          expect(at(c, rows - 1)).toBe(1)
          const x = (c + 0.5) / cols
          if (x > 0.2 && (x < 0.8 || how.right)) for (let r = 0; r < rows - low; r++) expect(at(c, r), `${w} ${JSON.stringify(how)} ${c} ${r}`).toBe(0)
        }
        // From every cell of ink a way leads up to the picture: no holes, no doorways.
        const seen = new Set<number>()
        const next = Array.from({ length: cols }, (_, c) => c).filter((c) => !page[c])
        while (next.length) {
          const i = next.pop()!
          if (seen.has(i) || page[i]) continue
          seen.add(i)
          const c = i % cols
          next.push(...[c ? i - 1 : -1, c < cols - 1 ? i + 1 : -1, i - cols, i + cols].filter((k) => k >= 0 && k < page.length))
        }
        expect(seen.size).toBe(page.filter((v) => !v).length)
      }
    }
    expect(new Set(shapes.map((how) => seamShape(390, { seed: how.seed }).page.join(''))).size).toBe(40)
    expect(seedOf('0.2 choose')).not.toBe(seedOf('0.2 chosen'))
  })
})

it('the ring round the globe closes between two words, set at most a tenth closer or wider', () => {
  for (const room of [60, 90, 131, 200, 274, 340]) {
    const words = orbitText(room)
    expect(words.endsWith(' · ')).toBe(true)
    expect(Math.abs(words.length / room - 1)).toBeLessThan(0.1)
  }
})

describe('companies on the ink', () => {
  it('are written to for everybody, whatever the place', () => {
    for (const id of Object.keys(LAWS)) {
      const list = new Set(lettersFor(allBrokers, id as keyof typeof LAWS).filter((b) => b.email).map((b) => shortName(b.name)))
      expect(LETTER_COMPANIES.filter((n) => !list.has(n)), id).toEqual([])
    }
    expect(LETTER_COMPANIES.length).toBeGreaterThan(500)
  })
  it('those written to first are bright, and struck only when their letter has gone', () => {
    const bright = ['Acxiom', 'Spokeo', 'People Data Labs']
    const globe = companyGlobe(DESK, bright)
    const view = { ...lookOf({ kind: 'companies', bright, struck: [] }, DESK), t: 0 }
    const before = said(globe, DESK, view)
    expect(before(STRUCK)).toBe('')
    expect([...before(BRIGHT)].sort()).toEqual([...bright.map((n) => plain(n).replaceAll(' ', '')).join('')].sort())
    expect(said(globe, DESK, { ...view, struck: new Set([1]) })(STRUCK)).toBe('SPOKEO')
  })
  it('a letter has gone when the server says when, not when it is queued or due later', () => {
    const now = 1_800_000_000_000
    const row = (broker: string, over: Partial<RequestRow>) => ({ broker, channel: 'email', sentAt: null, ...over }) as RequestRow
    expect(lettersGone([row('Queued LLC', {}), row('Later Inc.', { sentAt: now + 1 }), row('Formed Inc.', { channel: 'form', sentAt: now - 5 }), row('Second Inc.', { sentAt: now - 1 }), row('First, LLC', { sentAt: now - 9 })], now)).toEqual(['First', 'Second'])
    expect(lettersGone(undefined, now)).toEqual([])
  })
})

it('the bar names the phases somebody really goes through, in order', () => {
  expect(phasesOf(stepsFor('self'))).toEqual(['Welcome', 'Your audit', 'Removal', 'Set up', 'First letters', 'Finish'])
  expect(phasesOf(AUDIT_STEPS)).toEqual(['Welcome', 'Set up', 'Your audit'])
})
