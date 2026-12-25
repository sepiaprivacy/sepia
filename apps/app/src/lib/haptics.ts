import { Platform } from 'react-native'
import * as Haptics from 'expo-haptics'

/**
 * Haptic feedback on phones; silently nothing on web. On Android through the system's own touch feedback: it feels like
 * the rest of the phone, stays quiet when the person turned touch feedback off, and needs no permission to vibrate.
 * https://docs.expo.dev/versions/v58.0.0/sdk/haptics/#hapticsperformandroidhapticsasynctype
 */
function play(ios: () => Promise<void>, android: Haptics.AndroidHaptics) {
  if (Platform.OS === 'ios') void ios().catch(() => {})
  else if (Platform.OS === 'android') void Haptics.performAndroidHapticsAsync(android).catch(() => {})
}

export const haptics = {
  tap: () => play(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light), Haptics.AndroidHaptics.Virtual_Key),
  select: () => play(() => Haptics.selectionAsync(), Haptics.AndroidHaptics.Segment_Tick),
  success: () => play(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success), Haptics.AndroidHaptics.Confirm),
  warning: () => play(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning), Haptics.AndroidHaptics.Reject),
  heavy: () => play(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy), Haptics.AndroidHaptics.Long_Press),
}
