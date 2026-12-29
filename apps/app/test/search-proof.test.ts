// What the app says a people-search site did, and the proof it shows for it.

import { describe, expect, it } from 'vitest'
import type { PeopleSearchAttempt } from '@sepia/contracts'
import { byScan, deciding, hasProof, proofFacts, sinceThen, siteResult } from '../src/lib/search-proof'

const attempt = (over: Partial<PeopleSearchAttempt> = {}): PeopleSearchAttempt => ({
  id: 'a1',
  label: 'Jordan Sample in Canton, OH',
  outcome: 'none',
  reached: true,
  ours: false,
  startUrl: 'https://people.example.com/',
  finalUrl: 'https://people.example.com/search?q=Jordan+Sample',
  pageTitle: 'Search',
  searchedName: 'Jordan Sample',
  nameSent: true,
  searchedPlace: 'Canton, OH',
  startedAt: 1_800_000_000_000,
  finishedAt: 1_800_000_014_000,
  answer: 'We didn’t find Jordan Sample.',
  browser: 'agentcore',
  screenshotUrl: '/api/people-search/attempts/a1/screenshot',
  screenshotSha256: 'ab'.repeat(32),
  ...over,
})
const fact = (a: PeopleSearchAttempt, k: string) => proofFacts(a, 'people.example.com').find((f) => f.k === k)?.v

describe('the result of a site', () => {
  it('names what happened, one thing at a time', () => {
    const label = (status: 'error' | 'not_found' | 'possible', outcome?: PeopleSearchAttempt['outcome'] | null, name: string | null = null) => siteResult({ status, outcome }, name).label
    expect(label('error', 'captcha_failed')).toBe('Asked for a human check')
    expect(label('error', 'blocked')).toBe('Refused to let us look')
    expect(label('error', 'failed')).toBe('Could not be read')
    expect(label('not_found', 'none')).toBe('No match shown')
    expect(label('possible', 'found', 'Rosa')).toBe('May be Rosa')
    // It showed people, and none of them is clearly this one: that is not "no match shown".
    expect(label('not_found', 'found')).toBe('None clearly you')
  })
  it('a site that wants something first is not said to have refused, in any place', () => {
    const wants = { status: 'error', outcome: 'blocked', wants: 'wants_email' } as const
    expect(siteResult(wants, null).label).toBe('Wants an email address')
    expect(sinceThen({ ...wants, status: 'found', listings: [] })).toMatch(/^Latest search: wants an email address\./)
    expect(sinceThen({ status: 'not_found', outcome: 'none', searchedAt: 1, latest: { outcome: 'blocked', at: 2, ours: false, wants: 'left_site' } })).toMatch(/: sends you to another company\./)
    const a = attempt({ outcome: 'blocked', why: 'wants_agreement' })
    expect([fact(a, 'Result'), fact(a, 'Why')]).toEqual(['Wants an agreement.', 'The site wants a legal agreement accepted before it shows anything. Sepia does not accept one for you.'])
    expect(fact(attempt({ outcome: 'blocked', why: 'http_status' }), 'Result')).toBe('Refused to let us look.')
  })
  it('does not guess for an older API, which sends no outcome', () => {
    expect(siteResult({ status: 'error' }, null).label).toBe('No answer')
    expect(siteResult({ status: 'not_found' }, null).label).toBe('No clear match')
    expect(siteResult({ status: 'not_found', outcome: 'none', unanswered: ['Dale Holt'] }, null).label).toBe('Partly searched')
  })
  it('a site that waits is only "searching" while a scan runs', () => {
    expect(siteResult({ status: 'pending' }, null, true).label).toBe('Searching…')
    expect(siteResult({ status: 'pending' }, null).label).toBe('Not searched yet')
  })
  it('says when a listing is from before and the latest search did not show it', () => {
    expect(sinceThen({ status: 'found', outcome: 'captcha_failed' })).toMatch(/^Latest search: asked for a human check\./)
    expect(sinceThen({ status: 'found', outcome: 'found' })).toBeNull()
    expect(sinceThen({ status: 'error', outcome: 'failed' })).toBeNull()
  })
  it('a search our own side could not run is not blamed on the site', () => {
    expect(siteResult({ status: 'error', outcome: 'failed', ours: true }, null).label).toBe('Sepia could not search')
  })
  it('says when the result is older than the latest search', () => {
    const at = (day: number) => new Date(2026, 11, day, 12).getTime()
    expect(sinceThen({ status: 'not_found', outcome: 'none', searchedAt: at(1), latest: { outcome: 'failed', at: at(9), ours: false } })).toBe('Latest search on Dec 9: could not be read. This result is from Dec 1.')
  })
})

