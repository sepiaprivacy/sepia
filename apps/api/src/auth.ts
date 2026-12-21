// Better Auth for cloud and dev: magic link (sent through the MailDriver, so Mailpit in dev and SES in cloud), the
// bearer plugin for the mobile app, the Expo plugin, and Google when its credentials are set. Mounted at /api/auth/*.
// self mode never builds this: there is no sign-in.

import { expo } from '@better-auth/expo'
import { authSchema, type Db } from '@brokerhub/db'
import type { MailDriver } from '@brokerhub/contracts'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { bearer, magicLink } from 'better-auth/plugins'
import type { Env } from './env.ts'
import type { Logger } from './log.ts'

/** Origins the Expo app uses in development (Metro web, Expo Go). Only trusted outside cloud. */
export const EXPO_DEV_ORIGINS = ['http://localhost:8081', 'http://127.0.0.1:8081', 'http://localhost:19006', 'http://localhost:19000', 'exp://']
export const APP_SCHEME = 'brokerhub://'

export function trustedOrigins(env: Env): string[] {
  return [env.appUrl, APP_SCHEME, ...(env.mode === 'cloud' ? [] : EXPO_DEV_ORIGINS)]
}

export function createAuth(deps: { db: Db; mail: MailDriver; env: Env; log: Logger }) {
  const { env, mail, log } = deps
  const google = env.googleClientId && env.googleClientSecret ? { google: { clientId: env.googleClientId, clientSecret: env.googleClientSecret } } : undefined
  return betterAuth({
    appName: 'Broker Hub',
    baseURL: env.publicUrl,
    basePath: '/api/auth',
    secret: env.betterAuthSecret,
    database: drizzleAdapter(deps.db, { provider: 'pg', schema: authSchema }),
    trustedOrigins: trustedOrigins(env),
    emailAndPassword: { enabled: false },
    ...(google ? { socialProviders: google } : {}),
    plugins: [
      magicLink({
        expiresIn: 15 * 60,
        sendMagicLink: async ({ email, url }) => {
          await mail.send({
            from: `Broker Hub <no-reply@${env.mailDomain}>`,
            to: email,
            subject: 'Your Broker Hub sign-in link',
            text: `Sign in to Broker Hub:\n\n${url}\n\nThis link works once and expires in 15 minutes. If you did not ask for it, ignore this email.`,
          })
          log.info('magic link sent')
        },
      }),
      bearer(),
      expo(),
    ],
  })
}

export type Auth = ReturnType<typeof createAuth>
