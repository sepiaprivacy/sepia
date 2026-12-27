// What each app may show about plans (docs/billing.md "What each app may show"). That the screens ask these rules is
// checked in test/store-rules.test.ts.

import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
const { rules, rulesFor } = await import('../src/billing/rules')
const { codePlanLine, NOT_IN_THIS_APP } = await import('../src/lib/words')
const { billedBy, boughtLine, buys, changedElsewhere, changeNote, leftoverNote, leftOut, manageAt, manages, paymentFailed, planOn, planStep, renewsAt, saleTerms, settleNote, stepLabel } = await import('../src/billing/offer')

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
    for (const os of ['ios', 'android']) {
      expect(renewsAt('$69.00', os)).toBe('$69.00 a year. Renews every year until you cancel.')
      expect(saleTerms(os), os).not.toMatch(/Link|LINK|Stripe|sales tax/i)
    }
    // On the web Stripe adds the tax to the price, sells the plan as Link, and puts that name on the card statement.
    expect(renewsAt('$69.00', 'web')).toBe('$69.00 a year, plus sales tax where it applies. Renews every year until you cancel.')
    expect(saleTerms('web')).toMatch(/Sales tax may be added, and you see the total before you confirm\. The plan is sold through Link.*card statement shows LINK\.COM\*/)
    expect(saleTerms('ios')).toMatch(/Apple Account.*24 hours before each renewal.*Subscriptions/)
    expect(saleTerms('android')).toMatch(/Google Play charges.*Payments and subscriptions/)
  })
})

describe('setup, for somebody whose plan is on already', () => {
  it('asks for no plan and no code: also not of an adult who joined a household', () => {
    const joined = { mode: 'live' as const, plan: 'free' as const, people: 0, coveredBy: 'household' as const }
    expect(planOn(joined)).toBe('theirs')
    expect(planOn({ ...joined, coveredBy: null })).toBeNull()
    expect(planOn({ ...joined, plan: 'sepia', people: 5, coveredBy: 'own' })).toBe('own')
    expect(planOn({ ...joined, mode: 'beta', coveredBy: 'beta' })).toBeNull()
  })
})

