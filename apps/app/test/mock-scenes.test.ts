// The made-up accounts of the mock move with today. What is in the files: test/app-scenes.test.ts.

import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('expo-file-system', () => ({}))
vi.mock('expo-sharing', () => ({}))
vi.mock('../src/lib/storage', () => ({ kv: { get: async () => null, set: async () => {}, remove: async () => {} } }))
vi.mock('../src/lib/files', () => ({ deliverText: async () => 'download' }))

let scenes: typeof import('../src/api/mock-scenes')
beforeAll(async () => {
  scenes = await import('../src/api/mock-scenes')
})

describe('a scene', () => {
  it('moves moments and days together, and leaves every other number alone', () => {
    const day = 86_400_000
    const at = Date.parse('2026-12-29T03:00:00Z')
    expect(scenes.moved({ at, n: 7, born: '1984', day: '2027-01-09', picture: 'mock:people-search/listings/lst_1/screenshot', none: null }, 3 * day)).toEqual({ at: at + 3 * day, n: 7, born: '1984', day: '2027-01-12', picture: expect.stringMatching(/^mock-asset:/), none: null })
  })
})
