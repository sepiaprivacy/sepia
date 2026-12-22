// Billing: one entitlement per account, from RevenueCat, enforced here (docs/billing.md).
//
// - RevenueCat is the single source of truth on iOS (App Store), Android (Google Play) and the web (RevenueCat Web
//   Billing, on Stripe). The App User ID is the Better Auth user id, so whatever platform a plan was bought on, the
//   same account has it everywhere.
// - The webhook (POST /api/billing/revenuecat) applies each event at once, idempotently (by event id) and in order (an
//   event older than the last one applied is skipped). When REVENUECAT_SECRET_KEY is set it then queues a reconcile,
//   which re-reads the subscriber from the REST API and overwrites the cache: the REST state always wins, which covers
//   events we read differently, people with two subscriptions, and transfers. A daily tick re-reads paid accounts that
//   are about to expire or have not been read for a week.
// - Whether a plan is in effect is computed at read time (`isEntitled`) from status, expiry and grace period, so an
//   expiry takes effect without any job running.
// - Who gets removal (`removalAccess`): everyone while BILLING_MODE=beta and in self mode; otherwise an account with
//   its own paid plan, or any active member (adult or dependent) of a household whose owner has Family. Free accounts
//   keep the audit: the people-search scan and the report.

import { timingSafeEqual } from 'node:crypto'
import { ENTITLEMENTS, productPlan, RevenueCatSubscriber, RevenueCatWebhook, type BillingPeriod, type BillingSource, type BillingStatus, type PaidPlan, type RevenueCatEntitlementInfo, type RevenueCatEvent } from '@sepia/contracts'
import type { AppStore, EntitlementInput, EntitlementRecord } from '@sepia/db'
import type { Context, Hono } from 'hono'
import type { Env } from './env.ts'
import type { Vars } from './tenancy.ts'
import type { Deps } from './wiring.ts'

export { productPlan }

export const FAMILY_SEATS = 4
const DAY = 86_400_000

// ───────────── products and plans ─────────────

const RANK: Record<'free' | PaidPlan, number> = { free: 0, sepia: 1, family: 2 }

/** Entitlement ids from RevenueCat win over the product id (they are what the dashboard attached). */
function planOf(entitlementIds: readonly string[] | null | undefined, productId: string | null | undefined): { plan: PaidPlan; period: BillingPeriod | null } | null {
  const fromProduct = productPlan(productId)
  const ids = entitlementIds ?? []
  if (ids.includes(ENTITLEMENTS.family)) return { plan: 'family', period: fromProduct?.period ?? null }
  if (ids.includes(ENTITLEMENTS.sepia)) return { plan: fromProduct?.plan === 'family' ? 'family' : 'sepia', period: fromProduct?.period ?? null }
  return fromProduct
}

/** RevenueCat `store` values (webhook and REST). */
export function sourceOf(store: string | null | undefined): BillingSource | null {
  switch ((store ?? '').toUpperCase()) {
    case '':
      return null
    case 'APP_STORE':
    case 'MAC_APP_STORE':
      return 'app_store'
    case 'PLAY_STORE':
      return 'play_store'
    case 'RC_BILLING':
    case 'STRIPE':
    case 'PADDLE':
      return 'web'
    case 'PROMOTIONAL':
      return 'promotional'
    default:
      return 'other'
  }
}

export const EMPTY_ENTITLEMENT: EntitlementInput = {
  plan: 'free',
  period: null,
  status: 'none',
  source: null,
  productId: null,
  pendingProductId: null,
  expiresAt: null,
  graceExpiresAt: null,
  willRenew: false,
  managementUrl: null,
  sandbox: false,
  lastEventAt: null,
  refreshedAt: null,
}

/** Is this paid plan in effect at `now`? Expiry and the store's grace period are checked here, at read time. */
export function isEntitled(e: Pick<EntitlementInput, 'plan' | 'status' | 'expiresAt' | 'graceExpiresAt'> | null | undefined, now: number): boolean {
  if (!e || e.plan === 'free' || e.status === 'none' || e.status === 'expired' || e.status === 'refunded') return false
  if (e.expiresAt === null) return true
  return now < Math.max(e.expiresAt, e.graceExpiresAt ?? 0)
}

const strip = (e: EntitlementRecord | null): EntitlementInput => {
  if (!e) return { ...EMPTY_ENTITLEMENT }
  const { userId: _u, updatedAt: _t, ...rest } = e
  return rest
}

