// `store-check` against a made-up RevenueCat project, in the shapes its REST API v2 documents
// (https://www.revenuecat.com/docs/api-v2): a finished setup passes, each mistake is named, and no key is ever printed.

import { describe, expect, it } from 'vitest'
import { checkStores } from '../scripts/store-check.ts'
import { PLAN_SIZES, planPriceUsd } from '@sepia/core'
import { entitlementsFor, playProductId, productId, webProductId } from '@sepia/contracts'

const ENV = {
  REVENUECAT_CHECK_KEY: 'sk_check_SECRET1',
  REVENUECAT_SECRET_KEY: 'sk_v1_SECRET2',
  REVENUECAT_WEBHOOK_AUTH: 'Bearer SECRET3',
  PUBLIC_URL: 'https://api.example.com/',
  EXPO_PUBLIC_REVENUECAT_IOS_KEY: 'appl_KEY4',
  EXPO_PUBLIC_REVENUECAT_ANDROID_KEY: 'goog_KEY5',
  EXPO_PUBLIC_REVENUECAT_WEB_KEY: 'strp_KEY6',
  STRIPE_PRODUCTS: PLAN_SIZES.map((n) => `prod_Qx7${n}Lm=${n}`).join(','),
  STRIPE_CHECK_KEY: 'rk_live_SECRET7',
}

const product = (id: string, app: string, store: string, dollars: number, over: object = {}) => ({ object: 'product', state: 'active', id, app_id: app, store_identifier: store, type: 'subscription', subscription: { duration: 'P1Y', grace_period_duration: null, trial_duration: null }, indicative_price: { object: 'indicative_price', currency: 'USD', country: 'US', amount_micros: dollars * 1_000_000 }, ...over })

/** A project set up as docs/billing.md says: `ios1` to `ios10`, `play1` to `play10`, and `web1` to `web10` with ids only Stripe knows. */
const finished = () => {
  const products = PLAN_SIZES.flatMap((n) => [product(`ios${n}`, 'ios', productId(n), planPriceUsd(n)), product(`play${n}`, 'play', playProductId(n), planPriceUsd(n)), product(`web${n}`, 'web', `prod_Qx7${n}Lm`, planPriceUsd(n))])
  const names = [...new Set(PLAN_SIZES.flatMap(entitlementsFor))]
  const size = (id: string) => Number(id.match(/\d+$/)![0])
  return {
    apps: [
      { id: 'ios', type: 'app_store', app_store: { bundle_id: 'com.sepiaprivacy.app', subscription_key_configured: true, app_store_connect_api_key_configured: true } },
      { id: 'play', type: 'play_store', play_store: { package_name: 'com.sepiaprivacy.app', play_service_account_credentials_configured: true } },
      { id: 'web', type: 'stripe', stripe: { stripe_account_id: 'acct_x' } },
    ] as { id: string; type: string; [k: string]: unknown }[],
    products,
    entitlements: names.map((lookup_key) => ({ id: `e_${lookup_key}`, lookup_key, state: 'active' })),
    attached: Object.fromEntries(names.map((name) => [`e_${name}`, products.map((p) => p.id).filter((id) => entitlementsFor(size(id)).includes(name))])) as Record<string, string[]>,
    offerings: [{ id: 'o1', lookup_key: 'default', is_current: true }],
    packages: PLAN_SIZES.map((n) => ({ id: `k${n}`, lookup_key: productId(n) })),
    inside: Object.fromEntries(PLAN_SIZES.map((n) => [`k${n}`, [`ios${n}`, `play${n}`, `web${n}`]])) as Record<string, string[]>,
    hooks: [{ url: 'https://api.example.com/api/billing/revenuecat', environment: null as string | null, event_types: null as string[] | null, app_id: null, status: 'active' }],
    keys: { ios: 'appl_KEY4', play: 'goog_KEY5', web: 'strp_KEY6' } as Record<string, string>,
    ourSecret: 'Bearer SECRET3' as string | null,
    /** What Stripe has: a subscription each, and whether Stripe sold it. */
    sales: [true] as boolean[],
  }
}
type Project = ReturnType<typeof finished>
const its = (p: Project, id: string) => p.products.find((x) => x.id === id)!

