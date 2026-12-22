// Better Auth for cloud and dev: magic link (sent through the MailDriver, so Mailpit in dev and SES in cloud), the
// Expo plugin, and Google when its credentials are set. Mounted at /api/auth/*. self mode never builds this: there is
// no sign-in.
//
// What a copy of the database must not be enough for:
// - Signing in. A session is accepted only as the cookie value signed with BETTER_AUTH_SECRET, which is not in the
//   database. The bearer plugin stays only for clients that cannot keep cookies, and takes the same signed value: with
//   `requireSignature` it no longer signs a bare token from the session table itself.
// - Using a pending sign-in link. Only a hash of its token is stored.
// - Reading Google's tokens (encrypted with the secret) or where someone signed in from (never stored).

import { expo } from '@better-auth/expo'
import { authSchema, type Db } from '@sepia/db'
import type { MailDriver } from '@sepia/contracts'
import { betterAuth } from 'better-auth'
import { eq } from 'drizzle-orm'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { bearer, magicLink } from 'better-auth/plugins'
import type { Env } from './env.ts'
import { forwardedIp, type Limits } from './limits.ts'
import type { Logger } from './log.ts'

/** Origins the Expo app uses in development (Metro web, Expo Go). Only trusted outside cloud. */
export const EXPO_DEV_ORIGINS = ['http://localhost:8081', 'http://127.0.0.1:8081', 'http://localhost:19006', 'http://localhost:19000', 'exp://']
export const APP_SCHEME = 'sepiaprivacy://'

export function trustedOrigins(env: Env): string[] {
  return [env.appUrl, APP_SCHEME, ...(env.mode === 'cloud' ? [] : EXPO_DEV_ORIGINS)]
}

/** `onUserCreated` gives every new login its own profile (profile id = user id) the moment it signs up. */
export function createAuth(deps: { db: Db; mail: MailDriver; env: Env; log: Logger; limits?: Limits; onUserCreated: (userId: string) => Promise<unknown> }) {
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
    account: { encryptOAuthTokens: true },
    databaseHooks: {
      // Where and on what device someone signed in is not needed for anything, so it is not kept.
      session: { create: { before: async (session) => ({ data: { ...session, ipAddress: null, userAgent: null } }) } },
      user: {
        create: {
          before: async (user, ctx) => {
            if (closed && !allowed(user.email)) return false
            // New accounts per network address per day (limits.ts). Refused like a closed waitlist: no account.
            if (deps.limits && !deps.limits.signUp(forwardedIp(ctx?.request?.headers)).ok) {
              log.warn('sign-up rate limited')
              return false
            }
            return undefined
          },
          after: async (user) => {
            await deps.onUserCreated(user.id)
            log.info('user registered', { userId: user.id })
          },
        },
      },
    },
    ...(google ? { socialProviders: google } : {}),
    plugins: [
      magicLink({
        expiresIn: 15 * 60,
        storeToken: 'hashed',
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
      bearer({ requireSignature: true }),
      expo(),
    ],
  })
}

export type Auth = ReturnType<typeof createAuth>
