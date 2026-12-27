import { useReducedMotion } from 'react-native-reanimated'

/**
 * For every `entering` and `exiting`: the animation, or none at all for somebody who turned animations off. Reanimated
 * mounts a view that enters at opacity 0 and leaves it to the animation to show it. With animations off, that animation
 * is over at once, now and then before the view is there, and the view stayed invisible: on Android the place, the law and the
 * city in setup were simply missing. A shorter fade is no way out.
 */
export function useMotion(): <T>(animation: T) => T | undefined {
  const still = useReducedMotion()
  return (animation) => (still ? undefined : animation)
}
