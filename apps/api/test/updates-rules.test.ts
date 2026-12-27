// The rules of the updates that need no database: whose morning it is, which day calls for which message, what is
// counted, and what the words may say. docs/customer-updates.md.

import { describe, expect, it } from 'vitest'
import type { UpdateLine, UpdatePace } from '@sepia/contracts'
import type { ListingRecord, ProgressRecord } from '@sepia/db'
import { color } from '../../../packages/brand/src/tokens.ts'
import { C, discreetText, drawing, lineText, marksText, renderUpdate } from '../src/notice-email.ts'
import { answerDates, factsOf, newsLines, newsOf, sitesSeen, toldAll } from '../src/notice-facts.ts'
import { samples } from '../src/notice-samples.ts'
import * as words from '../src/notice-words.ts'
import { rhythm, stopToken, verifyStopToken } from '../src/notices.ts'
import { addDays, dayName, daysBetween, isTimeZone, localTime, zoneOf } from '../src/time-zone.ts'

const DAY = 86_400_000
const at = (iso: string) => Date.parse(iso)

describe('whose morning', () => {
  it('uses what the app said, else the main zone of the state or country', () => {
    const p = { timeZone: null, jurisdiction: 'us-ca', region: null }
    expect(zoneOf({ ...p, timeZone: 'America/Denver' })).toEqual({ name: 'America/Denver', known: true })
    expect(zoneOf(p)).toEqual({ name: 'America/Los_Angeles', known: false })
    // A state without a law of its own is "another US state": then the region they typed says which.
    expect(zoneOf({ timeZone: null, jurisdiction: 'us-other', region: 'Hawaii' }).name).toBe('Pacific/Honolulu')
    expect(zoneOf({ timeZone: null, jurisdiction: 'us-other', region: 'az' }).name).toBe('America/Phoenix')
    expect(zoneOf({ timeZone: null, jurisdiction: 'uk', region: null }).name).toBe('Europe/London')
    expect(zoneOf({ timeZone: 'Mars/Olympus', jurisdiction: 'us-ny', region: null }).name).toBe('America/New_York')
    expect(zoneOf({ timeZone: null, jurisdiction: null, region: null }).name).toBe('America/New_York')
  })
  it('refuses what is not a zone', () => {
    for (const bad of ['', '+02:00', '../etc', 'America/Nowhere', '<b>', 'x'.repeat(80)]) expect(isTimeZone(bad), bad).toBe(false)
    for (const ok of ['UTC', 'Europe/Berlin', 'America/Argentina/Buenos_Aires']) expect(isTimeZone(ok), ok).toBe(true)
  })
  it('knows the local day, also over a change of clocks', () => {
    expect(localTime(at('2027-02-10T07:59:00Z'), 'America/Los_Angeles')).toEqual({ day: '2027-02-09', hour: 23, weekday: 2 })
    // 14 March 2027: clocks go forward in the US.
    expect(localTime(at('2027-03-14T15:00:00Z'), 'America/Los_Angeles').hour).toBe(8)
    expect(localTime(at('2027-03-13T16:00:00Z'), 'America/Los_Angeles').hour).toBe(8)
    expect(addDays('2027-03-13', 2)).toBe('2027-03-15')
    expect(daysBetween('2027-02-28', '2027-03-01')).toBe(1)
    expect(dayName('2027-02-09', '2027-01-01')).toBe('February 9')
    expect(dayName('2028-02-09', '2027-01-01')).toBe('February 9, 2028')
  })
})

