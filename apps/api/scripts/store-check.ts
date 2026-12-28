// Is the billing setup finished? Reads the RevenueCat project and asks our own webhook, and prints what is right, what is
// wrong with how to put it right, and what no key can read (docs/billing.md "The way to live", step 7). Changes nothing.
//
//   REVENUECAT_CHECK_KEY=… pnpm --filter @sepia/api store-check
//
// From the environment, never printed, and never written anywhere:
//   REVENUECAT_CHECK_KEY      needed. A secret API key for the REST API v2 with read access to "Project configuration"
//   REVENUECAT_SECRET_KEY     the v1 key the API uses: does it work?
//   REVENUECAT_WEBHOOK_AUTH   the webhook's Authorization header: does our API take it, and refuse anything else?
//   PUBLIC_URL                our API (default https://api.sepiaprivacy.com)
//   EXPO_PUBLIC_REVENUECAT_IOS_KEY, _ANDROID_KEY, _WEB_KEY   the public keys: does each belong to its app?
//   STRIPE_PRODUCTS           Stripe's product ids as the server has them: does it know every one, and its size?
//   STRIPE_CHECK_KEY          the restricted key the server has: does it read subscriptions, and was each sold by Stripe?
//
// For the Stripe sandbox give the sandbox's values: a strp_sb_ web key and a rk_test_ check key.
//
// The API: https://www.revenuecat.com/docs/api-v2 (projects, apps, products, entitlements, offerings, webhook integrations)

import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { entitlementsFor, playProductId, productId, productPlan, webProductId } from '@sepia/contracts'
import { PLAN_SIZES, planPriceUsd } from '@sepia/core'
import { createStripeClient, parseStripeProducts } from '../src/stripe.ts'

const BUNDLE = 'com.sepiaprivacy.app'
type AppType = 'app_store' | 'play_store' | 'stripe'
/**
 * The three apps in the project. `product`: the id each size has in that store. In Stripe the id can be one of its own
 * (`prod_…`, `price_…`), so there the package a product is in says which size it is, and STRIPE_PRODUCTS has to agree.
 */
const STORES: Record<AppType, { name: string; product: ((people: number) => string) | null; keyName: string }> = {
  app_store: { name: 'App Store', product: productId, keyName: 'EXPO_PUBLIC_REVENUECAT_IOS_KEY' },
  play_store: { name: 'Google Play', product: playProductId, keyName: 'EXPO_PUBLIC_REVENUECAT_ANDROID_KEY' },
  stripe: { name: 'Stripe', product: null, keyName: 'EXPO_PUBLIC_REVENUECAT_WEB_KEY' },
}
/** Every entitlement: `sepia` for all, and one for each size above one person. */
const ENTITLED = [...new Set(PLAN_SIZES.flatMap(entitlementsFor))]

export interface Finding {
  state: 'ok' | 'wrong' | 'skipped'
  text: string
}

interface Product {
  id: string
  app_id: string
  state?: string
  store_identifier: string
  type?: string
  subscription?: { duration?: string | null; trial_duration?: string | null } | null
  indicative_price?: { currency?: string; amount_micros?: number | string } | null
}
interface Page<T> {
  items: T[]
  next_page?: string | null
}

