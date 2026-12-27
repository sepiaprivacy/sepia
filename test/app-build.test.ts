// The settings of a build for people: it must call the hosted API, never fixtures or a computer on somebody's desk, and
// it must ask for nothing the app does not use.

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const APP = join(import.meta.dirname, '../apps/app')
const { expo } = JSON.parse(readFileSync(join(APP, 'app.json'), 'utf8'))
const eas = JSON.parse(readFileSync(join(APP, 'eas.json'), 'utf8'))
const appConfig = createRequire(import.meta.url)('../apps/app/app.config.js') as (o: { config: typeof expo }) => typeof expo

const build = (env: Record<string, string>) => {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
  return appConfig({ config: expo })
}
afterEach(() => vi.unstubAllEnvs())

describe('app.config.js', () => {
  it('builds without an Expo project, and takes one from the environment', () => {
    expect(build({ EAS_PROJECT_ID: '' }).extra?.eas).toBeUndefined()
    expect(build({ EAS_PROJECT_ID: 'project-1' }).extra.eas).toEqual({ projectId: 'project-1' })
  })

  it('accepts the profiles of eas.json that people get, and nothing that calls a local API or fixtures', () => {
    for (const profile of ['preview', 'production']) {
      const env = { EAS_BUILD_PROFILE: profile, ...eas.build.base.env, ...eas.build[profile].env, EXPO_PUBLIC_API_MOCK: '', EXPO_PUBLIC_SELF_TOKEN: '' }
      expect(() => build(env), profile).not.toThrow()
      expect(() => build({ ...env, EXPO_PUBLIC_API_URL: 'http://localhost:8787' })).toThrow(/EXPO_PUBLIC_API_URL/)
      expect(() => build({ ...env, EXPO_PUBLIC_API_MOCK: '1' })).toThrow(/API_MOCK/)
      expect(() => build({ ...env, EXPO_PUBLIC_MODE: 'self' })).toThrow(/MODE/)
      // Purchases: the store apps' own public keys, and never the stand-in used on a simulator.
      const keys = { EXPO_PUBLIC_REVENUECAT_IOS_KEY: 'appl_x', EXPO_PUBLIC_REVENUECAT_ANDROID_KEY: 'goog_x' }
      expect(() => build({ ...env, ...keys, EXPO_PUBLIC_REVENUECAT_PROXY: '' })).not.toThrow()
      expect(() => build({ ...env, EXPO_PUBLIC_REVENUECAT_PROXY: 'http://localhost:8799' })).toThrow(/PROXY/)
      expect(() => build({ ...env, ...keys, EXPO_PUBLIC_REVENUECAT_PROXY: '', EXPO_PUBLIC_REVENUECAT_IOS_KEY: 'test_x' })).toThrow(/IOS_KEY must be/)
      expect(() => build({ ...env, ...keys, EXPO_PUBLIC_REVENUECAT_PROXY: '', EXPO_PUBLIC_REVENUECAT_IOS_KEY: 'appl_x', EXPO_PUBLIC_REVENUECAT_ANDROID_KEY: 'appl_x' })).toThrow(/ANDROID_KEY must be/)
      vi.unstubAllEnvs()
    }
  })
})

describe('the web’s store key', () => {
  it('has to be of the Stripe app, and a sandbox key stops a build for people unless it is a staging one', () => {
    const web = (key: string, env: Record<string, string> = {}) => () => build({ EXPO_PUBLIC_REVENUECAT_WEB_KEY: key, NODE_ENV: 'production', EXPO_PUBLIC_REVENUECAT_WEB_SANDBOX: '', ...env })
    expect(web('')).not.toThrow()
    expect(web('strp_live')).not.toThrow()
    expect(web('rcb_x')).toThrow(/starts with strp_/)
    expect(web('strp_sb_x')).toThrow(/sandbox key: nobody would be charged/)
    expect(web('strp_sb_x', { NODE_ENV: 'development' })).not.toThrow()
    expect(web('strp_sb_x', { EXPO_PUBLIC_REVENUECAT_WEB_SANDBOX: '1' })).not.toThrow()
    // The deploy builds with neither: the workflow and the image never name the switch.
    for (const f of ['.github/workflows/deploy.yml', 'deploy/Dockerfile.web']) expect(readFileSync(join(import.meta.dirname, '..', f), 'utf8')).not.toContain('WEB_SANDBOX')
  })
})

describe('eas.json', () => {
  it('has the three profiles, counts builds on EAS, and holds no account', () => {
    expect(Object.keys(eas.build)).toEqual(['base', 'development', 'preview', 'production'])
    expect(eas.cli.appVersionSource).toBe('remote')
    for (const p of ['development', 'preview', 'production']) expect(eas.build[p].environment).toBe(p)
    expect(eas.build.preview.autoIncrement && eas.build.production.autoIncrement).toBe(true)
    // Build numbers live on EAS: one in app.json would be ignored there and read as the truth here.
    expect(expo.ios.buildNumber ?? expo.android.versionCode).toBeUndefined()
    expect(JSON.stringify(eas)).not.toMatch(/appleId|ascAppId|appleTeamId|serviceAccountKeyPath|appl_|goog_/)
  })
})
