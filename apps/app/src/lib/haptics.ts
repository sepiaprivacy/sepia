import { Platform } from 'react-native'
import * as Haptics from 'expo-haptics'

const native = Platform.OS === 'ios' || Platform.OS === 'android'

/**
 * Haptic feedback on phones; silently nothing on web. Used sparingly: `select` when a value changes under the finger (a
 * switch, a tick, a filter), `success` when something was sent or saved, `warning` when it was not. Never for a plain press
 * or for going to another page.
 */
export const haptics = {
  select() {
    if (native) void Haptics.selectionAsync().catch(() => {})
  },
  success() {
    if (native) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
  },
  warning() {
    if (native) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {})
  },
}
