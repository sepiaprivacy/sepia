// Registering the device for notifications without a tap: on every launch and after every sign-in, and only when
// the person already allowed notifications. The Expo modules are replaced: no device is needed.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ os: 'ios', permission: 'granted', isDevice: true, registered: [] as unknown[], asked: 0, failApi: false }))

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
vi.mock('expo-constants', () => ({ default: { expoConfig: { extra: { eas: { projectId: 'project-1' } } } } }))
vi.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 3 },
  setNotificationChannelAsync: async () => {},
  setNotificationHandler: () => {},
  getPermissionsAsync: async () => ({ status: state.permission }),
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
  },
}))
vi.mock('../src/lib/config', () => ({ config: { mock: false } }))
// The token is remembered on the device so sign-out can remove it; the device's storage is replaced too.
vi.mock('../src/lib/storage', () => ({ kv: { get: async () => null, set: async () => {}, remove: async () => {} } }))

import { registerPushIfGranted } from '../src/lib/push'

describe('registerPushIfGranted', () => {
  beforeEach(() => {
    Object.assign(state, { os: 'ios', permission: 'granted', isDevice: true, registered: [], asked: 0, failApi: false })
  })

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
    state.failApi = true
    await expect(registerPushIfGranted()).resolves.toBeUndefined()
  })
})
