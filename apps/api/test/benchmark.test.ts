// The benchmark against real sites (scripts/benchmark-rules.ts). Nothing here goes near a real site; the people and answers are made up.

import type { SearchResult, WebSearchResult } from '@sepia/contracts'
import { getSite, peopleSearchSites } from '@sepia/broker-data/people-search'
import { describe, expect, it } from 'vitest'
import { assertNobodyIn, compare, LIMITS, mayAskEngine, mayVisitSite, parseLedger, PEOPLE, queryText, SHAPES, siteRecord, spentUsd, totals, touches, wanted, webRecord, type Entry, type Run, type SiteRecord } from '../scripts/benchmark-rules.ts'

const NOW = Date.UTC(2026, 11, 28)
const MIN = 60_000
const person = PEOPLE[0]!
const answer = (over: Partial<SearchResult> = {}): SearchResult => ({
  outcome: 'failed', candidates: [], finalUrl: null, screenshot: null, notes: '', steps: 0, model: 'm', seconds: 10, reason: '', costUsd: null,
  proof: { startUrl: 'https://people.example/', finalUrl: null, pageTitle: null, searchedName: person.name, nameSent: true, searchedPlace: null, startedAt: 1, finishedAt: 2, answer: null, browser: 'local' }, ...over,
})
const visits = (n: number, id = 'spokeo', every = 10 * MIN): Entry[] => Array.from({ length: n }, (_, i) => ({ at: NOW - (i + 1) * every, kind: 'site', id }))

describe('how often a site is visited', () => {
  it('stops at six visits, whoever made them, and starts again when they are old', () => {
    expect(mayVisitSite(visits(5), ['spokeo'], NOW, 0)).toEqual({ ok: true, waitMs: 0 })
    expect(mayVisitSite(visits(6), ['spokeo'], NOW, 0)).toEqual({ ok: false, why: 'site_limit' })
    expect(mayVisitSite(visits(6), ['411'], NOW, 0)).toEqual({ ok: true, waitMs: 0 })
    expect(mayVisitSite(visits(6), ['spokeo'], NOW + LIMITS.days * 86_400_000, 0)).toEqual({ ok: true, waitMs: 0 })
  })
  it('leaves a pause between two visits to one site', () => {
    expect(mayVisitSite(visits(1, 'spokeo', MIN), ['spokeo'], NOW, 0)).toEqual({ ok: true, waitMs: 4 * MIN })
  })
  it('counts two names of one address as one site', () => {
    expect(touches(getSite('freepeopledirectory')!, peopleSearchSites)).toContain('spokeo')
    expect(touches(getSite('411')!, peopleSearchSites)).toEqual(['411'])
  })
  it('stops before the money could run out, not after', () => {
    const spent: Entry[] = [{ at: NOW - MIN, kind: 'cost', id: 'x', usd: LIMITS.usd - 0.6 }]
    expect(mayVisitSite(spent, ['spokeo'], NOW, 0.5).ok).toBe(true)
    expect(mayVisitSite(spent, ['spokeo'], NOW, 1)).toEqual({ ok: false, why: 'money_limit' })
    expect(spentUsd(spent, NOW)).toBeCloseTo(LIMITS.usd - 0.6)
  })
  it('counts the queries of all engines together, and spaces those to one engine', () => {
    const asked = (n: number): Entry[] => Array.from({ length: n }, (_, i) => ({ at: NOW - i * 1000 - 20_000, kind: 'engine', id: i % 2 ? 'google' : 'startpage' }))
    expect(mayAskEngine(asked(LIMITS.engineQueries), 'google', NOW)).toEqual({ ok: false, why: 'query_limit' })
    expect(mayAskEngine(asked(1), 'startpage', NOW)).toEqual({ ok: true, waitMs: 40_000 })
    expect(mayAskEngine(asked(1), 'google', NOW)).toEqual({ ok: true, waitMs: 0 })
  })
  it('does not go on with a ledger it cannot read', () => {
    expect(parseLedger('{"at":1,"kind":"site","id":"x"}\n\n')).toHaveLength(1)
    expect(() => parseLedger('{"at":1,"ki')).toThrow(/line 1/)
  })
})

