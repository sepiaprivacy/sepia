// Access codes through the API with a database: making one, using one, every limit on it, the plan it gives going
// through the one check, a store that can neither erase it nor be confused by it, a purchase that takes over, its end,
// taking it back, and what export and deletion do with it. No network.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { BillingStatus, Household, Me, RevenueCatEvent } from '@sepia/contracts'
import { AccessCodeTaken, normalizeAccessCode, samePersonEmail } from '@sepia/db'
import { exportEntries } from '../src/account.ts'
import { randomCode, revokeCode, usesLeft, worstCaseUsd } from '../src/access-codes.ts'
import { endGrants, entitlementOf, reconcileBilling, removalAccess } from '../src/billing.ts'
import { runRetention } from '../src/retention.ts'
import { DATABASE_URL, eventsOf, setup, signed, type Harness } from './helpers.ts'

const AUTH = 'Bearer whsec_test_only'
const DAY = 86_400_000

let seq = 0
function event(userId: string, type: string, over: Partial<RevenueCatEvent> = {}): RevenueCatEvent {
  const now = Date.now()
  return {
    id: `evt_code_${now}_${++seq}`,
    type,
    app_user_id: userId,
    original_app_user_id: userId,
    aliases: [userId],
    product_id: 'sepia_yearly',
    entitlement_ids: ['sepia'],
    event_timestamp_ms: now + seq,
    purchased_at_ms: now,
    expiration_at_ms: now + 365 * DAY,
    environment: 'PRODUCTION',
    store: 'APP_STORE',
    ...over,
  }
}

describe('a code', () => {
  it('is long and random, and is read without case, spaces or dashes', () => {
    const codes = new Set(Array.from({ length: 200 }, randomCode))
    expect(codes.size).toBe(200)
    // 13 symbols out of 30: more than 60 bits. None of them is easily mistaken for another.
    for (const c of codes) expect(c).toMatch(/^SEPIA-[2-9A-HJKMNP-TV-Z]{5}-[2-9A-HJKMNP-TV-Z]{5}-[2-9A-HJKMNP-TV-Z]{3}$/)
    expect(13 * Math.log2(30)).toBeGreaterThan(60)
    expect(normalizeAccessCode(' sepia-ab2c d3 ')).toBe('SEPIAAB2CD3')
  })

  it('knows one person behind the spellings of one inbox', () => {
    expect(samePersonEmail(' Ann.Lee+sepia@GoogleMail.com ')).toBe('annlee@gmail.com')
    expect(samePersonEmail('ann.lee+x@example.com')).toBe('ann.lee@example.com')
    expect(samePersonEmail('ann.lee@example.com')).not.toBe(samePersonEmail('annlee@example.com'))
  })

  it('states the worst case from the spend caps', () => {
    const caps = { monthUsd: 3, yearUsd: 25, addedMonthUsd: 1.8, addedYearUsd: 15, globalDayUsd: 0 }
    const now = Date.UTC(2027, 0, 1)
    const code = (people: number, days: number, openDays = 90) => ({ people, days, redeemUntil: now + openDays * DAY })
    expect(worstCaseUsd(code(1, 30), 10, caps, now)).toBe(30)
    expect(worstCaseUsd(code(1, 365), 10, caps, now)).toBe(250) // the yearly cap is the lower one
    expect(worstCaseUsd(code(4, 365), 2, caps, now)).toBe(140) // everyone on one plan shares its limit: $70 for four
    expect(worstCaseUsd(code(4, 30), 1, caps, now)).toBeCloseTo(8.4, 6)
    expect(worstCaseUsd(code(2, 365), 1, caps, now)).toBe(40)
    expect(worstCaseUsd(code(4, 365), 2, { ...caps, addedMonthUsd: 100, addedYearUsd: 100 }, now)).toBe(250) // a shared limit nobody can reach: four people and one replacement each
    expect(worstCaseUsd(code(1, 365), 0, caps, now)).toBe(0)
    expect(worstCaseUsd(code(1, 365), 1, { monthUsd: 0, yearUsd: 0, addedMonthUsd: 0, addedYearUsd: 0, globalDayUsd: 0 }, now)).toBeNull()
    // The daily stop for everybody, over the whole time plans from the code can run: the last use may be taken on the
    // code's last day. 120 days at $20, not 30.
    const stop = { ...caps, globalDayUsd: 20 }
    expect(worstCaseUsd(code(1, 30), 1000, stop, now)).toBe(2400)
    expect(worstCaseUsd(code(1, 365), 1000, stop, now)).toBe(9100)
    expect(worstCaseUsd(code(1, 365, -1), 1000, stop, now)).toBe(7300)
  })
})

