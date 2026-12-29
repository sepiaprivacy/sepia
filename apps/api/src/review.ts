// The store reviewers' demo account. Apple and Google try an app before they list it, and they cannot open our emailed
// sign-in link. App Review guideline 2.1(a) asks for a demo account (https://developer.apple.com/app-store/review/guidelines/#performance),
// Google Play for sign-in details under "App access" (https://support.google.com/googleplay/android-developer/answer/9859455).
//
// Off unless the operator sets REVIEW_EMAIL and REVIEW_KEY. Then that one address signs in with the key instead of a
// link, into one account that holds only made-up data (review-data.ts). How to use it: docs/mobile-release.md.
//
// The account is known by its id, not by a setting: `review_…` for the login, `prf_de30…` for the person it manages.
// Neither can be anybody else's, so every lock below holds whatever the environment says:
//   - signing in: only here. A link, Google or any other way never opens a session for it (auth.ts), and with the
//     setting off its sessions are refused and the account is deleted at the next start;
//   - acting: no agent turn (runtime.ts, `noTurns`), no scan (people-search.ts, runtime.ts), so no model is ever paid;
//   - sending: the mail driver refuses anything from its mailbox or to its address, the browser service any form with it;
//   - reaching out: a request that changes something is refused unless it is on MAY_CHANGE. A route added later is
//     refused until somebody decides about it (test/review.test.ts reads the list of routes);
//   - other accounts: it is an ordinary account to tenancy.ts, and it can join no household and invite nobody.

import { createHash } from 'node:crypto'
import type { AgentRunner, BrowserClient, MailDriver } from '@sepia/contracts'
import { authSchema, type Db } from '@sepia/db'
import { createAuthEndpoint, APIError } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import type { BetterAuthPlugin } from 'better-auth'
import { like } from 'drizzle-orm'
import type { Context, MiddlewareHandler } from 'hono'
import { looks } from './audit-only.ts'
import { deleteProfileEverywhere } from './account.ts'
import { forwardedIp, networkOf } from './limits.ts'
import { plainKey, sameKey } from './review-key.ts'
import { DEMO_REFUSAL, isReviewLogin, isReviewMailbox, isReviewProfile } from './review-ids.ts'
import type { Vars } from './tenancy.ts'
import { createRateLimiter } from './waitlist.ts'
import type { Deps } from './wiring.ts'

// ───────────── signing in ─────────────

export interface ReviewAccess {
  email: string
  key: string
}

/**
 * Wrong tries from one network in an hour. The key cannot be guessed; this keeps the log quiet. The right key is never
 * counted and never refused: a store's reviewers and test devices can share one address.
 */
export const REVIEW_TRIES_PER_HOUR = 10
/** Demo accounts made new in an hour, for everybody together. Past it the one there is stays, whatever its age. */
export const REVIEW_BUILDS_PER_HOUR = 30
/** An older account is made again at the next sign-in: its dates would no longer read like a running service. */
export const REVIEW_MAX_AGE_MS = 7 * 86_400_000

/** What auth.ts asks: is this the demo address, and which user do this address and key open? */
export interface ReviewSignIn {
  isDemo(email: string): boolean
  /**
   * Lets the caller in (`enter` makes the session) to the demo account, made new when there is none. Throws an APIError for
   * a wrong key or too many tries.
   */
  open<T>(email: string, key: string, ip: string | null, enter: (userId: string) => Promise<T>): Promise<T>
}

export const REVIEW_PATH = '/sign-in/review'

export function createReviewSignIn(deps: () => Deps, build: (deps: Deps, email: string) => Promise<string>): ReviewSignIn {
  const tries = createRateLimiter(REVIEW_TRIES_PER_HOUR, 3_600_000)
  const builds = createRateLimiter(REVIEW_BUILDS_PER_HOUR, 3_600_000)
  const access = () => deps().env.review
  let opening: Promise<unknown> | null = null
  const isDemo = (email: string) => !!access() && email.trim().toLowerCase() === access()!.email
  return {
    isDemo,
    async open(email, key, ip, enter) {
      const { log } = deps()
      const review = access()
      if (!review) throw new APIError('NOT_FOUND')
      // Both are looked at every time, so a wrong address and a wrong key take the same way to the same answer.
      const known = isDemo(email)
      const right = sameKey(key, review.key)
      if (!known || !right) {
        if (!tries.take(networkOf(ip) ?? 'unknown').ok) {
          log.warn('review sign-in rate limited')
          throw new APIError('TOO_MANY_REQUESTS', { code: 'rate_limited', message: 'Too many tries with a wrong key. Try again in an hour.' })
        }
        log.warn('review sign-in refused')
        throw new APIError('UNAUTHORIZED', { code: 'invalid_key', message: 'That key does not work. Check it and try again.' })
      }
      // One at a time, session included: two reviewers signing in together get the same account. Were the next one let in
      // before the first has a session, the account would look unused and be made anew under the first.
      const before = opening
      const mine = (async () => {
        await before?.catch(() => null)
        const id = await currentAccount(deps(), review, build, () => builds.take('all').ok)
        const inside = await enter(id)
        log.info('review sign-in', { userId: id })
        return inside
      })()
      opening = mine
      return mine
    },
  }
}

