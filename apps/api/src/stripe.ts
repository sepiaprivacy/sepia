// Stripe, as far as we look at it. RevenueCat sells on the web through Stripe Billing and tells us who has what
// (billing.ts). Two things it leaves to us (docs/billing.md "Stripe"):
//
// 1. Names. Stripe makes its own product and price ids, and they say nothing about a plan. STRIPE_PRODUCTS says which is
//    which. They are turned into our own ids for the web (`sepia_2_yearly_web`) at the door, so nothing behind it knows
//    Stripe's. Never into the App Store's ids: somebody can have a plan in both, and one would hide the other.
//
// 2. Who sold it. With Managed Payments Stripe is the seller and files the sales tax. If a product or the account does not
//    qualify, RevenueCat sells it as an ordinary sale "in non-managed payments mode" and says nothing, and the tax is ours:
//    https://www.revenuecat.com/docs/web/integrations/stripe/stripe-managed-payments
//    No RevenueCat event or field says which it was. Stripe does: `managed_payments.enabled` on the subscription
//    (https://docs.stripe.com/api/subscriptions/object). So the health check lists the new subscriptions, with a key that
//    can read those and nothing else. The first one that is not a Managed Payments sale closes the web's checkout and
//    the operator is told. It cannot be known before the first sale: the checkout is made by RevenueCat.
//
// Kept: ids and dates of the wrong sales, for the operator (they have a tax to file for them). Never who bought.

import { webProductId, type RevenueCatEvent, type RevenueCatSubscriber } from '@sepia/contracts'
import { MAX_PEOPLE } from '@sepia/core'
import type { AppStore } from '@sepia/db'
import type { Env } from './env.ts'
import type { Logger } from './log.ts'

// ───────────── names ─────────────

/** Stripe product or price id → how many people that yearly plan covers. */
export type StripeProducts = ReadonlyMap<string, number>

