// Access codes (docs/billing.md "Access codes"): a word that gives a person a plan free, for a set time. No card and
// no store. The operator makes them with `pnpm --filter @sepia/api codes` (access-codes-cli.ts).
//
//   POST /api/billing/code   { code } -> BillingStatus
//
// What a code gives goes through the one check every plan goes through (billing.ts `removalAccess`), ends on its day
// like any plan, never renews and never charges.
//
// Guessing: a random code has 60 bits, and tries are limited per account and per network address (limits.ts). A wrong,
// a used-up, a disabled and an expired code all get the same answer, so trying tells nobody which words exist. The
// code itself is never logged and never stored, only a keyed hash of it (packages/db/src/access-codes.ts).

import { randomInt } from 'node:crypto'
import { APP_HEADER, RedeemCodeInput } from '@sepia/contracts'
import { sharedLimitUsd } from '@sepia/core'
import type { SpendCaps } from '@sepia/agent'
import { SEAT_REPLACEMENTS, type AccessCodeRecord } from '@sepia/db'
import type { Context, Hono } from 'hono'
import { readAppVersion } from './app-version.ts'
import { billingStatus, entitlementOf, grantEnded, grantStarted, householdPeople, isEntitled, removalAccess } from './billing.ts'
import { tooMany } from './limits.ts'
import type { Vars } from './tenancy.ts'
import type { Deps } from './wiring.ts'

type Input = <T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } } }) => Promise<T>

const DAY = 86_400_000
/** No I, L, O, U, 0 or 1: a code is read out and typed by hand. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ'
const SYMBOLS = 13
/** A word the operator chooses is easier to guess, so it may not also be short. */
export const MIN_CHOSEN = 8
export const MAX_DAYS = 3 * 366
export const MAX_USES = 10_000

