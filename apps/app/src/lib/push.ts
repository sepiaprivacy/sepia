import { Platform } from 'react-native'
import * as Device from 'expo-device'
import * as Notifications from 'expo-notifications'
import Constants from 'expo-constants'
import { api } from '../api/client'
import { config } from './config'
import { kv } from './storage'

/** failed: permission was given but the phone could not be registered for alerts (shown, never hidden). */
export type PushResult = 'granted' | 'denied' | 'unsupported' | 'failed'

const TOKEN_KEY = 'sepia.pushToken'

/**
 * Ask for notification permission, get an Expo push token and register it with POST /api/push-token. The phone is
 * registered to the signed-in account, so it hears about every profile that account manages.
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
  if (!Device.isDevice && !config.mock) return 'granted' // simulators have no push token; permission is still useful
  return (await registerPushToken()) ? 'granted' : 'failed'
}

/** Get this phone's token and hand it to the API, for whoever is signed in now. Returns false when either step fails. */
async function registerPushToken(): Promise<boolean> {
  try {
    const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ?? Constants.easConfig?.projectId
    const token = config.mock ? 'ExponentPushToken[mock-device-token]' : (await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined)).data
    await api.pushToken({ token, platform: Platform.OS === 'ios' ? 'ios' : 'android' })
    await kv.set(TOKEN_KEY, token)
    return true
  } catch {
    return false
  }
}

/**
 * Register this phone again, without asking anything, when notifications are already allowed. Called on every launch
 * and after every sign-in (auth/session.tsx): the server ties a device to the sign-in that registered it and forgets
 * it on sign-out, so a new sign-in has to register it afresh, and a different person signing in on the same phone
 * takes it over. A token can change, and a registration that failed once is tried again here. Does nothing when
 * permission was never given: only the person can give it (enablePush).
 */
export async function registerPushIfGranted(): Promise<void> {
  if (Platform.OS === 'web' || (!Device.isDevice && !config.mock)) return
  try {
    if ((await Notifications.getPermissionsAsync()).status === 'granted') await registerPushToken()
  } catch {
    // tried again on the next launch or sign-in
  }
}
/** The same, under the name the launch code uses. */
export const refreshPush = registerPushIfGranted

/** On sign-out: this phone stops getting alerts for the account that is leaving it. */
export async function forgetPush(): Promise<void> {
  if (Platform.OS === 'web') return
  const token = await kv.get<string>(TOKEN_KEY)
  if (!token) return
  await kv.remove(TOKEN_KEY)
  await api.removePushToken(token).catch(() => {})
}

/** Show "Needs you" alerts while the app is open, too. */
export function configureForegroundNotifications() {
  if (Platform.OS === 'web') return
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: true }),
  })
}
