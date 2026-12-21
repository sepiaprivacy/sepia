import { Platform } from 'react-native'
import * as Haptics from 'expo-haptics'

const native = Platform.OS === 'ios' || Platform.OS === 'android'

/** Haptic feedback on phones; silently nothing on web. */
export const haptics = {
  tap() {
    if (native) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {})
  },
  select() {
    if (native) void Haptics.selectionAsync().catch(() => {})
  },
  success() {
    if (native) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
  },
  warning() {
    if (native) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {})
  },
  heavy() {
    if (native) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {})
  },
}
