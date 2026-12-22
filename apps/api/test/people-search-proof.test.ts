// What a page proves: "removed" only on positive evidence; a name is common when the pages say so. Pure functions.

import { describe, expect, it } from 'vitest'
import type { SearchCandidate } from '@sepia/contracts'
import type { PeopleSearchHealth } from '@sepia/db'
import { peopleSearchHealthReport, siteProblems } from '../src/people-search-health.ts'
import { listingPageState, pagesShowManyNamesakes } from '../src/people-search-proof.ts'

const NAMES = ['John Smith Jr.']

describe('is the listing gone?', () => {
  it.each([
    ['This record is no longer available.', 'gone'],
    ['404 - Page not found', 'gone'],
    ["Sorry, we couldn't find that page.", 'gone'],
    ['The record you requested has been removed at the owner\'s request.', 'gone'],
    ['John Smith, age 36, Columbus, OH. Relatives: Mary Smith', 'listed'],
    ['SMITH, JOHN M - Columbus OH', 'listed'],
    // Not proof of anything: the browser was turned away, the site broke, or another page came up.
    ['Access denied. You do not have permission. Error 1020', 'unreadable'],
    ['Just a moment... Checking your browser before accessing the site.', 'unreadable'],
    ['Please verify you are a human. Page not found if you are a robot.', 'unreadable'],
    ['429 Too Many Requests', 'unreadable'],
    ['502 Bad Gateway', 'unreadable'],
    ['Something went wrong. Try again later.', 'unreadable'],
    ['', 'unreadable'],
    ['   ', 'unreadable'],
    ['Find anyone, anywhere. Search by name, phone number or address. Start your search.', 'unreadable'],
    ['Sign in to view this report', 'unreadable'],
    // The page is about other people with the surname: the customer may only be further down.
    ['Smith family: 1,204 records not found elsewhere. Mary Smith, David Smith', 'unreadable'],
  ] as const)('%s -> %s', (text, state) => {
    expect(listingPageState(text, NAMES)).toBe(state)
  })

  it('the surname is the surname: a Jr is not looked for as "jr"', () => {
    // The old check looked for the last word of the name ("jr"), so nearly every page read as gone.
    expect(listingPageState('John Smith, 36, Columbus OH', ['John Smith Jr.'])).toBe('listed')
    expect(listingPageState('Mary Smith-Jones, 41', ['Mary Smith-Jones'])).toBe('listed')
  })

  it('a site\'s own wording for a missing record counts, and nothing else on that page does', () => {
    const site = { goneText: ['We have suppressed this profile'] }
    expect(listingPageState('We have suppressed this profile.', NAMES, site)).toBe('gone')
    expect(listingPageState('We have suppressed this profile.', NAMES)).toBe('unreadable')
    expect(listingPageState('We have suppressed this profile. John Smith', NAMES, site)).toBe('listed')
  })
})

describe('is the name common, going by the pages?', () => {
  const c = (name: string, place: string): SearchCandidate => ({ listingUrl: `https://x.example/${Math.random()}`, name, age: null, locations: [place], relatives: [], phones: [], screenshot: null })
  const jordan = { legalName: 'Jordan Testperson', city: 'Oakland' }

  it('five people with the name on one site, or two in the same city, make it common for every site', () => {
    expect(pagesShowManyNamesakes(jordan, [[c('Jordan Testperson', 'Oakland, CA')], [c('Jordan Testperson', 'Reno, NV')]])).toBe(false)
    expect(pagesShowManyNamesakes(jordan, [[c('Jordan Testperson', 'Oakland, CA')], [c('Jordan Testperson', 'Oakland, CA'), c('Jordan A Testperson', 'Oakland, CA')]])).toBe(true)
    expect(pagesShowManyNamesakes(jordan, [['Reno, NV', 'Austin, TX', 'Miami, FL', 'Boise, ID', 'Tulsa, OK'].map((p) => c('Jordan Testperson', p))])).toBe(true)
    // Other first names are other people, not namesakes.
    expect(pagesShowManyNamesakes(jordan, [['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Flo'].map((f) => c(`${f} Testperson`, 'Oakland, CA'))])).toBe(false)
  })
})

describe('the operator report for people-search', () => {
  const NOW = Date.UTC(2026, 11, 22)
  const DAY = 86_400_000
  const health: PeopleSearchHealth = {
    sites: [
      { siteId: 'spokeo', searches: { found: 9, none: 4 }, optOuts: { submitted: 3, 'link submitted': 3 }, listings: { removed: 3 }, oldestWaitingAt: null },
      { siteId: 'beenverified', searches: { found: 2, blocked: 5, captcha_failed: 3 }, optOuts: { submitted: 1, captcha_failed: 4, blocked: 1, 'link failed': 1 }, listings: { awaiting_email: 2, 'manual:pick': 1, failed: 1 }, oldestWaitingAt: NOW - 20 * DAY },
      { siteId: 'whitepages', searches: { found: 1 }, optOuts: {}, listings: { 'manual:phone': 2 }, oldestWaitingAt: null },
    ],
  }
  const names = new Map([['beenverified', 'BeenVerified'], ['spokeo', 'Spokeo']])

  it('shows per site what was searched, blocked or stopped by a human check, and why opt-outs failed, worst first', () => {
    const text = peopleSearchHealthReport(health, names, { now: NOW })
    expect(text).toMatch(/^People-search, last 30 days: 2 sites with problems\./)
    expect(text).not.toContain('Spokeo') // works: left out
    expect(text.indexOf('BeenVerified')).toBeLessThan(text.indexOf('whitepages'))
    expect(text).toContain('searches 10: blocked 5, human check 3, found people 2')
    expect(text).toContain('opt-outs 7: human check 4, sent 1, blocked 1, link: failed 1')
    expect(text).toContain('could not tell which record 1')
    expect(text).toContain('gave up 1')
    expect(text).toContain('oldest opt-out not yet proven gone: 20 days')
    expect(text).toContain('needs a phone call 2')
    expect(peopleSearchHealthReport(health, names, { now: NOW, all: true })).toContain('Spokeo')
  })

  it('a site whose forms all "submit" while nothing is ever proven gone is a problem', () => {
    const quiet: PeopleSearchHealth['sites'][number] = { siteId: 'x', searches: { found: 3 }, optOuts: { submitted: 3 }, listings: { submitted: 3 }, oldestWaitingAt: NOW - 30 * DAY }
    expect(siteProblems(quiet, NOW)).toBeGreaterThan(0)
    expect(siteProblems({ ...quiet, oldestWaitingAt: NOW - 2 * DAY }, NOW)).toBe(0)
  })
})
