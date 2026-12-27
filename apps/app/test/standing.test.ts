// What the app says about the agent when nothing goes out: letters held for everybody, or no plan. A person must never
// read that work is being done, or is about to be, when it is not.

import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../src/api/types'
import { agentLine, agentStanding, approveTitle, auditEmails, listingsNote, optOutNext, queuedLine, searchedLine } from '../src/lib/words'

vi.mock('../src/lib/storage', () => ({ kv: {} }))
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

const on = { noPlan: false, held: false }
const held = { noPlan: false, held: true }
const lettersOnly = { noPlan: false, held: true, lettersOnly: true }
const none = { noPlan: true, held: false }
const agent = { setUp: true, stopped: false, revoked: false, paused: false, sent: false }

describe('the agent in Settings', () => {
  it('works only when something can go out', () => {
    expect(agentStanding({ ...agent, ...on }, null)).toEqual({ label: 'Working', detail: 'Sends letters, reads replies and follows up.' })
    expect(agentStanding({ ...agent, ...held }, null)).toEqual({ label: 'Ready', detail: 'Letters have not started yet. They start by themselves.' })
    expect(agentStanding({ ...agent, ...held, sent: true }, null)).toEqual({ label: 'On hold', detail: 'Letters are on hold. The rest goes out by itself.' })
    expect(agentStanding({ ...agent, ...none, sent: true }, null)).toEqual({ label: 'No plan', detail: 'Nothing new is sent. What brokers answer is still filed.' })
    // The month's email plan is used up: letters wait, and the rest really goes on.
    expect(agentStanding({ ...agent, ...lettersOnly, sent: true }, null)).toEqual({ label: 'Working', detail: 'New letters wait their turn. Replies, forms and opt-outs go on.' })
    expect(optOutNext('confirmed', lettersOnly)).toBe(optOutNext('confirmed', on))
    expect(listingsNote(lettersOnly, null)).toBe(listingsNote(on, null))
    // Without a plan setup is not what is missing.
    expect(agentStanding({ ...agent, ...none, setUp: false }, null).label).toBe('No plan')
  })
  it('what the person decided comes first', () => {
    expect(agentStanding({ ...agent, ...held, paused: true }, null).label).toBe('Paused')
    expect(agentStanding({ ...agent, ...held, revoked: true }, null).label).toBe('Stopped: authorization withdrawn')
    expect(agentStanding({ ...agent, ...none, stopped: true }, 'Rosa')).toEqual({ label: 'Stopped by Rosa', detail: 'Nothing is sent or searched until Rosa allows it again, from the private link Sepia emailed them.' })
    expect(agentStanding({ ...agent, ...on, setUp: false }, 'Rosa').detail).toBe('Starts when you finish setup and approve the first letters.')
  })
})

describe('sentences about what comes next', () => {
  it('no next run is named when that run does nothing', () => {
    const idle = { status: 'idle' as const, nextRunAt: Date.now() + 3 * 3_600_000 }
    expect(agentLine({ ...idle, held: false }, on)).toMatch(/^Next check in /)
    expect(agentLine({ ...idle, held: true }, on)).toBe('Letters on hold')
    expect(agentLine({ ...idle, held: false }, none)).toBe('Agent idle')
  })
  it('a queued request, a listing and the scan say what they wait for', () => {
    expect([on, held, none].map(queuedLine)).toEqual(['Written and waiting its turn. Letters go out in daily batches.', 'Written and waiting its turn.', 'Written. It goes out once you have a plan.'])
    expect(optOutNext('confirmed', on)).toBe('You said it is you: opt-out is next')
    expect(optOutNext('confirmed', held)).toBe('You said it is you. The opt-out waits until letters start')
    expect(optOutNext('confirmed', none)).toBe('You said it is you. The opt-out waits for a plan')
    expect(optOutNext('reappeared', none)).toBe('Back after it was removed. The opt-out waits for a plan')
    expect(listingsNote(on, null)).toBe('You say which listings are you. Your agent then asks the site to remove each one and keeps proof.')
    expect(listingsNote(none, null)).toBe('You say which listings are you. With a plan, your agent asks the site to remove each one and keeps proof.')
    expect(listingsNote(held, 'Rosa')).toBe('You say which listings are Rosa. Once letters start, the agent asks the site to remove each one and keeps proof.')
  })
  it('the approval screen does not announce letters that are held', () => {
    expect(approveTitle('Casey', null, false)).toEqual(['Casey, ready', 'to send the first letters?'])
    expect(approveTitle('Casey', null, true)).toEqual(['Casey, approve', 'the first letters?'])
    expect(approveTitle('Casey', 'Rosa', true)).toEqual(['Approve', "Rosa's first letters?"])
  })
  it('a finished search is something to show, also when no page is certain', () => {
    const scan = { id: 's', status: 'done' as const, trigger: 'audit' as const, startedAt: 1, finishedAt: 2, sitesSearched: 7, sitesTotal: 7 }
    const totals = { sites: 7, found: 0, possible: 5, notFound: 2, optedOut: 0 }
    const sites = (n: number) => [{ listings: Array.from({ length: n }, () => ({ status: 'found' })) }] as never
    expect(searchedLine({ scan, totals, sites: sites(5) }, null)).toBe('7 sites searched. 5 pages might be you. Tell us which are yours.')
    expect(searchedLine({ scan, totals, sites: sites(1) }, 'Rosa')).toBe("7 sites searched. 1 page might be Rosa. Tell us which is Rosa's.")
    expect(searchedLine({ scan, totals, sites: sites(0) }, null)).toMatch(/^7 sites searched\. No page is left that looks like you\. That does not prove/)
    expect(searchedLine({ scan, totals: { ...totals, possible: 0, notFound: 0 }, sites: sites(0) }, null)).toMatch(/^No site could be searched/)
    expect(searchedLine({ scan: { ...scan, status: 'running', finishedAt: null }, totals, sites: [] }, null)).toBeNull()
    expect(searchedLine({ scan: null, totals, sites: [] }, null)).toBeNull()
  })
  it('the free audit is told which email it really gets', () => {
    expect(auditEmails).toMatch(/at most one email in 30 days/)
    expect(auditEmails).not.toMatch(/week|day two|every/)
  })
})

describe('limits', () => {
  it('say how long they last in the server’s words: a day is not "a minute"', () => {
    expect(new ApiError(429, 'Too many codes were tried. Try again tomorrow.', 'rate_limited').message).toBe('Too many codes were tried. Try again tomorrow.')
  })
})