// ───────────── webhook events ─────────────

/** Events that mean the subscription is (again) on. */
const ON = new Set(['INITIAL_PURCHASE', 'RENEWAL', 'UNCANCELLATION', 'NON_RENEWING_PURCHASE', 'SUBSCRIPTION_EXTENDED', 'TEMPORARY_ENTITLEMENT_GRANT', 'REFUND_REVERSED'])
/** Events about one subscription ending or failing. Ignored when they are about a product other than the one in effect. */
const OFF = new Set(['CANCELLATION', 'BILLING_ISSUE', 'SUBSCRIPTION_PAUSED', 'EXPIRATION'])

/**
 * The next cached state after one webhook event, or null when the event changes nothing we track. Pure. This is the
 * fallback reading; when the secret key is set, the REST reconcile that follows overwrites it.
 */
export function stateFromEvent(prev: EntitlementRecord | null, ev: RevenueCatEvent, now: number): EntitlementInput | null {
  const base = strip(prev)
  const at = ev.event_timestamp_ms ?? now
  const product = ev.product_id ?? null
  const fromEvent = planOf(ev.entitlement_ids, product)
  const common = {
    lastEventAt: at,
    sandbox: ev.environment ? ev.environment.toUpperCase() === 'SANDBOX' : base.sandbox,
    source: sourceOf(ev.store) ?? base.source,
  }
  const inEffect = isEntitled(base, at)

  if (ON.has(ev.type)) {
    if (!fromEvent) return null
    const keepsPending = ev.type === 'UNCANCELLATION' || ev.type === 'SUBSCRIPTION_EXTENDED' || ev.type === 'TEMPORARY_ENTITLEMENT_GRANT'
    // A second, lesser subscription (say a monthly Sepia bought on the web while Family runs on iOS) does not replace
    // the plan in effect: the REST reconcile sorts out who has what.
    // A pending downgrade's renewal is not such a subscription: it is the change taking effect.
    if (inEffect && base.productId && product !== base.productId && product !== base.pendingProductId && RANK[fromEvent.plan] < RANK[base.plan]) return { ...base, ...common, source: base.source }
    return {
      ...base,
      ...common,
      plan: fromEvent.plan,
      period: fromEvent.period,
      productId: product,
      pendingProductId: keepsPending && base.pendingProductId !== product ? base.pendingProductId : null,
      status: 'active',
      expiresAt: ev.expiration_at_ms ?? null,
      graceExpiresAt: null,
      willRenew: ev.type !== 'NON_RENEWING_PURCHASE' && ev.expiration_at_ms != null && (ev.type !== 'TEMPORARY_ENTITLEMENT_GRANT' || base.willRenew),
    }
  }

  if (ev.type === 'PRODUCT_CHANGE') {
    const next = productPlan(ev.new_product_id)
    if (!next || !ev.new_product_id) return null
    const current = base.plan !== 'free' ? base.plan : (fromEvent?.plan ?? 'free')
    if (RANK[next.plan] > RANK[current]) {
      // An upgrade (Sepia → Family) takes effect now on both stores and on the web: the person paid the difference.
      return { ...base, ...common, plan: next.plan, period: next.period, productId: ev.new_product_id, pendingProductId: null, status: 'active', willRenew: true, expiresAt: ev.expiration_at_ms ?? base.expiresAt }
    }
    // A downgrade or a period change starts at the next renewal; the RENEWAL for the new product applies it.
    return { ...base, ...common, pendingProductId: ev.new_product_id === base.productId ? null : ev.new_product_id }
  }

  if (OFF.has(ev.type)) {
    if (base.productId && product && product !== base.productId && inEffect) return { ...base, lastEventAt: at }
    const plan = fromEvent ?? (base.plan !== 'free' ? { plan: base.plan, period: base.period } : null)
    if (!plan) return null
    const own = { ...base, ...common, plan: plan.plan, period: plan.period, productId: product ?? base.productId }
    switch (ev.type) {
      case 'CANCELLATION':
        // A refund (cancel_reason CUSTOMER_SUPPORT): RevenueCat revokes access at once.
        if (ev.cancel_reason === 'CUSTOMER_SUPPORT') return { ...own, status: 'refunded', willRenew: false, pendingProductId: null, graceExpiresAt: null, expiresAt: Math.min(ev.expiration_at_ms ?? at, at) }
        return { ...own, status: ev.cancel_reason === 'BILLING_ERROR' ? 'billing_issue' : 'cancelled', willRenew: false, expiresAt: ev.expiration_at_ms ?? base.expiresAt }
      case 'BILLING_ISSUE':
        // The store keeps retrying; with a grace period the plan stays on until it ends.
        return { ...own, status: 'billing_issue', expiresAt: ev.expiration_at_ms ?? base.expiresAt, graceExpiresAt: ev.grace_period_expiration_at_ms ?? null }
      case 'SUBSCRIPTION_PAUSED':
        return { ...own, status: 'paused', willRenew: false, expiresAt: ev.expiration_at_ms ?? base.expiresAt }
      default: // EXPIRATION
        return { ...own, status: 'expired', willRenew: false, pendingProductId: null, graceExpiresAt: null, expiresAt: ev.expiration_at_ms ?? at }
    }
  }
  return null
}

