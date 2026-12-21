// Sepia, the cartoon cuttlefish: a small, static illustration for onboarding and empty states only. It is not the logo
// (that is the line-drawn mark in components/Logo.tsx), it never moves, and it never appears on the sign-in screens.
// The art comes from packages/brand/docs/SEPIA.md; every pose is a transparent PNG in packages/brand/assets/.

import { Image, View, type ImageSourcePropType, type StyleProp, type ViewStyle } from 'react-native'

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

/** Kept small so it reads as an illustration, not a character on stage. */
const MAX_SIZE = 112

/** Decorative, so hidden from screen readers; screens say what Sepia "says" in their own text. */
export function Sepia({ pose = 'neutral', size = 96, style }: { pose?: SepiaPose; size?: number; style?: StyleProp<ViewStyle> }) {
  const s = Math.min(size, MAX_SIZE)
  return (
    <View style={style} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      <Image source={ART[pose]} style={{ width: s, height: s }} resizeMode="contain" accessible={false} />
    </View>
  )
}