describe('what happened on a site', () => {
  const of = (over: Partial<SearchResult>) => {
    const r = siteRecord('x', person, answer(over))
    return `${r.result}: ${r.why}`
  }
  const proof = answer().proof!
  it('names each ending', () => {
    expect(of({ outcome: 'none' })).toBe('answered: none')
    expect(of({ outcome: 'failed', why: 'timed_out' })).toBe('unread: timed_out')
    expect(of({ outcome: 'captcha_failed', why: 'check_form' })).toBe('check_after_search: check_form')
    expect(of({ outcome: 'captcha_failed', proof: { ...proof, nameSent: false } })).toBe('check_at_door: words')
    expect(of({ outcome: 'blocked', why: 'http_status' })).toBe('refused: http_status')
    expect(of({ outcome: 'blocked', proof: { ...proof, answer: 'You have been blocked' } })).toBe('refused: words')
    expect(of({ outcome: 'blocked', notes: 'The site wants an email address before it shows results.' })).toBe('wants_something: email')
    expect(of({ outcome: 'blocked', why: 'no_link' })).toBe('wants_something: no_link')
    expect(of({ outcome: 'failed', reason: 'browser_error' })).toBe('our_side: browser_error')
    expect(siteRecord('x', person, null).result).toBe('our_side')
  })
  it('keeps the fixed word of what a site wants, never the note', () => {
    expect(wanted('You must agree to the FCRA terms')).toBe('agreement')
    expect(wanted('A $0.30 hold on a card')).toBe('payment')
    expect(wanted('Odd page about Quentin Testperson')).toBe('not_said')
  })
  it('counts the people listed and keeps nothing about them', () => {
    const r = siteRecord('x', person, answer({
      outcome: 'found', notes: 'Quentin Testperson is listed',
      candidates: [
        { listingUrl: 'https://people.example/quentin-1', name: 'Quentin Testperson', age: 51, locations: ['Chicago, IL', 'Salem, OR'], relatives: ['Odette Testperson'], phones: ['555-0100'], screenshot: null },
        { listingUrl: 'https://people.example/quentin-2', name: 'Quentin Testperson', age: null, locations: ['Reno, NV'], relatives: [], phones: [], screenshot: null },
      ],
    }))
    expect(r).toMatchObject({ result: 'answered', why: 'found', listed: 2, withAge: 1, withPlace: 2, inCity: 1 })
    expect(JSON.stringify(r)).not.toMatch(/quentin|odette|testperson|salem|reno|555|51|people\.example/i)
  })
})

describe('web queries', () => {
  it('writes each one out, the service\'s own ones by its own code', () => {
    for (const shape of Object.keys(SHAPES)) expect(queryText(shape, person, peopleSearchSites, NOW)).toContain('Smith')
    expect(queryText('one-site', person, peopleSearchSites, NOW)).toBe('"James Smith" "Chicago, IL" site:fastpeoplesearch.com')
    expect(queryText('loose-one-site', person, peopleSearchSites, NOW)).toBe('"James Smith" Chicago IL site:fastpeoplesearch.com')
    expect(() => queryText('mine', person, peopleSearchSites)).toThrow(/No such query/)
  })
  it('counts what a round could use', () => {
    const result = (host: string, title: string, over = {}) => ({ rank: 1, title, url: `https://${host}/p/1`, host, snippet: 'Age 50, lives in Chicago, IL', quality: 'exact' as const, fits: true, ...over })
    const res = { outcome: 'read', engine: 'google', seconds: 4, reason: '', screenshot: null, results: [
      result('www.spokeo.com', 'James Smith, Chicago'), result('www.spokeo.com', '120 people named James Smith'), result('www.spokeo.com', 'James Smith in Chicago', { url: null, quality: 'truncated' }),
      result('elsewhere.example', 'James Smith'), result('farm.example', 'Apples', { fits: false }),
    ] } as WebSearchResult
    const r = webRecord('google', 'open', person, res)
    expect(r).toMatchObject({ outcome: 'read', shown: 5, fits: 4, onePerson: 3, known: 3, usable: 1, onWanted: null, sites: ['spokeo'] })
    expect(webRecord('google', 'one-site', person, res).onWanted).toBe(0)
    expect(JSON.stringify(r)).not.toMatch(/smith|chicago|apples/i)
  })
})

describe('a run and the next', () => {
  const rec = (site: string, result: SiteRecord['result'], why = 'x'): SiteRecord => ({ ...siteRecord(site, person, null), result, why })
  const run = (sites: SiteRecord[]): Run => ({ label: 'a', person: 'smith', commit: 'c', model: 'm', browser: 'local', startedAt: '', sites, web: [] })
  it('says what got better, and what only the site decided', () => {
    const c = compare(
      run([rec('a', 'unread'), rec('b', 'check_at_door'), rec('c', 'answered'), rec('d', 'refused'), rec('e', 'answered'), rec('f', 'unread', 'timed_out')]),
      run([rec('a', 'answered'), rec('b', 'answered'), rec('c', 'unread'), rec('d', 'refused'), rec('e', 'not_visited'), rec('f', 'unread', 'no_answer')]),
    )
    expect(c.changes.map((x) => [x.site, x.verdict])).toEqual([['a', 'better'], ['b', 'luck'], ['c', 'worse'], ['f', 'other']])
    expect([c.both, c.onlyOne]).toEqual([5, ['e']])
    expect(c.totals).toContainEqual({ what: 'answered', before: 1, after: 2 })
  })
  it('will not write a name', () => {
    expect(() => assertNobodyIn(run([rec('a', 'answered', 'Quentin Testperson')]), ['Quentin Testperson'])).toThrow(/Nothing was saved/)
    expect(() => assertNobodyIn(run([rec('a', 'answered', 'found')]), ['Quentin Testperson'])).not.toThrow()
    expect(totals(run([rec('a', 'answered')]))).toMatchObject({ sites: 1, answered: 1 })
  })
})