describe.skipIf(!DATABASE_URL)('access codes (BILLING_MODE=live, no store)', () => {
  let h: Harness
  const people = new Map<string, { token: string; id: string }>()
  let ip = 0

  const person = async (name: string, email = `${name}@example.com`) => {
    const token = await h.signIn(email)
    h.setToken(null)
    const id = (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id
    const who = { token, id }
    people.set(name, who)
    return who
  }
  const status = async (who: { token: string }) => (await h.callAs<BillingStatus>(who.token, 'GET', '/api/billing/me')).json
  const use = (who: { token: string }, code: string, from = `198.51.100.${(ip = (ip % 250) + 1)}`) => h.callAs(who.token, 'POST', '/api/billing/code', { code }, { 'x-forwarded-for': from })
  const make = async (over: Partial<{ people: number; days: number; maxUses: number; redeemUntil: number; code: string; label: string }> = {}) => {
    const code = over.code ?? randomCode()
    const record = await h.deps.store.createAccessCode({ plan: 'sepia', people: 1, days: 90, maxUses: 5, redeemUntil: Date.now() + 30 * DAY, label: null, ...over, code })
    return { code, ...record }
  }
  /** Moves a plan from a code so that it ends at `at`. */
  const endAt = (userId: string, at: number) => h.deps.db.$client`update access_grants set expires_at = ${at} where user_id = ${userId}`
  const emailsTo = (to: string, subject: RegExp) => h.mail.outbox.filter((m) => m.to === to && subject.test(m.subject))

  beforeAll(async () => {
    h = await setup('dev', { env: { BILLING_MODE: 'live' } })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('gives the full plan, says so, and says until when: free, never renewing, nothing to buy', async () => {
    const ann = await person('ann')
    expect(await status(ann)).toMatchObject({ plan: 'free', removal: false, forSale: false })
    const { code } = await make({ days: 90 })
    const r = await use(ann, ` ${code.toLowerCase().replaceAll('-', ' ')} `)
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ mode: 'live', plan: 'sepia', status: 'active', source: 'code', willRenew: false, period: null, productId: null, managementUrl: null, removal: true, coveredBy: 'own', forSale: false })
    const s = await status(ann)
    expect(s.expiresAt! - Date.now()).toBeGreaterThan(89.9 * DAY)
    expect(s.expiresAt! - Date.now()).toBeLessThanOrEqual(90 * DAY)
    // The one check everything else asks.
    expect(await removalAccess(h.deps, ann.id)).toEqual({ removal: true, coveredBy: 'own', period: null })
    const [line] = await eventsOf(h, ann.id, 'plan_started')
    expect(line!.summary).toMatch(/^Sepia Privacy is on\. It is free until \w+ \d+, \d{4}\. It does not renew, and nothing is charged for it\.$/)
  })

  it('is refused from the iPhone app and not used up; the web and Android take it, and the plan then shows in every app', async () => {
    const ivy = await person('ivy')
    const { code } = await make({ days: 90, maxUses: 1 })
    const from = (app: string) => h.callAs(ivy.token, 'POST', '/api/billing/code', { code }, { 'x-sepia-app': app, 'x-forwarded-for': '198.51.100.251' })
    expect(await from('ios/1.0.0+12')).toMatchObject({ status: 403, json: { error: 'code_not_in_app' } })
    expect(await status(ivy)).toMatchObject({ plan: 'free' })
    expect(await from('android/1.0.0+12')).toMatchObject({ status: 200, json: { plan: 'sepia', source: 'code' } })
    const inApp = await h.callAs<BillingStatus>(ivy.token, 'GET', '/api/billing/me', undefined, { 'x-sepia-app': 'ios/1.0.0+12' })
    expect(inApp.json).toMatchObject({ plan: 'sepia', removal: true })
    // The activity line is read in the iPhone app too: it says what is on, not how it was unlocked.
    expect((await eventsOf(h, ivy.id, 'plan_started'))[0]!.summary).not.toMatch(/code/i)
  })

  it('is stored only as a keyed hash, and no log line or activity line holds it', async () => {
    const { code } = await make({ code: 'QUIET-OCTOPUS', label: 'friends' })
    const seen: string[] = []
    const real = { info: h.deps.log.info, warn: h.deps.log.warn }
    h.deps.log.info = (...a) => void seen.push(JSON.stringify(a))
    h.deps.log.warn = (...a) => void seen.push(JSON.stringify(a))
    try {
      const bo = await person('bo')
      expect((await use(bo, code)).status).toBe(200)
      expect((await use(bo, 'QUIET-OCTOPUSS')).status).toBe(400)
      expect(JSON.stringify(await h.deps.store.listEvents(bo.id, {}))).not.toMatch(/OCTOPUS/i)
    } finally {
      Object.assign(h.deps.log, real)
    }
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.join('\n')).not.toMatch(/OCTOPUS/i)
    const rows = JSON.stringify([await h.deps.db.$client`select * from access_codes`, await h.deps.db.$client`select * from access_grants`])
    expect(rows).not.toMatch(/OCTOPUS|bo@example/i)
    expect(rows).toContain('friends')
    await expect(make({ code: 'quiet octopus' })).rejects.toBeInstanceOf(AccessCodeTaken)
  })

  it('answers a wrong, a used-up, a disabled and an expired code with the same words', async () => {
    const cat = await person('cat')
    const dan = await person('dan')
    const full = await make({ maxUses: 1 })
    expect((await use(dan, full.code)).status).toBe(200)
    const off = await make()
    await h.deps.store.disableAccessCode(off.id)
    const late = await make({ redeemUntil: Date.now() - 1000 })
    const answers = []
    for (const code of ['SEPIA-NOPE', full.code, off.code, late.code]) answers.push(await use(cat, code))
    expect(answers.map((a) => a.status)).toEqual([400, 400, 400, 400])
    expect(new Set(answers.map((a) => a.res.headers.get('content-length') + JSON.stringify(a.json))).size).toBe(1)
    expect(answers[0]!.json.error).toBe('invalid_code')
    expect(await status(cat)).toMatchObject({ plan: 'free', status: 'none', removal: false })
  })

  it('two people cannot take the last use', async () => {
    const { code, id } = await make({ maxUses: 1 })
    const racers = await Promise.all(['r1', 'r2', 'r3', 'r4', 'r5'].map((n) => h.deps.store.ensureUser({ id: `race-${n}`, email: `${n}@example.com`, name: null }).then(() => `race-${n}`)))
    const results = await Promise.all(racers.map((userId) => h.deps.store.redeemAccessCode({ code, userId, email: `${userId}@example.com` })))
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    const [row] = await h.deps.db.$client`select uses from access_codes where id = ${id}`
    expect(row!.uses).toBe(1)
    // One account pressing twice at once is one use, too.
    const twice = await make({ maxUses: 5 })
    const both = await Promise.all([1, 2].map(() => h.deps.store.redeemAccessCode({ code: twice.code, userId: 'race-r1', email: 'r1@example.com' })))
    expect(both.map((r) => r.ok).sort()).toEqual([false, true])
  })

  it('works once per account and once per person: another spelling of the address, or a new account, does not help', async () => {
    const { code, id } = await make({ maxUses: 10 })
    const eve = await person('eve', 'eve.k@gmail.com')
    expect((await use(eve, code)).status).toBe(200)
    expect(await use(eve, code)).toMatchObject({ status: 409, json: { error: 'code_already_used' } })
    const alias = await person('eve2', 'evek+again@gmail.com')
    expect(await use(alias, code)).toMatchObject({ status: 409, json: { error: 'code_already_used' } })

    // Deleted and signed up again: the use is remembered without the account.
    expect((await h.callAs(eve.token, 'DELETE', '/api/account', { confirm: 'DELETE' })).status).toBe(200)
    const [left] = await h.deps.db.$client`select * from access_grants where code_id = ${id}`
    expect(left).toMatchObject({ user_id: null })
    expect(JSON.stringify(left)).not.toContain(eve.id)
    const back = await person('eve3', 'eve.k@gmail.com')
    expect(back.id).not.toBe(eve.id)
    expect(await use(back, code)).toMatchObject({ status: 409, json: { error: 'code_already_used' } })
    expect((await status(back)).removal).toBe(false)

    // Once nobody can use the code any more there is no reason to remember who did.
    await runRetention(h.deps)
    expect(await h.deps.db.$client`select 1 from access_grants where code_id = ${id}`).toHaveLength(1)
    await h.deps.store.disableAccessCode(id)
    expect((await runRetention(h.deps)).spentCodeUses).toBeGreaterThanOrEqual(1)
    expect(await h.deps.db.$client`select 1 from access_grants where code_id = ${id}`).toHaveLength(0)
  })

  it('limits tries per account and per network address, right or wrong', async () => {
    const fay = await person('fay')
    for (let i = 0; i < 10; i++) expect((await use(fay, `WRONG-WORD-${i}`)).status).toBe(400)
    const { code } = await make()
    const over = await use(fay, code) // even the right one now
    expect(over).toMatchObject({ status: 429, json: { error: 'rate_limited' } })
    expect(Number(over.res.headers.get('retry-after'))).toBeGreaterThan(0)
    expect((await status(fay)).removal).toBe(false)
    // Many accounts behind one address share its number.
    const shared = '192.0.2.77'
    for (let a = 0; a < 5; a++) {
      const who = await person(`crowd${a}`)
      for (let i = 0; i < 10; i++) expect((await use(who, `GUESS-${a}-${i}`, shared)).status).toBe(400)
    }
    expect((await use(await person('crowd-last'), code, shared)).status).toBe(429)
  })

  it('is asked for as a signed-in person, never through a URL', async () => {
    expect((await h.callAs(null, 'POST', '/api/billing/code', { code: 'X' })).status).toBe(401)
    expect((await h.callAs(people.get('cat')!.token, 'POST', '/api/billing/code', {})).status).toBe(400)
    expect((await h.callAs(people.get('cat')!.token, 'GET', '/api/billing/code?code=X')).status).toBe(404)
  })

  it('a code made when there was a Family plan, and a plan it gave, still cover four people', async () => {
    const old = await make({ days: 60 })
    // As the rows in the database are from then: the plan’s old name, and no number of people.
    await h.deps.db.$client`update access_codes set plan = 'family', people = null where id = ${old.id}`
    const fran = await person('fran')
    expect((await use(fran, old.code)).json).toMatchObject({ plan: 'sepia', people: 4, source: 'code', removal: true })
    expect(await h.deps.db.$client`select plan, people from access_grants where user_id = ${fran.id}`).toEqual([{ plan: 'family', people: null }])
    expect((await h.callAs<Household>(fran.token, 'POST', '/api/household', { name: 'Old home' })).json).toMatchObject({ plan: 'sepia', seats: 4 })
    // A household row from then reads the same, and a single code is one person.
    await h.deps.db.$client`update households set plan = 'family' where created_by = ${fran.id}`
    expect((await h.callAs<Household>(fran.token, 'GET', '/api/household')).json).toMatchObject({ plan: 'sepia', seats: 4 })
    const one = await make({ days: 60 })
    await h.deps.db.$client`update access_codes set people = null where id = ${one.id}`
    expect((await use(await person('flo'), one.code)).json).toMatchObject({ plan: 'sepia', people: 1 })
    expect((await h.deps.store.listAccessCodes()).filter((c) => [old.id, one.id].includes(c.id)).map((c) => [c.plan, c.people]).sort()).toEqual([['sepia', 1], ['sepia', 4]])
  })

  it('a code for four people covers the household by the ordinary seat rules, and its end gives the seats back', async () => {
    const gil = await person('gil')
    expect((await h.callAs<Household>(gil.token, 'POST', '/api/household', { name: 'Home' })).json).toMatchObject({ plan: 'free', seats: 1 })
    expect((await h.callAs(gil.token, 'POST', '/api/household/invites', { email: 'hal@example.com', role: 'member' })).status).toBe(409)
    const { code } = await make({ people: 4, days: 60 })
    expect((await use(gil, code)).json).toMatchObject({ plan: 'sepia', people: 4, source: 'code' })
    expect((await h.callAs<Household>(gil.token, 'GET', '/api/household')).json).toMatchObject({ plan: 'sepia', seats: 4 })
    expect((await h.callAs(gil.token, 'POST', '/api/household/invites', { email: 'hal@example.com', role: 'member' })).status).toBe(200)
    const hal = await person('hal')
    const invite = h.mail.outbox.filter((m) => m.to === 'hal@example.com').map((m) => m.text.match(/invite\?token=(\S+)/)?.[1]).find(Boolean)!
    expect((await h.callAs(hal.token, 'POST', '/api/household/invites/accept', { token: decodeURIComponent(invite) })).status).toBe(200)
    expect(await status(hal)).toMatchObject({ plan: 'free', removal: true, coveredBy: 'household' })
    // Covered already: a code would be wasted, so it is not used.
    const single = await make()
    expect(await use(hal, single.code)).toMatchObject({ status: 409, json: { error: 'plan_already_on' } })
    expect((await h.deps.store.listAccessCodes()).find((c) => c.id === single.id)!.uses).toBe(0)

    await endAt(gil.id, Date.now() - 1000)
    expect(await status(hal)).toMatchObject({ removal: false, coveredBy: null }) // at once, with no job running
    await endGrants(h.deps)
    expect((await h.callAs<Household>(gil.token, 'GET', '/api/household')).json).toMatchObject({ plan: 'free', seats: 1 })
  })

  it('ends on its day like any plan: off at once, told once by feed and email, nothing undone, nothing charged', async () => {
    const ida = await person('ida')
    await h.deps.store.updateCustomer(ida.id, { legalName: 'Ida Kim', jurisdiction: 'us-ca', firstLettersApprovedAt: Date.now(), status: 'active', ...signed('Ida Kim') })
    const { code } = await make({ days: 30 })
    await use(ida, code)
    await h.waitForTurn((t) => t.userId === ida.id && t.trigger.type === 'tick') // the agent is woken, as after a purchase
    expect(await endGrants(h.deps)).toBe(0)
    await endAt(ida.id, Date.now() - 1000)
    expect(await status(ida)).toMatchObject({ plan: 'free', status: 'expired', source: 'code', willRenew: false, removal: false })
    expect(await endGrants(h.deps)).toBe(1)
    expect(await endGrants(h.deps)).toBe(0)
    const ended = await eventsOf(h, ida.id, 'plan_ended')
    expect(ended).toHaveLength(1)
    expect(ended[0]!.summary).toBe('Your free plan has ended. Nothing new is sent. Answers to letters already sent are still filed for you.')
    const mails = emailsTo('ida@example.com', /has ended/)
    expect(mails).toHaveLength(1)
    // Plans are not for sale, so the email does not send anybody to buy one.
    expect(mails[0]!.text).toContain('Plans cannot be bought yet. If you have another code, enter it here to carry on with removal: http://localhost:8081/plan?code=')
    expect(mails[0]!.text).not.toMatch(/choose a plan/)
  })

  it('another code adds time, and the end is told only when the last one ends', async () => {
    const jo = await person('jo')
    await use(jo, (await make({ days: 30 })).code)
    const first = (await status(jo)).expiresAt!
    await use(jo, (await make({ days: 200 })).code)
    expect((await status(jo)).expiresAt!).toBeGreaterThan(first + 160 * DAY)
    expect((await eventsOf(h, jo.id, 'plan_extended'))[0]!.summary).toMatch(/^Sepia Privacy now stays on until /)
    await h.deps.db.$client`update access_grants set expires_at = ${Date.now() - 1000} where user_id = ${jo.id} and expires_at = ${first}`
    await endGrants(h.deps)
    expect(await status(jo)).toMatchObject({ plan: 'sepia', removal: true })
    expect(await eventsOf(h, jo.id, 'plan_ended')).toHaveLength(0)
  })

  it('a code that gives nothing more is not used up: the person can keep it', async () => {
    const usesOf = async (id: string) => (await h.deps.store.listAccessCodes()).find((c) => c.id === id)!.uses
    const pam = await person('pam')
    await use(pam, (await make({ days: 90 })).code)
    const shorter = await make({ days: 30, maxUses: 1 })
    expect(await use(pam, shorter.code)).toMatchObject({ status: 409, json: { error: 'plan_already_on', message: 'Your plan already runs longer than this code gives, so the code was not used. Keep it for later.' } })
    expect(await usesOf(shorter.id)).toBe(0)
    expect(await eventsOf(h, pam.id, 'plan_extended')).toHaveLength(0)
    // A bigger plan always goes through, however short.
    expect((await use(pam, (await make({ people: 4, days: 60 })).code)).json).toMatchObject({ plan: 'sepia', people: 4 })
    // The smaller plan under it: refused while the bigger one lasts at least as long, taken when it reaches further.
    const under = await make({ days: 45 })
    expect((await use(pam, under.code)).status).toBe(409)
    expect(await usesOf(under.id)).toBe(0)
    const longer = await make({ days: 200 })
    expect((await use(pam, longer.code)).status).toBe(200)
    expect(await usesOf(longer.id)).toBe(1)
    // Later, when the plans have ended, the code that was kept works.
    await endAt(pam.id, Date.now() - 1000)
    expect((await use(pam, shorter.code)).json).toMatchObject({ plan: 'sepia', removal: true })
  })

  it('can be taken back: every plan it gave ends now, and each person is told', async () => {
    const { code, id } = await make({ days: 90 })
    const [kim, lou] = [await person('kim'), await person('lou')]
    await use(kim, code)
    await use(lou, code)
    expect((await h.deps.store.listAccessCodes()).find((c) => c.id === id)).toMatchObject({ uses: 2, active: 2 })
    expect(await revokeCode(h.deps, id)).toBe(2)
    for (const who of [kim, lou]) expect(await status(who)).toMatchObject({ plan: 'free', status: 'expired', removal: false })
    expect(emailsTo('kim@example.com', /has ended/)).toHaveLength(1)
    const code2 = (await h.deps.store.listAccessCodes()).find((c) => c.id === id)!
    expect(usesLeft(code2)).toBe(0)
    expect(code2.active).toBe(0)
    expect(await revokeCode(h.deps, id)).toBe(0)
    expect(await revokeCode(h.deps, 'code_none')).toBeNull()
    await endGrants(h.deps)
    expect(emailsTo('kim@example.com', /has ended/)).toHaveLength(1)
    // Disabling only stops new uses.
    const soft = await make()
    await use(kim, soft.code)
    await h.deps.store.disableAccessCode(soft.id)
    expect((await status(kim)).removal).toBe(true)
  })

  it('the export shows the plan a code gave, and never the code', async () => {
    const mia = await person('mia')
    await use(mia, (await make({ code: 'BRAVE-NAUTILUS' })).code)
    let account = ''
    let all = ''
    for await (const e of exportEntries(h.deps, mia.id, false)) {
      const text = Buffer.from(e.data).toString('utf8')
      all += text
      if (e.name.endsWith('/account.json')) account = text
    }
    const json = JSON.parse(account)
    expect(json.plan).toMatchObject({ plan: 'sepia', boughtFrom: null, freeFromCode: true, willRenew: false })
    expect(json.accessCodesUsed).toEqual([{ plan: 'sepia', people: 1, usedAt: expect.any(String), freeUntil: expect.any(String), endedEarlyAt: null }])
    expect(all).not.toMatch(/NAUTILUS/i)
  })

  it('the operator’s command makes, lists, disables and takes back codes', async () => {
    const run = promisify(execFile)
    const cwd = join(import.meta.dirname, '..')
    const env = { ...process.env, MODE: 'dev', BILLING_MODE: 'live', DATABASE_URL: h.deps.env.databaseUrl, APP_URL: 'https://app.example.com', MAIL_DRIVER: 'mailpit', FILES_DIR: h.deps.env.filesDir }
    const codes = (...args: string[]) => run(process.execPath, ['--import', 'tsx', 'src/access-codes-cli.ts', ...args], { cwd, env }).then((r) => ({ ok: true, out: r.stdout }), (e) => ({ ok: false, out: String(e.stderr) }))
    const made = await codes('create', '--people', '4', '--uses', '3', '--days', '180', '--label', 'press')
    expect(made.ok).toBe(true)
    const code = made.out.match(/^Code: (\S+)$/m)![1]!
    expect(made.out).toContain(`https://app.example.com/register?code=${code}`)
    expect(made.out).not.toMatch(/on hold/)
    // While letters are held the operator is told that the days run all the same.
    const held = await run(process.execPath, ['--import', 'tsx', 'src/access-codes-cli.ts', 'create', '--plan', 'sepia', '--uses', '1', '--days', '30'], { cwd, env: { ...env, OUTBOUND_PAUSED: '1' } })
    expect(held.stdout).toMatch(/Letters are on hold now, and the days of a code run from the day it is used/)
    const id = made.out.match(/^(code_\w+): Sepia Privacy for 4 people, free for 180 days/m)![1]!
    const nia = await person('nia')
    expect((await use(nia, code)).json).toMatchObject({ plan: 'sepia', people: 4 })
    const listed = (await codes('list')).out
    // 2 uses, each a household: the lower of six months at $60 and one year at $210, for everyone in it together.
    expect(listed).toMatch(new RegExp(`${id}  Sepia Privacy for 4 people, 180 days  "press"\\n    2 of 3 uses left, 1 with a plan from it now, last day \\d{4}-\\d\\d-\\d\\d, worst-case AI cost of the uses left \\$420\\.00`))
    expect(listed).not.toContain(code)
    expect(listed).not.toContain('nia@example.com')
    // The old spelling, in somebody's notes, still makes the same thing.
    expect((await codes('create', '--plan', 'family', '--uses', '1', '--days', '30')).out).toMatch(/: Sepia Privacy for 4 people, free for 30 days/)
    expect((await codes('disable', id)).ok).toBe(true)
    expect((await status(nia)).removal).toBe(true)
    // Each is a process of its own, which takes seconds to start on a busy runner: side by side.
    const refused = [
      [['create', '--plan', 'gold', '--uses', '1', '--days', '1'], /--plan is the old spelling/],
      [['create', '--uses', '1', '--days', '1'], /--people is needed/],
      [['create', '--people', '11', '--uses', '1', '--days', '1'], /--people must be a whole number from 1 to 10/],
      [['create', '--plan', 'sepia', '--uses', '0', '--days', '1'], /--uses must be/],
      [['create', '--plan', 'sepia', '--uses', '1', '--days', '1', '--code', 'short'], /at least 8/],
      [['create', '--plan', 'sepia', '--uses', '1', '--days', '1', '--until', '2020-01-01'], /in the past/],
      [['revoke', 'code_none'], /No such code/],
    ] as const
    const answers = await Promise.all(refused.map(([args]) => codes(...args)))
    for (const [i, [args, says]] of refused.entries()) {
      expect(answers[i]!.ok, args.join(' ')).toBe(false)
      expect(answers[i]!.out).toMatch(says)
    }
  }, 120_000)
})

