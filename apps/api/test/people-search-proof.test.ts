// What a page proves: "removed" only on positive evidence; a name is common when the pages say so. Pure functions.

import { describe, expect, it } from 'vitest'
import type { SearchCandidate } from '@sepia/contracts'
import type { PeopleSearchHealth } from '@sepia/db'
import { peopleSearchHealthReport, siteProblems } from '../src/people-search-health.ts'
import { listingPageState, pagesShowManyNamesakes, samePage } from '../src/people-search-proof.ts'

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
    // Words that only sound like "gone": an area code, a house number, a search hint, a footer, a FAQ, a firewall.
    ['Popular searches: (404) 555-0134', 'unreadable'],
    ['Residents of 404 Elm Street', 'unreadable'],
    ['Person not found? Try a different spelling', 'unreadable'],
    ['If your record has been removed it can take 72 hours to disappear from search engines.', 'unreadable'],
    ['Frequently asked: what if a record was removed?', 'unreadable'],
    ['Error 404. The requested URL was rejected. Please consult with your administrator. Your support ID is 18446744073709551615', 'unreadable'],
    ['You have been blocked. Unable to access this site.', 'unreadable'],
    ['Request was rejected', 'unreadable'],
  ] as const)('%s -> %s', (text, state) => {
    expect(listingPageState(text, NAMES)).toBe(state)
  })

  it('the common phrases count only on a page that says little else', () => {
    const home = `Find anyone, anywhere. ${'Search by name, phone number or address. Trusted by millions. '.repeat(8)}`
    expect(home.length).toBeGreaterThan(400)
    for (const phrase of ['Page not found.', 'This record is no longer available.', '404 error', 'No records found.']) {
      expect(listingPageState(phrase, NAMES), phrase).toBe('gone')
      expect(listingPageState(`${home} ${phrase}`, NAMES), phrase).toBe('unreadable')
    }
    // On a long page only the site's own wording, read on the site and kept in the catalog, is proof.
    const site = { goneText: ['We have suppressed this profile'] }
    expect(listingPageState(`${home} We have suppressed this profile.`, NAMES, site)).toBe('gone')
  })

  it('a page the browser was sent to instead of the listing proves nothing, unless it says so in the site\'s own words', () => {
    expect(listingPageState('Page not found.', NAMES, {}, true)).toBe('unreadable')
    expect(listingPageState('This record is no longer available.', NAMES, {}, true)).toBe('unreadable')
    expect(listingPageState('We have suppressed this profile.', NAMES, { goneText: ['We have suppressed this profile'] }, true)).toBe('gone')
    expect(listingPageState('John Smith, 36', NAMES, {}, true)).toBe('listed')
    expect(samePage('https://www.site.example/p/1/', 'http://site.example/p/1#top')).toBe(true)
    expect(samePage('https://www.site.example/', 'https://www.site.example/p/1')).toBe(false)
    expect(samePage('https://www.site.example/p/1?removed=1', 'https://www.site.example/p/1')).toBe(false)
  })

  it('a surname with particles is looked for with and without them', () => {
    expect(listingPageState('Maria Cruz, 41, Austin TX', ['Maria de la Cruz'])).toBe('listed')
    expect(listingPageState('MARIA DELACRUZ, 41', ['Maria de la Cruz'])).toBe('listed')
    expect(listingPageState('Minh Nguyen, 36', ['Minh Van Nguyen'])).toBe('listed')
    expect(listingPageState('Cruz family records', ['Maria de la Cruz'])).toBe('unreadable')
    expect(listingPageState('This record is no longer available.', ['Maria de la Cruz'])).toBe('gone')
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
