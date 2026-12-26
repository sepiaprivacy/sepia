// An export is everything Sepia holds about a person: the copy the app made to hand over must not stay on the phone.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ os: 'ios', files: new Set<string>(), shared: [] as string[], refuse: false }))
vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return state.os
    },
  },
}))
vi.mock('expo-file-system', () => {
  class Directory {
    uri: string
    constructor(...parts: string[]) {
      this.uri = parts.join('/')
    }
    get exists() {
      return [...state.files].some((f) => f.startsWith(this.uri))
    }
    create() {}
    delete() {
      for (const f of [...state.files]) if (f.startsWith(this.uri)) state.files.delete(f)
    }
  }
  class File {
    uri: string
    constructor(dir: Directory, name: string) {
      this.uri = `${dir.uri}/${name}`
    }
    get exists() {
      return state.files.has(this.uri)
    }
    create() {
      state.files.add(this.uri)
    }
    write() {}
  }
  return { Directory, File, Paths: { cache: 'cache' } }
})
vi.mock('expo-sharing', () => ({
  isAvailableAsync: async () => true,
  shareAsync: async (uri: string) => {
    if (!state.files.has(uri)) throw new Error('gone before it was shared')
    if (state.refuse) throw new Error('cancelled')
    state.shared.push(uri)
  },
}))

const { clearExports, dataAddress, deliverText } = await import('../src/lib/files')

beforeEach(() => Object.assign(state, { os: 'ios', files: new Set(), shared: [], refuse: false }))

describe('a screenshot shown from memory', () => {
  it('holds every byte, whatever its length', () => {
    for (const n of [0, 1, 2, 3, 12_287, 12_288, 12_289, 40_000]) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 31) % 256)
      const [head, body] = dataAddress('image/png; charset=x', bytes).split(',')
      expect(head).toBe('data:image/png;base64')
      expect(Uint8Array.from(atob(body!), (c) => c.charCodeAt(0)), String(n)).toEqual(bytes)
    }
  })
})

describe('a file handed to the share sheet', () => {
  it('is there while it is shared and gone when the sheet closes', async () => {
    expect(await deliverText('x', 'sepia-export.zip', 'application/zip')).toBe('share')
    expect(state.shared).toHaveLength(1)
    expect([...state.files]).toEqual([])
  })

  it('is gone also when sharing failed', async () => {
    state.refuse = true
    await expect(deliverText('x', 'sepia-export.zip', 'application/zip')).rejects.toThrow()
    expect([...state.files]).toEqual([])
  })

  it('stays on Android until the next one, the next start or sign-out: another app may still read it', async () => {
    state.os = 'android'
    await deliverText('x', 'one.zip', 'application/zip')
    expect([...state.files]).toEqual(['cache/exports/one.zip'])
    await deliverText('x', 'two.zip', 'application/zip')
    expect([...state.files]).toEqual(['cache/exports/two.zip'])
    clearExports()
    expect([...state.files]).toEqual([])
  })
})