describe('the proof of a search', () => {
  it('shows what was asked, where it ended and what the page said', () => {
    const a = attempt()
    expect(fact(a, 'Result')).toBe('No match shown.')
    expect(fact(a, 'Name searched')).toBe('Jordan Sample')
    expect(fact(a, 'Place searched')).toBe('Canton, OH')
    expect(fact(a, 'Time')).toMatch(/2027.*took 14 seconds$/)
    expect(fact(a, 'Reached')).toBe(a.finalUrl)
    expect(fact(a, 'The page said')).toBe('“We didn’t find Jordan Sample.”')
  })
  it('says what is missing and why', () => {
    expect(fact(attempt({ outcome: 'failed', answer: null }), 'The page said')).toBe('Nothing we could take as an answer.')
    expect(fact(attempt({ outcome: 'found', answer: null, screenshotUrl: null }), 'The page said')).toMatch(/^Deleted with the screenshot/)
    const old = attempt({ outcome: 'failed', answer: null, browser: null, nameSent: null, finalUrl: null, searchedPlace: null, reached: false })
    expect([fact(old, 'Reached'), fact(old, 'Place searched'), fact(old, 'The page said')]).toEqual(['Not recorded.', 'Not recorded.', 'Not recorded.'])
    expect(fact(attempt({ finalUrl: null, reached: false }), 'Reached')).toBe('No page was reached.')
  })
  it('says why there was no answer, one sentence for each reason', () => {
    const why = (w: PeopleSearchAttempt['why']) => fact(attempt({ outcome: 'failed', answer: null, why: w }), 'Why')
    expect(new Set([why('not_opened'), why('timed_out'), why('no_answer')]).size).toBe(3)
    expect(why(null)).toBeUndefined()
  })
  it('never says the site was asked when the name was not sent', () => {
    const a = attempt({ outcome: 'captcha_failed', nameSent: false, searchedPlace: null })
    expect(fact(a, 'Name to search')).toBe('Jordan Sample')
    expect(fact(a, 'Search')).toMatch(/^Not sent/)
    expect([fact(a, 'Name searched'), fact(a, 'Place searched')]).toEqual([undefined, undefined])
    expect(fact(attempt({ searchedPlace: null }), 'Place searched')).toBe('None. The site was asked for the name only.')
  })
  it('an HTTP refusal is its own line and not a quote', () => {
    const a = attempt({ outcome: 'blocked', answer: null, why: 'http_status', httpStatus: 403 })
    expect(fact(a, 'HTTP status')).toBe('The site answered with HTTP 403.')
    expect(fact(a, 'The page said')).not.toMatch(/“/)
    expect(fact(attempt({ httpStatus: 200 }), 'HTTP status')).toBeUndefined()
  })
  it('keeps the searches of two scans apart', () => {
    expect(byScan([attempt({ scanId: 's1' }), attempt({ scanId: 's2' }), attempt({ scanId: 's2' })]).map((g) => g.length)).toEqual([1, 2])
  })
  it('does not blame the site for our own outage, or take another site’s page for its answer', () => {
    expect(fact(attempt({ outcome: 'failed', ours: true }), 'Result')).toMatch(/says nothing about the site/)
    expect(fact(attempt({ finalUrl: 'https://ads.example.net/', reached: false }), 'Note')).toMatch(/not on people\.example\.com/)
  })
  it('opens only https addresses', () => {
    expect(proofFacts(attempt({ finalUrl: 'javascript:alert(1)' }), 'people.example.com').find((f) => f.k === 'Reached')!.url).toBeUndefined()
  })
  it('shows the picture of the search that decided the result', () => {
    const attempts = [attempt({ id: 'a', outcome: 'failed' }), attempt({ id: 'b', outcome: 'found' }), attempt({ id: 'c', outcome: 'none' })]
    expect(deciding({ attempts, outcome: 'found' })!.id).toBe('b')
    expect(deciding({ attempts: [attempt({ id: 'a', outcome: 'failed' }), attempt({ id: 'b', outcome: 'failed' })], outcome: 'failed' })!.id).toBe('b')
  })
  it('a site that waits its turn has nothing to open, and an old search has', () => {
    expect(hasProof({ status: 'pending', attempts: [], searchedAt: 1, resultsScreenshotUrl: null })).toBe(false)
    expect(hasProof({ status: 'error', searchedAt: 1, resultsScreenshotUrl: null })).toBe(true)
  })
})