const KEY_STATE = 'review_access'
/** Which key the account was opened with. A digest: ops state is readable in the database. */
const keyMark = (key: string) => createHash('sha256').update(`review:${plainKey(key)}`).digest('hex').slice(0, 16)

export async function findReviewLogins(db: Db): Promise<{ id: string; createdAt: number }[]> {
  const rows = await db.select({ id: authSchema.user.id, createdAt: authSchema.user.createdAt }).from(authSchema.user).where(like(authSchema.user.id, 'review\\_%'))
  return rows.filter((r) => isReviewLogin(r.id)).map((r) => ({ id: r.id, createdAt: r.createdAt.getTime() }))
}

/** The account to sign in to. Made new when there is none, when it is old, and when nobody is using the one there is. */
async function currentAccount(deps: Deps, review: ReviewAccess, build: (deps: Deps, email: string) => Promise<string>, mayBuild: () => boolean): Promise<string> {
  const [now] = await findReviewLogins(deps.db)
  if (now && Date.now() - now.createdAt < REVIEW_MAX_AGE_MS && (await deps.store.listSessions(now.id)).length) return now.id
  if (!mayBuild()) {
    deps.log.warn('demo account not made new: too many in an hour')
    if (now) return now.id
    throw new APIError('TOO_MANY_REQUESTS', { code: 'rate_limited', message: 'The demo account was made new too often. Try again in an hour.' })
  }
  await deleteReviewAccounts(deps)
  await deps.store.setOpsState(KEY_STATE, { mark: keyMark(review.key) })
  return build(deps, review.email)
}

export async function deleteReviewAccounts(deps: Deps): Promise<number> {
  const logins = await findReviewLogins(deps.db)
  for (const { id } of logins) {
    const m = await deps.store.membershipOf(id)
    if (m?.role === 'owner') {
      for (const d of await deps.store.listDependents(m.householdId)) await deleteProfileEverywhere(deps, d.profileId, { login: false, kind: 'dependent' })
      await deps.store.deleteHousehold(m.householdId)
    }
    await deleteProfileEverywhere(deps, id, { login: true, kind: 'account' })
  }
  return logins.length
}

/** Longer than any review. After this the account goes even while somebody is still signed in to it. */
const LEFT_BEHIND_MS = 30 * 86_400_000

/** At every start and once a day: switched off, a new key, or left behind, and the demo account goes with its sessions. */
export async function tidyReview(deps: Deps): Promise<void> {
  if (deps.env.mode === 'self') return
  const { review } = deps.env
  if (review) {
    deps.log.warn('review sign-in is on: store reviewers can open the demo account with REVIEW_KEY')
    const sameAsBefore = (await deps.store.getOpsState(KEY_STATE))?.value.mark === keyMark(review.key)
    if (sameAsBefore && !(await findReviewLogins(deps.db)).some((l) => Date.now() - l.createdAt > LEFT_BEHIND_MS)) return
  }
  const deleted = await deleteReviewAccounts(deps)
  if (deleted) deps.log.info('demo account of the store reviewers deleted', { accounts: deleted })
}

/** POST /api/auth/sign-in/review { email, key }: the session is made by Better Auth, like every other. */
export function reviewPlugin(review: ReviewSignIn) {
  return {
    id: 'review',
    endpoints: {
      signInReview: createAuthEndpoint(REVIEW_PATH, { method: 'POST', requireHeaders: true }, async (ctx) => {
        const body = (ctx.body ?? {}) as { email?: unknown; key?: unknown }
        if (typeof body.email !== 'string' || typeof body.key !== 'string' || body.key.length > 100) throw new APIError('BAD_REQUEST', { code: 'invalid_input', message: 'Enter the key.' })
        const { user, session } = await review.open(body.email, body.key, forwardedIp(ctx.headers), async (userId) => {
          const user = await ctx.context.internalAdapter.findUserById(userId)
          return { user, session: user && (await ctx.context.internalAdapter.createSession(userId)) }
        })
        if (!user || !session) throw new APIError('INTERNAL_SERVER_ERROR')
        await setSessionCookie(ctx, { session, user })
        return ctx.json({ token: session.token, user: { id: user.id, email: user.email } })
      }),
    },
  } satisfies BetterAuthPlugin
}

