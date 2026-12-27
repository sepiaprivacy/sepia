// With animations turned off nothing may enter or leave with one: on Android a part of the page then stayed invisible.
// test/motion.test.ts looks at every place in the app that does.

import { expect, it, vi } from 'vitest'

const phone = vi.hoisted(() => ({ still: false }))
vi.mock('react-native-reanimated', () => ({ useReducedMotion: () => phone.still }))
const { useMotion } = await import('../src/lib/motion')

it('gives the animation, and none at all with animations off', () => {
  expect(useMotion()('fade')).toBe('fade')
  phone.still = true
  expect(useMotion()('fade')).toBeUndefined()
})
