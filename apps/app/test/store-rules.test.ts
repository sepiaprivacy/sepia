// What each app may show about plans (docs/billing.md "What each app may show"). That the screens ask these rules is
// checked in test/store-rules.test.ts.

import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
const { rules, rulesFor } = await import('../src/billing/rules')
const { codePlanLine, NOT_IN_THIS_APP } = await import('../src/lib/words')
const { billedBy, boughtLine, buys, changeNote, manageAt, paymentFailed, planStep, renewsAt, saleTerms, stepLabel } = await import('../src/billing/offer')

describe('the rules of each store', () => {
  it('iPhone: no codes, no price but the store’s, no web billing. Android: codes. Web: everything, as before', () => {
    expect(rulesFor('ios')).toEqual({ codes: false, publishedPrices: false, webBilling: false })
    expect(rulesFor('android')).toEqual({ codes: true, publishedPrices: false, webBilling: false })
    expect(rulesFor('web')).toEqual({ codes: true, publishedPrices: true, webBilling: true })
    expect(rules).toEqual(rulesFor('ios'))
  })

  it('the words an iPhone shows name no code and no other place to buy', () => {
    const plan = { source: 'code' as const, expiresAt: Date.UTC(2027, 2, 24, 12), graceExpiresAt: null }
    for (const text of [codePlanLine(plan, false), NOT_IN_THIS_APP, saleTerms('ios')]) expect(text).not.toMatch(/\bcode\b|website|web\b|google|android/i)
    expect(paymentFailed({ ...plan, source: 'web' }, 'ios', 'on the Sepia Privacy website')).not.toMatch(/website/)
  })
})

describe('what stands beside a button that sells', () => {
  it('says the length, the renewal, the price it renews at, who charges and how to stop', () => {
    for (const os of ['ios', 'android', 'web']) {
      const t = saleTerms(os)
      expect(t, os).toMatch(/lasts one year and renews every year at the price shown until you cancel/)
      expect(t, os).toMatch(/[Cc]ancel/)
      expect(t, os).toMatch(/free audit needs no plan/)
    }
    expect(renewsAt('$69.00')).toBe('$69.00 a year. Renews every year until you cancel.')
    expect(saleTerms('ios')).toMatch(/Apple Account.*24 hours before each renewal.*Subscriptions/)
    expect(saleTerms('android')).toMatch(/Google Play charges.*Payments and subscriptions/)
  })
})

