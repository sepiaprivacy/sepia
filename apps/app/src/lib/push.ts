import { Platform } from 'react-native'
import * as Device from 'expo-device'
import * as Notifications from 'expo-notifications'
import Constants from 'expo-constants'
import { api } from '../api/client'
import { config } from './config'

export type PushResult = 'granted' | 'denied' | 'unsupported'

/** Get this device's Expo push token and register it with POST /api/push-token, for whoever is signed in now. */
async function registerDevice(): Promise<void> {
  if (!Device.isDevice && !config.mock) return // simulators have no push token
  const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ?? Constants.easConfig?.projectId
  const token = config.mock ? 'ExponentPushToken[mock-device-token]' : (await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined)).data
  await api.pushToken({ token, platform: Platform.OS === 'ios' ? 'ios' : 'android' })
}

/**
 * Register this device again, without asking anything, when notifications are already allowed. Called on every
 * launch and after every sign-in (auth/session.tsx): the server ties a device to the sign-in that registered it and
 * forgets it on sign-out, so a new sign-in has to register it afresh, and a different person signing in on the same
 * phone takes it over. Does nothing when permission was never given: only the person can give it (enablePush).
 */
export async function registerPushIfGranted(): Promise<void> {
  if (Platform.OS === 'web') return
  try {
    if ((await Notifications.getPermissionsAsync()).status !== 'granted') return
    await registerDevice()
  } catch {
    // Tried again on the next launch or sign-in.
  }
}

/**
 * Ask for notification permission, get an Expo push token and register it with POST /api/push-token.
 * Web push needs a service worker and VAPID keys the API does not have yet, so on web we only report "unsupported".
 */
export async function enablePush(): Promise<PushResult> {
  if (Platform.OS === 'web') return 'unsupported'
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', { name: 'Sepia', importance: Notifications.AndroidImportance.DEFAULT })
  }
  const current = await Notifications.getPermissionsAsync()
  const status = current.status === 'granted' ? current.status : (await Notifications.requestPermissionsAsync()).status
  if (status !== 'granted') return 'denied'
  try {
    await registerDevice()
  } catch {
    // Permission is granted; the token is registered on the next launch (registerPushIfGranted).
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
