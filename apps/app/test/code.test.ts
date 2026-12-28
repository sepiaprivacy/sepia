// An access code on its way through sign-up, and what the app says about a plan that came from one.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = new Map<string, unknown>()
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('../src/lib/storage', () => ({ kv: { get: async (k: string) => disk.get(k) ?? null, set: async (k: string, v: unknown) => void disk.set(k, v), remove: async (k: string) => void disk.delete(k) } }))

import { cleanCode, memory, ownerMark, parseIntent, parsePeople } from '../src/auth/memory'
import { codeCta, codeFailed, codePlanLine, lettersHeld, NOT_FOR_SALE } from '../src/lib/words'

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

describe('a code belongs to the person who typed it', () => {
  beforeEach(() => disk.clear())
  const typedBy = (email: string) => memory.setCode({ code: 'SEPIA-AB2CD', use: true }, { email })

  it('is used for the address that asked for the link, however it is written, and the address is not kept', async () => {
    await typedBy(' Ann@Example.com')
    expect(JSON.stringify([...disk.values()])).not.toMatch(/ann|example/i)
    expect(await memory.codeFor('ann@example.com')).toBe('SEPIA-AB2CD')
    expect(ownerMark('ann@example.com')).not.toBe(ownerMark('ben@example.com'))
  })

  it('somebody else signing in on the same browser neither uses it nor sees it', async () => {
    await typedBy('ann@example.com')
    expect(await memory.codeFor('ben@example.com')).toBeNull()
    expect(await memory.code()).toBeNull()
    expect(disk.size).toBe(0)
  })

  it('without an owner it is used for nobody', async () => {
    await memory.setCode({ code: 'SEPIA-AB2CD', use: true })
    expect(await memory.codeFor('ann@example.com')).toBeNull()
  })

  it('with Google it is good for that one round trip', async () => {
    const start = () => memory.setCode({ code: 'SEPIA-AB2CD', use: true }, 'google')
    await start()
    expect(await memory.codeFor('whoever@example.com')).toBe('SEPIA-AB2CD')
    // Not finished, and /sign-in is used instead: gone. A code tied to an address stays.
    await memory.dropGoogleCode()
    expect(disk.size).toBe(0)
    await typedBy('ann@example.com')
    await memory.dropGoogleCode()
    expect(await memory.codeFor('ann@example.com')).toBe('SEPIA-AB2CD')
    // Not finished, and somebody opens a link later.
    await start()
    vi.useFakeTimers({ now: Date.now() + 16 * 60_000 })
    try {
      expect(await memory.codeFor('ben@example.com')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a code that only fills the field is never used by itself', async () => {
    await memory.setCode({ code: 'SEPIA-AB2CD', use: false, error: 'That code does not work.' })
    expect(await memory.codeFor('ann@example.com')).toBeNull()
    expect((await memory.code())?.error).toBe('That code does not work.')
  })
})

describe('why somebody came', () => {
  it('knows the links and devices from when there was a Family plan', async () => {
    expect(['audit', 'protect', 'people', 'family', 'x', null].map(parseIntent)).toEqual(['audit', 'protect', 'people', 'people', null, null])
    expect([1, '3', 10, 11, 0, 2.5, 'x', undefined].map(parsePeople)).toEqual([1, 3, 10, null, null, null, null, null])
  })
})

describe('what the app says', () => {
  it('a plan’s button asks for a code only where one would give something', () => {
    const on = (now: number, coveredBy: 'own' | 'household' | null = now ? 'own' : null) => [1, 3].map((people) => codeCta(people, { people: now, coveredBy })?.label ?? null)
    expect([1, 3].map((people) => codeCta(people, null)?.label)).toEqual(['I have a code', 'I have a code'])
    expect(on(0)).toEqual(['I have a code', 'I have a code'])
    expect(on(1)).toEqual([null, 'I have a code'])
    expect(on(4)).toEqual([null, null])
    expect(on(0, 'household')).toEqual(['Included', 'Included'])
    expect(codeCta(1, { people: 0, coveredBy: 'household' })?.disabled).toBe(true)
  })

  it('Home says that the code from sign-up did not work', () => {
    expect(codeFailed('That code does not work. Check the spelling, or ask whoever gave it to you.')).toBe('Your code did not work. Check the spelling, or ask whoever gave it to you.')
    expect(codeFailed('You have used this code before. A code works once per person.')).toBe('You have used this code before. A code works once per person.')
  })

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