const run = async (change: (p: Project) => void = () => {}, env: Record<string, string | undefined> = ENV) => {
  const p = finished()
  change(p)
  const byId = (ids: string[]) => ids.map((id) => p.products.find((x) => x.id === id)!).filter(Boolean)
  const calls: string[] = []
  const fake: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    calls.push(`${init?.method ?? 'GET'} ${url.host}${url.pathname}`)
    const auth = new Headers(init?.headers).get('authorization')
    if (url.host === 'api.example.com') {
      if (!p.ourSecret) return Response.json({ error: 'not_found' }, { status: 404 })
      return auth === p.ourSecret ? Response.json({ ok: true, outcome: JSON.parse(String(init!.body)).event.type === 'TEST' ? 'test' : 'applied' }) : Response.json({ error: 'unauthorized' }, { status: 401 })
    }
    if (url.host === 'api.stripe.com') return /^Bearer rk_(live|test)_SECRET7$/.test(auth!) ? Response.json({ data: p.sales.map((enabled, i) => ({ id: `sub_${i}`, created: i, managed_payments: enabled ? { enabled } : null })), has_more: false }) : Response.json({ error: { message: `Invalid key ${auth}` } }, { status: 401 })
    if (url.pathname.startsWith('/v1/')) return auth === 'Bearer sk_v1_SECRET2' ? Response.json({ subscriber: {} }) : new Response('no', { status: 401 })
    if (auth !== 'Bearer sk_check_SECRET1') return Response.json({ message: `bad key ${auth}` }, { status: 401 })
    const path = url.pathname.replace('/v2/projects', '').replace(/^\/proj1/, '')
    // Two pages, as a long list comes.
    const page = (items: unknown[]) => {
      const second = url.searchParams.get('starting_after') !== null
      const half = Math.ceil(items.length / 2)
      return Response.json({ object: 'list', items: items.length < 3 ? items : second ? items.slice(half) : items.slice(0, half), next_page: items.length >= 3 && !second ? `${url.pathname}?starting_after=x` : null, url: url.pathname })
    }
    if (path === '') return page([{ id: 'proj1' }])
    if (path === '/apps') return page(p.apps)
    if (path === '/products') return page(p.products)
    if (path === '/entitlements') return page(p.entitlements)
    if (path === '/offerings') return page(p.offerings)
    if (path === '/integrations/webhooks') return page(p.hooks)
    if (path === '/offerings/o1/packages') return page(p.packages)
    const m = path.match(/^\/(entitlements|packages|apps)\/(\w+)\/(products|public_api_keys)$/)
    if (m?.[1] === 'entitlements') return page(byId(p.attached[m[2]!]!))
    if (m?.[1] === 'packages') return page(byId(p.inside[m[2]!]!).map((product) => ({ product, eligibility_criteria: 'all' })))
    if (m?.[1] === 'apps') return page([{ key: p.keys[m[2]!], environment: p.keys[m[2]!]!.startsWith('strp_sb_') ? 'sandbox' : 'production' }])
    return new Response('?', { status: 404 })
  }
  const findings = await checkStores(env, fake)
  // Whatever it says, it never says a key.
  expect(JSON.stringify(findings)).not.toMatch(/SECRET\d|KEY\d/)
  return { wrong: findings.filter((f) => f.state === 'wrong').map((f) => f.text), skipped: findings.filter((f) => f.state === 'skipped').map((f) => f.text), ok: findings.filter((f) => f.state === 'ok').length, calls }
}

