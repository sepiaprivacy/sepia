// The admin panel's view of the customers and of the money (docs/admin.md). Who has which plan is decided by billing.ts; this
// asks it for everybody at once, over rows that were read once. Nothing is written, and nothing personal is read.

import { CAP_MONTH_MS, CAP_YEAR_MS, checkBudget, readConfig } from '@sepia/agent'
import { ADMIN_CUSTOMERS_PER_PAGE, ADMIN_LOG_KINDS, type AdminCustomer, type AdminCustomerDetail, type AdminCustomerShow, type AdminCustomers, type AdminLogRow, type AdminMoney, type AdminPays, type AdminPlanKind, type AdminTrouble, type AdminWorkState } from '@sepia/contracts'
import { limitAfterChange, planPriceUsd, sharedLimitUsd } from '@sepia/core'
import type { AdminCustomerRow, AdminStore, AppStore, EntitlementInput, TroubleRow } from '@sepia/db'
import { adminAgent } from './admin-cases.ts'
import { groupBy, siteName } from './admin-sites.ts'
import { counted, entitlementOf, isEntitled, removalAccess, sharedLimitOf } from './billing.ts'
import type { Deps } from './wiring.ts'

const DAY = 86_400_000
const cents = (n: number) => Math.round(n * 100) / 100
const sum = (counts: Record<string, number>, keys?: readonly string[]) => (keys ? keys.reduce((n, k) => n + (counts[k] ?? 0), 0) : Object.values(counts).reduce((n, v) => n + v, 0))

export const toLogRow = (r: TroubleRow): AdminLogRow => ({ at: r.at, kind: r.kind as AdminLogRow['kind'], site: r.site, siteName: r.site && siteName(r.site), customer: r.customer, outcome: r.outcome, reason: r.reason })

/** A store that answers billing.ts from rows read once, and gives nobody a place on a plan: looking changes nothing. */
async function billingView(deps: Deps, admin: AdminStore): Promise<AppStore> {
  const rows = await admin.billingRows()
  const bought = new Map(rows.entitlements.map((e) => [e.userId, e]))
  const grants = groupBy(rows.grants, (g) => g.userId)
  const here = rows.members.filter((m) => m.removedAt === null)
  const member = new Map(here.map((m) => [m.profileId, m]))
  const members = groupBy(here, (m) => m.householdId)
  const households = new Map(rows.households.map((h) => [h.id, h]))
  return {
    ...deps.store,
    getEntitlement: async (id) => bought.get(id) ?? null,
    listAccessGrants: async (id) => grants.get(id) ?? [],
    membershipOf: async (id) => member.get(id) ?? null,
    listMembers: async (id) => [...(members.get(id) ?? [])].sort((a, b) => a.createdAt - b.createdAt),
    getHousehold: async (id) => households.get(id) ?? null,
    givePlaces: async () => {},
  }
}

const NOTHING: AdminPays = { people: 0, yearUsd: 0, store: null, endsAt: null, renews: false }

/** What an account pays: a real purchase that is on. A code, a grant and a test purchase pay nothing. */
export function paysOf(bought: EntitlementInput | null, now: number): AdminPays {
  if (!bought || !isEntitled(bought, now) || bought.sandbox || bought.source === 'promotional' || bought.source === 'code') return NOTHING
  // The code knows the price of a year. A monthly plan is not sold; one that arrives anyway has no price here.
  return { people: bought.people, yearUsd: bought.period === 'monthly' ? null : planPriceUsd(bought.people), store: bought.source ?? 'other', endsAt: bought.expiresAt, renews: bought.willRenew }
}

const planKind = (e: EntitlementInput): AdminPlanKind => (e.source === 'code' ? 'code' : e.sandbox ? 'test' : e.source === 'promotional' ? 'given' : 'bought')

interface Described {
  row: AdminCustomerRow
  customer: AdminCustomer
  pays: AdminPays
  result: AdminCustomerDetail['result']
}

