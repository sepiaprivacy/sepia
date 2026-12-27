import type { ReactNode } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated'
import { NATIVE } from '../lib/platform'

/**
 * Words that come up in a short fade, with nothing else moving; at once with reduced motion. In a browser it is a plain
 * CSS animation of the opacity: Reanimated hides what it brings in until its first frame, and what is hidden cannot take
 * the focus, so a field that should be ready to type in was not.
 */
export function Fade({ children, delay = 0, duration = 320, style }: { children: ReactNode; delay?: number; duration?: number; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion()
  if (NATIVE) {
    return (
      <Animated.View entering={reduced ? undefined : FadeIn.delay(delay).duration(duration)} style={style}>
        {children}
      </Animated.View>
    )
  }
  const css = reduced ? null : ({ animationKeyframes: [{ from: { opacity: 0 }, to: { opacity: 1 } }], animationDuration: `${duration}ms`, animationDelay: `${delay}ms`, animationFillMode: 'backwards', animationTimingFunction: 'ease-out' } as unknown as ViewStyle)
  return <View style={[css, style]}>{children}</View>
}
