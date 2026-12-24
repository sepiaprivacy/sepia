// An access code on its way through sign-up, and what the app says about a plan that came from one.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = new Map<string, unknown>()
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('../src/lib/storage', () => ({ kv: { get: async (k: string) => disk.get(k) ?? null, set: async (k: string, v: unknown) => void disk.set(k, v), remove: async (k: string) => void disk.delete(k) } }))

import { cleanCode, memory } from '../src/auth/memory'
import { codePlanLine, lettersHeld, NOT_FOR_SALE } from '../src/lib/words'

describe('a code waiting on this device', () => {
  beforeEach(() => disk.clear())

  it('is kept through the sign-in link, with whether to use it, and forgotten when it is used', async () => {
    expect(await memory.code()).toBeNull()
    await memory.setCode({ code: '  SEPIA-AB2CD  ', use: true })
    expect(await memory.code()).toEqual({ code: 'SEPIA-AB2CD', use: true })
    await memory.setCode({ code: 'SEPIA-AB2CD', use: false, error: 'That code does not work.' })
    expect(await memory.code()).toEqual({ code: 'SEPIA-AB2CD', use: false, error: 'That code does not work.' })
    await memory.setCode(null)
    expect(disk.size).toBe(0)
  })

  it('is forgotten after a week, and an empty one is never kept', async () => {
    await memory.setCode({ code: 'SEPIA-AB2CD', use: true })
    vi.useFakeTimers({ now: Date.now() + 8 * 86_400_000 })
    try {
      expect(await memory.code()).toBeNull()
      expect(disk.size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
    await memory.setCode({ code: '   ', use: true })
    expect(disk.size).toBe(0)
  })

  it('from a link is one short line, whatever the address holds', () => {
    expect(cleanCode(' a\n b ')).toBe('a b')
    expect(cleanCode('x'.repeat(500))).toHaveLength(80)
    expect(cleanCode(undefined)).toBe('')
    expect(cleanCode(['a', 'b'])).toBe('')
  })
})

describe('what the app says', () => {
  it('a plan from a code is free, has a last day, does not renew and charges nothing', () => {
    expect(codePlanLine({ expiresAt: Date.UTC(2027, 2, 24, 12) })).toBe('Free until March 24, 2027, from your code. It ends on that day. It does not renew, and nothing is charged.')
  })

  it('one line about buying, and one about letters that have not started', () => {
    expect(NOT_FOR_SALE).toBe('Plans cannot be bought yet. A code unlocks removal, free, for a set time.')
    expect(lettersHeld(false)).toMatch(/^Letters have not started yet\. Nothing has been sent in your name\./)
    // A hold after letters went out must not say that nothing was sent.
    expect(lettersHeld(true)).toMatch(/^Letters are on hold right now\. What was already sent stays as it is\./)
  })
})
