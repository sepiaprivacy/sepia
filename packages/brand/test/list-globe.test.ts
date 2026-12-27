import { describe, expect, it } from 'vitest'
import { drawingSvg, isTrue, listGlobe, placesOf, TONES, type ListMarks } from '../src/list-globe.ts'
import { color } from '../src/tokens.ts'

const marks = (over: Partial<ListMarks>): ListMarks => ({ open: 0, struck: 0, gone: 0, faint: 0, pagesUp: 0, pagesGone: 0, ...over })
const ALL: ListMarks[] = [
  marks({ struck: 1 }), marks({ open: 3, struck: 1 }), marks({ open: 20, struck: 20, gone: 4 }), marks({ open: 662, struck: 20, pagesUp: 17 }), marks({ struck: 280, gone: 208, faint: 194, pagesUp: 4, pagesGone: 13 }),
  marks({ gone: 682, pagesGone: 1 }), marks({ open: 1500, struck: 300, pagesUp: 90 }), marks({ pagesUp: 5, pagesGone: 2 }), marks({}),
]

describe('the drawing of a list', () => {
  it('holds one mark for every company and every page, whatever the size of the list', () => {
    for (const m of ALL) for (const light of [false, true]) expect(isTrue(listGlobe(m, light ? 1500 : 600, light), m), JSON.stringify(m)).toBe(true)
  })
  it('stays inside its square', () => {
    for (const m of ALL) {
      const d = listGlobe(m, 600)
      for (const i of d.inks) for (const n of i.d.match(/-?\d+(\.\d+)?/g) ?? []) if (+n < 0 || +n > 600) throw new Error(`${n} is outside, ${JSON.stringify(m)}`)
    }
  })
  it('is the same picture with holes in it as the months go by', () => {
    const early = placesOf(marks({ open: 300, struck: 300, gone: 80, pagesUp: 9, pagesGone: 1 }))
    const late = placesOf(marks({ struck: 400, gone: 280, pagesUp: 4, pagesGone: 6 }))
    expect(early.list.every((x, i) => x !== 'gone' || late.list[i] === 'gone')).toBe(true)
    expect(early.pages.every((x, i) => x !== 'gone' || late.pages[i] === 'gone')).toBe(true)
  })
  it('draws nothing where a company says it deleted the person', () => {
    expect(listGlobe(marks({ gone: 682 })).inks).toEqual([])
    const ink = (m: ListMarks) => drawingSvg(listGlobe(m)).length
    expect(ink(marks({ struck: 400, gone: 282 }))).toBeLessThan(ink(marks({ struck: 682 })) * 0.7)
  })
  it('is light enough for a phone, and in the brand’s colors', () => {
    expect(drawingSvg(listGlobe(marks({ open: 662, struck: 20, pagesUp: 17 }), 1500, true)).length).toBeLessThan(400_000)
    expect(TONES).toEqual({ paper: color.onInk, sepia: color.sepiaOnInk })
  })
})
