// The admin panel's view of the customers and of the money (docs/admin.md). Who has which plan is decided by billing.ts; this
// asks it for everybody at once, over rows that were read once. Nothing is written, and nothing personal is read.

import { CAP_MONTH_MS, CAP_YEAR_MS, checkBudget, readConfig } from '@sepia/agent'
import { ADMIN_CUSTOMERS_PER_PAGE, ADMIN_LOG_KINDS, type AdminCustomer, type AdminCustomerDetail, type AdminCustomers, type AdminLogRow, type AdminMoney, type AdminPays, type AdminPlanKind, type AdminWorkState } from '@sepia/contracts'
import { limitAfterChange, planPriceUsd, sharedLimitUsd } from '@sepia/core'
import type { AdminCustomerRow, AdminStore, AppStore, EntitlementInput, TroubleRow } from '@sepia/db'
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
}

/** Everybody (or one), described. */
async function describe(deps: Deps, admin: AdminStore, rows: readonly AdminCustomerRow[], view: AppStore, now: number, only?: string): Promise<Described[]> {
  const caps = readConfig(deps.env.raw).caps
  const [work, spent] = await Promise.all([admin.workCounts(only), admin.spendWindows(now)])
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
    out.push({
      row,
      pays: paysOf(bought, now),
      customer: {
        number: row.number,
        kind: row.login ? 'login' : 'dependent',
        joined: new Date(row.createdAt).toISOString().slice(0, 7),
        plan,
        people: on?.people ?? 0,
        payer: payer === undefined ? null : (numbers.get(payer) ?? null),
        work: state,
        counts: { requests: sum(requests), requestsDone: sum(requests, ['deleted', 'opted_out']), requestsStuck: requests.stuck ?? 0, listings: sum(listings) - (listings.rejected ?? 0), listingsGone: listings.removed ?? 0, openTasks: w?.openTasks ?? 0 },
        ai: { days30Usd: ai.days30, days365Usd: ai.days365 },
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
  sort: 'newest' | 'oldest' | 'ai' | 'stuck'
  page: number
}

export async function adminCustomers(deps: Deps, admin: AdminStore, f: CustomersFilter, now: number): Promise<AdminCustomers> {
  const all = (await everybody(deps, admin, now)).map((d) => d.customer).filter((c) => (!f.plan || c.plan === f.plan) && (!f.work || c.work === f.work) && (f.number === undefined || c.number === f.number))
  const by = { newest: () => 0, oldest: () => 0, ai: (a: AdminCustomer, b: AdminCustomer) => b.ai.days365Usd - a.ai.days365Usd, stuck: (a: AdminCustomer, b: AdminCustomer) => b.counts.requestsStuck - a.counts.requestsStuck }
  // They come newest first, by when they joined.
  if (f.sort === 'oldest') all.reverse()
  all.sort(by[f.sort])
  const pages = Math.max(1, Math.ceil(all.length / ADMIN_CUSTOMERS_PER_PAGE))
  return { total: all.length, page: f.page, pages, customers: all.slice((f.page - 1) * ADMIN_CUSTOMERS_PER_PAGE, f.page * ADMIN_CUSTOMERS_PER_PAGE) }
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
  const [work, openTasks, lastScan, kinds, failures, budget, paidFor] = await Promise.all([
    admin.workCounts(id),
    admin.openTasks(id),
    admin.lastScan(id),
    admin.spendKinds(now, id),
    admin.trouble({ kinds: ADMIN_LOG_KINDS, since: now - 90 * DAY, customer: row.number, limit: 25 }),
    checkBudget(deps.store, caps, id, now, shared),
    // Every run this account paid for, also for people its plan no longer covers.
    deps.store.sharedSpend(id, now - CAP_YEAR_MS),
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
  let result: AdminCustomerDetail['result'] = null
  if (!paidByOther && pays.yearUsd !== null) {
    const costs = pays.yearUsd > 0 ? saleCosts(deps, 1, pays.yearUsd) : 0
    const aiUsd = paidFor.reduce((n, s) => n + s.usd, 0)
    result = { incomeUsd: pays.yearUsd, saleCostsUsd: costs === null ? null : cents(costs), aiUsd: cents(aiUsd), leftUsd: cents(pays.yearUsd - (costs ?? 0) - aiUsd) }
  }
  const w = work.get(id)
  return {
    ...customer,
    work: customer.work === 'working' && budget.stop && budget.stop !== 'global_day' ? 'ai_waits' : customer.work,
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
  const [all, kinds, todayUsd] = await Promise.all([everybody(deps, admin, now), admin.spendKinds(now), deps.store.spentByAllSince(now - (now % DAY))])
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
    costs: deps.env.adminCosts,
    result: { incomeUsd: cents(incomeUsd), saleCostsUsd: saleCostsUsd === null ? null : cents(saleCostsUsd), fixedUsd: fixedMonthUsd, aiUsd: cents(aiUsd), leftUsd: cents(incomeUsd - (saleCostsUsd ?? 0) - (fixedMonthUsd ?? 0) - aiUsd) },
  }
}
