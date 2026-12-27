// A stand-in for RevenueCat on this computer, so that purchases can be tried on an iPhone simulator without any store
// account (apps/app/storekit/README.md). It answers the few calls the app's SDK and our API make, reads what StoreKit's
// local test environment signed (without checking the signature), and sends the webhooks RevenueCat documents
// (https://www.revenuecat.com/docs/integrations/webhooks/event-flows). Started by `local-stack --store`. It proves our
// side of the conversation. It proves nothing about RevenueCat, App Store Connect or money.

import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { entitlementsFor, productId, type RevenueCatEvent } from '@sepia/contracts'
import { PLAN_SIZES } from '@sepia/core'

const ENTITLED: Record<string, string[]> = Object.fromEntries(PLAN_SIZES.map((people) => [productId(people), entitlementsFor(people)]))

interface Sub {
  product: string
  /** Apple's id of the subscription, the same through renewals and changes: who owns it. */
  original: string
  transaction: string
  purchased: number
  expires: number
  grace: number | null
  renews: boolean
  billingIssue: boolean
  refunded: number | null
  /** The product it renews as. */
  next: string
}

/** The payload of a signed value from StoreKit. Not verified: this is a test tool on one computer. */
const payload = (jws: string): Record<string, any> => JSON.parse(Buffer.from(jws.split('.')[1]!, 'base64url').toString('utf8'))
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z'))