const troubleOf = (counts: Pick<AdminCustomer['counts'], 'requestsStuck' | 'listingsFailed'>, work: AdminWorkState, r: AdminCustomerDetail['result']): AdminTrouble[] => [...(counts.requestsStuck ? ['stuck' as const] : []), ...(counts.listingsFailed ? ['gave_up' as const] : []), ...(work === 'ai_waits' ? ['ai_waits' as const] : []), ...(r && r.incomeUsd > 0 && r.leftUsd < 0 ? ['loss' as const] : [])]

/** Everybody (or one), described. */
async function describe(deps: Deps, admin: AdminStore, rows: readonly AdminCustomerRow[], view: AppStore, now: number, only?: string): Promise<Described[]> {
  const caps = readConfig(deps.env.raw).caps
  const [work, spent, paidFor] = await Promise.all([
    admin.workCounts(only),
    admin.spendWindows(now),
    // Every run an account paid for, also for people its plan no longer covers.
    deps.store.sharedTotals(only === undefined ? rows.map((r) => r.userId) : [only], now - CAP_YEAR_MS).then((all) => new Map(all.map((x) => [x.payerId, x.usd]))),
  ])
  const numbers = new Map(rows.map((r) => [r.userId, r.number]))
  const at = { env: deps.env, store: view }
  const out: Described[] = []
  for (const row of rows) {
    if (only !== undefined && row.userId !== only) continue
    const [own, bought, access, m] = await Promise.all([entitlementOf(at, row.userId, now), view.getEntitlement(row.userId).then((e) => counted(at, row.userId, e)), removalAccess(at, row.userId, now), view.membershipOf(row.userId)])
    const on = own && isEntitled(own, now) ? own : null
    const payer = !on && access.coveredBy === 'household' && m ? (await view.listMembers(m.householdId)).find((x) => x.role === 'owner')?.profileId : undefined
    const plan: AdminPlanKind = on ? planKind(on) : payer ? 'covered' : access.removal ? 'open' : 'free'
    const w = work.get(row.userId)
    const [requests, listings] = [w?.requests ?? {}, w?.listings ?? {}]
    const ai = spent.get(row.userId) ?? { days30: 0, days365: 0 }
    const atLimit = (caps.monthUsd > 0 && ai.days30 >= caps.monthUsd) || (caps.yearUsd > 0 && ai.days365 >= caps.yearUsd)
    const state: AdminWorkState = row.status === 'deleting' ? 'leaving' : row.stopped ? 'stopped' : row.status === 'paused' ? 'paused' : !access.removal ? 'audit_only' : row.status === 'onboarding' ? 'setting_up' : atLimit ? 'ai_waits' : 'working'
    const pays = paysOf(bought, now)
    const sale = pays.yearUsd ? saleCosts(deps, 1, pays.yearUsd) : 0
    const aiUsd = paidFor.get(row.userId) ?? 0
    const result = payer === undefined && pays.yearUsd !== null ? { incomeUsd: pays.yearUsd, saleCostsUsd: sale === null ? null : cents(sale), aiUsd: cents(aiUsd), leftUsd: cents(pays.yearUsd - (sale ?? 0) - aiUsd) } : null
    const counts = { requests: sum(requests), requestsDone: sum(requests, ['deleted', 'opted_out']), requestsStuck: requests.stuck ?? 0, listings: sum(listings) - (listings.rejected ?? 0), listingsGone: listings.removed ?? 0, listingsFailed: listings.failed ?? 0, openTasks: w?.openTasks ?? 0 }
    out.push({
      row,
      pays,
      result,
      customer: {
        number: row.number,
        kind: row.login ? 'login' : 'dependent',
        joined: new Date(row.createdAt).toISOString().slice(0, 7),
        plan,
        people: on?.people ?? 0,
        payer: payer === undefined ? null : (numbers.get(payer) ?? null),
        work: state,
        counts,
        ai: { days30Usd: ai.days30, days365Usd: ai.days365 },
        money: payer !== undefined ? null : { paysUsd: pays.yearUsd, costUsd: cents(aiUsd + (sale ?? 0)), leftUsd: result?.leftUsd ?? null },
        trouble: troubleOf(counts, state, result),
      },
    })
  }
  return out
}