export async function checkStores(env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch): Promise<Finding[]> {
  const out: Finding[] = []
  const api = (env.PUBLIC_URL?.trim() || 'https://api.sepiaprivacy.com').replace(/\/+$/, '')
  const say = (state: Finding['state'], text: string) => void out.push({ state, text })
  const check = (good: boolean, text: string, fix: string) => say(good ? 'ok' : 'wrong', good ? text : `${text}: ${fix}`)
  const get = async (path: string, key: string) => {
    const res = await fetchImpl(`https://api.revenuecat.com${path}`, { headers: { authorization: `Bearer ${key}`, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) })
    // The status only: an answer to a wrong key could repeat part of it.
    if (!res.ok) throw new Error(`RevenueCat answered ${res.status} to ${path.split('?')[0]}`)
    return (await res.json()) as unknown
  }
  const list = async <T>(path: string, key: string): Promise<T[]> => {
    const items: T[] = []
    for (let next: string | null | undefined = path; next; ) {
      const page = (await get(next, key)) as Page<T>
      items.push(...page.items)
      next = page.next_page
    }
    return items
  }

  const key = env.REVENUECAT_CHECK_KEY?.trim()
  if (!key) say('wrong', 'REVENUECAT_CHECK_KEY is not set: the project cannot be read. RevenueCat, API keys, new secret key, version 2, read-only')
  else {
    const projects = await list<{ id: string }>('/v2/projects', key)
    if (projects.length !== 1) say('wrong', `The key sees ${projects.length} projects. Use a secret key of the one project "Sepia Privacy"`)
    else await project(`/v2/projects/${projects[0]!.id}`, key)
  }

  async function project(base: string, key: string) {
    type App = { id: string; type: string; app_store?: { bundle_id?: string | null; subscription_key_configured?: boolean; app_store_connect_api_key_configured?: boolean }; play_store?: { package_name?: string | null; play_service_account_credentials_configured?: boolean }; stripe?: { stripe_account_id?: string | null } }
    const [apps, products, entitlements, offerings, hooks] = await Promise.all([
      list<App>(`${base}/apps?limit=100`, key),
      list<Product>(`${base}/products?limit=100&expand=items.indicative_price`, key),
      list<{ id: string; lookup_key: string; state?: string }>(`${base}/entitlements?limit=100`, key),
      list<{ id: string; lookup_key: string; is_current: boolean }>(`${base}/offerings?limit=100`, key),
      list<{ url: string; environment: string | null; event_types: string[] | null; app_id: string | null; status?: string }>(`${base}/integrations/webhooks?limit=100`, key),
    ])

    // ── the offering the apps read, and what is in each package ──
    const current = offerings.filter((o) => o.is_current)
    check(current.length === 1 && current[0]!.lookup_key === 'default', 'Offerings: default is the current one', current.length ? `the current one is ${current[0]!.lookup_key}` : 'none is current, so no app has anything to sell')
    const packages = current[0] ? await list<{ id: string; lookup_key: string }>(`${base}/offerings/${current[0].id}/packages?limit=100`, key) : []
    const inside = new Map<number, Set<string>>()
    for (const people of PLAN_SIZES) {
      const pkg = packages.find((p) => p.lookup_key === productId(people))
      if (pkg) inside.set(people, new Set((await list<{ product: Product }>(`${base}/packages/${pkg.id}/products?limit=100`, key)).map((x) => x.product.id)))
      else if (current[0]) say('wrong', `Offering: package ${productId(people)} is missing`)
    }
    for (const p of packages) if (!PLAN_SIZES.some((people) => productId(people) === p.lookup_key)) say('wrong', `Offering: package ${p.lookup_key} is not one we sell. Remove it`)

    // ── the three store apps, their credentials and their products ──
    const live = products.filter((p) => p.state !== 'inactive')
    const found: { type: AppType; people: number; product: Product }[] = []
    if (apps.some((a) => a.type === 'rc_billing')) say('wrong', 'Web: there is a RevenueCat Web Billing app. It cannot hand sales tax to Stripe, and the web sells through Stripe Billing. Remove it')
    for (const type of Object.keys(STORES) as AppType[]) {
      const store = STORES[type]
      const given = env[store.keyName]?.trim()
      const keysOf = (app: App) => list<{ key: string; environment?: string }>(`${base}/apps/${app.id}/public_api_keys?limit=100`, key)
      let mine = apps.filter((a) => a.type === type)
      // A Stripe sandbox is an account of its own, with an app of its own here. The web key says which of the two is meant.
      if (type === 'stripe' && mine.length > 1) {
        if (!given) {
          say('skipped', `Stripe: ${mine.length} apps in the project (a sandbox and the live one?). Give ${store.keyName} to say which to look at`)
          continue
        }
        const withKey = await Promise.all(mine.map(async (a) => ((await keysOf(a)).some((k) => k.key === given) ? a : null)))
        mine = withKey.filter((a) => a !== null)
      }
      if (mine.length !== 1) {
        say('wrong', `${store.name}: ${mine.length} apps in the project, one expected`)
        continue
      }
      const app = mine[0]!
      if (type === 'app_store') {
        check(app.app_store?.bundle_id === BUNDLE, `${store.name}: the bundle id is ${BUNDLE}`, 'it is another one')
        check(app.app_store?.subscription_key_configured === true, `${store.name}: the In-App Purchase key is uploaded`, 'without it no purchase on iOS 16 or later can be confirmed')
        check(app.app_store?.app_store_connect_api_key_configured === true, `${store.name}: the App Store Connect API key is uploaded`, 'prices and products cannot be imported')
      } else if (type === 'play_store') {
        check(app.play_store?.package_name === BUNDLE, `${store.name}: the package is ${BUNDLE}`, 'it is another one')
        check(app.play_store?.play_service_account_credentials_configured === true, `${store.name}: the service account key is uploaded`, 'without it no purchase can be confirmed')
      } else check(!!app.stripe?.stripe_account_id, `${store.name}: a Stripe account is connected`, 'nobody can be charged on the web')

      const own = live.filter((p) => p.app_id === app.id)
      for (const people of PLAN_SIZES) {
        const p = store.product ? own.find((x) => x.store_identifier === store.product!(people)) : own.find((x) => inside.get(people)?.has(x.id))
        const want = store.product ? store.product(people) : `the product for ${people} ${people === 1 ? 'person' : 'people'}`
        if (!p) {
          if (store.product || inside.has(people)) say('wrong', `${store.name}: ${store.product ? `product ${want}` : want} is missing${store.product ? (own.some((x) => productPlan(x.store_identifier)?.people === people) ? ' (there is one under another id)' : '') : `: package ${productId(people)} has none`}`)
          continue
        }
        found.push({ type, people, product: p })
        const duration = p.subscription?.duration
        check(p.type === 'subscription' && (duration === 'P1Y' || duration === 'P12M'), `${store.name}: ${want} renews every year`, `its period is ${duration ?? 'unknown'}, and the app would sell it as a yearly plan`)
        if (p.subscription?.trial_duration) say('wrong', `${store.name}: ${want} has a free trial. Nothing in the app says so, and both stores ask for it`)
        const price = p.indicative_price
        const cents = Math.round(Number(price?.amount_micros) / 10_000)
        const right = planPriceUsd(people)
        if (!price || !Number.isFinite(cents)) say('skipped', `${store.name}: RevenueCat has no price for ${want}. Look in the store: $${right}`)
        else if (price.currency !== 'USD') say('skipped', `${store.name}: RevenueCat gives the price of ${want} in ${price.currency}. Look at the US price in the store: $${right}`)
        else check(cents === right * 100, `${store.name}: ${want} costs $${right}`, `it costs $${(cents / 100).toFixed(2)}`)
        if (store.product && inside.has(people)) check(inside.get(people)!.has(p.id), `Offering: package ${productId(people)} has the ${store.name} product`, 'attach it, or that app shows no price')
      }
      for (const p of own) if (!found.some((x) => x.product.id === p.id)) say('wrong', `${store.name}: product ${p.store_identifier} is not one we sell. Archive it (${store.product === null ? 'it is in none of our packages' : productPlan(p.store_identifier)?.period === 'monthly' ? 'no monthly plan is sold' : 'unknown id'})`)

      if (type === 'stripe') {
        // RevenueCat keys what a customer has by product id: with one id in two stores, one subscription hides the other.
        const shared = own.filter((p) => live.some((x) => x.app_id !== app.id && x.store_identifier === p.store_identifier && apps.some((a) => a.id === x.app_id && a.type !== 'stripe')))
        for (const p of shared) say('wrong', `Stripe: product ${p.store_identifier} has the id of a product in a phone store. Give it another, such as ${webProductId(productPlan(p.store_identifier)?.people ?? 1)}: somebody who has both would look as if they had one`)
        const sold = found.filter((x) => x.type === 'stripe')
        const unnamed = sold.filter((x) => productPlan(x.product.store_identifier)?.people !== x.people)
        const line = unnamed.map((x) => `${x.product.store_identifier}=${x.people}`).join(',')
        if (env.STRIPE_PRODUCTS === undefined && unnamed.length) say('skipped', `Stripe: STRIPE_PRODUCTS is not in this environment. The server needs STRIPE_PRODUCTS=${line}`)
        else {
          const known = parseStripeProducts(env.STRIPE_PRODUCTS)
          check(unnamed.every((x) => known.get(x.product.store_identifier) === x.people), 'Stripe: STRIPE_PRODUCTS names every product with its number of people', `set STRIPE_PRODUCTS=${line} on the server, or a yearly plan can be taken for a monthly one`)
        }
      }

      if (!given) say('skipped', `${store.name}: ${store.keyName} is not in this environment`)
      else {
        const match = (await keysOf(app)).find((k) => k.key === given)
        const sandbox = match?.environment === 'sandbox' || given.startsWith('strp_sb_')
        // Trying the Stripe sandbox, with both of its keys: then the sandbox key is the right one.
        const trying = type === 'stripe' && !!env.STRIPE_CHECK_KEY?.trim().startsWith('rk_test_')
        check(!!match && sandbox === trying, `${store.name}: ${store.keyName} is this app's public key`, match ? (sandbox ? 'it is the sandbox key: nobody would be charged' : 'it is the live key, and STRIPE_CHECK_KEY is the sandbox’s') : 'it belongs to another app or project')
      }
    }

    // ── entitlements: the names the API reads ──
    const names = entitlements.filter((e) => e.state !== 'inactive').map((e) => e.lookup_key)
    check(names.length === ENTITLED.length && ENTITLED.every((e) => names.includes(e)), `Entitlements: exactly ${ENTITLED.join(', ')}`, `there are: ${names.join(', ') || 'none'}`)
    for (const name of ENTITLED) {
      const e = entitlements.find((x) => x.lookup_key === name)
      if (!e) continue
      const has = new Set((await list<Product>(`${base}/entitlements/${e.id}/products?limit=100`, key)).map((p) => p.id))
      const bad = found.flatMap(({ type, people, product }) => {
        const should = entitlementsFor(people).includes(name)
        const where = `${STORES[type].name} ${product.store_identifier} (${people} ${people === 1 ? 'person' : 'people'})`
        return has.has(product.id) === should ? [] : [`Entitlement ${name}: ${should ? `${where} is not attached` : `${where} is attached and must not be: everybody with that plan would get another number of people`}`]
      })
      for (const text of bad) say('wrong', text)
      if (!bad.length) say('ok', `Entitlement ${name}: the right products are attached`)
    }

    // ── the webhook as RevenueCat has it ──
    const url = `${api}/api/billing/revenuecat`
    const hook = hooks.find((h) => h.url === url)
    if (!hook) say('wrong', `Webhook: none goes to ${url}`)
    else {
      check(hook.status !== 'disabled', 'Webhook: it is active', 'it is switched off, and events meanwhile are never sent')
      check(hook.environment === null, 'Webhook: it sends purchases and test purchases', `it sends only ${hook.environment}`)
      check(!hook.app_id, 'Webhook: it is for every app', 'it is for one app only')
      check(!hook.event_types?.length, 'Webhook: it sends every kind of event', 'it is limited to some')
    }
  }

  // ── the key our API reads accounts with ──
  const v1 = env.REVENUECAT_SECRET_KEY?.trim()
  if (!v1) say('skipped', 'REVENUECAT_SECRET_KEY is not in this environment')
  else {
    // RevenueCat makes an empty customer for an id it does not know. This one says what it is.
    const res = await fetchImpl('https://api.revenuecat.com/v1/subscribers/sepia-setup-check', { headers: { authorization: `Bearer ${v1}`, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) })
    check(res.ok, 'REVENUECAT_SECRET_KEY reads accounts', `RevenueCat answered ${res.status}. It has to be a secret key for the REST API v1`)
  }

  // ── who sold what was bought on the web so far ──
  const stripe = env.STRIPE_CHECK_KEY?.trim()
  if (!stripe) say(env.EXPO_PUBLIC_REVENUECAT_WEB_KEY?.trim() ? 'wrong' : 'skipped', `STRIPE_CHECK_KEY is not in this environment${env.EXPO_PUBLIC_REVENUECAT_WEB_KEY?.trim() ? ': without it on the server the web sells nothing' : ''}`)
  else {
    const sales = await createStripeClient(stripe, fetchImpl).salesSince(null).catch((err: Error) => err)
    if (sales instanceof Error) say('wrong', `STRIPE_CHECK_KEY reads subscriptions: ${sales.message}. It has to be a restricted key with "Subscriptions: Read"`)
    else if (!sales.length) say('skipped', 'STRIPE_CHECK_KEY reads subscriptions, and there is none yet. Buy one in the sandbox to see who sells it')
    else {
      const ordinary = sales.filter((s) => !s.managed).length
      check(!ordinary, `Stripe: all ${sales.length} web sales so far were sold by Stripe (Managed Payments)`, `${ordinary} were ordinary sales, and the sales tax on them is ours`)
    }
  }

  // ── our own answer ──
  const auth = env.REVENUECAT_WEBHOOK_AUTH?.trim()
  const ring = (authorization: string | null) =>
    fetchImpl(`${api}/api/billing/revenuecat`, { method: 'POST', headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) }, body: JSON.stringify({ api_version: '1.0', event: { id: `setup-check-${randomUUID()}`, type: 'TEST' } }), signal: AbortSignal.timeout(20_000) })
  const stranger = await ring('Bearer not-the-secret')
  check(stranger.status === 401, 'Our webhook refuses a wrong secret', stranger.status === 404 ? 'it answers 404: REVENUECAT_WEBHOOK_AUTH is not set on the server' : `it answers ${stranger.status}`)
  if (!auth) say('skipped', 'REVENUECAT_WEBHOOK_AUTH is not in this environment')
  else {
    const res = await ring(auth)
    const body = (await res.json().catch(() => null)) as { outcome?: string } | null
    check(res.status === 200 && body?.outcome === 'test', 'Our webhook takes the secret and a test event', `it answers ${res.status}. The value here and on the server differ`)
  }
  return out
}

