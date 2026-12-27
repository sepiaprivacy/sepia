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
import type { MailDriver, OutboundMail } from '@sepia/contracts'
import { betterAuth } from 'better-auth'
import { eq } from 'drizzle-orm'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError } from 'better-auth/api'
import { bearer, magicLink } from 'better-auth/plugins'
import type { Env } from './env.ts'
import { forwardedIp, type Limits } from './limits.ts'
import { describeDevice, ipHint } from './device.ts'
import type { Logger } from './log.ts'
import { aboutOneAddress } from './mail-watch.ts'
import { accountMail } from './notice-email.ts'
import { isReviewLogin } from './review-ids.ts'
import { REVIEW_PATH, reviewPlugin, type ReviewSignIn } from './review.ts'

/** Origins the Expo app uses in development (Metro web, Expo Go). Only trusted outside cloud. */
export const EXPO_DEV_ORIGINS = ['http://localhost:8081', 'http://127.0.0.1:8081', 'http://localhost:19006', 'http://localhost:19000', 'exp://']
/** How long a sign-in link works. The email says it. */
const LINK_MINUTES = 15
export const APP_SCHEME = 'sepiaprivacy://'
/** The `error` the app gets on its sign-in callback when the new-account limit refused the sign-up (auth/callback.tsx). */
export const TOO_MANY_SIGNUPS = 'too_many_signups'
const TOO_MANY_SIGNUPS_TEXT = 'Too many new accounts were started from this network today. Try again tomorrow.'

export function trustedOrigins(env: Env): string[] {
  return [env.appUrl, APP_SCHEME, ...(env.mode === 'cloud' ? [] : EXPO_DEV_ORIGINS)]
}

/**
 * The address a sign-in email carries. Asked for on the web: the API's own, which signs that browser in. Asked for in
 * the phone app (its callback is the app's scheme): a page of the web app, `/auth/open`, with the same one-time token.
 * - The installed app opens it by itself (universal links, App Links) and exchanges the token for its session. Neither
 *   the session nor this token is ever put into a `sepiaprivacy:` address: any app may claim that scheme, and the token is
 *   worth the session (RFC 8252, 8.1: https://www.rfc-editor.org/rfc/rfc8252#section-8.1).
 * - `ask` is a random value the app made when it asked. It comes back in the link, so the app knows its own request from a
 *   link somebody else sent (apps/app/app/auth/open.tsx).
 * - Opened anywhere else, on a computer or in a browser, the page offers to sign in there.
 * - Nothing happens until somebody acts, so a mail filter that follows links cannot use the token up.
 */
export function signInLink(url: string, appUrl: string): string {
  const asked = new URL(url).searchParams
  const callback = asked.get('callbackURL')
  if (!callback?.startsWith(APP_SCHEME)) return url
  const link = new URL(`${appUrl}/auth/open`)
  link.searchParams.set('token', asked.get('token') ?? '')
  const own = new URLSearchParams(callback.split('?')[1])
  for (const k of ['ask', 'next']) if (own.get(k)) link.searchParams.set(k, own.get(k)!)
  return link.toString()
}

