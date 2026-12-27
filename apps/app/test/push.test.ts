// Registering the device for notifications without a tap: on every launch and after every sign-in, and only when
// the person already allowed notifications. The Expo modules are replaced: no device is needed.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ os: 'ios', permission: 'granted', isDevice: true, registered: [] as unknown[], asked: 0, failApi: false, projectId: 'project-1' as string | undefined, androidAlerts: true, canAskAgain: true, kept: new Map<string, unknown>(), removed: [] as string[], channels: [] as string[] }))

vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return state.os
    },
  },
}))
vi.mock('expo-device', () => ({
  get isDevice() {
    return state.isDevice
  },
}))
vi.mock('expo-constants', () => ({
  default: {
    get expoConfig() {
      return { extra: { ...(state.projectId ? { eas: { projectId: state.projectId } } : {}), ...(state.androidAlerts ? { androidAlerts: true } : {}) } }
    },
  },
}))
vi.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 3 },
  setNotificationChannelAsync: async (id: string) => void state.channels.push(id),
  setNotificationHandler: () => {},
  getPermissionsAsync: async () => ({ status: state.permission, canAskAgain: state.canAskAgain }),
  requestPermissionsAsync: async () => {
    state.asked++
    return { status: state.permission }
  },
  getExpoPushTokenAsync: async () => ({ data: 'ExponentPushToken[this-phone]' }),
}))
vi.mock('../src/api/client', () => ({
  api: {
    pushToken: async (body: unknown) => {
      if (state.failApi) throw new Error('offline')
      state.registered.push(body)
    },
    removePushToken: async (token: string) => void state.removed.push(token),
  },
}))
vi.mock('../src/lib/config', () => ({ config: { mock: false } }))
// The token is remembered on the device so sign-out can remove it; the device's storage is replaced too.
vi.mock('../src/lib/storage', () => ({ kv: { get: async (k: string) => state.kept.get(k) ?? null, set: async (k: string, v: unknown) => void state.kept.set(k, v), remove: async (k: string) => void state.kept.delete(k) } }))

import { PUSH_CHANNEL, PUSH_RESULTS_CHANNEL } from '@sepia/contracts'
import { alertPath, disablePush, enablePush, pushAvailable, pushStatus, registerPushIfGranted } from '../src/lib/push'

beforeEach(() => {
  Object.assign(state, { os: 'ios', permission: 'granted', isDevice: true, registered: [], asked: 0, failApi: false, projectId: 'project-1', androidAlerts: true, canAskAgain: true, kept: new Map(), removed: [], channels: [] })
})

describe('registerPushIfGranted', () => {

  it('registers this device when notifications are already allowed, without asking anything', async () => {
    await registerPushIfGranted()
    expect(state.registered).toEqual([{ token: 'ExponentPushToken[this-phone]', platform: 'ios' }])
    expect(state.asked).toBe(0)
  })

  it('does nothing, and shows no permission prompt, when the person never allowed notifications', async () => {
    for (const permission of ['undetermined', 'denied']) {
      state.permission = permission
      await registerPushIfGranted()
    }
    expect(state.registered).toEqual([])
    expect(state.asked).toBe(0)
  })

  it('does nothing in a browser or a simulator, and never throws when the API cannot be reached', async () => {
    state.os = 'web'
    await registerPushIfGranted()
    state.os = 'android'
    state.isDevice = false
    await registerPushIfGranted()
    expect(state.registered).toEqual([])
    state.isDevice = true
    state.kept.set('sepia.pushOn', true)
    state.failApi = true
    await expect(registerPushIfGranted()).resolves.toBeUndefined()
  })
})

describe('alerts in a build without an Expo project', () => {
  it('stay off quietly: not offered, not asked for, not registered', async () => {
    state.projectId = undefined
    expect(pushAvailable()).toBe(false)
    expect(await pushStatus()).toBe('unavailable')
    expect(await enablePush()).toBe('unsupported')
    await registerPushIfGranted()
    expect(state.asked).toBe(0)
    expect(state.registered).toEqual([])
  })
})

describe('alerts on Android', () => {
  beforeEach(() => void (state.os = 'android'))

  it('are not offered in a build without Firebase’s settings: the phone could not be registered', async () => {
    state.androidAlerts = false
    expect(pushAvailable()).toBe(false)
    expect(await enablePush()).toBe('unsupported')
    expect(state.asked).toBe(0)
    state.os = 'ios'
    expect(pushAvailable()).toBe(true)
  })

  it('wait for the person, also where the system allows them from the start (before Android 13)', async () => {
    expect(await pushStatus()).toBe('off')
    await registerPushIfGranted()
    expect(state.registered).toEqual([])
    expect(await enablePush()).toBe('granted')
    expect(await pushStatus()).toBe('on')
    expect(state.registered).toEqual([{ token: 'ExponentPushToken[this-phone]', platform: 'android' }])
  })

  it('have their channel before the question is asked, and again at every registration', async () => {
    state.permission = 'denied'
    await enablePush()
    expect(state.channels).toEqual([PUSH_CHANNEL, PUSH_RESULTS_CHANNEL])
    state.permission = 'granted'
    await enablePush()
    state.channels = []
    await registerPushIfGranted()
    expect(state.channels).toEqual([PUSH_CHANNEL, PUSH_RESULTS_CHANNEL])
  })
})

describe('turning alerts off for this phone', () => {
  it('tells the server, and starting the app again does not turn them back on', async () => {
    expect(await enablePush()).toBe('granted')
    expect(await pushStatus()).toBe('on')
    await disablePush()
    expect(state.removed).toEqual(['ExponentPushToken[this-phone]'])
    expect(await pushStatus()).toBe('off')
    state.registered = []
    await registerPushIfGranted()
    expect(state.registered).toEqual([])
    // Only the person turns them on again.
    expect(await enablePush()).toBe('granted')
    expect(await pushStatus()).toBe('on')
    expect(state.registered).toHaveLength(1)
  })

  it('knows when only the phone’s settings can help', async () => {
    state.permission = 'denied'
    expect(await pushStatus()).toBe('off')
    state.canAskAgain = false
    expect(await pushStatus()).toBe('blocked')
  })
})

describe('the page an alert opens', () => {
  it('is the card, else the request, else the start', () => {
    expect(alertPath({ taskId: 'a1b2-c3', ref: 'req-1a2b3c4d' })).toBe('/task/a1b2-c3')
    expect(alertPath({ taskId: null, ref: 'req-1a2b3c4d' })).toBe('/request/req-1a2b3c4d')
    expect(alertPath(undefined, 'There is a result to see.')).toBe('/progress')
    expect(alertPath({}, 'Something in your account needs you.')).toBe('/')
    expect(alertPath(undefined)).toBe('/')
  })

  it('is never made from anything but an id', () => {
    for (const taskId of ['../settings', 'x?next=/delete-account', 'https://example.com', '', 7]) expect(alertPath({ taskId })).toBe('/')
  })
})