// ───────────── what it may do ─────────────

/** Everything the demo account may change. All of it stays inside the account. */
export const MAY_CHANGE: readonly RegExp[] = [
  /^DELETE \/api\/account$/,
  /^POST \/api\/account\/sessions\/revoke$/,
  /^POST \/api\/agent\/(pause|resume)$/,
  // Reading who has had an item is a POST so that its id stands in no log.
  /^POST \/api\/asks\/(answer|dismiss|recall)$/,
  /^POST \/api\/information\/trail$/,
  /^POST \/api\/authorization\/(preview|revoke)$/,
  /^POST \/api\/billing\/sync$/,
  /^POST \/api\/complaints\/[^/]+\/filed$/,
  /^POST \/api\/notifications$/,
  /^POST \/api\/onboarding\/(authorize|emails\/letters)$/,
  /^POST \/api\/people-search\/listings\/[^/]+\/confirm$/,
  /^POST \/api\/progress\/seen$/,
  /^POST \/api\/push-token(\/remove)?$/,
  /^POST \/api\/requests\/[^/]+\/answer$/,
  /^POST \/api\/tasks\/[^/]+\/resolve$/,
]
export const reviewMayChange = (method: string, path: string) => method === 'GET' || method === 'HEAD' || MAY_CHANGE.some((r) => r.test(`${method} ${path}`))

/** After sign-in, before any route: a session of the demo account counts only while it is on, and changes only what it may. */
export function reviewGuard(deps: Pick<Deps, 'env'>): MiddlewareHandler<Vars> {
  return async (c, next) => {
    if (!isReviewLogin(c.get('userId'))) return next()
    if (!deps.env.review) return c.json({ error: 'unauthorized' }, 401)
    return reviewMayChange(c.req.method, c.req.path) ? next() : c.json(DEMO_REFUSAL, 403)
  }
}

/** Better Auth's own routes: the demo account can sign out and look at its session, not link Google or change its login. */
const AUTH_MAY = /^\/api\/auth\/(get-session|sign-out|sign-in\/(magic-link|social|review)|magic-link\/verify|callback\/[^/]+|error|ok)$/
export function reviewAuthGuard(deps: Pick<Deps, 'auth'>): MiddlewareHandler<Vars> {
  return async (c: Context<Vars>, next) => {
    if (AUTH_MAY.test(c.req.path)) return next()
    const session = await deps.auth!.api.getSession({ headers: c.req.raw.headers }).catch(() => null)
    return session && isReviewLogin(session.user.id) ? c.json(DEMO_REFUSAL, 403) : next()
  }
}

// ───────────── the last locks: whoever asks, whatever was forgotten above ─────────────

export class ReviewAccountError extends Error {
  constructor(what: string) {
    super(`The store reviewers' demo account never ${what}.`)
    this.name = 'ReviewAccountError'
  }
}

export function noReviewMail(mail: MailDriver, demo: (address: string) => boolean): MailDriver {
  return {
    ...mail,
    kind: mail.kind,
    async send(m) {
      if (isReviewMailbox(m.from) || demo(m.to)) throw new ReviewAccountError('sends or gets email')
      return mail.send(m)
    },
    provisionMailbox: (hint) => mail.provisionMailbox(hint),
    poll: () => mail.poll(),
    ...(mail.parseWebhook ? { parseWebhook: (body: unknown, headers: Record<string, string>) => mail.parseWebhook!(body, headers) } : {}),
  }
}

export function noReviewForms(browser: BrowserClient): BrowserClient {
  return {
    async fill(req, o) {
      if (Object.values(req.values).flat().some(isReviewMailbox)) throw new ReviewAccountError('fills in a form')
      return browser.fill(req, o)
    },
    ...looks(browser),
  }
}

export function noReviewTurns(agent: AgentRunner): AgentRunner {
  return {
    async runTurn(userId, trigger, opts) {
      if (isReviewProfile(userId)) throw new ReviewAccountError('runs the agent')
      return agent.runTurn(userId, trigger, opts)
    },
  }
}