describe('what can be done about a plan', () => {
  const s = (over: Partial<Parameters<typeof planStep>[1]> = {}) => ({ plan: 'free' as const, period: null, source: null, pending: null, coveredBy: null, ...over })
  const ios = { here: 'app_store' as const, sellable: true }
  const own = (plan: 'sepia' | 'family', source: 'app_store' | 'play_store' | 'web' | 'code' | 'promotional' = 'app_store', period: 'yearly' | 'monthly' | null = 'yearly') => s({ plan, source, period, coveredBy: 'own' })

  it('sells to who has none, changes what this store sold, and sells nothing twice', () => {
    expect([planStep('sepia', s(), ios), planStep('family', s(), ios)]).toEqual(['buy', 'buy'])
    expect([planStep('sepia', own('sepia'), ios), planStep('family', own('sepia'), ios)]).toEqual(['mine', 'upgrade'])
    expect([planStep('sepia', own('family'), ios), planStep('family', own('family'), ios)]).toEqual(['downgrade', 'mine'])
    // Bought in another store, or covered by the household: a purchase here would charge twice.
    for (const from of ['web', 'play_store'] as const) expect([planStep('sepia', own('sepia', from), ios), planStep('family', own('sepia', from), ios)]).toEqual(['mine', 'elsewhere'])
    expect([planStep('sepia', s({ coveredBy: 'household' }), ios), planStep('family', s({ coveredBy: 'household' }), ios)]).toEqual(['covered', 'covered'])
    // A downgrade that is waiting is not sold again.
    expect(planStep('sepia', { ...own('family'), pending: { plan: 'sepia', period: 'yearly' } }, ios)).toBe('pending')
    // From a code or given: buying takes over.
    for (const given of ['code', 'promotional'] as const) expect(planStep('sepia', own('sepia', given, null), ios)).toBe('buy')
    expect(planStep('sepia', own('sepia', 'app_store', 'monthly'), ios)).toBe('yearly')
    expect(planStep('sepia', s(), { ...ios, sellable: false })).toBe('unavailable')
  })

  it('has a button only for steps that reach the store, and says when a change starts', () => {
    const steps = ['mine', 'covered', 'pending', 'elsewhere', 'unavailable', 'buy', 'upgrade', 'downgrade', 'yearly'] as const
    expect(steps.filter(buys)).toEqual(['buy', 'upgrade', 'downgrade', 'yearly'])
    for (const step of steps) expect(stepLabel(step, 'sepia')).not.toMatch(/\bpay\b/i)
    const family = { plan: 'family' as const, source: 'app_store' as const, expiresAt: Date.UTC(2099, 5, 1, 12) }
    expect(changeNote('downgrade', family, 'ios')).toBe('It starts when your plan renews on June 1, 2099. Until then Sepia Family stays on. The other people in your household are not covered after that.')
    // While a payment is failing the date is past, and naming it would be wrong.
    expect(changeNote('downgrade', { ...family, expiresAt: Date.now() - 1 }, 'ios')).toMatch(/^It starts when your plan renews\. Until then/)
    expect(changeNote('upgrade', { plan: 'sepia', source: 'play_store', expiresAt: null }, 'android')).toMatch(/difference/)
    expect(changeNote('buy', { plan: 'free', source: null, expiresAt: null }, 'ios')).toBeNull()
  })

  it('a plan bought behind a bigger one from a code is theirs, is said, and is not sold again', () => {
    const march = Date.UTC(2099, 2, 25, 12)
    const code = { ...own('family', 'code', null), expiresAt: march }
    // Before: it is free already, and buying does not wait for its end.
    expect(planStep('sepia', code, ios)).toBe('buy')
    expect(changeNote('buy', code, 'ios')).toBe('You have Sepia Family free until March 25, 2099. If you buy a plan now, you are charged today.')
    const bought = { plan: 'sepia' as const, period: 'yearly' as const, status: 'active' as const, source: 'app_store' as const, expiresAt: Date.UTC(2099, 11, 25, 12), willRenew: true }
    const both = { ...code, bought }
    expect([planStep('sepia', both, ios), planStep('family', both, ios)]).toEqual(['mine', 'upgrade'])
    // Bought in another store: changed there.
    expect(planStep('family', { ...both, bought: { ...bought, source: 'web' } }, ios)).toBe('elsewhere')
    expect(billedBy({ ...both, managementUrl: null })).toBe('app_store')
    const line = codePlanLine(both, false)
    expect(line).toBe('Free until March 25, 2099. You also bought Sepia Privacy in the App Store. It renews on December 25, 2099.')
    expect(line).not.toMatch(/nothing is charged/)
    expect(boughtLine({ ...bought, willRenew: false, status: 'cancelled' })).toBe('You also bought Sepia Privacy in the App Store. It ends on December 25, 2099 and does not renew.')
    expect(boughtLine({ ...bought, status: 'billing_issue' })).toMatch(/A payment for it failed\.$/)
  })

  it('cancels with one tap in the store that sold it, and with words when that is another one', () => {
    expect(manageAt('app_store', 'ios')).toEqual({ button: true, text: '' })
    expect(manageAt('play_store', 'android').button).toBe(true)
    for (const source of ['app_store', 'play_store', 'web'] as const) expect(manageAt(source, 'web').button).toBe(true)
    for (const [source, os] of [['web', 'ios'], ['web', 'android'], ['play_store', 'ios'], ['app_store', 'android']] as const) {
      const m = manageAt(source, os)
      expect(m.button, `${source} on ${os}`).toBe(false)
      expect(m.text).toMatch(/cancel it/)
      expect(m.text).not.toMatch(/https?:/)
    }
    // A subscription that still renews behind a bigger plan from a code.
    expect(billedBy({ source: 'code', managementUrl: 'https://apps.apple.com/account/subscriptions' })).toBe('app_store')
    expect(billedBy({ source: 'code', managementUrl: 'https://play.google.com/store/account/subscriptions' })).toBe('play_store')
    expect(billedBy({ source: 'code', managementUrl: null })).toBe('code')
  })
})