describe('the arc', () => {
  const FIRST = '2027-02-03' // a Wednesday
  const quiet = { news: false, bigNews: false, result: false, back: false }
  /** Every day from the first letter to day `days`, as the job would see it, with the same kind of day each time. */
  const run = (pace: UpdatePace, days: number, day: (n: number) => Partial<typeof quiet>, first = FIRST) => {
    const sent: { n: number; day: string; weekday: number; what: string }[] = []
    let last: string | null = first // the first letters had a message of their own
    let ninetyDone = false
    for (let n = 0; n <= days; n++) {
      const today = addDays(first, n)
      const what = rhythm({ pace, first, today, last, ...quiet, ...day(n), newRound: false, ninetyDone })
      if (!what) continue
      if (what === 'ninety_days') ninetyDone = true
      last = today
      sent.push({ n, day: today, weekday: new Date(`${today}T12:00:00Z`).getUTCDay(), what })
    }
    return sent
  }
  const letters = { news: true }
  const answers = { news: true, bigNews: true }

  it('the right pace: mornings, then weeks, then months', () => {
    const all = run('right', 365, () => letters)
    // Twenty letters a day are news in the first week only.
    expect(all.filter((s) => s.what === 'note').map((s) => s.n)).toEqual([1, 2, 5, 6])
    expect(all.some((s) => s.what === 'note' && (s.weekday === 0 || s.weekday === 6))).toBe(false)
    const weeks = all.filter((s) => s.what === 'week')
    expect(weeks.map((s) => s.n)).toEqual([14, 21, 28, 35, 42, 49, 56, 63, 70, 77, 84])
    expect(weeks.every((s) => s.weekday === 3)).toBe(true)
    expect(all.filter((s) => s.what === 'ninety_days').map((s) => s.n)).toEqual([90])
    const months = all.filter((s) => s.what === 'month')
    // On the first Wednesday of the month, and never within two weeks of the report.
    expect(months.map((s) => s.day)).toEqual(['2027-06-02', '2027-07-07', '2027-08-04', '2027-09-01', '2027-10-06', '2027-11-03', '2027-12-01', '2028-01-05', '2028-02-02'])
    expect(all.length).toBeLessThan(30)
  })
  it('in the second week only an answer or a result is worth a morning', () => {
    expect(run('right', 13, () => letters).map((s) => s.n)).toEqual([1, 2, 5, 6])
    expect(run('right', 13, (n) => (n === 8 ? answers : letters)).map((s) => s.n)).toEqual([1, 2, 5, 6, 8])
  })
  it('a weekly comes also when nothing moved; a note never does', () => {
    expect(run('right', 60, () => ({})).map((s) => [s.n, s.what])).toEqual([[14, 'week'], [21, 'week'], [28, 'week'], [35, 'week'], [42, 'week'], [49, 'week'], [56, 'week']])
  })
  it('first letters on a weekend: the weekly is on Mondays', () => {
    expect(new Set(run('right', 80, () => ({}), '2027-02-06').map((s) => s.weekday))).toEqual(new Set([1]))
  })
  it('later on, a page that came back or a result does not wait for the month', () => {
    expect(run('right', 200, (n) => (n === 120 ? { ...answers, back: true } : {})).find((s) => s.n === 120)?.what).toBe('note')
    expect(run('right', 200, (n) => (n === 148 ? { ...answers, result: true } : {})).find((s) => s.n === 148)?.what).toBe('note')
  })
  it('a slot missed by an outage is caught up within three days, not later', () => {
    const i = { pace: 'right' as const, first: FIRST, last: '2027-02-17', ...quiet, newRound: false, ninetyDone: false }
    expect(rhythm({ ...i, today: '2027-02-24' })).toBe('week')
    expect(rhythm({ ...i, today: '2027-02-27' })).toBe('week')
    expect(rhythm({ ...i, today: '2027-02-28' })).toBeNull()
    expect(rhythm({ ...i, today: '2027-02-24', last: '2027-02-24' })).toBeNull()
  })
  it('the other choices', () => {
    expect(run('weekly', 40, () => ({})).map((s) => s.n)).toEqual([7, 14, 21, 28, 35])
    expect(run('daily', 9, () => letters).map((s) => s.n)).toEqual([1, 2, 5, 6, 7, 8, 9])
    const none = run('daily', 80, () => ({}))
    expect(none.map((s) => s.what)).toEqual(['month', 'month'])
  })
  it('a new round of letters goes back to weekly', () => {
    const i = { pace: 'right' as const, first: FIRST, today: '2028-02-09', last: '2028-02-02', ...quiet, ninetyDone: true }
    expect(rhythm({ ...i, newRound: true })).toBe('week')
    expect(rhythm({ ...i, newRound: false })).toBeNull()
  })
})

