// `store-check` against a made-up RevenueCat project, in the shapes its REST API v2 documents
// (https://www.revenuecat.com/docs/api-v2): a finished setup passes, each mistake is named, and no key is ever printed.

import { describe, expect, it } from 'vitest'
import { checkStores } from '../scripts/store-check.ts'

const ENV = {
  REVENUECAT_CHECK_KEY: 'sk_check_SECRET1',
  REVENUECAT_SECRET_KEY: 'sk_v1_SECRET2',
  REVENUECAT_WEBHOOK_AUTH: 'Bearer SECRET3',
  PUBLIC_URL: 'https://api.example.com/',
  EXPO_PUBLIC_REVENUECAT_IOS_KEY: 'appl_KEY4',
  EXPO_PUBLIC_REVENUECAT_ANDROID_KEY: 'goog_KEY5',
  EXPO_PUBLIC_REVENUECAT_WEB_KEY: 'rcb_KEY6',
}

const product = (id: string, app: string, store: string, dollars: number, over: object = {}) => ({ object: 'product', state: 'active', id, app_id: app, store_identifier: store, type: 'subscription', subscription: { duration: 'P1Y', grace_period_duration: null, trial_duration: null }, indicative_price: { object: 'indicative_price', currency: 'USD', country: 'US', amount_micros: dollars * 1_000_000 }, ...over })

/** A project set up as docs/billing.md says. */
const finished = () => {
  const products = [product('p1', 'ios', 'sepia_yearly', 69), product('p2', 'ios', 'family_yearly', 149), product('p3', 'play', 'sepia:yearly', 69), product('p4', 'play', 'family:yearly', 149), product('p5', 'web', 'sepia_yearly', 69), product('p6', 'web', 'family_yearly', 149)]
  return {
    apps: [
      { id: 'ios', type: 'app_store', app_store: { bundle_id: 'com.sepiaprivacy.app', subscription_key_configured: true, app_store_connect_api_key_configured: true } },
      { id: 'play', type: 'play_store', play_store: { package_name: 'com.sepiaprivacy.app', play_service_account_credentials_configured: true } },
      { id: 'web', type: 'rc_billing', rc_billing: { stripe_account_id: 'acct_x', default_currency: 'USD' } },
    ] as { id: string; type: string; [k: string]: unknown }[],
    products,
    entitlements: [{ id: 'e1', lookup_key: 'sepia', state: 'active' }, { id: 'e2', lookup_key: 'family', state: 'active' }],
    attached: { e1: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'], e2: ['p2', 'p4', 'p6'] } as Record<string, string[]>,
    offerings: [{ id: 'o1', lookup_key: 'default', is_current: true }],
    packages: [{ id: 'k1', lookup_key: 'sepia_yearly' }, { id: 'k2', lookup_key: 'family_yearly' }],
    inside: { k1: ['p1', 'p3', 'p5'], k2: ['p2', 'p4', 'p6'] } as Record<string, string[]>,
    hooks: [{ url: 'https://api.example.com/api/billing/revenuecat', environment: null as string | null, event_types: null as string[] | null, app_id: null, status: 'active' }],
    keys: { ios: 'appl_KEY4', play: 'goog_KEY5', web: 'rcb_KEY6' } as Record<string, string>,
    ourSecret: 'Bearer SECRET3' as string | null,
  }
}

const run = async (change: (p: ReturnType<typeof finished>) => void = () => {}, env: Record<string, string | undefined> = ENV) => {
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
    if (m?.[1] === 'apps') return page([{ key: p.keys[m[2]!], environment: 'production' }])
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
    expect(r.ok).toBeGreaterThan(25)
    expect(r.calls.filter((c) => !c.startsWith('GET '))).toEqual(['POST api.example.com/api/billing/revenuecat', 'POST api.example.com/api/billing/revenuecat'])
  })

  const mistakes: [string, (p: ReturnType<typeof finished>) => void, RegExp][] = [
    ['a monthly period on a yearly product', (p) => void (p.products[0]!.subscription.duration = 'P1M'), /App Store: sepia_yearly renews every year: its period is P1M/],
    ['a wrong price', (p) => void (p.products[3]!.indicative_price.amount_micros = 14_990_000), /Google Play: family:yearly costs \$149: it costs \$14\.99/],
    ['a product that is missing', (p) => void p.products.splice(2, 1), /Google Play: product sepia:yearly is missing/],
    ['a monthly product', (p) => void p.products.push(product('p7', 'ios', 'sepia_monthly', 8)), /App Store: product sepia_monthly is not one we sell\. Archive it \(no monthly plan is sold\)/],
    ['another entitlement name', (p) => void (p.entitlements[0]!.lookup_key = 'pro'), /Entitlements: exactly sepia and family: there are: pro, family/],
    ['Family opened by Sepia Privacy', (p) => void p.attached.e2!.push('p1'), /Entitlement family: App Store sepia_yearly is attached and must not be/],
    ['a product without its entitlement', (p) => void (p.attached.e1 = ['p1', 'p2', 'p3', 'p5', 'p6']), /Entitlement sepia: Google Play family:yearly is not attached/],
    ['no current offering', (p) => void (p.offerings[0]!.is_current = false), /none is current/],
    ['a package without one store', (p) => void (p.inside.k1 = ['p1', 'p3']), /package sepia_yearly has the Web Billing product: attach it/],
    ['a webhook for one environment', (p) => void (p.hooks[0]!.environment = 'production'), /it sends only production/],
    ['a webhook to another place', (p) => void (p.hooks[0]!.url = 'https://old.example.com/hook'), /none goes to https:\/\/api\.example\.com\/api\/billing\/revenuecat/],
    ['a public key of another app', (p) => void (p.keys.ios = 'appl_other'), /EXPO_PUBLIC_REVENUECAT_IOS_KEY is this app's public key: it belongs to another app/],
    ['another secret on the server', (p) => void (p.ourSecret = 'Bearer else'), /takes the secret and a test event: it answers 401/],
    ['no secret on the server', (p) => void (p.ourSecret = null), /it answers 404: REVENUECAT_WEBHOOK_AUTH is not set/],
    ['no Stripe account', (p) => void ((p.apps[2] as unknown as { rc_billing: { stripe_account_id: unknown } }).rc_billing.stripe_account_id = null), /a Stripe account is connected: nobody can be charged/],
  ]
  it.each(mistakes)('names %s', async (_name, change, says) => {
    const { wrong } = await run(change)
    expect(wrong.join('\n')).toMatch(says)
  })

  it('a wrong or missing key is said without repeating it, and what was not given is not called right', async () => {
    await expect(run(() => {}, { ...ENV, REVENUECAT_CHECK_KEY: 'sk_wrong_SECRET9' })).rejects.toThrow(/^RevenueCat answered 401 to \/v2\/projects$/)
    expect((await run(() => {}, { ...ENV, REVENUECAT_CHECK_KEY: '' })).wrong[0]).toMatch(/^REVENUECAT_CHECK_KEY is not set/)
    const bare = await run(() => {}, { REVENUECAT_CHECK_KEY: ENV.REVENUECAT_CHECK_KEY, PUBLIC_URL: ENV.PUBLIC_URL })
    expect(bare.wrong).toEqual([])
    expect(bare.skipped).toHaveLength(5)
  })
})