export function startRevenueCatStandIn(opts: { port: number; webhook: string; auth: string; /** How long the webhook takes, as on a normal day. */ delayMs?: number }): Promise<Server> {
  const customers = new Map<string, Sub | null>()
  const log: { at: string; what: string }[] = []
  /** Switched by the test: `down` answers 503 to purchases, as if the connection broke after the store took the money. */
  let down = false
  const note = (what: string) => void log.push({ at: new Date().toISOString(), what })

  const customer = (id: string) => {
    if (!customers.has(id)) customers.set(id, null)
    const s = customers.get(id) ?? null
    const now = Date.now()
    const entitlement = s && { expires_date: iso(s.refunded ?? s.expires), grace_period_expires_date: iso(s.grace), product_identifier: s.product, purchase_date: iso(s.purchased) }
    return {
      request_date: iso(now),
      request_date_ms: now,
      subscriber: {
        entitlements: s ? Object.fromEntries(ENTITLED[s.product]!.map((e) => [e, entitlement])) : {},
        first_seen: '2027-01-01T00:00:00Z',
        last_seen: iso(now),
        management_url: s ? 'https://apps.apple.com/account/subscriptions' : null,
        non_subscriptions: {},
        original_app_user_id: id,
        original_application_version: '1.0',
        original_purchase_date: '2027-01-01T00:00:00Z',
        other_purchases: {},
        subscriptions: s
          ? { [s.product]: { auto_resume_date: null, billing_issues_detected_at: s.billingIssue ? iso(s.expires) : null, expires_date: iso(s.refunded ?? s.expires), grace_period_expires_date: iso(s.grace), is_sandbox: true, original_purchase_date: iso(s.purchased), ownership_type: 'PURCHASED', period_type: 'normal', purchase_date: iso(s.purchased), refunded_at: iso(s.refunded), store: 'app_store', store_transaction_id: s.transaction, unsubscribe_detected_at: s.renews ? null : iso(now) } }
          : {},
      },
    }
  }

  const send = (type: string, over: Partial<RevenueCatEvent>) => {
    const event = { id: randomUUID(), type, event_timestamp_ms: Date.now(), environment: 'SANDBOX', store: 'APP_STORE', ...over }
    note(`webhook ${type}`)
    setTimeout(() => {
      void fetch(opts.webhook, { method: 'POST', headers: { 'content-type': 'application/json', authorization: opts.auth }, body: JSON.stringify({ api_version: '1.0', event }) }).then(
        (r) => note(`webhook ${type} -> ${r.status}`),
        () => note(`webhook ${type} -> no answer`),
      )
    }, opts.delayMs ?? 1500)
  }

  /** What StoreKit says now, as one subscription: there is one group, so one is in effect. */
  const read = (token: string): Sub | null => {
    const receipt = JSON.parse(Buffer.from(token, 'base64').toString('utf8')) as { subscription_status?: Record<string, { state: number; renewal_info: string; transaction: string }[]> }
    const [status] = Object.values(receipt.subscription_status ?? {}).flat()
    if (!status) return null
    const t = payload(status.transaction)
    const r = payload(status.renewal_info)
    return { product: t.productId, original: String(t.originalTransactionId), transaction: String(t.transactionId), purchased: t.purchaseDate, expires: t.expiresDate, grace: r.gracePeriodExpiresDate ?? null, renews: r.autoRenewStatus === 1, billingIssue: r.isInBillingRetryPeriod === true || status.state === 4, refunded: t.revocationDate ?? null, next: r.autoRenewProductId ?? t.productId }
  }

  const receipt = (body: { app_user_id: string; fetch_token?: string }) => {
    const id = body.app_user_id
    const s = body.fetch_token ? read(body.fetch_token) : null
    if (!s) return customer(id)
    const owner = [...customers].find(([, x]) => x?.original === s.original)?.[0]
    if (owner && owner !== id) {
      // "Transfer to new App User ID", RevenueCat's default: https://www.revenuecat.com/docs/projects/restore-behavior
      customers.set(id, s)
      customers.set(owner, null)
      send('TRANSFER', { transferred_from: [owner], transferred_to: [id] })
      return customer(id)
    }
    const was = customers.get(id) ?? null
    customers.set(id, s)
    const about = { app_user_id: id, original_app_user_id: id, aliases: [id], product_id: s.product, entitlement_ids: ENTITLED[s.product]!, purchased_at_ms: s.purchased, expiration_at_ms: s.expires, period_type: 'NORMAL' }
    if (!was) send('INITIAL_PURCHASE', about)
    else {
      if (was.product !== s.product && was.next === was.product) send('PRODUCT_CHANGE', { ...about, product_id: was.product, entitlement_ids: ENTITLED[was.product]!, expiration_at_ms: was.expires, new_product_id: s.product })
      if (was.transaction !== s.transaction) send('RENEWAL', about)
      if (s.next !== s.product && was.next !== s.next) send('PRODUCT_CHANGE', { ...about, new_product_id: s.next })
      if (s.refunded && !was.refunded) send('CANCELLATION', { ...about, cancel_reason: 'CUSTOMER_SUPPORT' })
      else if (s.billingIssue && !was.billingIssue) send('BILLING_ISSUE', { ...about, grace_period_expiration_at_ms: s.grace })
      else if (!s.renews && was.renews) send('CANCELLATION', { ...about, cancel_reason: 'UNSUBSCRIBE' })
      else if (s.renews && !was.renews && was.transaction === s.transaction) send('UNCANCELLATION', about)
    }
    return customer(id)
  }

  /** What Apple tells RevenueCat's server and never the phone: a refund, a failed payment, a cancellation, the end. */
  const apple = (what: string): string => {
    const [id, s] = [...customers].filter(([, x]) => x).at(-1) ?? []
    if (!id || !s) return 'nobody has a plan'
    const now = Date.now()
    const about = { app_user_id: id, original_app_user_id: id, aliases: [id], product_id: s.product, entitlement_ids: ENTITLED[s.product]!, purchased_at_ms: s.purchased, period_type: 'NORMAL' }
    if (what === 'refund') {
      s.refunded = now
      send('CANCELLATION', { ...about, cancel_reason: 'CUSTOMER_SUPPORT', expiration_at_ms: now })
    } else if (what === 'cancel') {
      s.renews = false
      send('CANCELLATION', { ...about, cancel_reason: 'UNSUBSCRIBE', expiration_at_ms: s.expires })
    } else if (what === 'payment-fails') {
      Object.assign(s, { expires: now - 1000, grace: now + 16 * 86_400_000, billingIssue: true })
      send('CANCELLATION', { ...about, cancel_reason: 'BILLING_ERROR', expiration_at_ms: s.expires })
      send('BILLING_ISSUE', { ...about, expiration_at_ms: s.expires, grace_period_expiration_at_ms: s.grace })
    } else if (what === 'expire') {
      Object.assign(s, { expires: now - 1000, grace: null, billingIssue: false, renews: false })
      send('EXPIRATION', { ...about, expiration_reason: 'BILLING_ERROR', expiration_at_ms: s.expires })
    } else return 'refund, cancel, payment-fails or expire'
    return 'ok'
  }

  const offerings = {
    current_offering_id: 'default',
    offerings: [{ identifier: 'default', description: 'Plans', metadata: {}, packages: Object.keys(ENTITLED).map((p) => ({ identifier: p, platform_product_identifier: p })) }],
  }

  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const answer = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
      const path = decodeURIComponent((req.url ?? '').split('?')[0]!)
      const text = Buffer.concat(chunks).toString('utf8')
      try {
        if (path === '/log') return answer(200, log)
        if (path === '/apple') return answer(200, { answer: apple(text) })
        if (path === '/down') return ((down = text === 'on'), answer(200, { down }))
        note(`${req.method} ${path}`)
        if (path === '/v1/receipts') {
          if (down) return res.destroy()
          return answer(200, receipt(JSON.parse(text)))
        }
        if (path === '/v1/subscribers/identify') return answer(200, customer(JSON.parse(text).new_app_user_id))
        if (path === '/v1/product_entitlement_mapping') return answer(200, { product_entitlement_mapping: Object.fromEntries(Object.entries(ENTITLED).map(([id, entitlements]) => [id, { product_identifier: id, entitlements }])) })
        const m = path.match(/^\/v1\/subscribers\/([^/]+)(\/offerings)?$/)
        if (m && req.method === 'GET') return answer(200, m[2] ? offerings : customer(m[1]!))
        return answer(404, { code: 7000, message: 'Not part of the stand-in' })
      } catch (err) {
        note(`failed: ${String(err)}`)
        return answer(500, { code: 7110, message: 'stand-in failed' })
      }
    })
  })
  return new Promise((resolve) => server.listen(opts.port, '127.0.0.1', () => resolve(server)))
}
