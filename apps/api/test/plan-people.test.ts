// One plan, and the people on it, through the API with a database: how many are covered comes from the product that was
// bought, people are added at once and taken off at the renewal, whoever has no place any more is told and nothing of
// theirs is lost, and Stripe's ids, which say nothing about a size, are read through the entitlements. No network.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ATTESTATION_VERSION, entitlementsFor, playProductId, productId, type BillingStatus, type Household, type Me, type RevenueCatEvent } from '@sepia/contracts'
import { randomCode } from '../src/access-codes.ts'
import { endGrants, expireLapsed, removalAccess, sharedLimitOf, stateFromEvent, stateFromSubscriber } from '../src/billing.ts'
import { DATABASE_URL, eventsOf, setup, signed, type Harness } from './helpers.ts'

const AUTH = 'Bearer whsec_test_only'
const DAY = 86_400_000

let seq = 0
function event(userId: string, people: number, type = 'INITIAL_PURCHASE', over: Partial<RevenueCatEvent> = {}): RevenueCatEvent {
  const now = Date.now()
  return { id: `evt_${now}_${++seq}`, type, app_user_id: userId, original_app_user_id: userId, aliases: [userId], product_id: productId(people), entitlement_ids: entitlementsFor(people), event_timestamp_ms: now + seq, purchased_at_ms: now, expiration_at_ms: now + 365 * DAY, environment: 'PRODUCTION', store: 'APP_STORE', ...over }
}

describe('what was bought, from a store that has ids of its own (Stripe)', () => {
  const T = Date.UTC(2027, 0, 1)
  const stripe = (people: number, over: Partial<RevenueCatEvent> = {}) => event('u1', people, 'INITIAL_PURCHASE', { store: 'STRIPE', product_id: `prod_Qx7${people}Lm`, purchased_at_ms: T, event_timestamp_ms: T, expiration_at_ms: T + 365 * DAY, ...over })
  const sub = (over: object = {}) => ({ expires_date: new Date(T + 365 * DAY).toISOString(), purchase_date: new Date(T).toISOString(), store: 'stripe', is_sandbox: false, ...over })

  it('the size comes from the entitlement and the period from what was paid for, in an event and in a read', () => {
    for (const people of [1, 2, 3, 4, 5]) {
      const want = { plan: 'sepia', people, period: 'yearly', status: 'active', source: 'web', productId: `prod_Qx7${people}Lm` }
      expect(stateFromEvent(null, stripe(people), T)).toMatchObject(want)
      const about = { product_identifier: `prod_Qx7${people}Lm`, expires_date: sub().expires_date, purchase_date: sub().purchase_date }
      expect(stateFromSubscriber({ subscriber: { entitlements: Object.fromEntries(entitlementsFor(people).map((e) => [e, about])), subscriptions: { [`prod_Qx7${people}Lm`]: sub() } } }, null, T)).toMatchObject({ ...want, willRenew: true })
    }
    expect(stateFromEvent(null, stripe(1, { expiration_at_ms: T + 31 * DAY }), T)).toMatchObject({ period: 'monthly' })
    // A day of grace is no period anybody bought, and an unknown product with no entitlement of ours is not ours.
    expect(stateFromEvent(null, stripe(1, { type: 'TEMPORARY_ENTITLEMENT_GRANT', expiration_at_ms: T + DAY }), T)).toMatchObject({ people: 1, period: null })
    expect(stateFromEvent(null, stripe(1, { entitlement_ids: ['other'] }), T)).toBeNull()
  })

  it('two subscriptions at once: the one for more people counts, and the smaller one never replaces it', () => {
    const three = { ...stateFromEvent(null, stripe(3), T)!, userId: 'u1', updatedAt: 0 }
    expect(stateFromEvent(three, stripe(1, { event_timestamp_ms: T + 1 }), T)).toMatchObject({ people: 3, productId: 'prod_Qx73Lm' })
    const at = (id: string) => ({ product_identifier: id, expires_date: sub().expires_date })
    expect(stateFromSubscriber({ subscriber: { entitlements: { sepia: at('prod_Qx71Lm'), sepia_3: at('prod_Qx73Lm') }, subscriptions: { prod_Qx71Lm: sub(), prod_Qx73Lm: sub() } } }, null, T)).toMatchObject({ people: 3 })
  })

  it('Google Play’s two fields are put together for every size', () => {
    const about = { product_identifier: 'sepia_3', product_plan_identifier: 'yearly', expires_date: sub().expires_date }
    expect(stateFromSubscriber({ subscriber: { entitlements: { sepia: about, sepia_3: about }, subscriptions: { sepia_3: sub({ store: 'play_store', product_plan_identifier: 'yearly' }) } } }, null, T)).toMatchObject({ people: 3, period: 'yearly', productId: playProductId(3), source: 'play_store' })
  })
})