// ───────────── what is counted ─────────────

const NOW = at('2027-03-10T17:00:00Z')
const request = (ref: string, state: string, over: Partial<ProgressRecord['requests'][number]> = {}) => ({ ref, brokerId: `b-${ref}`, state, channel: 'email', sentAt: NOW - 20 * DAY, dueAt: null, closedAt: null, stuckReason: null, updatedAt: NOW, ...over }) as ProgressRecord['requests'][number]
const record = (over: Partial<ProgressRecord> = {}): ProgressRecord => ({ requests: [], letters: [], delivered: [], replies: [], forms: [], optOuts: [], back: [], scans: [], sites: [], complaints: [], trouble: { limit: null, browser: null }, ...over })
const listing = (id: string, over: Partial<ListingRecord> = {}) => ({ id, siteId: 'spokeo', verdict: 'match', status: 'confirmed', approved: true, removedAt: null, firstSeenAt: NOW - 30 * DAY, screenshotKey: null, ...over }) as ListingRecord
const reply = (ref: string, kind: string, when: number) => ({ id: `m-${ref}-${when}`, ref, at: when, receivedAt: when, kind }) as ProgressRecord['replies'][number]

describe('what is counted', () => {
  it('deleted, no record, opted out and gone are four different things', () => {
    const f = factsOf(
      record({ requests: [request('a', 'deleted', { closedAt: NOW - DAY }), request('b', 'no_record', { closedAt: NOW - DAY }), request('c', 'opted_out', { closedAt: NOW - DAY }), request('d', 'sent', { dueAt: NOW + DAY }), request('e', 'draft', { sentAt: null }), request('f', 'skipped'), request('g', 'stuck'), request('h', 'complaint_ready')] }),
      [listing('l1', { status: 'removed', removedAt: NOW - DAY }), listing('l2', { status: 'opted_out' }), listing('l3', { status: 'rejected' }), listing('l4', { verdict: 'possible', approved: false, status: 'found' })],
      NOW,
    )
    // Skipped is not on the list. An opt-out that was only sent is not gone, and a "possible" page is not theirs yet.
    expect(f.standing).toMatchObject({ list: 7, deleted: 1, noRecord: 1, optedOut: 1, waiting: 1, toWrite: 1, unable: 1, refused: 1, pages: 2, pagesGone: 1, pagesUp: 1 })
    // In the drawing only the company's own word empties a line.
    expect(f.marks).toEqual({ open: 1, struck: 1, gone: 1, faint: 4, pagesUp: 1, pagesGone: 1 })
    expect(f.possible).toHaveLength(1)
    const n = newsOf(f, [], 0, NOW)
    expect(newsLines(n, 'you').map((l) => `${l.n} ${l.text}`)).toEqual(['1 page we checked again is gone', '1 company says it deleted you', '1 says it opted you out, which is not a deletion', '1 says it found no record of you'])
  })
  it('a company that writes three times answered once, and a receipt from their mail system is no answer', () => {
    const f = factsOf(record({ requests: [request('a', 'acknowledged'), request('b', 'sent')], replies: [reply('a', 'acknowledged', NOW - 3 * DAY), reply('a', 'extension', NOW - 2 * DAY), reply('a', 'acknowledged', NOW - DAY), reply('b', 'auto_reply', NOW - DAY)] }), [], NOW)
    expect(f.standing.answered).toBe(1)
    expect(newsOf(f, [], 0, NOW).answeredCompanies).toBe(1)
  })
  it('what was told is not told again, and what fell between two messages is not lost', () => {
    const r = record({ requests: [request('a', 'deleted', { closedAt: NOW - 5 * DAY }), request('b', 'sent')], letters: [{ ref: 'b', at: NOW - 4 * DAY, letter: 'request' }], replies: [reply('a', 'deleted', NOW - 5 * DAY)] })
    const first = newsOf(factsOf(r, [], NOW), [], 0, NOW - 3 * DAY)
    expect(first).toMatchObject({ deleted: [`a@${NOW - 5 * DAY}`], letters: 1, answeredCompanies: 1 })
    const told = [toldAll(first, NOW - 3 * DAY)]
    expect(newsLines(newsOf(factsOf(r, [], NOW), told, 0, NOW), 'you')).toEqual([])
    // A result whose time lies before the last message, but which was not in it: still news.
    const late = record({ ...r, requests: [...r.requests, request('c', 'deleted', { closedAt: NOW - 4 * DAY })] })
    expect(newsOf(factsOf(late, [], NOW), told, 0, NOW).deleted).toEqual([`c@${NOW - 4 * DAY}`])
    // The same company deleting again after a yearly request is a new result.
    const again = record({ ...r, requests: [request('a', 'deleted', { closedAt: NOW - DAY })] })
    expect(newsOf(factsOf(again, [], NOW), told, 0, NOW).deleted).toHaveLength(1)
  })
  it('a page that came back is not gone, and says when it was asked for again', () => {
    const back = NOW - 2 * DAY
    const l = listing('l1', { status: 'reappeared' })
    const f = (optOuts: ProgressRecord['optOuts']) => newsOf(factsOf(record({ back: [{ id: 'e1', listingId: 'l1', at: back }], optOuts }), [l], NOW), [], 0, NOW)
    expect(f([{ listingId: 'l1', at: back - DAY }])).toMatchObject({ gone: [], back: [`l1@${back}`], backAsked: 0 })
    expect(f([{ listingId: 'l1', at: back + 1000 }])).toMatchObject({ backAsked: 1, backAskedAt: back + 1000 })
    // The address shows somebody else now: the person's page did not come back.
    expect(newsOf(factsOf(record({ back: [{ id: 'e1', listingId: 'l1', at: back }] }), [listing('l1', { status: 'found', verdict: 'possible', approved: false })], NOW), [], 0, NOW).back).toEqual([])
  })
  it('a site that turned us away was not searched', () => {
    const f = factsOf(record({ sites: [{ siteId: 'x', scanId: 's', outcome: 'none', at: NOW }, { siteId: 'y', scanId: 's', outcome: 'blocked', at: NOW }, { siteId: 'z', scanId: 's', outcome: 'failed', at: NOW }, { siteId: 'w', scanId: 's', outcome: 'postponed', at: NOW }] }), [], NOW)
    expect(sitesSeen(f, () => true)).toEqual({ searched: 1, turnedAway: 1 })
  })
  it('answer dates are days where the person lives, and only ones ahead', () => {
    const f = factsOf(record({ requests: [request('a', 'sent', { dueAt: at('2027-03-20T06:30:00Z') }), request('b', 'acknowledged', { dueAt: at('2027-03-20T08:30:00Z') }), request('c', 'sent', { dueAt: NOW - 1 }), request('d', 'deleted', { dueAt: NOW + DAY })] }), [], NOW)
    expect(answerDates(f, NOW, 'America/Los_Angeles')).toEqual([{ day: '2027-03-19', count: 1 }, { day: '2027-03-20', count: 1 }])
    expect(f.standing).toMatchObject({ waiting: 2, overdue: 1 })
  })
})

