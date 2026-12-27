// The type pictures of sign-up and setup: what they may show, and that what somebody types is drawn as typed.

import { describe, expect, it, vi } from 'vitest'
import type { RequestRow } from '@sepia/contracts'
import { allBrokers, lettersFor } from '../../../packages/broker-data/src/index.ts'
import { LETTER_COMPANIES } from '../src/data/letterCompanies'
import { companyGlobe, drawGlobe, recordGlobe, BRIGHT, CARET, STRUCK, type Globe, type View } from '../src/ink/globe'
import { MONO, SANS } from '../src/ink/glyphs'
import { HERE, mapCells, onMap } from '../src/ink/map'
import { coverage, fill, glyphRings } from '../src/ink/outline'
import { inkName, lettersGone } from '../src/ink/read'
import { plain, RECORD_TEXT } from '../src/ink/records'
import { cellOf, lookOf, signatureLines, wallOf, type Panel, type Scene } from '../src/ink/scene'
import { globeInk, wallRows } from '../src/ink/still'
import { placesFor } from '../src/onboarding/places'
import { AUDIT_STEPS, phasesOf, stepsFor } from '../src/onboarding/state'

vi.mock('../src/lib/storage', () => ({ kv: {} }))
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

const DESK: Panel = { w: 720, h: 836, wide: true, foot: 0, aside: false }
const PHONE: Panel = { w: 390, h: 245, wide: false, foot: 46, aside: false }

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
    const scene: Scene = { kind: 'large', lines: ['3'], words: { mine: 'Ольга Петрова' } }
    expect(wallOf(scene, DESK)!.bright).not.toContain('·Ольга')
    expect(signatureLines('Ольга Петрова', true)).toEqual([])
    expect(JSON.stringify(globeInk({ kind: 'line', text: 'ОЛЬГА' }, PHONE, 'name'))).toBeTruthy()
  })
  it('is signed word by word, and only its last word on a phone', () => {
    expect(signatureLines(' Jordan  Alexis Rivera', true)).toEqual(['Jordan', 'Alexis', 'Rivera'])
    expect(signatureLines('Jordan Alexis Rivera', false)).toEqual(['Rivera'])
    expect(signatureLines('Ana María de la Cruz Montgomery', true)).toEqual(['Ana María', 'de la', 'Cruz Montgomery'])
    expect(signatureLines('', true)).toEqual([])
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
    const wall = wallOf({ kind: 'shape', shape: 'envelope', words: 'companies' }, PHONE)!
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
})

describe('companies on the ink', () => {
  it('are the ones the site counts: those on the US list that take a letter by email', () => {
    expect(LETTER_COMPANIES).toHaveLength(lettersFor(allBrokers, 'us-ca').filter((b) => b.email).length)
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
