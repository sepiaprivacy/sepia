// Android's back button on a page that answers it itself, and the buttons Android draws over the app.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const phone = vi.hoisted(() => ({ os: 'android', listeners: [] as (() => boolean)[], focus: null as null | (() => void | (() => void)) }))
vi.mock('react', () => ({ useCallback: (f: unknown) => f }))
vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return phone.os
    },
  },
  BackHandler: {
    addEventListener: (_: string, f: () => boolean) => {
      phone.listeners.push(f)
      return { remove: () => void phone.listeners.splice(phone.listeners.indexOf(f), 1) }
    },
  },
}))
vi.mock('expo-router', () => ({ useFocusEffect: (effect: () => void | (() => void)) => void (phone.focus = effect) }))

const { useBack } = await import('../src/lib/back')
const { barButtons, underButtons } = await import('../src/lib/bars')

beforeEach(() => Object.assign(phone, { os: 'android', listeners: [], focus: null }))

describe('back on a page of its own', () => {
  it('is answered while the page is on screen, and left to the page that covers it', () => {
    let steps = 0
    useBack(() => void steps++)
    expect(phone.listeners).toHaveLength(0) // not on screen yet
    const blur = phone.focus!() as () => void
    expect(phone.listeners[0]!()).toBe(true) // true: nothing else answers
    expect(steps).toBe(1)
    blur()
    expect(phone.listeners).toHaveLength(0)
  })

  it('stays the system’s where the page has nothing to say, and on other platforms', () => {
    useBack(undefined)
    expect(phone.focus!()).toBeUndefined()
    phone.os = 'web'
    useBack(() => {})
    expect(phone.focus!()).toBeUndefined()
    expect(phone.listeners).toHaveLength(0)
  })
})

describe('the three buttons', () => {
  it('are light on ink and dark on paper; the tab bar is ink in both schemes', () => {
    expect(barButtons({ onTabs: true, scheme: 'light' })).toBe('light')
    expect(barButtons({ onTabs: true, scheme: 'dark' })).toBe('light')
    expect(barButtons({ onTabs: false, scheme: 'dark' })).toBe('light')
    expect(barButtons({ onTabs: false, scheme: 'light' })).toBe('dark')
  })

  it('have the page behind them covered; a gesture line and an iPhone do not', () => {
    expect(underButtons({ os: 'android', bottom: 48 })).toBe(48)
    expect(underButtons({ os: 'android', bottom: 24 })).toBe(0)
    expect(underButtons({ os: 'ios', bottom: 48 })).toBe(0)
  })
})