// ───────────── what is said ─────────────

const scene = (r: ProgressRecord, listings: ListingRecord[] = [], over: Partial<words.Scene> = {}): words.Scene => {
  const facts = factsOf(r, listings, NOW)
  return { now: NOW, today: '2027-03-10', tz: 'America/New_York', facts, news: newsOf(facts, [], 0, NOW), dates: answerDates(facts, NOW, 'America/New_York'), others: [], cards: null, held: false, removal: true, nextSearchAt: null, before: true, ...over }
}
const all = (m: { subject: string; headline: string[]; intro: string; paragraphs: string[]; sections: { title: string; lines: UpdateLine[] }[] } | null) => (m ? [m.subject, ...m.headline, m.intro, ...m.paragraphs, ...m.sections.flatMap((s) => [s.title, ...s.lines.map(lineText)])].join('\n') : '')

describe('what is said', () => {
  const sent = (n: number, state = 'sent', over = {}) => Array.from({ length: n }, (_, i) => request(`r${state}${i}`, state, { dueAt: NOW + (5 + i) * DAY, ...over }))

  it('a quiet week names the dates, and with nothing ahead there is no message at all', () => {
    const m = words.week(scene(record({ requests: sent(3) })), 'news')!
    expect(m.subject).toBe('Nothing moved this week')
    expect(all(m)).toContain('March 15: 1 answer due')
    expect(words.week(scene(record({ requests: [request('a', 'deleted', { closedAt: 1 })] }), [], { news: newsOf(factsOf(record(), [], NOW), [], 0, NOW) }), 'news')).toBeNull()
    expect(words.month(scene(record()), 0, 1)).toBeNull()
  })
  it('"we looked" only when a search finished, and only about the sites that answered', () => {
    const looked = record({ requests: sent(1), scans: [{ id: 's', trigger: 'scheduled', status: 'done', sitesTotal: 9, sitesSearched: 9, startedAt: NOW - DAY, finishedAt: NOW - DAY }], sites: [{ siteId: 'x', scanId: 's', outcome: 'none', at: NOW - DAY }] })
    expect(words.month(scene(looked), NOW - 20 * DAY, 1)!.subject).toBe('A quiet month. We looked.')
    expect(words.month(scene({ ...looked, sites: [{ siteId: 'x', scanId: 's', outcome: 'blocked', at: NOW - DAY }] }), NOW - 20 * DAY, 1)!.subject).toBe('A quiet month')
    expect(words.month(scene(record({ requests: sent(1) })), NOW - 20 * DAY, 1)!.subject).toBe('A quiet month')
  })
  it('an audit that found nothing says what that does not mean, and one that was turned away does not count as found nothing', () => {
    const base = { searched: 12, turnedAway: 0, pages: 0, possible: 0, pictures: false, nothingSent: true }
    expect(all(words.auditReady(base))).toMatch(/found no page that looks like you\. That is good news about those sites only\./)
    expect(all(words.auditReady({ ...base, searched: 0, turnedAway: 12 }))).not.toMatch(/good news|found no page/)
    expect(all(words.auditReady({ ...base, pages: 2, possible: 1 }))).toMatch(/2 {2}pages look like you\n +1 {2}page might be you, or somebody with the same name\n +12 {2}sites searched/)
    expect(all(words.auditReady({ ...base, pages: 1, nothingSent: false }))).not.toMatch(/Nothing has been sent/)
    // Never a price or an offer.
    expect(all(words.auditReady({ ...base, pages: 3 }))).not.toMatch(/plan|price|\$|upgrade/i)
  })
  it('letters are never results: no deletion is claimed when only letters went out', () => {
    const r = record({ requests: sent(20), letters: sent(20).map((x) => ({ ref: x.ref, at: NOW - 1000, letter: 'request' as const })) })
    const m = words.note(scene(r))!
    expect(m).toMatchObject({ subject: '20 more letters went out', headline: ['20 more.', '20 of 20 written to.'] })
    expect(all(m)).not.toMatch(/deleted|gone|removed/i)
    const day = words.dayOne(scene(r), { sent: 20, accepted: 7, perDay: 20, byLetter: 0, signedAt: null })
    expect(all(day)).toContain('It does not mean read, and nothing is deleted yet.')
  })
  it('"no record" and "opted out" never raise the number that is down', () => {
    const m = words.week(scene(record({ requests: [...sent(2), request('n', 'no_record', { closedAt: NOW - DAY }), request('o', 'opted_out', { closedAt: NOW - DAY })], replies: [reply('n', 'no_record', NOW - DAY), reply('o', 'opted_out', NOW - DAY)] })), 'news')!
    expect(m.subject).toBe('2 answers this week')
    expect(all(m)).not.toMatch(/\bdown\b/)
  })
  it('milestones are led by their number, and the headline splits their word from our check', () => {
    expect([words.milestone(9, 12), words.milestone(12, 20), words.milestone(48, 104), words.milestone(199, 200), words.milestone(200, 230)]).toEqual([10, null, 100, 200, null])
    const r = record({ requests: Array.from({ length: 9 }, (_, i) => request(`d${i}`, 'deleted', { closedAt: NOW - DAY })) })
    const m = words.week(scene(r, [listing('l', { status: 'removed', removedAt: NOW - DAY })]), 'news')!
    expect(m).toMatchObject({ subject: '10 down', headline: ['10 down.', '9 by their word, 1 we checked.'] })
  })
  it('bad news has its line on the best day', () => {
    const m = words.note(scene(record({ requests: [request('d', 'deleted', { closedAt: NOW - DAY })], back: [{ id: 'e', listingId: 'l2', at: NOW - DAY }] }), [listing('l2', { status: 'reappeared' })]))!
    expect(m.subject).toBe('1 more down')
    expect(all(m)).toMatch(/1 {2}page came back[\s\S]*Asking again is next|Asking again is next[\s\S]*1 {2}page came back/)
  })
  it('ninety days without a result says so first', () => {
    const letters = [{ ref: 'rsent0', at: NOW - 90 * DAY, letter: 'request' as const }]
    expect(words.ninetyDays(scene(record({ requests: sent(4), letters })))).toMatchObject({ headline: ['90 days.', 'No deletion confirmed yet.'], intro: 'That is not what we want to write.' })
    const good = words.ninetyDays(scene(record({ requests: [...sent(4), request('n', 'no_record', { closedAt: NOW - DAY })], letters }), [listing('l', { status: 'removed', removedAt: NOW - DAY, firstSeenAt: NOW - 91 * DAY })]))
    expect(good.headline[1]).toBe('Here is all of it.')
    expect(all(good)).toContain('We do not count that as a removal.')
    expect(all(good)).toContain('Pages showing you: 1, now 0')
  })
  it('after the plan ended, nothing promises more work', () => {
    const r = record({ requests: [request('d', 'deleted', { closedAt: NOW - DAY }), ...sent(2)] })
    const page = listing('l', { status: 'removed', removedAt: NOW - DAY })
    const over = { removal: false }
    for (const m of [words.lateAnswer(scene(r, [page], over)), words.pageGone(scene(r, [page, listing('l2')], over), { checkedAt: NOW - DAY, last: false, picture: true }), words.pageGone(scene(r, [page], over), { checkedAt: NOW - DAY, last: true, picture: true })]) expect(all(m)).not.toMatch(/we keep at them|look again in turns|we write again|next step/i)
    expect(all(words.lateAnswer(scene(r, [page], over)))).toContain('Nothing new is being sent. 2 answers are still open')
  })
})

