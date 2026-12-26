// The tap of a button: Apple's on an iPhone, the system's own on Android (the app may not vibrate the phone by itself).

import { expect, it, vi } from 'vitest'

const played = vi.hoisted(() => ({ os: 'ios', list: [] as string[] }))
vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return played.os
    },
  },
}))
vi.mock('expo-haptics', () => {
  const say = (what: string) => async (kind?: string) => void played.list.push(`${what} ${kind ?? ''}`.trim())
  return {
    NotificationFeedbackType: { Success: 'success', Warning: 'warning' },
    AndroidHaptics: { Segment_Tick: 'segment-tick', Confirm: 'confirm', Reject: 'reject' },
    selectionAsync: say('selection'),
    notificationAsync: say('notification'),
    performAndroidHapticsAsync: say('android'),
  }
})
const { haptics } = await import('../src/lib/haptics')

it('uses what belongs to the phone, and nothing in a browser', () => {
  const all = () => {
    played.list = []
    for (const play of Object.values(haptics)) play()
    return played.list
  }
  expect(all()).toEqual(['selection', 'notification success', 'notification warning'])
  played.os = 'android'
  expect(all()).toEqual(['android segment-tick', 'android confirm', 'android reject'])
  played.os = 'web'
  expect(all()).toEqual([])
})
