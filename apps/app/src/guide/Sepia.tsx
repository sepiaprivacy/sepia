// Sepia, the Sepia Privacy guide: a small cuttlefish. Cuttlefish vanish in plain sight, and their ink (sepia) once
// wrote letters, so Sepia makes you disappear and writes your letters. The art comes from docs/SEPIA.md via
// scripts/generate-mascot-agy.py (Nano Banana); every pose is a transparent PNG in packages/brand/assets/.

import { useEffect } from 'react'
import { Image, View, type ImageSourcePropType, type StyleProp, type ViewStyle } from 'react-native'
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withRepeat, withSequence, withSpring, withTiming } from 'react-native-reanimated'

const ART = {
  neutral: require('@sepia/brand/assets/sepia-neutral.png'),
  waving: require('@sepia/brand/assets/sepia-waving.png'),
  writing: require('@sepia/brand/assets/sepia-writing.png'),
  thinking: require('@sepia/brand/assets/sepia-thinking.png'),
  shocked: require('@sepia/brand/assets/sepia-shocked.png'),
  proud: require('@sepia/brand/assets/sepia-proud.png'),
  celebrating: require('@sepia/brand/assets/sepia-celebrating.png'),
  camouflage: require('@sepia/brand/assets/sepia-camouflage.png'),
  shield: require('@sepia/brand/assets/sepia-shield.png'),
  envelope: require('@sepia/brand/assets/sepia-envelope.png'),
  sleeping: require('@sepia/brand/assets/sepia-sleeping.png'),
  determined: require('@sepia/brand/assets/sepia-determined.png'),
  sad: require('@sepia/brand/assets/sepia-sad.png'),
  pointing: require('@sepia/brand/assets/sepia-pointing.png'),
} satisfies Record<string, ImageSourcePropType>

export type SepiaPose = keyof typeof ART

export function SepiaArt({ pose = 'neutral', size = 160 }: { pose?: SepiaPose; size?: number }) {
  return <Image source={ART[pose]} style={{ width: size, height: size }} resizeMode="contain" accessible={false} />
}

/**
 * Sepia with life: pops in on every pose change and breathes gently. Decorative, so hidden from screen readers;
 * screens say what Sepia "says" in their own text.
 */
export function Sepia({ pose = 'neutral', size = 160, style }: { pose?: SepiaPose; size?: number; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion()
  const pop = useSharedValue(1)
  const bob = useSharedValue(0)
  const tilt = useSharedValue(0)

  useEffect(() => {
    if (reduced) return
    pop.value = 0.86
    pop.value = withSpring(1, { damping: 9, stiffness: 180 })
    tilt.value = 0
    if (pose === 'waving') tilt.value = withRepeat(withSequence(withTiming(-4, { duration: 260 }), withTiming(4, { duration: 260 })), 4, true, () => {})
    if (pose === 'shocked') tilt.value = withSequence(withTiming(-3, { duration: 60 }), withRepeat(withTiming(3, { duration: 60 }), 5, true), withTiming(0, { duration: 60 }))
    if (pose === 'celebrating') bob.value = withSequence(withTiming(-14, { duration: 180, easing: Easing.out(Easing.quad) }), withSpring(0, { damping: 6 }))
  }, [pose, reduced, pop, tilt, bob])

  useEffect(() => {
    if (reduced) return
    bob.value = withDelay(400, withRepeat(withTiming(-3, { duration: 1600, easing: Easing.inOut(Easing.sin) }), -1, true))
  }, [reduced, bob])

  const animated = useAnimatedStyle(() => ({
    transform: [{ translateY: bob.value }, { scale: pop.value }, { rotate: `${tilt.value}deg` }],
  }))

  return (
    <View style={style} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      <Animated.View style={animated}>
        <SepiaArt pose={pose} size={size} />
      </Animated.View>
    </View>
  )
}