describe('every message there is', () => {
  const every = samples()
  it('is there in all its forms', () => {
    expect(every.length).toBeGreaterThanOrEqual(30)
    expect(new Set(every.map((s) => s.message.kind))).toEqual(new Set(['welcome', 'half_way', 'audit_ready', 'day_one', 'not_yet', 'note', 'first_answer', 'first_deletion', 'first_gone', 'last_gone', 'needs_you', 'week', 'month', 'ninety_days', 'year', 'ours', 'late_answer']))
  })
  it('speaks plainly, sells nothing, and never calls the work something it is not', () => {
    for (const { name, message } of every) {
      const text = all(message as never)
      expect(text, name).not.toMatch(/[!\u2013\u2014]|\p{Extended_Pictographic}/u)
      expect(text, name).not.toMatch(/identity (protection|theft)|exposure|journey|hard at work|hours saved|upgrade|per month|\bpay\b|\$\d/i)
      expect(text, name).not.toMatch(/undefined|NaN|null|\b0 (companies|pages|answers|letters)|\b1 (companies|pages|answers|letters|sites)\b/)
      expect(message.subject.length, name).toBeLessThanOrEqual(48)
      // The subject, the headline and the first sentence stand on a locked phone: no company, no place, nothing listed.
      expect([message.subject, ...message.headline, message.intro].join(' '), name).not.toMatch(/listed|relative|address\b|phone|broker/i)
      expect(message.button?.path, name).toMatch(/^\/(progress|people-search|home|onboarding)(\?report=(ninety_days|year))?$/)
      const { html } = renderUpdate(message, { appUrl: 'https://app.example.com', stopUrl: 'https://api.example.com/stop' })
      expect(Buffer.byteLength(html), name).toBeLessThan(90_000)
    }
  })
})

