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
//
// The API: https://www.revenuecat.com/docs/api-v2 (projects, apps, products, entitlements, offerings, webhook integrations)

import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { ENTITLEMENTS, productPlan, PRODUCTS, type PaidPlan } from '@sepia/contracts'
import { PLANS } from '../../../packages/brand/src/plans.ts'

const BUNDLE = 'com.sepiaprivacy.app'
const PLAN_IDS = ['sepia', 'family'] as const
type AppType = 'app_store' | 'play_store' | 'rc_billing'
const STORES: Record<AppType, { name: string; product: (p: PaidPlan) => string; keyName: string }> = {
  app_store: { name: 'App Store', product: (p) => PRODUCTS[p].yearly, keyName: 'EXPO_PUBLIC_REVENUECAT_IOS_KEY' },
  play_store: { name: 'Google Play', product: (p) => `${p}:yearly`, keyName: 'EXPO_PUBLIC_REVENUECAT_ANDROID_KEY' },
  rc_billing: { name: 'Web Billing', product: (p) => PRODUCTS[p].yearly, keyName: 'EXPO_PUBLIC_REVENUECAT_WEB_KEY' },
}
/** In cents, from the one place prices are kept. */
const priceOf = (p: PaidPlan): number => Number(PLANS.find((x) => x.id === p)!.price.match(/^\$(\d+)\/year$/)![1]) * 100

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
    type App = { id: string; type: string; app_store?: { bundle_id?: string | null; subscription_key_configured?: boolean; app_store_connect_api_key_configured?: boolean }; play_store?: { package_name?: string | null; play_service_account_credentials_configured?: boolean }; rc_billing?: { stripe_account_id?: string | null } }
    const [apps, products, entitlements, offerings, hooks] = await Promise.all([
      list<App>(`${base}/apps?limit=100`, key),
      list<Product>(`${base}/products?limit=100&expand=items.indicative_price`, key),
      list<{ id: string; lookup_key: string; state?: string }>(`${base}/entitlements?limit=100`, key),
      list<{ id: string; lookup_key: string; is_current: boolean }>(`${base}/offerings?limit=100`, key),
      list<{ url: string; environment: string | null; event_types: string[] | null; app_id: string | null; status?: string }>(`${base}/integrations/webhooks?limit=100`, key),
    ])

    // ── the three store apps, their credentials and their products ──
    const live = products.filter((p) => p.state !== 'inactive')
    const idOf = new Map<string, Product>()
    for (const type of Object.keys(STORES) as AppType[]) {
      const store = STORES[type]
      const mine = apps.filter((a) => a.type === type)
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
      } else check(!!app.rc_billing?.stripe_account_id, `${store.name}: a Stripe account is connected`, 'nobody can be charged on the web')

      const own = live.filter((p) => p.app_id === app.id)
      for (const plan of PLAN_IDS) {
        const want = store.product(plan)
        const p = own.find((x) => x.store_identifier === want)
        if (!p) {
          say('wrong', `${store.name}: product ${want} is missing${own.some((x) => productPlan(x.store_identifier)?.plan === plan) ? ' (there is one under another id)' : ''}`)
          continue
        }
        idOf.set(`${type}:${plan}`, p)
        const duration = p.subscription?.duration
        check(p.type === 'subscription' && (duration === 'P1Y' || duration === 'P12M'), `${store.name}: ${want} renews every year`, `its period is ${duration ?? 'unknown'}, and the app would sell it as a yearly plan`)
        if (p.subscription?.trial_duration) say('wrong', `${store.name}: ${want} has a free trial. Nothing in the app says so, and both stores ask for it`)
        const price = p.indicative_price
        const cents = Math.round(Number(price?.amount_micros) / 10_000)
        if (!price || !Number.isFinite(cents)) say('skipped', `${store.name}: RevenueCat has no price for ${want}. Look in the store: $${priceOf(plan) / 100}`)
        else if (price.currency !== 'USD') say('skipped', `${store.name}: RevenueCat gives the price of ${want} in ${price.currency}. Look at the US price in the store: $${priceOf(plan) / 100}`)
        else check(cents === priceOf(plan), `${store.name}: ${want} costs $${priceOf(plan) / 100}`, `it costs $${(cents / 100).toFixed(2)}`)
      }
      for (const p of own) if (!PLAN_IDS.some((plan) => store.product(plan) === p.store_identifier)) say('wrong', `${store.name}: product ${p.store_identifier} is not one we sell. Archive it (${productPlan(p.store_identifier)?.period === 'monthly' ? 'no monthly plan is sold' : 'unknown id'})`)

      const given = env[store.keyName]?.trim()
      if (!given) say('skipped', `${store.name}: ${store.keyName} is not in this environment`)
      else {
        const keys = await list<{ key: string; environment?: string }>(`${base}/apps/${app.id}/public_api_keys?limit=100`, key)
        const match = keys.find((k) => k.key === given)
        check(!!match && match.environment !== 'sandbox', `${store.name}: ${store.keyName} is this app's public key`, match ? 'it is the sandbox key: nobody would be charged' : 'it belongs to another app or project')
      }
    }

    // ── entitlements: the names the API reads ──
    const names = entitlements.filter((e) => e.state !== 'inactive').map((e) => e.lookup_key)
    check(names.length === 2 && PLAN_IDS.every((p) => names.includes(ENTITLEMENTS[p])), 'Entitlements: exactly sepia and family', `there are: ${names.join(', ') || 'none'}`)
    for (const plan of PLAN_IDS) {
      const e = entitlements.find((x) => x.lookup_key === ENTITLEMENTS[plan])
      if (!e) continue
      const has = new Set((await list<Product>(`${base}/entitlements/${e.id}/products?limit=100`, key)).map((p) => p.id))
      for (const [slot, p] of idOf) {
        const its = slot.endsWith(':family') ? 'family' : 'sepia'
        // Family includes Sepia Privacy; Sepia Privacy must never open Family.
        const should = plan === 'sepia' || its === 'family'
        const where = `${STORES[slot.split(':')[0] as AppType].name} ${p.store_identifier}`
        if (has.has(p.id) !== should) say('wrong', `Entitlement ${plan}: ${should ? `${where} is not attached` : `${where} is attached and must not be: everybody with that plan would get Family`}`)
      }
      if (out.every((f) => f.state !== 'wrong' || !f.text.startsWith(`Entitlement ${plan}:`))) say('ok', `Entitlement ${plan}: the right products are attached`)
    }

    // ── the offering the apps read ──
    const current = offerings.filter((o) => o.is_current)
    check(current.length === 1 && current[0]!.lookup_key === 'default', 'Offerings: default is the current one', current.length ? `the current one is ${current[0]!.lookup_key}` : 'none is current, so no app has anything to sell')
    if (current[0]) {
      const packages = await list<{ id: string; lookup_key: string }>(`${base}/offerings/${current[0].id}/packages?limit=100`, key)
      for (const plan of PLAN_IDS) {
        const want = PRODUCTS[plan].yearly
        const pkg = packages.find((p) => p.lookup_key === want)
        if (!pkg) {
          say('wrong', `Offering: package ${want} is missing`)
          continue
        }
        const inside = new Set((await list<{ product: Product }>(`${base}/packages/${pkg.id}/products?limit=100`, key)).map((x) => x.product.id))
        for (const type of Object.keys(STORES) as AppType[]) {
          const p = idOf.get(`${type}:${plan}`)
          if (p) check(inside.has(p.id), `Offering: package ${want} has the ${STORES[type].name} product`, 'attach it, or that app shows no price')
        }
      }
      for (const p of packages) if (!PLAN_IDS.some((plan) => PRODUCTS[plan].yearly === p.lookup_key)) say('wrong', `Offering: package ${p.lookup_key} is not one we sell. Remove it`)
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
  'App Store Connect: the Paid Apps agreement is active; Family is level 1 and Sepia Privacy level 2 of the one group; Family Sharing is off for both; Billing Grace Period is 16 days; the notification URLs are RevenueCat’s.',
  'Google Play Console: both yearly base plans are active, with a grace period; real-time notifications go to RevenueCat’s topic; no other base plan or offer is active.',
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