/** What no key can read. Looked at by a person, once. */
export const BY_HAND = [
  'App Store Connect: the Paid Apps agreement is active; the plan for 10 people is level 1 of the one group and the plan for 1 person level 10, in order; Family Sharing is off for all; Billing Grace Period is 16 days; the notification URLs are RevenueCat’s.',
  'Google Play Console: the yearly base plan of every size is active, with a grace period; real-time notifications go to RevenueCat’s topic; no other base plan or offer is active.',
  'Stripe: Managed Payments is on and every product has a tax code it takes. The statement descriptor is SEPIAPRIVACY. The customer portal lets people switch between our ten prices (more people now and charged at once, fewer at the end of the period) and cancel at the end of the period.',
  'RevenueCat, the Stripe app: "Use Managed Payments when available" is ticked, and the customer portal’s login link is set. Without the link nobody can change or cancel a web plan from the app.',
  'RevenueCat, Project settings, General: "Transfer to new App User ID".',
]

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const findings = await checkStores(process.env).catch((err: unknown): Finding[] => [{ state: 'wrong', text: err instanceof Error ? err.message : 'The check could not finish' }])
  const mark = { ok: 'ok     ', wrong: 'WRONG  ', skipped: 'unseen ' }
  for (const f of findings) console.log(`${mark[f.state]}${f.text}`)
  console.log('\nNo key can read these. Look yourself:')
  for (const line of BY_HAND) console.log(`- ${line}`)
  const wrong = findings.filter((f) => f.state === 'wrong').length
  console.log(wrong ? `\n${wrong} to put right.` : '\nNothing wrong in what could be read.')
  process.exitCode = wrong ? 1 : 0
}
