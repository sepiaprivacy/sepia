// "Update the app": a phone keeps an old version for as long as its owner likes, so the API must be able to say that one
// is too old instead of failing in ways it cannot explain. The apps send their version with every call (APP_HEADER).
// Below APP_MIN_VERSION_IOS or _ANDROID every call answers 426 `app_outdated`, and GET /api/app/status says so before
// the person has done anything. The web app sends no header and is never asked.

import { APP_HEADER, type AppStatus } from '@sepia/contracts'
import type { Context, Hono } from 'hono'
import type { Env } from './env.ts'
import type { Vars } from './tenancy.ts'

type Platform = 'ios' | 'android'

/** `ios/1.2.0+34` -> its platform and numbers. Null for anything else: what cannot be read is never locked out. */
export function readAppVersion(header: string | undefined): { platform: Platform; version: number[] } | null {
  const m = header?.match(/^(ios|android)\/(\d{1,6})\.(\d{1,6})(?:\.(\d{1,6}))?(?:\+[\w.]{1,32})?$/)
  return m ? { platform: m[1] as Platform, version: [Number(m[2]), Number(m[3]), Number(m[4] ?? 0)] } : null
}

export function appStatus(env: Pick<Env, 'appMinVersion' | 'appStoreUrl'>, header: string | undefined): AppStatus {
  const app = readAppVersion(header)
  if (!app) return { supported: true, storeUrl: null }
  const min = env.appMinVersion[app.platform]?.split('.').map(Number)
  const i = min ? min.findIndex((n, k) => n !== app.version[k]) : -1
  return { supported: i < 0 || app.version[i]! > min![i]!, storeUrl: env.appStoreUrl[app.platform] }
}

/**
 * How long a screenshot may be kept where it is shown. A browser keeps it for an hour, as it always did. A phone app keeps
 * nothing: what the system caches lies outside the keychain and stays after sign-out.
 */
export const pictureCache = (c: Context): string => (c.req.header(APP_HEADER) ? 'private, no-store' : 'private, max-age=3600')

export function appVersionRoutes(app: Hono<Vars>, env: Env) {
  app.get('/api/app/status', (c) => c.json(appStatus(env, c.req.header(APP_HEADER))))
  app.use('/api/*', async (c, next) => {
    const status = appStatus(env, c.req.header(APP_HEADER))
    if (status.supported) return next()
    return c.json({ error: 'app_outdated', message: 'This version of the app is too old. Update it to continue.', storeUrl: status.storeUrl }, 426)
  })
}
