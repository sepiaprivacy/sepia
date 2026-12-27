import { Platform } from 'react-native'
import * as Haptics from 'expo-haptics'

/**
 * On Android through the system's own touch feedback: it feels like the rest of the phone, stays quiet when the person
 * turned touch feedback off, and needs no permission to vibrate.
 * https://docs.expo.dev/versions/v58.0.0/sdk/haptics/#hapticsperformandroidhapticsasynctype
 */
function play(ios: () => Promise<void>, android: Haptics.AndroidHaptics) {
  if (Platform.OS === 'ios') void ios().catch(() => {})
  else if (Platform.OS === 'android') void Haptics.performAndroidHapticsAsync(android).catch(() => {})
}

/**
 * Haptic feedback on phones; silently nothing on web. Used sparingly: `select` when a value changes under the finger (a
 * switch, a tick, a filter), `success` when something was sent or saved, `warning` when it was not. Never for a plain press
 * or for going to another page.
 */
export const haptics = {
  select: () => play(() => Haptics.selectionAsync(), Haptics.AndroidHaptics.Segment_Tick),
  success: () => play(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success), Haptics.AndroidHaptics.Confirm),
  warning: () => play(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning), Haptics.AndroidHaptics.Reject),
}