describe('what can be done about a plan', () => {
  const s = (over: Partial<Parameters<typeof planStep>[1]> = {}) => ({ people: 0, period: null, source: null, pending: null, coveredBy: null, ...over })
  const ios = { here: 'app_store' as const, sellable: true }
  const web = { here: 'web' as const, sellable: true }
  const own = (people: number, source: 'app_store' | 'play_store' | 'web' | 'code' | 'promotional' = 'app_store', period: 'yearly' | 'monthly' | null = 'yearly') => s({ people, source, period, coveredBy: 'own' })
  const steps = (status: ReturnType<typeof s>, at: typeof ios | typeof web = ios) => [1, 2, 3].map((n) => planStep(n, status, at))

  it('sells to who has none, changes what this store sold, and sells nothing twice', () => {
    expect(steps(s())).toEqual(['buy', 'buy', 'buy'])
    expect(steps(own(2))).toEqual(['fewer', 'mine', 'more'])
    // Bought in another store, or covered by the household: a purchase here would charge twice.
    for (const from of ['web', 'play_store'] as const) expect(steps(own(1, from))).toEqual(['mine', 'elsewhere', 'elsewhere'])
    expect(steps(s({ coveredBy: 'household' }))).toEqual(['covered', 'covered', 'covered'])
    // A smaller plan that is waiting is not sold again.
    expect(planStep(1, { ...own(3), pending: { plan: 'sepia', people: 1, period: 'yearly' } }, ios)).toBe('pending')
    // From a code or given: buying takes over, also at the same size.
    for (const given of ['code', 'promotional'] as const) expect(steps(own(2, given, null))).toEqual(['buy', 'buy', 'buy'])
    expect(planStep(1, own(1, 'app_store', 'monthly'), ios)).toBe('yearly')
    expect(planStep(1, s(), { ...ios, sellable: false })).toBe('unavailable')
  })

  it('on the web a plan is changed on the billing page: buying there again would charge for both', () => {
    expect(steps(s(), web)).toEqual(['buy', 'buy', 'buy'])
    expect(steps(own(2, 'web'), web)).toEqual(['portal', 'mine', 'portal'])
    expect(buys('portal')).toBe(false)
    // Stripe's own product id does not say the period. What is not known to be monthly is theirs, and is not sold again.
    expect(planStep(2, own(2, 'web', null), web)).toBe('mine')
    expect(planStep(2, own(2, 'web', 'monthly'), web)).toBe('portal')
    // From a phone store: not here either.
    expect(planStep(3, own(2, 'app_store'), web)).toBe('elsewhere')
  })

  it('the owner of a plan is not covered by somebody else because a child’s profile is open', () => {
    // As an older API said it.
    expect(steps({ ...own(2), coveredBy: 'household' })).toEqual(['fewer', 'mine', 'more'])
    expect(steps({ ...own(2, 'web'), coveredBy: 'household' }, web)).toEqual(['portal', 'mine', 'portal'])
  })

  it('sells nothing beside a subscription that can still be charged, on any platform', () => {
    const android = { here: 'play_store' as const, sellable: true }
    const open = (why: 'unpaid' | 'refunded', source: 'web' | 'app_store' | 'play_store', over = {}) => s({ stillBilled: [{ why, source }], ...over })
    // Its renewal is still being tried.
    expect([web, ios, android].map((at) => planStep(1, open('unpaid', 'web'), at))).toEqual(['unpaid', 'elsewhere', 'elsewhere'])
    expect([web, ios, android].map((at) => planStep(2, open('unpaid', 'play_store'), at))).toEqual(['elsewhere', 'elsewhere', 'unpaid'])
    // Apple runs one subscription of a group at a time, so buying again there replaces the old one.
    expect([web, ios, android].map((at) => planStep(2, open('unpaid', 'app_store'), at))).toEqual(['elsewhere', 'buy', 'elsewhere'])
    // Refunded in Stripe and not canceled: the web waits for that. A phone may sell, and the operator is told.
    expect([web, ios, android].map((at) => planStep(1, open('refunded', 'web'), at))).toEqual(['refunded', 'buy', 'buy'])
    // Also without a price from the store, and while a code gives a plan.
    expect(planStep(1, open('unpaid', 'web'), { ...web, sellable: false })).toBe('unpaid')
    expect(planStep(1, open('unpaid', 'web', { people: 1, source: 'code' }), web)).toBe('unpaid')
    // Beside a plan that is on, that plan is what is changed.
    expect(planStep(3, open('refunded', 'web', { people: 1, source: 'app_store', period: 'yearly', coveredBy: 'own' }), ios)).toBe('more')
    for (const step of ['unpaid', 'refunded', 'portal'] as const) expect([buys(step), manages(step)]).toEqual([false, true])
    expect(settleNote({ why: 'unpaid', source: 'web' }, 'app_store')).toMatch(/Update your card where you bought it, on the Sepia Privacy website,/)
    expect(settleNote({ why: 'unpaid', source: 'web' }, 'app_store')).not.toMatch(/https?:|billing page/)
    expect(settleNote({ why: 'unpaid', source: 'play_store' }, 'play_store')).toMatch(/Update your card in Google Play,/)
    expect(leftoverNote({ stillBilled: [{ why: 'refunded', source: 'web' }] })).toBe('A plan you bought on the Sepia Privacy website was refunded, but its subscription is not canceled. Your card can still be charged for it. Cancel it there, or write to privacy@sepiaprivacy.com for help.')
    expect(leftoverNote({})).toBeNull()
  })

  it('offers to add people only where the plan can be changed, and says a fact otherwise', () => {
    expect(changedElsewhere(own(2, 'app_store'), 'app_store')).toBeNull()
    expect(changedElsewhere(own(2, 'code'), 'app_store')).toBeNull()
    expect(changedElsewhere(s(), 'app_store')).toBeNull()
    expect(changedElsewhere(own(2, 'web'), 'app_store')).toBe('Your plan was bought on the Sepia Privacy website, so the number of people is not changed in this app.')
    expect(changedElsewhere(own(2, 'app_store'), 'web')).toBe('Your plan was bought in the App Store, so the number of people is not changed in the web app.')
  })

  it('has a button only for steps that reach the store, and says when a change starts', () => {
    const all = ['mine', 'covered', 'pending', 'elsewhere', 'portal', 'unpaid', 'refunded', 'unavailable', 'buy', 'more', 'fewer', 'yearly'] as const
    expect(all.filter((x) => buys(x))).toEqual(['buy', 'more', 'fewer', 'yearly'])
    for (const step of all) expect(stepLabel(step, 1)).not.toMatch(/\bpay\b|family/i)
    expect([stepLabel('buy', 1), stepLabel('buy', 3), stepLabel('more', 2, 1), stepLabel('more', 4, 1), stepLabel('fewer', 1, 3), stepLabel('fewer', 2, 3)]).toEqual(['Choose Sepia Privacy', 'Choose Sepia Privacy for 3 people', 'Add a person', 'Add 3 people', 'Change to one person', 'Change to 2 people'])
    const four = { people: 4, source: 'app_store' as const, expiresAt: Date.UTC(2099, 5, 1, 12) }
    expect(changeNote('fewer', 2, four, 'ios', 2)).toBe('It starts when your plan renews on June 1, 2099. Until then Sepia Privacy for 4 people stays on.')
    // While a payment is failing the date is past, and naming it would be wrong.
    expect(changeNote('fewer', 2, { ...four, expiresAt: Date.now() - 1 }, 'ios')).toMatch(/^It starts when your plan renews\. Until then/)
    expect(changeNote('more', 2, { people: 1, source: 'play_store', expiresAt: null }, 'android')).toMatch(/difference/)
    expect(changeNote('buy', 1, { people: 0, source: null, expiresAt: null }, 'ios')).toBeNull()
  })

  it('a smaller plan than there are people says who stays covered, before the button', () => {
    const four = { people: 4, source: 'app_store' as const, expiresAt: Date.UTC(2099, 5, 1, 12) }
    expect(leftOut(3, 3)).toBeNull()
    expect(leftOut(1, 3)).toBe('3 people are set up. A plan for one person covers only you. For the others nothing new is sent until there is a place again, and nothing of theirs is deleted. To choose who stays, remove somebody from your household first.')
    expect(leftOut(3, 4)).toMatch(/For the other person nothing new is sent until there is a place again/)
    expect(leftOut(2, 4)).toMatch(/A plan for 2 covers you and the person you added first\./)
    expect(leftOut(3, 5)).toMatch(/A plan for 3 covers you and the 2 people you added first\./)
    expect(changeNote('fewer', 2, four, 'ios', 4)).toMatch(/stays on\. 4 people are set up\. A plan for 2 covers you and the person you added first\./)
    expect(changeNote('portal', 2, { ...four, source: 'web' }, 'web', 4)).toMatch(/billing page.*4 people are set up/)
    // Adding people leaves nobody out, however many are set up already.
    expect(changeNote('more', 5, four, 'ios', 6)).not.toMatch(/set up/)
  })

  it('a plan bought behind a bigger one from a code is theirs, is said, and is not sold again', () => {
    const march = Date.UTC(2099, 2, 25, 12)
    const code = { ...own(4, 'code', null), expiresAt: march }
    // Before: it is free already, and buying does not wait for its end.
    expect(planStep(1, code, ios)).toBe('buy')
    expect(changeNote('buy', 4, code, 'ios')).toBe('You have Sepia Privacy for 4 people free until March 25, 2099. If you buy a plan now, you are charged today.')
    expect(changeNote('buy', 1, code, 'ios', 2)).toMatch(/charged today\. After March 25, 2099 the plan you buy covers one person\. 2 people are set up\./)
    const bought = { plan: 'sepia' as const, people: 1, period: 'yearly' as const, status: 'active' as const, source: 'app_store' as const, expiresAt: Date.UTC(2099, 11, 25, 12), willRenew: true }
    const both = { ...code, bought }
    expect([planStep(1, both, ios), planStep(4, both, ios)]).toEqual(['mine', 'more'])
    // Bought in another store: changed there.
    expect(planStep(4, { ...both, bought: { ...bought, source: 'web' } }, ios)).toBe('elsewhere')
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