type Who = { token: string; id: string; email: string }

describe.skipIf(!DATABASE_URL)('the people on a plan', { timeout: 60_000 }, () => {
  let h: Harness
  let n = 0

  beforeAll(async () => {
    h = await setup('dev', { env: { BILLING_MODE: 'live', REVENUECAT_WEBHOOK_AUTH: AUTH, OPENROUTER_API_KEY: 'x' } })
  })
  afterAll(async () => {
    await h?.close()
  })

  const send = async (ev: RevenueCatEvent) => expect((await h.callAs<{ outcome: string }>(null, 'POST', '/api/billing/revenuecat', { api_version: '1.0', event: ev }, { authorization: AUTH })).json.outcome).toBe('applied')
  const person = async (name: string): Promise<Who> => {
    const email = `${name}${++n}@example.com`
    const token = await h.signIn(email)
    h.setToken(null)
    const id = (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id
    await h.deps.store.updateCustomer(id, { legalName: 'Test Person', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA', firstLettersApprovedAt: Date.now(), status: 'active', ...signed('Test Person') })
    return { token, id, email }
  }
  const status = async (who: Who) => (await h.callAs<BillingStatus>(who.token, 'GET', '/api/billing/me')).json
  const home = async (who: Who) => (await h.callAs<Household>(who.token, 'GET', '/api/household')).json
  const child = async (owner: Who, name = 'Kid Person') => {
    const res = await h.callAs<Household & { error?: string }>(owner.token, 'POST', '/api/household/dependents', { legalName: name, relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })
    return { error: res.json.error, id: res.status === 200 ? res.json.members.filter((m) => m.kind === 'dependent').at(-1)!.profileId : '' }
  }
  const invite = async (owner: Who, adult: Who) => {
    expect((await h.callAs(owner.token, 'POST', '/api/household/invites', { email: adult.email })).status).toBe(200)
    const link = [...h.mail.outbox].reverse().find((m) => m.to === adult.email && /invite\?token=/.test(m.text))!.text.match(/https?:\/\/\S+invite\?token=\S+/)![0]
    return () => h.callAs(adult.token, 'POST', '/api/household/invites/accept', { token: decodeURIComponent(new URL(link).searchParams.get('token')!) })
  }
  /** A smaller plan is chosen and the renewal comes: both events, as the App Store has them. */
  const renewSmaller = async (owner: Who, from: number, to: number) => {
    await send(event(owner.id, from, 'PRODUCT_CHANGE', { new_product_id: productId(to) }))
    await send(event(owner.id, to, 'RENEWAL'))
  }
  const covered = async (...ids: string[]) => Promise.all(ids.map(async (id) => (await removalAccess(h.deps, id)).removal))
  const ended = (who: Who) => h.mail.outbox.filter((m) => m.to === who.email && /has ended/.test(m.subject))

  it('as many places as were bought; adding a person opens the next one at once', async () => {
    const owner = await person('owner')
    await send(event(owner.id, 1))
    expect(await status(owner)).toMatchObject({ plan: 'sepia', people: 1, period: 'yearly' })
    await h.callAs(owner.token, 'POST', '/api/household', { name: 'Home' })
    expect(await home(owner)).toMatchObject({ plan: 'sepia', seats: 1 })
    expect((await child(owner)).error).toBe('seats_full')

    await send(event(owner.id, 1, 'PRODUCT_CHANGE', { new_product_id: productId(2) }))
    await send(event(owner.id, 2, 'RENEWAL'))
    expect(await status(owner)).toMatchObject({ people: 2, pending: null })
    const kid = (await child(owner)).id
    expect(await covered(kid)).toEqual([true])
    expect((await child(owner)).error).toBe('seats_full')
    expect((await eventsOf(h, owner.id, 'plan_started')).map((e) => e.summary)).toEqual(expect.arrayContaining([expect.stringMatching(/^Sepia Privacy for 2 people is on\./), expect.stringMatching(/^Sepia Privacy is on\./)]))
  })

  it('fewer people at the renewal: nothing changes before; then the first ones stay, the rest are on hold, told, and nothing of theirs is lost', async () => {
    const owner = await person('payer')
    await send(event(owner.id, 4))
    await h.callAs(owner.token, 'POST', '/api/household', { name: 'Home' })
    const first = await person('first')
    expect((await (await invite(owner, first))()).status).toBe(200)
    const kid = (await child(owner)).id
    const last = await person('last')
    expect((await (await invite(owner, last))()).status).toBe(200)
    // The order is the order they were added in, not the order the rows come back in.
    await h.deps.db.$client`update household_members set created_at = created_at + ${1000} where profile_id = ${kid}`
    await h.deps.db.$client`update household_members set created_at = created_at + ${2000} where profile_id = ${last.id}`

    await send(event(owner.id, 4, 'PRODUCT_CHANGE', { new_product_id: productId(2) }))
    expect(await status(owner)).toMatchObject({ people: 4, pending: { plan: 'sepia', people: 2, period: 'yearly' } })
    expect(await covered(owner.id, first.id, kid, last.id)).toEqual([true, true, true, true])

    const mails = h.mail.outbox.length
    await send(event(owner.id, 2, 'RENEWAL'))
    expect(await status(owner)).toMatchObject({ people: 2, pending: null })
    expect(await covered(owner.id, first.id, kid, last.id)).toEqual([true, true, false, false])
    expect(await status(last)).toMatchObject({ plan: 'free', people: 0, removal: false, coveredBy: null })
    // Everybody is still there, with who has no place: said to the owner, and to the person themselves.
    const view = await home(owner)
    expect(view).toMatchObject({ seats: 2 })
    expect(view.members).toHaveLength(4)
    expect(view.members.filter((m) => m.covered === false).map((m) => m.profileId).sort()).toEqual([kid, last.id].sort())
    expect((await home(last)).members.filter((m) => m.covered === false).map((m) => m.isMe)).toEqual([true])
    expect((await home(first)).members.every((m) => m.covered === undefined)).toBe(true)
    // The owner reads it in the feed. The adult who lost their place hears it by email too; the child has no login.
    expect((await eventsOf(h, owner.id, 'plan_started')).some((e) => /^Sepia Privacy for 2 people is on\. 2 people in your household have no place on it, and nothing new is sent for them\./.test(e.summary))).toBe(true)
    expect((await eventsOf(h, last.id, 'plan_ended')).map((e) => e.summary)).toEqual([expect.stringMatching(/^The plan that covered you now covers fewer people, and you are not one of them\. Your agent sends nothing new\./)])
    expect(h.mail.outbox.slice(mails).map((m) => m.to)).toEqual([last.email])
    expect(ended(first)).toHaveLength(0)
    // Nobody new fits, and somebody who leaves makes room for the next in line, with nothing to press.
    expect((await child(owner, 'One More')).error).toBe('seats_full')
    expect((await h.callAs(first.token, 'POST', '/api/household/leave')).status).toBe(200)
    expect(await covered(kid, last.id)).toEqual([true, false])
    // Adding people to the plan again brings the last one back.
    await send(event(owner.id, 2, 'PRODUCT_CHANGE', { new_product_id: productId(3) }))
    expect(await covered(kid, last.id)).toEqual([true, true])
  })

  it('the shared limit grows and shrinks with the plan, and counts work done on the bigger one as paid', async () => {
    const owner = await person('limit')
    await send(event(owner.id, 3))
    await h.callAs(owner.token, 'POST', '/api/household', { name: 'Home' })
    const kid = (await child(owner)).id
    const second = (await child(owner, 'Second Child')).id
    await h.deps.db.$client`update household_members set created_at = created_at + 1000 where profile_id = ${second}`
    expect(await sharedLimitOf(h.deps, kid)).toEqual({ payerId: owner.id, memberIds: [owner.id, kid, second], people: 3 })
    await renewSmaller(owner, 3, 2)
    const now = await sharedLimitOf(h.deps, kid)
    expect(now).toMatchObject({ payerId: owner.id, memberIds: [owner.id, kid], people: 2, peopleBefore: 3 })
    expect(Date.now() - now!.beforeAt!).toBeLessThan(60_000)
    // Without a place somebody shares nothing. A plan for one shares nothing either.
    expect(await sharedLimitOf(h.deps, second)).toBeNull()
    await renewSmaller(owner, 2, 1)
    expect(await sharedLimitOf(h.deps, owner.id)).toBeNull()
    // Smaller twice: the biggest size of the last year stays on record.
    expect((await h.deps.store.getHousehold((await h.deps.store.membershipOf(owner.id))!.householdId))).toMatchObject({ seats: 1, seatsBefore: 3 })
  })

  it('an invitation taken up after the plan was made smaller finds no place, and says so', async () => {
    const owner = await person('shrinks')
    await send(event(owner.id, 2))
    await h.callAs(owner.token, 'POST', '/api/household', { name: 'Home' })
    const late = await person('late')
    const accept = await invite(owner, late)
    await renewSmaller(owner, 2, 1)
    expect(await accept()).toMatchObject({ status: 409, json: { error: 'seats_full' } })
    await send(event(owner.id, 1, 'PRODUCT_CHANGE', { new_product_id: productId(2) }))
    expect((await accept()).status).toBe(200)
  })

  it('an adult with a plan of their own takes nobody’s place', async () => {
    const owner = await person('big')
    await send(event(owner.id, 3))
    await h.callAs(owner.token, 'POST', '/api/household', { name: 'Home' })
    const adult = await person('ownplan')
    await (await invite(owner, adult))()
    const kid = (await child(owner)).id
    await h.deps.db.$client`update household_members set created_at = created_at + 1000 where profile_id = ${kid}`
    await send(event(adult.id, 1))
    await renewSmaller(owner, 3, 2)
    expect(await covered(owner.id, adult.id, kid)).toEqual([true, true, true])
    expect(await status(adult)).toMatchObject({ plan: 'sepia', people: 1, coveredBy: 'own' })
    expect(ended(adult)).toHaveLength(0)
    expect((await home(owner)).members.some((m) => m.covered === false)).toBe(false)
  })

  it('on a smaller plan the waiting people do not take turns: its people and one more in a year, then a free place stays free', async () => {
    const owner = await person('turns')
    await send(event(owner.id, 5))
    await h.callAs(owner.token, 'POST', '/api/household', { name: 'Home' })
    const kids: string[] = []
    for (const name of ['Ann', 'Ben', 'Cat', 'Dan']) kids.push((await child(owner, `${name} Child`)).id)
    for (const [i, id] of kids.entries()) {
      await h.deps.db.$client`update household_members set created_at = created_at + ${1000 * i} where profile_id = ${id}`
      await h.deps.store.addSpend(id, { kind: 'form', model: 'vision', usd: 0.01 })
    }
    const [ann, ben, cat, dan] = kids as [string, string, string, string]
    const remove = (id: string) => h.callAs(owner.token, 'DELETE', `/api/household/members/${id}`)
    await renewSmaller(owner, 5, 2)
    expect(await covered(owner.id, ann, ben, cat, dan)).toEqual([true, true, false, false, false])
    expect(await home(owner)).not.toHaveProperty('placeHeld')
    // Ann leaves: Ben has her place. That is the one replacement.
    await remove(ann)
    expect(await covered(owner.id, ben, cat, dan)).toEqual([true, true, false, false])
    // Ben leaves too: Cat does not follow, nor Dan, also when there are no more people than places.
    await remove(ben)
    expect(await covered(owner.id, cat, dan)).toEqual([true, false, false])
    expect(await home(owner)).toMatchObject({ seats: 2, placeHeld: true })
    expect((await child(owner, 'Eve Child')).error).toBe('seats_full')
    await remove(cat)
    expect(await covered(owner.id, dan)).toEqual([true, false])
    expect((await home(owner)).members.filter((m) => m.covered === false).map((m) => m.profileId)).toEqual([dan])
    expect(await sharedLimitOf(h.deps, dan)).toBeNull()
    // Somebody new is refused as well, and more places on the plan let people in again.
    expect((await child(owner, 'Eve Child')).error).toBe('seats_full')
    await send(event(owner.id, 2, 'PRODUCT_CHANGE', { new_product_id: productId(3) }))
    expect(await covered(owner.id, dan)).toEqual([true, true])
    expect(await home(owner)).not.toHaveProperty('placeHeld')
    // A year after they left, the ones before no longer count.
    await renewSmaller(owner, 3, 2)
    await h.deps.db.$client`update seat_log set ended_at = ended_at - ${366 * DAY} where ended_at is not null`
    expect(await covered(owner.id, dan)).toEqual([true, true])
  })

  it('a plan that stops for a day and comes back has a place for everybody it had', async () => {
    const owner = await person('gap')
    await send(event(owner.id, 3))
    await h.callAs(owner.token, 'POST', '/api/household', { name: 'Home' })
    const kids = [(await child(owner)).id, (await child(owner, 'Second Child')).id]
    await send(event(owner.id, 3, 'EXPIRATION', { expiration_at_ms: Date.now() - 1000 }))
    expect(await covered(owner.id, ...kids)).toEqual([false, false, false])
    await send(event(owner.id, 3, 'RENEWAL'))
    expect(await covered(owner.id, ...kids)).toEqual([true, true, true])
    // The end did not give the plan a bigger limit for a year either: three people before, three now.
    expect(await h.deps.store.getHousehold((await h.deps.store.membershipOf(owner.id))!.householdId)).toMatchObject({ seats: 3, seatsBefore: 3 })
  })

  it('the bigger size on record is carried over with its own moment: an end does not start its year again', async () => {
    const owner = await person('carry')
    await send(event(owner.id, 5))
    await h.callAs(owner.token, 'POST', '/api/household', { name: 'Home' })
    const id = (await h.deps.store.membershipOf(owner.id))!.householdId
    await renewSmaller(owner, 5, 3)
    const at = Date.now() - 100 * DAY
    await h.deps.db.$client`update households set seats_before_at = ${at} where id = ${id}`
    await send(event(owner.id, 3, 'EXPIRATION', { expiration_at_ms: Date.now() - 1000 }))
    expect(await h.deps.store.getHousehold(id)).toMatchObject({ seats: 1, seatsBefore: 5, seatsBeforeAt: at })
  })

  it('whose profile is open changes what is on for it, and not whose plan it is', async () => {
    const owner = await person('views')
    await send(event(owner.id, 2))
    await h.callAs(owner.token, 'POST', '/api/household', { name: 'Home' })
    const kid = (await child(owner)).id
    const seen = async (who: Who, profile: string) => (await h.callAs<BillingStatus>(who.token, 'GET', '/api/billing/me', undefined, { 'x-sepia-profile': profile })).json
    // The owner of the plan is not "covered by the household" with the child's profile open: they can add people then too.
    expect(await seen(owner, kid)).toMatchObject({ plan: 'sepia', people: 2, coveredBy: 'own', removal: true })
    // The plan ends: nobody is covered, whichever profile is open.
    await send(event(owner.id, 2, 'EXPIRATION', { expiration_at_ms: Date.now() - 1000 }))
    expect(await seen(owner, kid)).toMatchObject({ plan: 'free', coveredBy: null, removal: false })
  })

  it('somebody on another person’s plan can use a code for more people, and not one that gives nothing more', async () => {
    const owner = await person('host')
    await send(event(owner.id, 2))
    await h.callAs(owner.token, 'POST', '/api/household', { name: 'Home' })
    const adult = await person('guest')
    expect((await (await invite(owner, adult))()).status).toBe(200)
    const use = async (people: number) => {
      const code = randomCode()
      await h.deps.store.createAccessCode({ code, plan: 'sepia', people, days: 60, maxUses: 1, redeemUntil: Date.now() + DAY, label: null })
      return h.callAs<BillingStatus & { error?: string }>(adult.token, 'POST', '/api/billing/code', { code })
    }
    expect(await status(adult)).toMatchObject({ coveredBy: 'household' })
    expect(await use(2)).toMatchObject({ status: 409, json: { error: 'plan_already_on' } })
    expect(await use(5)).toMatchObject({ status: 200, json: { people: 5, source: 'code', coveredBy: 'own' } })
  })

  it('taking one added person off with their money back: refund and cancel, then a code for the days left', async () => {
    // docs/billing.md "Money back for one added person". A refund of one payment ends the whole plan here.
    const web = { store: 'STRIPE' }
    const owner = await person('partly')
    await send(event(owner.id, 1, 'INITIAL_PURCHASE', web))
    await send(event(owner.id, 1, 'PRODUCT_CHANGE', { ...web, new_product_id: productId(2) }))
    await h.callAs(owner.token, 'POST', '/api/household', { name: 'Home' })
    const kid = (await child(owner)).id
    await send(event(owner.id, 2, 'CANCELLATION', { ...web, cancel_reason: 'UNSUBSCRIBE' }))
    await send(event(owner.id, 2, 'CANCELLATION', { ...web, cancel_reason: 'CUSTOMER_SUPPORT' }))
    expect(await covered(owner.id, kid)).toEqual([false, false])
    const code = randomCode()
    await h.deps.store.createAccessCode({ code, plan: 'sepia', people: 1, days: 300, maxUses: 1, redeemUntil: Date.now() + DAY, label: null })
    expect((await h.callAs<BillingStatus>(owner.token, 'POST', '/api/billing/code', { code })).json).toMatchObject({ people: 1, source: 'code', willRenew: false })
    expect(await status(owner)).not.toHaveProperty('stillBilled')
    expect(await covered(owner.id, kid)).toEqual([true, false])
  })

  it('a renewal that is not paid: the plan stops, and the email says to update the card and not to buy again', async () => {
    const owner = await person('late')
    await send(event(owner.id, 1, 'INITIAL_PURCHASE', { store: 'STRIPE' }))
    const past = Date.now() - 1000
    await send(event(owner.id, 1, 'EXPIRATION', { store: 'STRIPE', expiration_reason: 'BILLING_ERROR', expiration_at_ms: past }))
    expect(await status(owner)).toMatchObject({ plan: 'free', status: 'expired', removal: false, stillBilled: [{ why: 'unpaid', source: 'web' }] })
    expect(ended(owner)).toHaveLength(1)
    expect(ended(owner)[0]!.text).toMatch(/Your plan has stopped, because its renewal has not been paid\.[\s\S]*Update your card on your Sepia billing page, and the plan goes on by itself\. Do not buy another one: both would be charged\./)
    expect(ended(owner)[0]!.text).not.toMatch(/choose a plan/)
    // Lost events: the record alone says it too, until the store has given up.
    const lost = await person('silent')
    await send(event(lost.id, 1, 'INITIAL_PURCHASE', { store: 'STRIPE' }))
    const runOut = (days: number) => h.deps.db.$client`update entitlements set expires_at = ${Date.now() - days * DAY} where user_id = ${lost.id}`
    await runOut(3)
    expect(await status(lost)).toMatchObject({ plan: 'free', stillBilled: [{ why: 'unpaid', source: 'web' }] })
    expect(await expireLapsed(h.deps)).toBeGreaterThan(0)
    expect(await status(lost)).toMatchObject({ status: 'expired', stillBilled: [{ why: 'unpaid', source: 'web' }] })
    // Paid after all.
    await send(event(lost.id, 1, 'RENEWAL', { store: 'STRIPE' }))
    expect(await status(lost)).toMatchObject({ plan: 'sepia', removal: true })
    expect(await status(lost)).not.toHaveProperty('stillBilled')
    await send(event(lost.id, 1, 'CANCELLATION', { store: 'STRIPE', cancel_reason: 'UNSUBSCRIBE' }))
    await runOut(3)
    expect(await status(lost)).not.toHaveProperty('stillBilled')
  })

  it('an end and a refund stop everybody at once and tell each adult once', async () => {
    for (const [name, type, over] of [
      ['expires', 'EXPIRATION', { expiration_at_ms: Date.now() - 1000 }],
      ['refund', 'CANCELLATION', { cancel_reason: 'CUSTOMER_SUPPORT' }],
    ] as const) {
      const owner = await person(name)
      await send(event(owner.id, 3))
      await h.callAs(owner.token, 'POST', '/api/household', { name: 'Home' })
      const adult = await person(`${name}-adult`)
      await (await invite(owner, adult))()
      const kid = (await child(owner)).id
      expect(await covered(owner.id, adult.id, kid)).toEqual([true, true, true])
      await send(event(owner.id, 3, type, over))
      expect(await covered(owner.id, adult.id, kid), name).toEqual([false, false, false])
      expect(await home(owner), name).toMatchObject({ plan: 'free', seats: 1 })
      expect((await home(owner)).members).toHaveLength(3)
      expect(ended(owner), name).toHaveLength(1)
      expect(ended(adult), name).toHaveLength(1)
      expect(ended(adult)[0]!.text).toMatch(/^The plan that covered you has ended\. Whoever owns your household manages that plan\./)
      // Bought again: everybody is back, with nothing to set up.
      await send(event(owner.id, 3))
      expect(await covered(owner.id, adult.id, kid), name).toEqual([true, true, true])
    }
  })

  it('somebody on a code who buys: more people take over at once; fewer wait behind it and count from its last day', async () => {
    const owner = await person('coder')
    const code = randomCode()
    await h.deps.store.createAccessCode({ code, plan: 'sepia', people: 4, days: 60, maxUses: 1, redeemUntil: Date.now() + DAY, label: null })
    expect((await h.callAs<BillingStatus>(owner.token, 'POST', '/api/billing/code', { code })).json).toMatchObject({ people: 4, source: 'code' })
    await h.callAs(owner.token, 'POST', '/api/household', { name: 'Home' })
    const kids = [await child(owner, 'First Child'), await child(owner, 'Second Child')].map((k) => k.id)
    await h.deps.db.$client`update household_members set created_at = created_at + 1000 where profile_id = ${kids[1]!}`

    await send(event(owner.id, 2))
    expect(await status(owner)).toMatchObject({ people: 4, source: 'code', bought: { plan: 'sepia', people: 2, willRenew: true } })
    expect(await covered(...kids)).toEqual([true, true])
    // The code ends: the plan that was bought carries on, for as many as it is for.
    await h.deps.db.$client`update access_grants set expires_at = ${Date.now() - 1000} where user_id = ${owner.id}`
    await endGrants(h.deps)
    expect(await status(owner)).toMatchObject({ people: 2, source: 'app_store' })
    expect(await home(owner)).toMatchObject({ seats: 2 })
    expect(await covered(...kids)).toEqual([true, false])

    const other = await person('coder')
    const again = randomCode()
    await h.deps.store.createAccessCode({ code: again, plan: 'sepia', people: 2, days: 60, maxUses: 1, redeemUntil: Date.now() + DAY, label: null })
    await h.callAs(other.token, 'POST', '/api/billing/code', { code: again })
    await send(event(other.id, 5))
    expect(await status(other)).toMatchObject({ people: 5, source: 'app_store' })
    expect(await status(other)).not.toHaveProperty('bought')
  })
})
