// Small rules behind what only a phone does: the keyboard, what an earlier install left behind, and our own pages.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ os: 'ios', files: new Set<string>(), broken: false }))
vi.mock('react-native', () => ({
  Linking: {},
  Platform: {
    get OS() {
      return state.os
    },
  },
}))
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6, getItemAsync: async (_k: string, o: unknown) => JSON.stringify(o) }))
vi.mock('expo-web-browser', () => ({}))
vi.mock('expo-file-system', () => ({
  Paths: { document: 'documents' },
  File: class {
    path: string
    constructor(dir: string, name: string) {
      this.path = `${dir}/${name}`
    }
    get exists() {
      if (state.broken) throw new Error('no disk')
      return state.files.has(this.path)
    }
    create() {
      if (state.broken) throw new Error('no disk')
      state.files.add(this.path)
    }
  },
}))

const { covered } = await import('../src/lib/keyboard')
const { createEchoes } = await import('../src/lib/typed')
const { isFreshInstall, markInstalled, secureStore } = await import('../src/lib/secure')
const { type, uncutLine, wordScale } = await import('../src/theme/tokens')
const { inApp, isOwnPage, TERMS_URL } = await import('../src/lib/links')

beforeEach(() => Object.assign(state, { os: 'ios', files: new Set(), broken: false }))

describe('the keyboard', () => {
  it('covers what is below its top edge, wherever on the screen the page starts', () => {
    // A page under a 112 point header, 874 high in all, with the keyboard's top at 539.
    expect(covered({ top: 112, height: 762 }, 539)).toBe(335)
    expect(covered({ top: 0, height: 874 }, 874)).toBe(0)
    // Android has already made the page smaller.
    expect(covered({ top: 0, height: 500 }, 500)).toBe(0)
  })
})

describe('a new install', () => {
  it('is fresh until what an earlier one left is gone, then never again', () => {
    expect(isFreshInstall()).toBe(true)
    expect(isFreshInstall()).toBe(true) // the app was closed before it finished
    markInstalled()
    expect(isFreshInstall()).toBe(false)
  })

  it('signs nobody out when it cannot tell, and Android removes its own', () => {
    state.broken = true
    expect(isFreshInstall()).toBe(false)
    expect(() => markInstalled()).not.toThrow()
    state.broken = false
    state.os = 'android'
    expect(isFreshInstall()).toBe(false)
  })

  it('keeps the session on this device only', async () => {
    expect(await secureStore.getItemAsync('x')).toContain('6')
  })
})

describe('text at the largest sizes', () => {
  it('a long word on a line of its own grows only as far as it fits, and ordinary words grow all the way', () => {
    // An iPhone 17 is 402 points wide, an SE 375.
    for (const width of [402, 375]) {
      const scale = wordScale('Is this you on menstoppingviolence.org?', type.bodyStrong.fontSize, 2.2, width)
      expect(scale).toBeLessThan(1.6)
      expect('menstoppingviolence.org?'.length * type.bodyStrong.fontSize * 0.54 * scale).toBeLessThan(width - 60)
      expect(wordScale('Waiting for your answer', type.bodyStrong.fontSize, 2.2, width)).toBe(2.2)
      expect(wordScale('Your plan', type.title.fontSize, 1.8, width)).toBe(1.8)
      // Never smaller than drawn, and never too small for somebody who asked for the largest: 22 points.
      expect(wordScale('x'.repeat(80), type.title.fontSize, 1.8, width)).toBe(1)
      expect(wordScale('x'.repeat(80), type.bodyStrong.fontSize, 2.2, width) * type.bodyStrong.fontSize).toBe(22)
    }
  })
})

describe('our own pages', () => {
  it('are told by their host, not by how the address begins', () => {
    expect(isOwnPage(TERMS_URL)).toBe(true)
    for (const url of ['https://sepiaprivacy.com.example.net/terms', 'http://sepiaprivacy.com/terms', 'https://example.com/?u=https://sepiaprivacy.com/', 'https://sepiaprivacy.com@example.com/']) expect(isOwnPage(url), url).toBe(false)
  })
  it('open without the site’s menu and buttons, and nobody else’s address is touched', () => {
    expect(inApp(TERMS_URL)).toBe('https://sepiaprivacy.com/terms?app=1')
    expect(inApp('https://sepiaprivacy.com/privacy#s7')).toBe('https://sepiaprivacy.com/privacy?app=1#s7')
    expect(inApp('https://example.com/x')).toBe('https://example.com/x')
  })
})

describe('a text field that keeps its own text while somebody types', () => {
  it('takes the app’s late answers for what they are: echoes, never something to write', () => {
    const field = createEchoes('')
    field.typed('R')
    field.typed('Ro')
    // The app answers the first key after the second was pressed. Writing "R" now would lose or move the "o".
    expect(field.mustWrite('R')).toBe(false)
    field.typed('Rob')
    expect(field.mustWrite('Ro')).toBe(false)
    expect(field.mustWrite('Rob')).toBe(false)
  })

  it('writes what the app itself changed', () => {
    const field = createEchoes('')
    expect(field.mustWrite('Casey Rivera')).toBe(true) // a saved value finished loading
    expect(field.mustWrite('Casey Rivera')).toBe(false)
    field.typed('Casey Rivera x')
    expect(field.mustWrite('Casey Rivera')).toBe(true) // the app refused the change
    field.typed('')
    expect(field.mustWrite('')).toBe(false)
    field.typed('sepia-a')
    expect(field.mustWrite('SEPIA-A')).toBe(true)
  })
})

describe('type on a phone', () => {
  it('keeps the top of the large figure, and leaves ordinary lines as they are', () => {
    // From the foot of the line: 0.295 of the size to the baseline, then up to 0.73 for a round figure.
    for (const [size, line] of [[104, 104], [64, 66], [35, 38]] as const) expect(uncutLine(size, line)).toBeGreaterThanOrEqual(size * (0.295 + 0.73))
    for (const v of ['body', 'small', 'title', 'answer', 'heading', 'number', 'mono'] as const) expect(uncutLine(type[v].fontSize, type[v].lineHeight)).toBe(type[v].lineHeight)
  })
})
