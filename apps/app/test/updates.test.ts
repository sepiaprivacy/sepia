// The progress page's own words and sums: what the server does not write. docs/customer-updates.md "In the app".
import { describe, expect, it } from 'vitest'
import type { ProgressReport, RequestRow } from '@sepia/contracts'
import { reportHtml, reportText } from '../src/updates/report'
import { dayBars, dayText, MARK_LABEL, markFilter, markOfFilter, markOfRow, NOT_HIDDEN, PACES } from '../src/updates/words'

const report: ProgressReport = {
  kind: 'ninety_days',
  from: Date.UTC(2027, 1, 3, 15),
  to: Date.UTC(2027, 4, 4, 15),
  message: {
    kind: 'ninety_days', subject: 'Your first 90 days', headline: ['90 days.', 'Here is all of it.'], intro: '', paragraphs: ['36 answers are still due.'], button: null,
    sections: [{ title: 'Day one and today', lines: [{ n: 208, was: 0, text: 'Say they deleted you' }] }, { title: 'What did not work', lines: [{ n: 64, text: 'say they found no record of you.' }] }],
    marks: { open: 0, struck: 5, gone: 3, faint: 2, pagesUp: 1, pagesGone: 1 }, before: { open: 10, struck: 0, gone: 0, faint: 0, pagesUp: 2, pagesGone: 0 },
  },
  confirmations: [{ ref: 'req-1a2b3c4d', company: 'Northwind <Data>', at: Date.UTC(2027, 1, 9, 15), quote: 'We have deleted it.' }],
  pages: [{ id: 'l1', site: 'Example People', goneAt: Date.UTC(2027, 2, 1, 15) }],
  months: [{ month: '2027-02', letters: 400, answered: 120, deleted: 90, pagesGone: 0 }, { month: '2027-03', letters: 282, answered: 182, deleted: 118, pagesGone: 1 }],
}

describe('a report', () => {
  it('to show somebody names no company, no site and no request', () => {
    for (const copy of [reportText(report, false), reportHtml(report, false)]) {
      expect(copy).not.toMatch(/Northwind|Example People|req-1a2b3c4d|We have deleted it/)
      expect(copy).toContain('Say they deleted you')
      expect(copy).toContain('208')
      expect(copy).toContain('March 2027')
    }
  })
  it('of one’s own has every name, written safely', () => {
    expect(reportText(report, true)).toMatch(/Northwind <Data> \(req-1a2b3c4d\)\n +"We have deleted it\."/)
    const html = reportHtml(report, true)
    expect(html).toContain('Northwind &lt;Data&gt;')
    expect(html).toContain('Example People')
    // Nothing is loaded when it is opened or printed.
    expect(html).not.toMatch(/<script|<link|src=|url\(|@import/)
  })
})

describe('words of the progress page', () => {
  it('a day is the same day wherever the phone is', () => {
    expect(dayText('2027-03-20', Date.UTC(2027, 0, 5))).toBe('March 20')
    expect(dayText('2028-01-01', Date.UTC(2027, 0, 5))).toBe('January 1, 2028')
  })
  it('the calendar has a place for days with nothing due', () => {
    expect(dayBars([{ day: '2027-03-30', count: 4 }, { day: '2027-04-02', count: 1 }]).map((b) => [b.day, b.count])).toEqual([['2027-03-30', 4], ['2027-03-31', 0], ['2027-04-01', 0], ['2027-04-02', 1]])
    expect(dayBars([])).toEqual([])
  })
  it('a number under the drawing opens the companies it counted', () => {
    const row = (standing: RequestRow['standing'], sentAt: number | null = 1) => markOfRow({ standing, sentAt })
    // The rule of the API (notice-facts.ts markOf): an opt-out or "no record" is never shown as deleted.
    expect([row('deleted'), row('opted_out'), row('no_record'), row('waiting'), row('with_sepia'), row('with_sepia', null), row('queued', null), row('unreachable'), row('off')]).toEqual(['gone', 'faint', 'faint', 'struck', 'struck', 'open', 'open', 'faint', null])
    for (const m of ['open', 'struck', 'gone', 'faint'] as const) expect(markOfFilter(markFilter(m))).toBe(m)
    expect(markOfFilter('waiting')).toBeNull()
    expect(MARK_LABEL.gone).toBe('Say they deleted')
  })
  it('offers every pace the server knows, and says what discreet mode cannot hide', async () => {
    const { UPDATE_PACES } = await import('@sepia/contracts')
    expect(PACES.map((p) => p.id)).toEqual([...UPDATE_PACES])
    expect(NOT_HIDDEN).toMatch(/sending address still contains our name/)
    for (const p of PACES) expect(`${p.label} ${p.detail}`).not.toMatch(/[!\u2013\u2014]/)
  })
})