/** A random code, e.g. SEPIA-7K3QF-M2XWA-9PD. More than 60 bits. */
export function randomCode(): string {
  const s = Array.from({ length: SYMBOLS }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')
  return `SEPIA-${s.slice(0, 5)}-${s.slice(5, 10)}-${s.slice(10)}`
}

/** How many people one use of a code can cover over its life: a household's seats plus its replacements each year. */
const servedBy = (c: Pick<AccessCodeRecord, 'people' | 'days'>) => (c.people > 1 ? c.people + SEAT_REPLACEMENTS * Math.ceil(c.days / 365) : 1)

/**
 * The most the AI work of `uses` uses of a code can cost, in dollars, from the spend caps (docs/spend-limits.md "Caps"): per
 * person the smaller of the monthly cap for every 30 days begun and the yearly cap for every year begun; for a code
 * for several people never more than the same sum of the limit they share; and never more than the daily stop for everybody
 * allows over the whole time these plans can run: the uses are taken on different days, the last on the code's last
 * day. null: no cap is set, so there is no limit to name.
 */
export function worstCaseUsd(c: Pick<AccessCodeRecord, 'people' | 'days' | 'redeemUntil'>, uses: number, caps: Pick<SpendCaps, 'monthUsd' | 'yearUsd' | 'addedMonthUsd' | 'addedYearUsd' | 'globalDayUsd'>, now = Date.now()): number | null {
  const period = c.days + Math.max(0, Math.ceil((c.redeemUntil - now) / DAY))
  const over = (month: number, year: number) => Math.min(month > 0 ? month * Math.ceil(c.days / 30) : Infinity, year > 0 ? year * Math.ceil(c.days / 365) : Infinity)
  const each = Math.min(over(caps.monthUsd, caps.yearUsd) * servedBy(c), c.people > 1 ? over(sharedLimitUsd(caps.monthUsd, caps.addedMonthUsd, c.people), sharedLimitUsd(caps.yearUsd, caps.addedYearUsd, c.people)) : Infinity)
  const all = Math.min(uses > 0 ? each * uses : 0, caps.globalDayUsd > 0 ? caps.globalDayUsd * period : Infinity)
  return Number.isFinite(all) ? all : null
}

/** Uses that are left right now: none once the code is disabled or past its last day. */
export const usesLeft = (c: AccessCodeRecord, now = Date.now()): number => (c.disabledAt !== null || now >= c.redeemUntil ? 0 : Math.max(0, c.maxUses - c.uses))

/** Take back every plan a code gave, and stop the code. The people are told, like at the end of any plan. */
export async function revokeCode(deps: Deps, codeId: string): Promise<number | null> {
  if (!(await deps.store.disableAccessCode(codeId))) return null
  let n = 0
  for (const g of await deps.store.liveGrantsOf(codeId)) {
    const ended = await deps.store.revokeAccessGrant(g.id)
    if (!ended) continue
    await grantEnded(deps, ended)
    n++
  }
  return n
}

const INVALID = { error: 'invalid_code', message: 'That code does not work. Check the spelling, or ask whoever gave it to you.' } as const
const USED = { error: 'code_already_used', message: 'You have used this code before. A code works once per person.' } as const

export function accessCodeRoutes(app: Hono<Vars>, deps: Deps, input: Input, opts: { clientIp(c: Context): string | null }) {
  const { store, env } = deps
  app.post('/api/billing/code', async (c) => {
    if (env.mode === 'self') return c.json({ error: 'not_available_in_self_mode', message: 'You run Sepia yourself: there are no plans, so there is no code to use.' }, 404)
    // Apple: "Apps may not use their own mechanisms to unlock content or functionality, such as license keys"
    // (https://developer.apple.com/app-store/review/guidelines/#in-app-purchase, 3.1.1). The iPhone app has no field for
    // a code, and this holds it to that. A code used on the web works in the app like any plan. docs/billing.md
    if (readAppVersion(c.req.header(APP_HEADER))?.platform === 'ios') return c.json({ error: 'code_not_in_app', message: 'A code cannot be used in the iPhone app.' }, 403)
    const { code } = await input(c, RedeemCodeInput)
    // The code belongs to the login, whichever profile is open: a dependent is covered by the household's plan.
    const userId = c.get('userId')
    // In the beta every plan is on already. Using a code now would only waste its days.
    if (env.billingMode !== 'live') return c.json({ error: 'code_not_needed', message: 'Every plan is free during the beta. Keep your code for later.' }, 409)
    const rate = deps.limits.redeemCode(userId, opts.clientIp(c))
    if (!rate.ok) {
      deps.log.warn('access code tries rate limited')
      return tooMany(c, rate, 'Too many codes were tried. Try again tomorrow.')
    }
    const offer = await store.peekAccessCode(code)
    if (offer) {
      // Said before the code is used: it would give nothing they do not have, and a code works once per person. A plan
      // for more people always goes through, and so does a code that lasts longer than the one they are on.
      const now = Date.now()
      const [mine, access] = await Promise.all([entitlementOf(deps, userId, now), removalAccess(deps, userId, now)])
      const bought = isEntitled(mine, now) && mine!.source !== 'code' ? mine!.people : 0
      // Somebody on another person's plan has what that plan gives. A code for more people gives them a plan of their own.
      const theirs = access.coveredBy === 'household' ? await householdPeople(deps, userId, now) : 0
      if (Math.max(theirs, bought) >= offer.people) return c.json({ error: 'plan_already_on', message: 'You already have this plan, so the code was not used. Keep it for later.' }, 409)
      const until = now + offer.days * DAY
      if ((await store.listAccessGrants(userId)).some((g) => g.revokedAt === null && g.people >= offer.people && g.expiresAt >= until)) return c.json({ error: 'plan_already_on', message: 'Your plan already runs longer than this code gives, so the code was not used. Keep it for later.' }, 409)
    }
    const email = (await store.getUser(userId))?.email
    if (!email) return c.json(INVALID, 400)
    const out = await store.redeemAccessCode({ code, userId, email })
    if (!out.ok) {
      // No code in the log: what was typed may be a real one with a typo.
      deps.log.info('access code refused', { why: out.why })
      return out.why === 'already_used' ? c.json(USED, 409) : c.json(INVALID, 400)
    }
    deps.log.info('access code used', { codeId: out.grant.codeId, people: out.grant.people, days: Math.round((out.grant.expiresAt - out.grant.startsAt) / DAY) })
    await grantStarted(deps, userId, out.grant)
    return c.json(await billingStatus(deps, userId, c.get('profileId')))
  })
}
