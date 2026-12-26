// What the Android app is allowed to do on somebody's phone, and what it leaves behind. Read from the settings the
// project is generated from; .github/workflows/mobile.yml looks at the built app again (apps/app/scripts/check-apk.mjs).

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { color } from '../packages/brand/src/index.ts'
import { PUSH_CHANNEL } from '../packages/contracts/src/index.ts'

const APP = join(import.meta.dirname, '../apps/app')
const require = createRequire(import.meta.url)
const json = (path: string) => JSON.parse(readFileSync(join(APP, path), 'utf8'))
const { expo } = json('app.json')
const kept = json('scripts/android-permissions.json') as Record<string, string>
const android = require('../apps/app/plugins/android.js') as {
  setApplication(app: { $: Record<string, string>; 'meta-data'?: { $: Record<string, string> }[] }, apiUrl?: string): void
  isLocalApi(url?: string): boolean
  ACCENT: { day: string; night: string }
  FILES: Record<string, string>
}
const settings = (name: string) => (expo.plugins as (string | [string, Record<string, unknown>])[]).find((p) => (Array.isArray(p) ? p[0] : p) === name)
afterEach(() => vi.unstubAllEnvs())

const application = (apiUrl?: string) => {
  const app: Parameters<typeof android.setApplication>[0] = { $: {} }
  android.setApplication(app, apiUrl)
  return app
}

describe('permissions', () => {
  it('each one that stays has a reason, and none is both kept and blocked', () => {
    for (const [name, reason] of Object.entries(kept)) expect(reason.length, name).toBeGreaterThan(20)
    expect(expo.android.blockedPermissions.filter((p: string) => p in kept)).toEqual([])
    for (const p of expo.android.permissions) expect(kept).toHaveProperty([p])
  })

  it('blocks what a library brings along and the app has no use for', () => {
    for (const p of ['android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE', 'android.permission.RECEIVE_BOOT_COMPLETED', 'com.google.android.gms.permission.AD_ID']) expect(expo.android.blockedPermissions).toContain(p)
  })

  it('every native module’s own list is either kept or blocked', () => {
    const { dependencies } = json('package.json') as { dependencies: Record<string, string> }
    for (const name of Object.keys(dependencies)) {
      const manifest = join(APP, 'node_modules', name, 'android/src/main/AndroidManifest.xml')
      if (!existsSync(manifest)) continue
      for (const [, p] of readFileSync(manifest, 'utf8').matchAll(/<uses-permission[^>]*android:name="([^"]+)"/g)) expect(p! in kept || expo.android.blockedPermissions.includes(p), `${name}: ${p}`).toBe(true)
    }
  })
})

describe('what is on the phone stays on it', () => {
  it('no backup, no copy to the next phone, and our rules instead of the ones that would copy the rest', () => {
    expect(expo.android.allowBackup).toBe(false)
    expect(settings('expo-secure-store')).toEqual(['expo-secure-store', expect.objectContaining({ configureAndroidBackup: false })])
    expect(application().$).toMatchObject({ 'android:fullBackupContent': '@xml/sepia_backup_rules', 'android:dataExtractionRules': '@xml/sepia_data_extraction_rules' })
    const rules = android.FILES['sepia_data_extraction_rules.xml']!
    for (const part of ['cloud-backup', 'device-transfer']) {
      const inside = rules.match(new RegExp(`<${part}>([\\s\\S]*)</${part}>`))![1]!
      for (const domain of ['root', 'sharedpref', 'database', 'external']) expect(inside).toContain(`<exclude domain="${domain}" path="."/>`)
    }
    expect(Object.values(android.FILES).join('')).not.toContain('<include')
  })

  it('unencrypted calls only for an API on this computer, which no app for people may use', () => {
    expect(application('https://api.sepiaprivacy.com').$['android:usesCleartextTraffic']).toBe('false')
    expect(application(undefined).$['android:usesCleartextTraffic']).toBe('false')
    expect(application('http://localhost:8797').$['android:usesCleartextTraffic']).toBe('true')
    for (const url of ['http://api.sepiaprivacy.com', 'http://localhost.example.com', 'http://192.168.1.20:8787']) expect(android.isLocalApi(url), url).toBe(false)
  })

  it('Google hears of the phone only once alerts are turned on', () => {
    expect(application()['meta-data']).toEqual([{ $: { 'android:name': 'firebase_messaging_auto_init_enabled', 'android:value': 'false' } }])
  })
})

describe('alerts', () => {
  it('are offered only in a build that has Firebase’s settings', () => {
    const appConfig = require('../apps/app/app.config.js') as (o: { config: typeof expo }) => typeof expo
    vi.stubEnv('GOOGLE_SERVICES_JSON', '')
    expect(appConfig({ config: expo }).extra?.androidAlerts).toBeUndefined()
    expect(appConfig({ config: expo }).android.googleServicesFile).toBeUndefined()
    vi.stubEnv('GOOGLE_SERVICES_JSON', '/tmp/google-services.json')
    vi.stubEnv('EAS_PROJECT_ID', 'project-1')
    expect(appConfig({ config: expo })).toMatchObject({ extra: { androidAlerts: true, eas: { projectId: 'project-1' } }, android: { googleServicesFile: '/tmp/google-services.json', package: expo.android.package } })
  })

  it('have an icon of one colour and go to the channel the app makes', () => {
    const [, options] = settings('expo-notifications') as [string, { icon: string; defaultChannel: string }]
    expect(options.defaultChannel).toBe(PUSH_CHANNEL)
    expect(existsSync(join(APP, options.icon))).toBe(true)
  })
})

describe('looks', () => {
  it('has a themed icon, our accent for the text cursor, and takes the back gesture', () => {
    expect(existsSync(join(APP, expo.android.adaptiveIcon.monochromeImage))).toBe(true)
    expect(android.ACCENT).toEqual({ day: color.sepia, night: color.sepiaOnInk })
    expect(expo.android.predictiveBackGestureEnabled).toBe(true)
    // Three-button phones: our tab bar shows behind the buttons (src/lib/bars.ts draws them to fit).
    expect(settings('expo-navigation-bar')).toEqual(['expo-navigation-bar', { enforceContrast: false }])
  })
})