/** `onUserCreated` gives every new login its own profile (profile id = user id) the moment it signs up. */
export function createAuth(deps: {
  db: Db
  mail: MailDriver
  env: Env
  log: Logger
  limits?: Limits
  onUserCreated: (userId: string) => Promise<unknown>
  /** The store reviewers' demo account (review.ts). */
  review: ReviewSignIn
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
  /**
   * Send an email of the sign-in page. When no email goes out at all, the person is told instead of being sent to an
   * empty inbox, and the operator hears of it from the health check. When only this address is refused (it bounced
   * before, or does not exist), the answer is the one for a sent link: anything else would tell whoever typed the
   * address something about it, and "try later" would be wrong. The page itself says to check the address.
   */
  const deliver = async (m: OutboundMail): Promise<boolean> => {
    try {
      await mail.send(m)
      return true
    } catch (err) {
      // The error's own text can name the address, so only its kind is logged.
      const why = (err as { code?: string }).code ?? (err as Error).name
      if (aboutOneAddress(err)) {
        log.warn('sign-in email refused for its address', { why })
        return false
      }
      log.error('sign-in link could not be sent', { why })
      throw new APIError('SERVICE_UNAVAILABLE', { code: 'email_unavailable', message: 'We cannot send email right now, so your sign-in link did not go out. Try again a little later.' })
    }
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
      user: {
        create: {
          before: async (user, ctx) => {
            if (closed && !allowed(user.email)) return false
            // New accounts per network address per day (limits.ts). No account is made, and the app is told why, so
            // the person is not shown "that link has expired" and sent round again.
            if (deps.limits && !deps.limits.signUp(forwardedIp(ctx?.request?.headers)).ok) {
              log.warn('sign-up rate limited')
              throw new APIError('TOO_MANY_REQUESTS', { code: TOO_MANY_SIGNUPS, message: TOO_MANY_SIGNUPS_TEXT })
            }
            return undefined
          },
          after: async (user) => {
            await deps.onUserCreated(user.id)
            log.info('user registered', { userId: user.id })
          },
        },
      },
      session: {
        create: {
          // Where and on what device someone signed in is kept only as far as the person needs it to recognise their
          // own devices (the list in Settings, the notice about a new sign-in): "Chrome on Mac" and the network part
          // of the address. Never the browser's full string, never the full address.
          before: async (session, ctx) => {
            // The demo account opens with its key and in no other way: no link, no Google.
            if (isReviewLogin(session.userId) && ctx?.path !== REVIEW_PATH) return false
            return { data: { ...session, ipAddress: ipHint(session.ipAddress ?? null), userAgent: session.userAgent ? describeDevice(session.userAgent) : null } }
          },
          after: async (session) => {
            await deps.onSessionCreated?.({ id: session.id, userId: session.userId, userAgent: session.userAgent, ipAddress: session.ipAddress }).catch((err) => log.warn('sign-in notice failed', { err }))
          },
        },
      },
    },
    ...(google ? { socialProviders: google } : {}),
    plugins: [
      magicLink({
        expiresIn: LINK_MINUTES * 60,
        storeToken: 'hashed',
        disableSignUp: closed && env.waitlistAllow.length === 0,
        sendMagicLink: async ({ email, url }, ctx) => {
          const known = await hasAccount(email)
          if (closed && !allowed(email) && !known) {
            log.info('magic link not sent: waitlist mode and no account')
            return
          }
          // A new person on a network address that has used up today's new accounts: the link would only fail when
          // opened. The email says so instead. The API answers the caller the same either way, so the answer never
          // tells anyone whether an address has an account.
          if (!known && deps.limits && !deps.limits.signUpAllowed(forwardedIp(ctx?.request?.headers))) {
            await deliver({
              to: email,
              ...accountMail(deps, {
                subject: 'We could not start your account today',
                headline: ['Not today.', 'Try again tomorrow.'],
                intro: TOO_MANY_SIGNUPS_TEXT,
                paragraphs: ['A different network also works, for example mobile data instead of Wi-Fi.', 'If you did not ask for this, ignore this email.'],
                why: 'You get this because somebody asked to sign in with this address.',
              }),
            })
            log.warn('sign-up rate limited: a notice was sent instead of a link')
            return
          }
          const sent = await deliver({
            to: email,
            ...accountMail(deps, {
              subject: 'Your sign-in link',
              headline: ['Come on in.', 'This link signs you in once.'],
              intro: `It works for ${LINK_MINUTES} minutes and only once.`,
              paragraphs: ['If you did not ask for it, ignore this email and nothing happens.'],
              button: { label: 'Sign in', url: signInLink(url, env.appUrl) },
              why: 'You get this because somebody asked to sign in with this address.',
            }),
          })
          if (sent) log.info('magic link sent')
        },
      }),
      bearer({ requireSignature: true }),
      reviewPlugin(deps.review),
      expo(),
    ],
  })
}

export type Auth = ReturnType<typeof createAuth>
