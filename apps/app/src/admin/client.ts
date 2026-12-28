import { ADMIN_ROUTES, type AdminActions, type AdminCases, type AdminCustomerDetail, type AdminCustomerEmail, type AdminCustomers, type AdminLetters, type AdminLettersInput, type AdminLogs, type AdminMoney, type AdminOverview, type AdminSiteCheckStarted, type AdminSiteDetail, type AdminSites } from '@sepia/contracts'
import { ask } from '../api/http'
import { config } from '../lib/config'

export type Query = Record<string, string | undefined>

export interface AdminApi {
  overview(): Promise<AdminOverview>
  sites(): Promise<AdminSites>
  site(key: string): Promise<AdminSiteDetail>
  checkSite(key: string): Promise<AdminSiteCheckStarted>
  cases(): Promise<AdminCases>
  customers(q: Query): Promise<AdminCustomers>
  /** The server writes a line into the admin log each time. */
  customer(number: string): Promise<AdminCustomerDetail>
  /** The same, with the reason. */
  email(number: string, reason: string): Promise<AdminCustomerEmail>
  money(): Promise<AdminMoney>
  logs(q: Query): Promise<AdminLogs>
  adminLog(cursor?: string): Promise<AdminActions>
  letters(input: AdminLettersInput): Promise<AdminLetters>
}

/** A line of ADMIN_ROUTES, filled in. A filter left empty is left out. */
export function address(name: keyof typeof ADMIN_ROUTES, params: Record<string, string> = {}, query: Query = {}): { method: string; path: string } {
  const [method = 'GET', template = ''] = ADMIN_ROUTES[name].split(' ')
  const path = template.split('?')[0]!.replace(/:([a-z]+)/g, (_, k: string) => encodeURIComponent(params[k] ?? ''))
  const q = Object.entries(query).flatMap(([k, v]) => (v ? [`${k}=${encodeURIComponent(v)}`] : []))
  return { method, path: q.length ? `${path}?${q.join('&')}` : path }
}

const go = <T>(name: keyof typeof ADMIN_ROUTES, params?: Record<string, string>, query?: Query, body?: unknown): Promise<T> => {
  const { method, path } = address(name, params, query)
  return ask<T>(method, path, body)
}

const live: AdminApi = {
  overview: () => go('overview'),
  sites: () => go('sites'),
  site: (key) => go('site', { key }),
  checkSite: (key) => go('siteCheck', { key }),
  cases: () => go('cases'),
  customers: (q) => go('customers', {}, q),
  customer: (number) => go('customer', { number }),
  email: (number, reason) => go('customerEmail', { number }, {}, { reason }),
  money: () => go('money'),
  logs: (q) => go('logs', {}, q),
  adminLog: (cursor) => go('adminLog', {}, { cursor }),
  letters: (input) => go('letters', {}, {}, input),
}

/** The real API, or made-up answers with EXPO_PUBLIC_API_MOCK=1. Those are a file of their own, which a real build never loads. */
export const admin: AdminApi = config.mock
  ? (new Proxy({}, { get: (_, name: keyof AdminApi) => async (...args: unknown[]) => ((await import('./mock')).mockAdmin[name] as (...a: unknown[]) => unknown)(...args) }) as AdminApi)
  : live
