// What the app says about the agent when nothing goes out: letters held for everybody, or no plan. A person must never
// read that work is being done, or is about to be, when it is not.

import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../src/api/types'
import { agentStanding, auditEmails    } from '../src/lib/words'

vi.mock('../src/lib/storage', () => ({ kv: {} }))
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

const on = { noPlan: false, held: false }
const held = { noPlan: false, held: true }
const none = { noPlan: true, held: false }
const agent = { setUp: true, stopped: false, revoked: false, paused: false, sent: false }

describe('the agent in Settings', () => {
  it('what the person decided comes first', () => {
    expect(agentStanding({ ...agent, ...held, paused: true }, null).label).toBe('Paused')
    expect(agentStanding({ ...agent, ...held, revoked: true }, null).label).toBe('Stopped: authorization withdrawn')
    expect(agentStanding({ ...agent, ...none, stopped: true }, 'Rosa')).toEqual({ label: 'Stopped by Rosa', detail: 'Nothing is sent or searched until Rosa allows it again, from the private link Sepia emailed them.' })
    expect(agentStanding({ ...agent, ...on, setUp: false }, 'Rosa').detail).toBe('Starts when you finish setup and approve the first letters.')
  })
})

describe('sentences about what comes next', () => {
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
