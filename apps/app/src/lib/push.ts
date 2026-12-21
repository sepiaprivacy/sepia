import { Platform } from 'react-native'
import * as Device from 'expo-device'
import * as Notifications from 'expo-notifications'
import Constants from 'expo-constants'
import { api } from '../api/client'
import { config } from './config'

export type PushResult = 'granted' | 'denied' | 'unsupported'

/**
 * Ask for notification permission, get an Expo push token and register it with POST /api/push-token.
 * Web push needs a service worker and VAPID keys the API does not have yet, so on web we only report "unsupported".
 */
export async function enablePush(): Promise<PushResult> {
  if (Platform.OS === 'web') return 'unsupported'
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', { name: 'Broker Hub', importance: Notifications.AndroidImportance.DEFAULT })
  }
  const current = await Notifications.getPermissionsAsync()
  const status = current.status === 'granted' ? current.status : (await Notifications.requestPermissionsAsync()).status
  if (status !== 'granted') return 'denied'
  if (!Device.isDevice && !config.mock) return 'granted' // simulators have no push token; permission is still useful
  try {
    const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ?? Constants.easConfig?.projectId
    const token = config.mock ? 'ExponentPushToken[mock-device-token]' : (await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined)).data
    await api.pushToken({ token, platform: Platform.OS === 'ios' ? 'ios' : 'android' })
  } catch {
    // Permission is granted; registering the token can be retried on next launch.
  }
  return 'granted'
}

/** Show "Needs you" alerts while the app is open, too. */
export function configureForegroundNotifications() {
  if (Platform.OS === 'web') return
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: true }),
  })
}