// ───────────── REST: the subscriber as RevenueCat has it ─────────────

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : null)

/** The cached state from a REST subscriber object. Pure. */
export function stateFromSubscriber(body: RevenueCatSubscriber, prev: EntitlementRecord | null, now: number): EntitlementInput {
  const { entitlements, subscriptions, management_url } = body.subscriber
  const live = (e: RevenueCatEntitlementInfo | undefined) => {
    if (!e) return false
    const exp = ms(e.expires_date)
    return exp === null || exp > now || (ms(e.grace_period_expires_date) ?? 0) > now
  }
  const fam = entitlements[ENTITLEMENTS.family]
  const sep = entitlements[ENTITLEMENTS.sepia]
  let key: PaidPlan | null = live(fam) ? 'family' : live(sep) ? 'sepia' : null
  if (!key) {
    // Nothing in effect: keep the most recent one, to show what ended and when.
    const ended = (['family', 'sepia'] as const).filter((k) => entitlements[k]).sort((a, b) => (ms(entitlements[b]!.expires_date) ?? 0) - (ms(entitlements[a]!.expires_date) ?? 0))
    key = ended[0] ?? null
  }
  const refreshed = { refreshedAt: now, managementUrl: management_url ?? null, lastEventAt: prev?.lastEventAt ?? null }
  if (!key) return { ...EMPTY_ENTITLEMENT, ...refreshed }
  const ent = entitlements[key]!
  const product = ent.product_identifier ?? null
  const sub = product ? subscriptions[product] : undefined
  const on = live(ent)
  const expiresAt = ms(ent.expires_date)
  const status: EntitlementInput['status'] = !on ? (sub?.refunded_at ? 'refunded' : 'expired') : sub?.billing_issues_detected_at ? 'billing_issue' : sub?.unsubscribe_detected_at ? 'cancelled' : 'active'
  return {
    ...refreshed,
    plan: key,
    period: productPlan(product)?.period ?? null,
    status,
    source: sourceOf(sub?.store) ?? (product ? 'promotional' : null),
    productId: product,
    pendingProductId: prev?.productId === product ? (prev?.pendingProductId ?? null) : null,
    expiresAt,
    graceExpiresAt: ms(ent.grace_period_expires_date ?? sub?.grace_period_expires_date),
    willRenew: on && expiresAt !== null && !!sub && !sub.unsubscribe_detected_at && !sub.refunded_at,
    sandbox: sub?.is_sandbox ?? false,
  }
}

export interface RevenueCatClient {
  /** The subscriber as RevenueCat has it (creates an empty one if the id is new). */
  getSubscriber(appUserId: string): Promise<RevenueCatSubscriber>
}

export const REVENUECAT_API = 'https://api.revenuecat.com/v1'