/** `prod_abc=1,prod_def=2`. Every one is a yearly plan: nothing else is sold. A mistake here is refused, never guessed at. */
export function parseStripeProducts(raw: string | undefined): StripeProducts {
  const out = new Map<string, number>()
  for (const entry of (raw ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const [, id, people] = entry.match(/^((?:prod|price)_\w+)\s*=\s*(\d{1,2})$/) ?? []
    if (!id || Number(people) < 1 || Number(people) > MAX_PEOPLE) throw new Error(`STRIPE_PRODUCTS must be a list like prod_abc=1,prod_def=2, with 1 to ${MAX_PEOPLE} people (got ${entry})`)
    if (out.has(id)) throw new Error(`STRIPE_PRODUCTS names ${id} twice`)
    out.set(id, Number(people))
  }
  return out
}

/** Our own id for a Stripe one we know; any other id as it is. */
const ours = (ids: StripeProducts, id: string): string => (ids.has(id) ? webProductId(ids.get(id)!) : id)

/**
 * A webhook event with our own product ids. A Stripe setup that goes by price has the price in fields of its own, and the
 * product can be the same on both sides of a change, so the price is asked first:
 * https://www.revenuecat.com/docs/web/integrations/stripe/multi-price-migration
 */
export function ourEvent(ids: StripeProducts, ev: RevenueCatEvent): RevenueCatEvent {
  if (!ids.size) return ev
  const name = (price: string | null | undefined, product: string | null | undefined) => (price && ids.has(price) ? ours(ids, price) : product ? ours(ids, product) : product)
  return { ...ev, product_id: name(ev.price_id, ev.product_id), new_product_id: name(ev.new_price_id, ev.new_product_id) }
}

/** A subscriber as the REST API gives it, with our own product ids. Two names of one plan (its product and its price): the later one. */
export function ourSubscriber(ids: StripeProducts, body: RevenueCatSubscriber): RevenueCatSubscriber {
  if (!ids.size) return body
  const { entitlements, subscriptions } = body.subscriber
  const subs: typeof subscriptions = {}
  const end = (s: { expires_date?: string | null } | undefined) => (s?.expires_date ? Date.parse(s.expires_date) : 0)
  for (const [id, sub] of Object.entries(subscriptions)) if (!subs[ours(ids, id)] || end(sub) > end(subs[ours(ids, id)])) subs[ours(ids, id)] = sub
  return {
    ...body,
    subscriber: {
      ...body.subscriber,
      entitlements: Object.fromEntries(Object.entries(entitlements).map(([name, e]) => [name, e.product_identifier ? { ...e, product_identifier: ours(ids, e.product_identifier) } : e])),
      subscriptions: subs,
    },
  }
}

// ───────────── who sold it ─────────────

/** The answers below are read in the shape of this version, whatever the account's own default is. */
const STRIPE_VERSION = '2026-12-16.endive'

/** One subscription, as far as we read it. `managed`: Stripe is the seller. */
export interface StripeSale {
  id: string
  /** Milliseconds. */
  at: number
  managed: boolean
}

export interface StripeClient {
  /** Every subscription made since then (null: ever), whatever became of it. */
  salesSince(at: number | null): Promise<StripeSale[]>
}

export function createStripeClient(key: string, fetchImpl: typeof fetch = fetch): StripeClient {
  return {
    async salesSince(at) {
      const out: StripeSale[] = []
      for (let after: string | null = null, more = true; more; ) {
        const query = new URLSearchParams({ status: 'all', limit: '100', ...(at === null ? {} : { 'created[gte]': String(Math.floor(at / 1000)) }), ...(after ? { starting_after: after } : {}) })
        const res = await fetchImpl(`https://api.stripe.com/v1/subscriptions?${query}`, { headers: { authorization: `Bearer ${key}`, 'stripe-version': STRIPE_VERSION }, signal: AbortSignal.timeout(20_000) })
        // The status only: an error of Stripe's repeats part of the key.
        if (!res.ok) throw new Error(`Stripe GET subscriptions: ${res.status}`)
        const page = (await res.json()) as { has_more?: boolean; data?: { id: string; created: number; managed_payments?: { enabled?: boolean } | null }[] }
        if (!Array.isArray(page.data)) throw new Error('Stripe GET subscriptions: not a list')
        for (const s of page.data) {
          // null is an ordinary sale. No such field at all is an answer we cannot read, and nobody's checkout is closed for it.
          if (s.managed_payments === undefined) throw new Error('Stripe GET subscriptions: no managed_payments in the answer')
          out.push({ id: s.id, at: s.created * 1000, managed: s.managed_payments?.enabled === true })
        }
        after = page.data.at(-1)?.id ?? null
        more = page.has_more === true && after !== null
      }
      return out
    },
  }
}

/** ops_state: a `WebSales`. */
export const WEB_SALES_KEY = 'web_sales'
const HOUR = 3_600_000

export interface WebSales {
  /** The newest sale looked at. */
  through: number | null
  /** Sales that were not Managed Payments sales: the sales tax on them is ours. */
  ordinary: { id: string; at: number }[]
  /** Since when the web sells nothing because of one of them. */
  closedAt: number | null
  /** Since when Stripe could not be read. */
  failingSince: number | null
}

type SalesDeps = { store: Pick<AppStore, 'getOpsState' | 'setOpsState'> }

export async function webSales(deps: { store: Pick<AppStore, 'getOpsState'> }): Promise<WebSales> {
  return { through: null, ordinary: [], closedAt: null, failingSince: null, ...((await deps.store.getOpsState(WEB_SALES_KEY))?.value as Partial<WebSales> | undefined) }
}
const save = (deps: SalesDeps, s: WebSales) => deps.store.setOpsState(WEB_SALES_KEY, { ...s })

/** Part of the health check: look at the subscriptions made since the last look. Returns how many were ordinary sales. */
export async function checkWebSales(deps: SalesDeps & { stripe: StripeClient | null; log: Logger }, now = Date.now()): Promise<number> {
  if (!deps.stripe) return 0
  const was = await webSales(deps)
  let sales: StripeSale[]
  try {
    // An hour again each time: a sale can show up in a list a moment after a newer one.
    sales = await deps.stripe.salesSince(was.through === null ? null : was.through - HOUR)
  } catch (err) {
    deps.log.warn('web sales could not be checked', { err })
    if (was.failingSince === null) await save(deps, { ...was, failingSince: now })
    return 0
  }
  const known = new Set(was.ordinary.map((s) => s.id))
  const found = sales.filter((s) => !s.managed && !known.has(s.id)).map(({ id, at }) => ({ id, at }))
  const through = sales.reduce<number | null>((t, s) => Math.max(t ?? 0, s.at), was.through)
  if (found.length || through !== was.through || was.failingSince !== null) await save(deps, { through, ordinary: [...was.ordinary, ...found], closedAt: was.closedAt ?? (found.length ? now : null), failingSince: null })
  if (found.length) deps.log.warn('a web sale was not a Managed Payments sale: the web sells nothing until the operator opens it again', { sales: found.length })
  return found.length
}

/** The operator put it right (`ops web-sales open`). The list of ordinary sales stays: the tax on them is still ours. */
export async function openWebSales(deps: SalesDeps): Promise<void> {
  await save(deps, { ...(await webSales(deps)), closedAt: null })
}

/**
 * May the web start a purchase? Not after an ordinary sale. On the hosted service also not without the key that would
 * notice one: "we did not look" must not read as "all is well". Phones buy in their own stores and are not concerned.
 */
export async function webClosed(deps: { env: Pick<Env, 'mode' | 'stripeCheckKey'>; store: Pick<AppStore, 'getOpsState'> }): Promise<boolean> {
  return (deps.env.mode === 'cloud' && !deps.env.stripeCheckKey) || (await webSales(deps)).closedAt !== null
}
