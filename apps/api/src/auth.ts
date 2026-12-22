// Better Auth for cloud and dev: magic link (sent through the MailDriver, so Mailpit in dev and SES in cloud), the
// bearer plugin for the mobile app, the Expo plugin, and Google when its credentials are set. Mounted at /api/auth/*.
// self mode never builds this: there is no sign-in.

import { expo } from '@better-auth/expo'
import { authSchema, type Db } from '@sepia/db'
import type { MailDriver } from '@sepia/contracts'
import { betterAuth } from 'better-auth'
import { eq } from 'drizzle-orm'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { bearer, magicLink } from 'better-auth/plugins'
import type { Env } from './env.ts'
import type { Logger } from './log.ts'

/** Origins the Expo app uses in development (Metro web, Expo Go). Only trusted outside cloud. */
export const EXPO_DEV_ORIGINS = ['http://localhost:8081', 'http://127.0.0.1:8081', 'http://localhost:19006', 'http://localhost:19000', 'exp://']
export const APP_SCHEME = 'sepiaprivacy://'

export function trustedOrigins(env: Env): string[] {
  return [env.appUrl, APP_SCHEME, ...(env.mode === 'cloud' ? [] : EXPO_DEV_ORIGINS)]
}

/** `onUserCreated` gives every new login its own profile (profile id = user id) the moment it signs up. */
export function createAuth(deps: {
  db: Db
  mail: MailDriver
  env: Env
  log: Logger
  onUserCreated: (userId: string) => Promise<unknown>
  /** Every new session (a sign-in on some device). Errors are logged, never thrown: they must not block signing in. */
  onSessionCreated?: (session: { id: string; userId: string; userAgent?: string | null | undefined; ipAddress?: string | null | undefined }) => Promise<unknown>
}) {
  const { env, mail, log } = deps
  const google = env.googleClientId && env.googleClientSecret ? { google: { clientId: env.googleClientId, clientSecret: env.googleClientSecret } } : undefined
  // WAITLIST_MODE=on: existing accounts sign in as usual; no new account is created by any method, and an address
  // without an account gets no sign-in email (the response is the same, so it reveals nothing). waitlist.ts.
  // WAITLIST_ALLOW lists the addresses or domains that may still sign up while it is on.
  const closed = env.waitlistMode === 'on'
  const allowed = (email: string) => {
    const e = email.trim().toLowerCase()
    return env.waitlistAllow.some((a) => (a.includes('@') ? a === e : e.endsWith(`@${a}`)))
  }
  const hasAccount = async (email: string) => {
    const [row] = await deps.db.select({ id: authSchema.user.id }).from(authSchema.user).where(eq(authSchema.user.email, email.trim().toLowerCase()))
    return !!row
  }
  return betterAuth({
    appName: 'Sepia',
    baseURL: env.publicUrl,
    basePath: '/api/auth',
    secret: env.betterAuthSecret,
    database: drizzleAdapter(deps.db, { provider: 'pg', schema: authSchema }),
    trustedOrigins: trustedOrigins(env),
    emailAndPassword: { enabled: false },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => (closed && !allowed(user.email) ? false : undefined),
          after: async (user) => {
            await deps.onUserCreated(user.id)
            log.info('user registered', { userId: user.id })
          },
        },
      },
      session: {
        create: {
          after: async (session) => {
            await deps.onSessionCreated?.({ id: session.id, userId: session.userId, userAgent: session.userAgent, ipAddress: session.ipAddress }).catch((err) => log.warn('sign-in notice failed', { err }))
          },
        },
      },
    },
    ...(google ? { socialProviders: google } : {}),
    plugins: [
      magicLink({
        expiresIn: 15 * 60,
        disableSignUp: closed && env.waitlistAllow.length === 0,
        sendMagicLink: async ({ email, url }) => {
          if (closed && !allowed(email) && !(await hasAccount(email))) {
            log.info('magic link not sent: waitlist mode and no account')
            return
          }
          await mail.send({
            from: `Sepia Privacy <no-reply@${env.notifyDomain}>`,
            to: email,
            subject: 'Your Sepia sign-in link',
            text: `Sign in to Sepia:\n\n${url}\n\nThis link works once and expires in 15 minutes. If you did not ask for it, ignore this email.`,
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