export function createRevenueCatClient(secretKey: string, fetchImpl: typeof fetch = fetch): RevenueCatClient {
  return {
    async getSubscriber(appUserId) {
      const res = await fetchImpl(`${REVENUECAT_API}/subscribers/${encodeURIComponent(appUserId)}`, {
        headers: { authorization: `Bearer ${secretKey}`, accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) throw new Error(`RevenueCat GET subscriber: ${res.status}`)
      return RevenueCatSubscriber.parse(await res.json())
    },
  }
}

// ───────────── who gets what ─────────────

export type Access = { removal: boolean; coveredBy: BillingStatus['coveredBy'] }

/** THE check: may Sepia remove this profile's data (letters, web forms, people-search opt-outs)? */
export async function removalAccess(deps: { env: Pick<Env, 'mode' | 'billingMode'>; store: AppStore }, profileId: string, now = Date.now()): Promise<Access> {
  if (deps.env.mode === 'self') return { removal: true, coveredBy: 'self' }
  if (deps.env.billingMode === 'beta') return { removal: true, coveredBy: 'beta' }
  if (isEntitled(await deps.store.getEntitlement(profileId), now)) return { removal: true, coveredBy: 'own' }
  const m = await deps.store.membershipOf(profileId)
  if (m?.status === 'active') {
    const owner = (await deps.store.listMembers(m.householdId)).find((x) => x.role === 'owner' && x.status === 'active')
    if (owner && owner.profileId !== profileId) {
      const e = await deps.store.getEntitlement(owner.profileId)
      if (e?.plan === 'family' && isEntitled(e, now)) return { removal: true, coveredBy: 'household' }
    }
  }
  return { removal: false, coveredBy: null }
}

/**
 * A household's plan and seats from its owner's entitlement. Family (bought) → 4 seats. Otherwise one seat; during the
 * beta FAMILY_BETA still gives 4 (as before billing existed).
 */
export function householdPlanFor(env: Pick<Env, 'familyBeta' | 'billingMode'>, owner: EntitlementInput | null, now: number): { plan: 'free' | PaidPlan; seats: number } {
  if (owner?.plan === 'family' && isEntitled(owner, now)) return { plan: 'family', seats: FAMILY_SEATS }
  if (env.billingMode === 'beta') return env.familyBeta ? { plan: 'family', seats: FAMILY_SEATS } : { plan: 'sepia', seats: 1 }
  return { plan: isEntitled(owner, now) ? 'sepia' : 'free', seats: 1 }
}

export async function billingStatus(deps: Deps, userId: string, profileId: string, now = Date.now()): Promise<BillingStatus> {
  const e = await deps.store.getEntitlement(userId)
  const access = await removalAccess(deps, profileId, now)
  const on = isEntitled(e, now)
  const pending = e?.pendingProductId ? productPlan(e.pendingProductId) : null
  return {
    mode: deps.env.billingMode,
    plan: on && e ? e.plan : 'free',
    period: on ? (e?.period ?? null) : null,
    // A plan whose time ran out before its EXPIRATION event arrived reads as expired.
    status: !e ? 'none' : !on && e.plan !== 'free' && e.status !== 'refunded' ? 'expired' : e.status,
    source: e?.source ?? null,
    productId: e?.productId ?? null,
    pending,
    expiresAt: e?.expiresAt ?? null,
    graceExpiresAt: e?.graceExpiresAt ?? null,
    willRenew: on && !!e?.willRenew,
    managementUrl: e?.managementUrl ?? null,
    sandbox: e?.sandbox ?? false,
    removal: access.removal,
    coveredBy: access.coveredBy,
  }
}

// ───────────── applying a new state ─────────────

const PLAN_NAME: Record<PaidPlan, string> = { sepia: 'Sepia Privacy', family: 'Sepia Family' }
const STORE_NAME: Record<BillingSource, string> = { app_store: 'the App Store', play_store: 'Google Play', web: 'your Sepia billing page', promotional: 'Sepia', other: 'the store you bought it in' }

/** Profiles a paid plan covers: the account itself, and for a Family owner every active member and dependent. */
async function coveredProfiles(deps: Deps, userId: string, plan: 'free' | PaidPlan): Promise<string[]> {
  const ids = [userId]
  if (plan !== 'family') return ids
  const m = await deps.store.membershipOf(userId)
  if (m?.role === 'owner' && m.status === 'active') for (const x of await deps.store.listMembers(m.householdId)) if (x.status === 'active' && x.profileId !== userId) ids.push(x.profileId)
  return ids
}

/**
 * Save a new state and act on what changed: the owner's household plan and seats follow it; when the plan comes into
 * effect every covered agent is woken (letters and opt-outs waiting since the audit start now); the activity feed says
 * what happened.
 */
export async function applyEntitlement(deps: Deps, userId: string, prev: EntitlementRecord | null, next: EntitlementInput, now = Date.now()): Promise<EntitlementRecord> {
  const saved = await deps.store.saveEntitlement(userId, next)
  const was = isEntitled(prev, now)
  const is = isEntitled(saved, now)

  const m = await deps.store.membershipOf(userId)
  if (m?.role === 'owner' && m.status === 'active') {
    const h = await deps.store.getHousehold(m.householdId)
    const want = householdPlanFor(deps.env, saved, now)
    if (h && (h.plan !== want.plan || h.seats !== want.seats)) {
      await deps.store.setHouseholdPlan(h.id, want.plan, want.seats)
      deps.log.info('household plan changed', { householdId: h.id, plan: want.plan, seats: want.seats })
    }
  }

  const add = (summary: string, kind: string) => deps.store.addEvent(userId, { actor: 'system', kind, ref: null, summary, data: { plan: saved.plan, status: saved.status } })
  if (is && (!was || prev?.plan !== saved.plan)) {
    await add(`${PLAN_NAME[saved.plan as PaidPlan]} is on.${deps.env.billingMode === 'live' ? ' Your agent is removing your data.' : ''}`, 'plan_started')
    if (deps.env.billingMode === 'live') {
      for (const id of await coveredProfiles(deps, userId, saved.plan)) {
        const c = await deps.store.getCustomer(id)
        if (c?.firstLettersApprovedAt && c.status !== 'paused') await deps.jobs.enqueueTurn(id, { type: 'tick' })
      }
    }
  } else if (was && !is) {
    await add(saved.status === 'refunded' ? 'Your plan was refunded and has ended.' : 'Your plan has ended. Your agent stopped sending letters and opt-outs; the free audit continues.', 'plan_ended')
  } else if (is && saved.status === 'billing_issue' && prev?.status !== 'billing_issue') {
    const until = Math.max(saved.expiresAt ?? 0, saved.graceExpiresAt ?? 0)
    await add(`A payment for your plan failed. Update it in ${STORE_NAME[saved.source ?? 'other']}${until ? `; your plan stays on until ${new Date(until).toISOString().slice(0, 10)}` : ''}.`, 'plan_billing_issue')
  } else if (is && saved.status === 'cancelled' && prev?.status !== 'cancelled' && saved.expiresAt) {
    await add(`Your plan will not renew. It stays on until ${new Date(saved.expiresAt).toISOString().slice(0, 10)}.`, 'plan_cancelled')
  }
  return saved
}

/** Re-read one account from RevenueCat and apply it. No-op (returns the cache) without REVENUECAT_SECRET_KEY. */
export async function reconcileBilling(deps: Deps, userId: string, now = Date.now()): Promise<EntitlementRecord | null> {
  const prev = await deps.store.getEntitlement(userId)
  if (!deps.revenuecat) return prev
  const sub = await deps.revenuecat.getSubscriber(userId)
  const next = stateFromSubscriber(sub, prev, now)
  if (!prev && next.status === 'none') return null
  return applyEntitlement(deps, userId, prev, next, now)
}

/** The daily tick: queue a reconcile for paid accounts expiring within two days or not read for a week. */
export async function scheduleReconciles(deps: Deps, now = Date.now()): Promise<number> {
  if (!deps.revenuecat) return 0
  const ids = await deps.store.listEntitlementsToRefresh(now + 2 * DAY, now - 7 * DAY)
  for (const id of ids) await deps.jobs.enqueueReconcile(id)
  return ids.length
}

const ANON = /^\$RCAnonymousID:/

/** Our user for a RevenueCat event: the App User ID, else its original id or an alias that is one of our users. */
async function userFor(deps: Deps, ids: (string | null | undefined)[]): Promise<string | null> {
  for (const id of new Set(ids.filter((x): x is string => !!x && !ANON.test(x)))) if (await deps.store.getUser(id)) return id
  return null
}

export type WebhookOutcome = { status: 'applied' | 'duplicate' | 'stale' | 'ignored' | 'unknown_user' | 'test'; userId: string | null }

/** One webhook delivery. Idempotent: the event id is recorded after it is applied, and a seen id is skipped. */
export async function handleRevenueCatEvent(deps: Deps, ev: RevenueCatEvent, now = Date.now()): Promise<WebhookOutcome> {
  if (ev.type === 'TEST') return { status: 'test', userId: null }
  if (await deps.store.billingEventSeen(ev.id)) return { status: 'duplicate', userId: null }
  const at = ev.event_timestamp_ms ?? now

  if (ev.type === 'TRANSFER') {
    // A restore moved the purchase to another App User ID (the same Apple or Google account signed into two Sepia
    // accounts). The REST state of both sides is the truth; without the key, the losing side is marked expired.
    const from = await Promise.all((ev.transferred_from ?? []).map((id) => userFor(deps, [id])))
    const to = await Promise.all((ev.transferred_to ?? []).map((id) => userFor(deps, [id])))
    for (const id of [...from, ...to]) {
      if (!id) continue
      if (deps.revenuecat) await deps.jobs.enqueueReconcile(id)
      else if (from.includes(id)) {
        const prev = await deps.store.getEntitlement(id)
        if (prev && prev.plan !== 'free') await applyEntitlement(deps, id, prev, { ...strip(prev), status: 'expired', willRenew: false, expiresAt: at, graceExpiresAt: null, lastEventAt: at }, now)
      }
    }
    const first = [...to, ...from].find((x) => !!x) ?? null
    await deps.store.recordBillingEvent({ id: ev.id, userId: first, type: ev.type, at })
    return { status: first ? 'applied' : 'unknown_user', userId: first }
  }

  const userId = await userFor(deps, [ev.app_user_id, ev.original_app_user_id, ...(ev.aliases ?? [])])
  if (!userId) {
    await deps.store.recordBillingEvent({ id: ev.id, userId: null, type: ev.type, at })
    return { status: 'unknown_user', userId: null }
  }
  const prev = await deps.store.getEntitlement(userId)
  let status: WebhookOutcome['status'] = 'ignored'
  if (prev?.lastEventAt != null && at < prev.lastEventAt) status = 'stale'
  else {
    const next = stateFromEvent(prev, ev, now)
    if (next) {
      await applyEntitlement(deps, userId, prev, next, now)
      status = 'applied'
    }
  }
  await deps.store.recordBillingEvent({ id: ev.id, userId, type: ev.type, at })
  if (deps.revenuecat && status !== 'ignored') await deps.jobs.enqueueReconcile(userId)
  return { status, userId }
}

/** Constant-time comparison of the Authorization header with REVENUECAT_WEBHOOK_AUTH. */
export function webhookAuthorized(expected: string | null, given: string | undefined): boolean {
  if (!expected || !given) return false
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(given, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

// ───────────── routes ─────────────

/** Public: RevenueCat calls it with the shared secret in the Authorization header. Registered before sign-in. */
export function billingWebhookRoute(app: Hono<Vars>, deps: Deps) {
  app.post('/api/billing/revenuecat', async (c) => {
    if (deps.env.mode === 'self' || !deps.env.revenuecatWebhookAuth) return c.json({ error: 'not_found' }, 404)
    if (!webhookAuthorized(deps.env.revenuecatWebhookAuth, c.req.header('authorization'))) return c.json({ error: 'unauthorized' }, 401)
    let body: unknown
    try {
      body = JSON.parse(await c.req.text())
    } catch {
      return c.json({ error: 'invalid_json' }, 400)
    }
    const parsed = RevenueCatWebhook.safeParse(body)
    if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
    const ev = parsed.data.event
    const out = await handleRevenueCatEvent(deps, ev)
    // Ids and types only: never product prices or the person's details.
    deps.log.info('revenuecat webhook', { eventId: ev.id, type: ev.type, outcome: out.status, environment: ev.environment ?? null })
    return c.json({ ok: true, outcome: out.status })
  })
}

/** Signed in. GET is the account's billing state; POST /sync re-reads RevenueCat first (after a purchase or restore). */
export function billingRoutes(app: Hono<Vars>, deps: Deps) {
  const status = (c: Context<Vars>) => billingStatus(deps, c.get('userId'), c.get('profileId'))
  app.get('/api/billing/me', async (c) => c.json(await status(c)))
  app.post('/api/billing/sync', async (c) => {
    if (deps.env.mode !== 'self' && deps.revenuecat) {
      try {
        await reconcileBilling(deps, c.get('userId'))
      } catch (err) {
        deps.log.warn('billing sync failed', { err })
        return c.json({ error: 'billing_unavailable', message: 'Could not reach the billing service. Try again in a minute.' }, 503)
      }
    }
    return c.json(await status(c))
  })
}
