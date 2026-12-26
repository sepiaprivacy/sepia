// What a phone reads out, whose card an alert opens, and what a form keeps.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ os: 'ios' }))
vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return state.os
    },
  },
}))
vi.mock('../src/lib/storage', () => ({ kv: {} }))

const { spoken } = await import('../src/lib/speak')
const { relative } = await import('../src/lib/format')
const { profileOf } = await import('../src/lib/alert-target')
const { FIELD_ROOM, revealBy } = await import('../src/lib/keyboard')

describe('VoiceOver reads words, not what is drawn', () => {
  it('spells out short times and drops arrows', () => {
    expect(spoken('due in 7d →')).toBe('due in 7 days')
    expect(spoken('1d ago')).toBe('1 day ago')
    expect(spoken('Agent idle · next run in 2h')).toBe('Agent idle, next run in 2 hours')
    expect(spoken('← Back')).toBe('Back')
    expect(spoken('Sent a deletion request to Truth Now LLC.. Your agent, 8:14 PM')).toBe('Sent a deletion request to Truth Now LLC. Your agent, 8:14 PM')
    expect(spoken('Is this you on Spokeo?. 4m ago')).toBe('Is this you on Spokeo? 4 minutes ago')
  })
  it('leaves names, references and other numbers alone', () => {
    expect(spoken('411.com, req-3a1f000d')).toBe('411.com, req-3a1f000d')
    expect(spoken('SEPIA-7d2h')).toBe('SEPIA-7d2h')
  })
})

it('says an hour and a day, never 60 minutes or 24 hours', () => {
  const now = 1_800_000_000_000
  expect(relative(now + 59.7 * 60_000, now)).toBe('in 1h')
  expect(relative(now + 59.4 * 60_000, now)).toBe('in 59m')
  expect(relative(now - 23.8 * 3_600_000, now)).toBe('1d ago')
})

describe('an alert opens the card of whoever it is about', () => {
  const has = (owner: string | null) => vi.fn(async (p: string | null) => p === owner)
  it('looks in the open profile first and asks nobody else when it is there', async () => {
    const ask = has('child')
    expect(await profileOf('child', [null, 'child', 'parent'], ask)).toBe('child')
    expect(ask).toHaveBeenCalledTimes(1)
  })
  it('finds it under another managed profile, or under one’s own', async () => {
    expect(await profileOf(null, [null, 'child'], has('child'))).toBe('child')
    expect(await profileOf('child', [null, 'child'], has(null))).toBe(null)
  })
  it('says so when it is in none, also when the server cannot be reached', async () => {
    expect(await profileOf(null, ['child'], async () => Promise.reject(new Error('offline')))).toBe(undefined)
  })
})

describe('a field somebody types in', () => {
  const page = { top: 100, height: 300 }
  it('gets room under it for its help line and the button', () => {
    // Its lower edge is right at the keyboard, where the system stops.
    expect(revealBy({ top: 350, height: 50 }, page)).toBe(FIELD_ROOM)
    expect(revealBy({ top: 200, height: 50 }, page)).toBe(0)
  })
  it('never leaves the page at its top, and is brought back when it is above it', () => {
    expect(revealBy({ top: 140, height: 250 }, page)).toBe(8)
    expect(revealBy({ top: 20, height: 50 }, page)).toBeLessThan(0)
  })
})

describe('a form', () => {
  beforeEach(() => {
    vi.resetModules()
    state.os = 'ios'
  })
  it('keeps what was typed while the app is open, and forgets it at sign-out', async () => {
    const { drafts } = await import('../src/lib/drafts')
    drafts.set('details', { birthYear: '1988' })
    expect(drafts.get('details')).toEqual({ birthYear: '1988' })
    drafts.clear()
    expect(drafts.get('details')).toBe(undefined)
  })
  it('keeps nothing in a browser, which may be shared', async () => {
    state.os = 'web'
    const { drafts } = await import('../src/lib/drafts')
    drafts.set('details', { birthYear: '1988' })
    expect(drafts.get('details')).toBe(undefined)
  })
})

describe('the question about alerts', () => {
  it('comes after the first letters are approved, and never to somebody who keeps the audit only', async () => {
    const { stepsFor } = await import('../src/onboarding/state')
    const steps = stepsFor('self')
    expect(steps.indexOf('notifications')).toBe(steps.indexOf('approve') + 1)
    expect(stepsFor('self', true)).not.toContain('notifications')
    expect(stepsFor('dependent')).not.toContain('notifications')
  })
})