const everybody = async (deps: Deps, admin: AdminStore, now: number) => {
  const [rows, view] = await Promise.all([admin.customers(), billingView(deps, admin)])
  return describe(deps, admin, rows, view, now)
}

export interface CustomersFilter {
  plan?: AdminPlanKind | undefined
  work?: AdminWorkState | undefined
  number?: number | undefined
  show?: AdminCustomerShow | undefined
  sort: 'newest' | 'ai'
  page: number
}

export async function adminCustomers(deps: Deps, admin: AdminStore, f: CustomersFilter, now: number): Promise<AdminCustomers> {
  // They come newest first, by when they joined.
  const everyone = (await everybody(deps, admin, now)).map((d) => ({ c: d.customer, paying: d.pays.yearUsd !== 0 }))
  const some = everyone.filter(({ c, paying }) => (!f.plan || c.plan === f.plan) && (!f.work || c.work === f.work) && (f.number === undefined || c.number === f.number) && (!f.show || (f.show === 'paying' ? paying : f.show === 'trouble' ? c.trouble.length > 0 : c.trouble.includes(f.show)))).map((x) => x.c)
  if (f.sort === 'ai') some.sort((a, b) => b.ai.days365Usd - a.ai.days365Usd)
  // Among everybody, those that need a look come first.
  else if (!f.plan && !f.work && !f.show && f.number === undefined) some.sort((a, b) => Number(b.trouble.length > 0) - Number(a.trouble.length > 0))
  return {
    all: { customers: everyone.length, paying: everyone.filter((x) => x.paying).length, trouble: everyone.filter((x) => x.c.trouble.length).length },
    feesSet: saleCosts(deps, 0, 0) !== null,
    agent: await adminAgent(deps, now),
    total: some.length,
    page: f.page,
    pages: Math.max(1, Math.ceil(some.length / ADMIN_CUSTOMERS_PER_PAGE)),
    customers: some.slice((f.page - 1) * ADMIN_CUSTOMERS_PER_PAGE, f.page * ADMIN_CUSTOMERS_PER_PAGE),
  }
}

/** What selling costs the operator in a year: the part of the price and the fixed part they set. null: neither is set. */
function saleCosts(deps: Deps, sales: number, yearUsd: number): number | null {
  const { perSaleUsd, perSalePercent } = deps.env.adminCosts
  return perSaleUsd === null && perSalePercent === null ? null : sales * (perSaleUsd ?? 0) + (yearUsd * (perSalePercent ?? 0)) / 100
}

export async function adminCustomer(deps: Deps, admin: AdminStore, row: AdminCustomerRow, now: number): Promise<AdminCustomerDetail> {
  const caps = readConfig(deps.env.raw).caps
  const id = row.userId
  const [rows, view] = await Promise.all([admin.customers(), billingView(deps, admin)])
  const [[one], shared] = await Promise.all([describe(deps, admin, rows.some((r) => r.userId === id) ? rows : [...rows, row], view, now, id), sharedLimitOf({ env: deps.env, store: view }, id, now)])
  const { customer, pays } = one!
  const [work, openTasks, lastScan, kinds, failures, budget, done] = await Promise.all([
    admin.workCounts(id),
    admin.openTasks(id),
    admin.lastScan(id),
    admin.spendKinds(now, id),
    admin.trouble({ kinds: ADMIN_LOG_KINDS, since: now - 90 * DAY, customer: row.number, limit: 25 }),
    checkBudget(deps.store, caps, id, now, shared),
    admin.done(id, now - 90 * DAY),
  ])

  let together: AdminCustomerDetail['limits']['shared'] = null
  if (shared) {
    const window = async (firstUsd: number, addedUsd: number, ms: number) => {
      const [spent, [before]] = await Promise.all([deps.store.sharedSpend(shared.payerId, now - ms), deps.store.sharedBeforeChange([shared], ms)])
      const limit = limitAfterChange((n) => sharedLimitUsd(firstUsd, addedUsd, n), shared, ms, now, before!)
      return { usd: spent.reduce((n, s) => n + s.usd, 0), limit: limit > 0 ? limit : null }
    }
    const [month, year] = await Promise.all([window(caps.monthUsd, caps.addedMonthUsd, CAP_MONTH_MS), window(caps.yearUsd, caps.addedYearUsd, CAP_YEAR_MS)])
    together = { people: shared.people, days30Usd: month.usd, days30LimitUsd: month.limit, days365Usd: year.usd, days365LimitUsd: year.limit }
  }

  const paidByOther = customer.payer !== null || (!!shared && shared.payerId !== id)
  const result = paidByOther ? null : one!.result
  const state: AdminWorkState = customer.work === 'working' && budget.stop && budget.stop !== 'global_day' ? 'ai_waits' : customer.work
  const w = work.get(id)
  return {
    ...customer,
    work: state,
    money: paidByOther ? null : customer.money,
    trouble: troubleOf(customer.counts, state, result),
    done,
    progress: { requests: w?.requests ?? {}, listings: w?.listings ?? {}, lastRunAt: row.lastRunAt, nextRunAt: row.nextRunAt, lastScan },
    openTasks,
    failures: failures.map(toLogRow),
    limits: { days30Usd: caps.monthUsd > 0 ? caps.monthUsd : null, days365Usd: caps.yearUsd > 0 ? caps.yearUsd : null, shared: together, stop: budget.stop },
    aiByKind: kinds.map((k) => ({ kind: k.kind, days30Usd: k.days30, days365Usd: k.days365, runs365: k.runs365 })),
    pays,
    result,
  }
}

