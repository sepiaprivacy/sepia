// One line for each request in a list, and what a page shows beside what the person told us.

import { describe, expect, it, vi } from 'vitest'
import type { CompanyRow, ListingFact, PageToday } from '@sepia/contracts'
import { factRows, reasonsSaid } from '../src/lib/fits'
import { companyLine, pageLine } from '../src/lib/reports'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

const at = (day: number, h = 12) => new Date(2026, 11, day, h).getTime()
const NOW = at(28)

describe('a line of a list', () => {
  const page = (standing: PageToday['standing'], when: number | null, said: string, askedAt: number | null = at(22)) => pageLine({ today: { standing, at: when, said }, askedAt }, NOW)
  it('says what came of a page first, then the day', () => {
    expect(page('gone', at(20), 'We opened the page again and it no longer shows you.')).toBe('Gone. We checked on December 20.')
    expect(page('asked', at(27), 'We asked the site to take it down.')).toBe('Asked yesterday. We have not opened it since.')
    expect(page('asked', at(20), 'We asked the site to take it down. The page was still up when we last looked.')).toBe('Asked on December 20. The page was still up when we last looked.')
    expect(page('not_seen', at(26), 'x', at(20))).toBe('Asked on December 20. The site has not let us look since.')
    expect(page('back', at(27), 'It was gone and came back. We ask for it again.')).toBe('Back since yesterday. We ask for it again.')
  })
  it('never says gone without the day we looked', () => {
    expect(page('gone', null, 'The page is not there.')).not.toMatch(/^Gone/)
  })
  const row = (over: Partial<CompanyRow>): CompanyRow => ({ ref: 'r', name: 'A', site: 'a.example', part: 'deleted', said: 'Says it deleted you.', at: at(20), dueAt: null, open: false, ...over })
  it('says what a company answered, or by when it has to', () => {
    expect(companyLine(row({}), NOW)).toBe('Says it deleted you, December 20.')
    expect(companyLine(row({ part: 'in_time', said: 'Still has time to answer.', dueAt: Date.UTC(2027, 0, 28, 12) }), NOW)).toBe('Has until January 28.')
    expect(companyLine(row({ part: 'late', said: 'Missed its date. It has a reminder.', dueAt: Date.UTC(2026, 11, 20, 12) }), NOW)).toBe('Missed its date. It has a reminder. The date was December 20.')
    expect(companyLine(row({ part: 'late', said: 'Missed its date. It has a reminder.', dueAt: Date.UTC(2027, 0, 10, 12) }), NOW)).toBe('Missed its date. It has a reminder. It now has until January 10.')
    // A question waits, whatever the date is.
    expect(companyLine(row({ part: 'in_time', said: 'There is a question for you.', dueAt: Date.UTC(2027, 0, 28, 12) }), NOW)).toBe('There is a question for you.')
  })
})

describe('"Is this you?"', () => {
  const facts: ListingFact[] = [
    { kind: 'name', effect: 'agrees', ours: 'Maya Sample', shown: 'Maya Sample' },
    { kind: 'region', effect: 'hint', ours: null, shown: 'Elko, NV' },
    { kind: 'relative', effect: 'agrees', ours: 'Orla Sample', shown: 'Orla Sample' },
    { kind: 'age', effect: 'conflicts', ours: '1980', shown: '71' },
  ]
  it('shows beside each thing whether it fits, what speaks against it first', () => {
    expect(factRows({ facts }, null, NOW).map((x) => [x.label, x.shown, x.says, x.against])).toEqual([
      ['Age', '71', 'You told us you were born in 1980 and would be 45 or 46, so this does not fit.', true],
      ['Family', 'Orla Sample', 'Fits what you told us.', false],
      ['City', 'Elko, NV', 'You have not told us about this.', false],
    ])
    expect(factRows({ facts }, 'Maya', NOW)[0]!.says).toBe('Maya was born in 1980 and would be 45 or 46, so this does not fit.')
  })
  it('has the reasons in one sentence only where each is a plain match', () => {
    expect(reasonsSaid(['Name matches.', 'Lists your city (Reno, NV).', 'Age 40 fits your birth year.'])).toBe('The name, city and age match what you told us.')
    expect(reasonsSaid(['Name matches.', 'Lists your state but not your city.'])).toBe('Name matches. Lists your state but not your city.')
  })
})