describe.skipIf(!DATABASE_URL)('a code beside a store', () => {
  let h: Harness
  let subscriber: unknown = { request_date_ms: 1, subscriber: { entitlements: {}, subscriptions: {} } }
  const send = async (ev: RevenueCatEvent) => (await h.callAs<{ outcome: string }>(null, 'POST', '/api/billing/revenuecat', { api_version: '1.0', event: ev }, { authorization: AUTH })).json
  const status = async (who: { token: string }) => (await h.callAs<BillingStatus>(who.token, 'GET', '/api/billing/me')).json
  const withCode = async (email: string, people = 1, days = 90) => {
    const token = await h.signIn(email)
    h.setToken(null)
    const id = (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id
    const code = randomCode()
    await h.deps.store.createAccessCode({ code, label: null, plan: 'sepia', people, days, maxUses: 1, redeemUntil: Date.now() + DAY })
    expect((await h.callAs(token, 'POST', '/api/billing/code', { code })).status).toBe(200)
    return { token, id }
  }

  beforeAll(async () => {
    h = await setup('dev', { env: { BILLING_MODE: 'live', REVENUECAT_WEBHOOK_AUTH: AUTH, REVENUECAT_SECRET_KEY: 'sk_test' }, fetch: (async () => Response.json(subscriber)) as typeof fetch })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('no webhook and no reconcile can erase or change the plan a code gave', async () => {
    const ann = await withCode('ann@example.com')
    const before = await status(ann)
    expect(before).toMatchObject({ plan: 'sepia', source: 'code', removal: true, forSale: true })
    // RevenueCat has never heard of this person and says so.
    await reconcileBilling(h.deps, ann.id)
    expect((await h.callAs(ann.token, 'POST', '/api/billing/sync')).status).toBe(200)
    for (const type of ['EXPIRATION', 'CANCELLATION', 'BILLING_ISSUE', 'SUBSCRIPTION_PAUSED']) await send(event(ann.id, type, { expiration_at_ms: Date.now() - DAY, ...(type === 'CANCELLATION' ? { cancel_reason: 'CUSTOMER_SUPPORT' } : {}) }))
    await send(event(ann.id, 'TRANSFER', { transferred_from: [ann.id], transferred_to: ['someone-else'] }))
    expect(await status(ann)).toMatchObject({ plan: 'sepia', source: 'code', status: 'active', expiresAt: before.expiresAt, removal: true })
    expect((await h.deps.store.listEvents(ann.id, {})).filter((e) => e.kind === 'plan_ended')).toHaveLength(0)
    // And nothing of it is ever written into the store's table.
    await expect(h.deps.store.saveEntitlement(ann.id, (await entitlementOf(h.deps, ann.id))!)).rejects.toThrow(/access_grants/)
  })

  it('a real purchase takes over at once; when it is refunded the rest of the code still counts', async () => {
    const bob = await withCode('bob@example.com')
    await send(event(bob.id, 'INITIAL_PURCHASE'))
    expect(await status(bob)).toMatchObject({ plan: 'sepia', source: 'app_store', willRenew: true, period: 'yearly', removal: true })
    // The code's day passes while the bought plan runs: nobody is told that anything ended.
    await send(event(bob.id, 'CANCELLATION', { cancel_reason: 'CUSTOMER_SUPPORT' }))
    expect(await status(bob)).toMatchObject({ plan: 'sepia', source: 'code', willRenew: false, removal: true })
    // What was refunded is not a subscription any more.
    expect(await status(bob)).not.toHaveProperty('bought')
    await send(event(bob.id, 'REFUND_REVERSED'))
    await h.deps.db.$client`update access_grants set expires_at = ${Date.now() - 1000} where user_id = ${bob.id}`
    await endGrants(h.deps)
    expect(await status(bob)).toMatchObject({ source: 'app_store', removal: true })
    const kinds = (await h.deps.store.listEvents(bob.id, {})).map((e) => e.kind)
    expect(kinds.filter((k) => k === 'plan_ended')).toHaveLength(0)
  })

  it('a bigger plan wins, whichever side it is on', async () => {
    const cy = await withCode('cy@example.com', 4)
    await send(event(cy.id, 'INITIAL_PURCHASE'))
    // Both are said: what the code gives, and the subscription that is billed behind it.
    expect(await status(cy)).toMatchObject({ plan: 'sepia', people: 4, source: 'code', willRenew: false, bought: { plan: 'sepia', people: 1, period: 'yearly', status: 'active', source: 'app_store', willRenew: true, expiresAt: expect.any(Number) } })
    // The bought plan still renews, so deleting the account still warns about it.
    expect((await h.callAs(cy.token, 'DELETE', '/api/account', { confirm: 'DELETE' })).json).toMatchObject({ error: 'subscription_active' })
    // Somebody who bought the plan already keeps the code for later.
    const code = randomCode()
    await h.deps.store.createAccessCode({ code, label: null, plan: 'sepia', people: 1, days: 9, maxUses: 1, redeemUntil: Date.now() + DAY })
    const token = await h.signIn('dee@example.com')
    h.setToken(null)
    const id = (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id
    await send(event(id, 'INITIAL_PURCHASE'))
    expect(await h.callAs(token, 'POST', '/api/billing/code', { code })).toMatchObject({ status: 409, json: { error: 'plan_already_on' } })
  })

  it('a plan from a code has no subscription: deleting the account warns about nothing', async () => {
    subscriber = { request_date_ms: 1, subscriber: { entitlements: {}, subscriptions: {} } }
    const eli = await withCode('eli@example.com')
    const gone = await h.callAs(eli.token, 'DELETE', '/api/account', { confirm: 'DELETE' })
    expect(gone.status).toBe(200)
    expect(gone.json).not.toHaveProperty('subscription')
  })
})

describe.skipIf(!DATABASE_URL)('codes in the beta and in self mode', () => {
  it('a code is not used up while every plan is free anyway', async () => {
    const h = await setup('dev')
    try {
      const token = await h.signIn('beta@example.com')
      const code = randomCode()
      await h.deps.store.createAccessCode({ code, label: null, plan: 'sepia', people: 1, days: 9, maxUses: 1, redeemUntil: Date.now() + DAY })
      expect(await h.callAs(token, 'POST', '/api/billing/code', { code })).toMatchObject({ status: 409, json: { error: 'code_not_needed' } })
      expect((await h.deps.store.listAccessCodes())[0]!.uses).toBe(0)
    } finally {
      await h.close()
    }
  })

  it('there are none when you run Sepia yourself', async () => {
    const h = await setup('self')
    try {
      expect(await h.call('POST', '/api/billing/code', { code: 'X' })).toMatchObject({ status: 404 })
    } finally {
      await h.close()
    }
  })
})