describe('how it leaves', () => {
  const o = { appUrl: 'https://app.example.com', stopUrl: 'https://api.example.com/api/updates/stop?token=t' }
  const m = words.week(scene(record({ requests: [request('d', 'deleted', { closedAt: NOW - DAY }), request('e', 'sent', { dueAt: NOW + DAY }), request('f', 'draft', { sentAt: null })] })), 'news')!
  const mail = renderUpdate(m, o)

  it('nothing in it loads from a server or reports back', () => {
    expect(mail.html.match(/src="[^"]*"/g)).toEqual(['src="cid:sepia-logo"', 'src="cid:sepia-logo-light"', 'src="cid:sepia-edge"'])
    expect(mail.inline.map((i) => i.contentId)).toEqual(['sepia-logo', 'sepia-logo-light', 'sepia-edge'])
    expect(mail.html).not.toMatch(/url\(|<link|<script|@import|@font-face/i)
    // Every address in it is the app, or the link that stops updates. None carries a mark of who followed it.
    const links = [...mail.html.matchAll(/href="([^"]*)"/g)].map((x) => x[1])
    expect(new Set(links)).toEqual(new Set(['https://app.example.com/progress', 'https://app.example.com/settings', o.stopUrl]))
    expect(Buffer.byteLength(mail.html)).toBeLessThan(90_000)
  })
  it('the text part says the same, in the same order', () => {
    for (const s of [m.headline[0], m.intro, ...m.paragraphs, ...m.sections.flatMap((x) => x.lines.map((l) => l.text))]) expect(mail.text).toContain(s)
    expect(mail.text.indexOf(m.headline[0])).toBeLessThan(mail.text.indexOf(m.sections[0]!.title))
  })
  it('the drawing has one mark for each company, and never more gaps than the numbers', () => {
    const marks = { open: 300, struck: 250, gone: 41, faint: 91, pagesUp: 3, pagesGone: 2 }
    const d = drawing(marks)
    const n = (k: string) => d.rows.filter((x) => x === k).length
    expect([n('open'), n('struck'), n('gone'), n('faint')]).toEqual([300, 250, 41, 91])
    expect(d.pages).toHaveLength(5)
    // A line that is empty stays empty as more go.
    const later = drawing({ ...marks, struck: 200, gone: 91 })
    expect(d.rows.every((x, i) => x !== 'gone' || later.rows[i] === 'gone')).toBe(true)
    expect(marksText(marks)).toBe('300 still to write to, 250 written to and still open, 41 say they deleted you, 91 ended another way or stuck, 2 of 5 pages gone')
    // The largest list there is still fits: Gmail cuts a message at about 102 KB.
    expect(Buffer.byteLength(renderUpdate({ ...m, marks: { ...marks, struck: 700 }, before: { ...marks, open: 1100 } }, o).html)).toBeLessThan(90_000)
  })
  it('the colors are the brand’s', () => {
    expect(C).toMatchObject({ paper: color.paper, ink: color.ink, muted: color.muted, onInk: color.onInk, sepiaOnInk: color.sepiaOnInk })
  })
  it('discreet: no name, no number, no picture', () => {
    for (const k of ['update', 'needs', 'account'] as const) expect(discreetText(k)).not.toMatch(/sepia|broker|delet|data|privacy|\d|https?:/i)
  })
  it('the stop link names one login, cannot be made up, and is no marketing link', () => {
    const t = stopToken('secret', 'user_1')
    expect(verifyStopToken('secret', t)).toBe('user_1')
    for (const bad of [stopToken('other', 'user_1'), t.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')), `${t}.x`, 'v1.x.y', '', stopToken('secret', 'user_2').split('.').map((p, i) => (i === 1 ? t.split('.')[1] : p)).join('.')]) expect(verifyStopToken('secret', bad), bad).toBeNull()
  })
})
