import { Platform } from 'react-native'
import * as Device from 'expo-device'
import * as Notifications from 'expo-notifications'
import Constants from 'expo-constants'
import { PUSH_CHANNEL, PUSH_RESULT_TEXT, PUSH_RESULTS_CHANNEL } from '@sepia/contracts'
import { api } from '../api/client'
import { config } from './config'
import { kv } from './storage'

/** failed: permission was given but the phone could not be registered for alerts (shown, never hidden). */
export type PushResult = 'granted' | 'denied' | 'unsupported' | 'failed'

const TOKEN_KEY = 'sepia.pushToken'
/** Alerts turned off for this phone in Settings, while the system's permission is still there. */
const TURNED_OFF = 'sepia.pushOff'
/**
 * Android: turned on here by the person. Before Android 13 every app may show alerts from the start, so the system's
 * permission says nothing about what they chose. https://developer.android.com/develop/ui/views/notifications/notification-permission
 */
const TURNED_ON = 'sepia.pushOn'

const extra = () => Constants.expoConfig?.extra as { eas?: { projectId?: string }; androidAlerts?: boolean } | undefined
const projectId = (): string | undefined => extra()?.eas?.projectId ?? Constants.easConfig?.projectId

/**
 * Can this app get alerts at all? Not on the web, and not in a build without an Expo project (app.config.js): Expo hands
 * out push tokens per project. An Android build also needs Firebase's settings, or the phone cannot be registered. Then no
 * screen offers alerts, and nobody is asked for a permission that leads nowhere.
 */
export const pushAvailable = (): boolean => Platform.OS !== 'web' && (config.mock || (!!projectId() && (Platform.OS !== 'android' || !!extra()?.androidAlerts)))

/** on: allowed and not turned off here. blocked: refused, and only the phone's settings can change that. */
export type PushStatus = 'unavailable' | 'on' | 'off' | 'blocked'

export async function pushStatus(): Promise<PushStatus> {
  if (!pushAvailable()) return 'unavailable'
  const p = await Notifications.getPermissionsAsync()
  if (p.status === 'granted') return (await kv.get<boolean>(TURNED_OFF)) || (Platform.OS === 'android' && !(await kv.get<boolean>(TURNED_ON))) ? 'off' : 'on'
  return p.canAskAgain === false ? 'blocked' : 'off'
}

/** Turned off in Settings: the server forgets this phone, and starting the app does not register it again. */
export async function disablePush(): Promise<void> {
  await kv.set(TURNED_OFF, true)
  await forgetPush()
}

/**
 * Ask for notification permission, get an Expo push token and register it with POST /api/push-token. The phone is
 * registered to the signed-in account, so it hears about every profile that account manages.
 * Web push needs a service worker and VAPID keys the API does not have yet, so on web we only report "unsupported".
 */
export async function enablePush(): Promise<PushResult> {
  if (!pushAvailable()) return 'unsupported'
  // Android 13 asks nobody anything before the app has a channel, so it comes first.
  await makeChannel()
  const current = await Notifications.getPermissionsAsync()
  const status = current.status === 'granted' ? current.status : (await Notifications.requestPermissionsAsync()).status
  if (status !== 'granted') return 'denied'
  await kv.remove(TURNED_OFF)
  if (Platform.OS === 'android') await kv.set(TURNED_ON, true)
  if (!Device.isDevice && !config.mock) return 'granted' // simulators have no push token; permission is still useful
  return (await registerPushToken()) ? 'granted' : 'failed'
}

/**
 * Android files every alert under a channel, which people find by its name in the phone's settings. The API names one of these
 * (apps/api/src/push.ts); without it an alert lands under "Miscellaneous". Making it again changes nothing.
 */
async function makeChannel(): Promise<void> {
  if (Platform.OS !== 'android') return
  await Notifications.setNotificationChannelAsync(PUSH_CHANNEL, { name: 'Something needs you', importance: Notifications.AndroidImportance.DEFAULT })
  await Notifications.setNotificationChannelAsync(PUSH_RESULTS_CHANNEL, { name: 'Results', importance: Notifications.AndroidImportance.DEFAULT })
}

/** Get this phone's token and hand it to the API, for whoever is signed in now. Returns false when either step fails. */
async function registerPushToken(): Promise<boolean> {
  try {
    await makeChannel()
    const token = config.mock ? 'ExponentPushToken[mock-device-token]' : (await Notifications.getExpoPushTokenAsync({ projectId: projectId()! })).data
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
  if (!pushAvailable() || (!Device.isDevice && !config.mock)) return
  try {
    if ((await pushStatus()) === 'on') await registerPushToken()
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

/** The page an alert is about. Its data came through three companies' servers, so only an id of the usual form is used. */
export function alertPath(data: Record<string, unknown> | null | undefined, body?: string | null): string {
  const id = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,64}$/.test(v)
  if (id(data?.taskId)) return `/task/${data!.taskId}`
  if (id(data?.ref)) return `/request/${data!.ref}`
  // A result is told in one fixed sentence and carries nothing: what there is to see is on the progress page.
  return body === PUSH_RESULT_TEXT ? '/progress' : '/'
}

/** Show "Needs you" alerts while the app is open, too. */
export function configureForegroundNotifications() {
  if (Platform.OS === 'web') return
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: true }),
  })
}