describe('store-check', () => {
  it('passes a finished setup, and only reads', async () => {
    const r = await run()
    expect(r.wrong).toEqual([])
    expect(r.skipped).toEqual([])
    expect(r.ok).toBeGreaterThan(50)
    expect(r.calls.filter((c) => !c.startsWith('GET '))).toEqual(['POST api.example.com/api/billing/revenuecat', 'POST api.example.com/api/billing/revenuecat'])
  })

  const mistakes: [string, (p: Project) => void, RegExp][] = [
    ['a monthly period on a yearly product', (p) => void (its(p, 'ios1').subscription.duration = 'P1M'), /App Store: sepia_yearly renews every year: its period is P1M/],
    ['a wrong price', (p) => void (its(p, 'play4').indicative_price.amount_micros = 18_990_000), /Google Play: sepia_4:yearly costs \$216: it costs \$18\.99/],
    ['a wrong price on the web', (p) => void (its(p, 'web2').indicative_price.amount_micros = 69_000_000), /Stripe: the product for 2 people costs \$118: it costs \$69\.00/],
    ['a product that is missing', (p) => void p.products.splice(p.products.indexOf(its(p, 'play1')), 1), /Google Play: product sepia:yearly is missing/],
    ['a size that is missing on the web', (p) => void (p.inside.k3 = ['ios3', 'play3']), /Stripe: the product for 3 people is missing: package sepia_3_yearly has none/],
    ['a product no package has', (p) => void p.products.push(product('web99', 'web', 'prod_Other', 8)), /Stripe: product prod_Other is not one we sell\. Archive it \(it is in none of our packages\)/],
    ['a monthly product', (p) => void p.products.push(product('p7', 'ios', 'sepia_monthly', 8)), /App Store: product sepia_monthly is not one we sell\. Archive it \(no monthly plan is sold\)/],
    ['the family product that was once planned', (p) => void p.products.push(product('p8', 'ios', 'family_yearly', 149)), /App Store: product family_yearly is not one we sell/],
    ['another entitlement name', (p) => void (p.entitlements[0]!.lookup_key = 'pro'), /Entitlements: exactly sepia, sepia_2, .*, sepia_10: there are: pro, sepia_2/],
    ['more people than were bought', (p) => void p.attached.e_sepia_5!.push('web1'), /Entitlement sepia_5: Stripe prod_Qx71Lm \(1 person\) is attached and must not be/],
    ['a product without its entitlement', (p) => void (p.attached.e_sepia = p.attached.e_sepia!.filter((id) => id !== 'play4')), /Entitlement sepia: Google Play sepia_4:yearly \(4 people\) is not attached/],
    ['a size nobody can tell', (p) => void (p.attached.e_sepia_3 = ['ios3', 'play3']), /Entitlement sepia_3: Stripe prod_Qx73Lm \(3 people\) is not attached/],
    ['the web on the engine that cannot hand over sales tax', (p) => void p.apps.push({ id: 'old', type: 'rc_billing' }), /Web: there is a RevenueCat Web Billing app/],
    ['no current offering', (p) => void (p.offerings[0]!.is_current = false), /none is current/],
    ['a package without one store', (p) => void (p.inside.k1 = ['ios1', 'web1']), /package sepia_yearly has the Google Play product: attach it/],
    ['a package that is missing', (p) => void p.packages.pop(), /package sepia_10_yearly is missing/],
    ['a webhook for one environment', (p) => void (p.hooks[0]!.environment = 'production'), /it sends only production/],
    ['a webhook to another place', (p) => void (p.hooks[0]!.url = 'https://old.example.com/hook'), /none goes to https:\/\/api\.example\.com\/api\/billing\/revenuecat/],
    ['a public key of another app', (p) => void (p.keys.ios = 'appl_other'), /EXPO_PUBLIC_REVENUECAT_IOS_KEY is this app's public key: it belongs to another app/],
    ['another secret on the server', (p) => void (p.ourSecret = 'Bearer else'), /takes the secret and a test event: it answers 401/],
    ['no secret on the server', (p) => void (p.ourSecret = null), /it answers 404: REVENUECAT_WEBHOOK_AUTH is not set/],
    ['no Stripe account', (p) => void ((p.apps[2] as unknown as { stripe: { stripe_account_id: unknown } }).stripe.stripe_account_id = null), /a Stripe account is connected: nobody can be charged/],
  ]
  it.each(mistakes)('names %s', async (_name, change, says) => {
    const { wrong } = await run(change)
    expect(wrong.join('\n')).toMatch(says)
  })

  it('Stripe’s ids: the server has to know each one and its size, and the line to set is given', async () => {
    const all = PLAN_SIZES.map((n) => `prod_Qx7${n}Lm=${n}`).join(',')
    expect((await run(() => {}, { ...ENV, STRIPE_PRODUCTS: 'prod_Qx71Lm=1,prod_Qx72Lm=3' })).wrong).toEqual([expect.stringContaining(`set STRIPE_PRODUCTS=${all} on the server`)])
    expect((await run(() => {}, { ...ENV, STRIPE_PRODUCTS: undefined })).skipped).toEqual([expect.stringContaining(`The server needs STRIPE_PRODUCTS=${all}`)])
    // Products made in Stripe with ids of ours need no list.
    const named = await run((p) => p.products.forEach((x) => void (x.app_id === 'web' && (x.store_identifier = webProductId(Number(x.id.match(/\d+$/)![0]))))), { ...ENV, STRIPE_PRODUCTS: '' })
    expect(named.wrong).toEqual([])
    // Not the App Store's: RevenueCat would show somebody with both as having one.
    const same = await run((p) => void (its(p, 'web2').store_identifier = 'sepia_2_yearly'), { ...ENV, STRIPE_PRODUCTS: PLAN_SIZES.filter((n) => n !== 2).map((n) => `prod_Qx7${n}Lm=${n}`).join(',') })
    expect(same.wrong).toEqual([expect.stringMatching(/^Stripe: product sepia_2_yearly has the id of a product in a phone store\. Give it another, such as sepia_2_yearly_web/)])
  })

  it('says who sold what was bought on the web so far', async () => {
    expect((await run((p) => void (p.sales = [true, false, true]))).wrong).toEqual([expect.stringMatching(/all 3 web sales so far were sold by Stripe .*: 1 were ordinary sales/)])
    expect((await run((p) => void (p.sales = []))).skipped).toEqual([expect.stringMatching(/there is none yet/)])
    expect((await run(() => {}, { ...ENV, STRIPE_CHECK_KEY: 'rk_live_SECRET8' })).wrong).toEqual([expect.stringMatching(/STRIPE_CHECK_KEY reads subscriptions: Stripe GET subscriptions: 401\./)])
    expect((await run(() => {}, { ...ENV, STRIPE_CHECK_KEY: '' })).wrong).toEqual([expect.stringMatching(/without it on the server the web sells nothing/)])
  })

  it('a sandbox beside the live Stripe app: the keys say which one is looked at, and a sandbox key never passes for a live one', async () => {
    const two = (p: Project) => {
      p.apps.push({ id: 'trial', type: 'stripe', stripe: { stripe_account_id: 'acct_y' } })
      p.keys.trial = 'strp_sb_KEY8'
      p.products.push(...PLAN_SIZES.map((n) => product(`trial${n}`, 'trial', `prod_Sb${n}`, planPriceUsd(n))))
      for (const n of PLAN_SIZES) p.inside[`k${n}`]!.push(`trial${n}`)
      for (const [e, ids] of Object.entries(p.attached)) ids.push(...PLAN_SIZES.filter((n) => entitlementsFor(n).includes(e.slice(2))).map((n) => `trial${n}`))
    }
    expect((await run(two)).wrong).toEqual([])
    const sandbox = { ...ENV, EXPO_PUBLIC_REVENUECAT_WEB_KEY: 'strp_sb_KEY8', STRIPE_PRODUCTS: PLAN_SIZES.map((n) => `prod_Sb${n}=${n}`).join(',') }
    expect((await run(two, { ...sandbox, STRIPE_CHECK_KEY: 'rk_test_SECRET7' })).wrong).toEqual([])
    expect((await run(two, sandbox)).wrong).toEqual([expect.stringMatching(/it is the sandbox key: nobody would be charged/)])
    expect((await run(two, { ...ENV, STRIPE_CHECK_KEY: 'rk_test_SECRET7' })).wrong).toEqual([expect.stringMatching(/it is the live key, and STRIPE_CHECK_KEY is the sandbox/)])
    expect((await run(two, { ...ENV, EXPO_PUBLIC_REVENUECAT_WEB_KEY: '', STRIPE_CHECK_KEY: '' })).skipped.join('\n')).toMatch(/Stripe: 2 apps in the project/)
  })

  it('a wrong or missing key is said without repeating it, and what was not given is not called right', async () => {
    await expect(run(() => {}, { ...ENV, REVENUECAT_CHECK_KEY: 'sk_wrong_SECRET9' })).rejects.toThrow(/^RevenueCat answered 401 to \/v2\/projects$/)
    expect((await run(() => {}, { ...ENV, REVENUECAT_CHECK_KEY: '' })).wrong[0]).toMatch(/^REVENUECAT_CHECK_KEY is not set/)
    const bare = await run(() => {}, { REVENUECAT_CHECK_KEY: ENV.REVENUECAT_CHECK_KEY, PUBLIC_URL: ENV.PUBLIC_URL })
    expect(bare.wrong).toEqual([])
    expect(bare.skipped).toHaveLength(7)
  })
})