export async function adminMoney(deps: Deps, admin: AdminStore, now: number): Promise<AdminMoney> {
  const [all, kinds, todayUsd, agent] = await Promise.all([everybody(deps, admin, now), admin.spendKinds(now), deps.store.spentByAllSince(now - (now % DAY)), adminAgent(deps, now)])
  const paying = all.filter((d) => d.pays.yearUsd !== 0)
  const priced = paying.filter((d) => d.pays.yearUsd !== null)
  const yearUsd = priced.reduce((n, d) => n + d.pays.yearUsd!, 0)
  const byPlan = new Map<string, AdminMoney['paying']['byPlan'][number]>()
  for (const d of priced) {
    const store = d.pays.store ?? 'other'
    const key = `${d.pays.people}:${store}`
    const line = byPlan.get(key) ?? { people: d.pays.people, store, customers: 0, yearUsd: 0 }
    byPlan.set(key, { ...line, customers: line.customers + 1, yearUsd: line.yearUsd + d.pays.yearUsd! })
  }
  const unpaid = (kind: AdminPlanKind) => all.filter((d) => d.pays.yearUsd === 0 && d.customer.plan === kind).length
  const total = (k: 'days30' | 'days365') => kinds.reduce((n, x) => n + x[k], 0)
  const costs = saleCosts(deps, priced.length, yearUsd)
  const { fixedMonthUsd } = deps.env.adminCosts
  const [incomeUsd, saleCostsUsd, aiUsd] = [yearUsd / 12, costs === null ? null : costs / 12, total('days30')]
  return {
    estimate: true,
    paying: { customers: paying.length, yearUsd, monthUsd: cents(incomeUsd), byPlan: [...byPlan.values()].sort((a, b) => a.people - b.people || a.store.localeCompare(b.store)), priceUnknown: paying.length - priced.length },
    unpaid: { code: unpaid('code'), given: unpaid('given'), test: unpaid('test'), covered: unpaid('covered'), open: unpaid('open') },
    free: unpaid('free'),
    ai: { todayUsd, days30Usd: aiUsd, days365Usd: total('days365'), byKind: kinds.map((k) => ({ kind: k.kind, days30Usd: k.days30, days365Usd: k.days365 })) },
    cases: agent?.cases ? { n: agent.cases, usd: agent.usd } : null,
    costs: deps.env.adminCosts,
    result: { incomeUsd: cents(incomeUsd), saleCostsUsd: saleCostsUsd === null ? null : cents(saleCostsUsd), fixedUsd: fixedMonthUsd, aiUsd: cents(aiUsd), leftUsd: cents(incomeUsd - (saleCostsUsd ?? 0) - (fixedMonthUsd ?? 0) - aiUsd) },
  }
}
