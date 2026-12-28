import { ADMIN_ROUTES, type AdminActivity, type AdminCustomerDetail, type AdminCustomerEmail, type AdminCustomers, type AdminLetters, type AdminLettersInput, type AdminMoney, type AdminOverview, type AdminPlaybook, type AdminPlaybookCompany, type AdminPlaybookDecideInput, type AdminPlaybookTellInput, type AdminPlaybookTold, type AdminSiteCheckStarted, type AdminSiteDetail, type AdminSites } from '@sepia/contracts'
import { ask } from '../api/http'
import { config } from '../lib/config'

export type Query = Record<string, string | undefined>

export interface AdminApi {
  /** `since`: the start of the reader's own day. */
  overview(since: number): Promise<AdminOverview>
  sites(): Promise<AdminSites>
  site(key: string): Promise<AdminSiteDetail>
  checkSite(key: string): Promise<AdminSiteCheckStarted>
  customers(q: Query): Promise<AdminCustomers>
  /** The server writes a line into the admin log each time. */
  customer(number: string): Promise<AdminCustomerDetail>
  /** The same, with the reason. */
  email(number: string, reason: string): Promise<AdminCustomerEmail>
  money(): Promise<AdminMoney>
  playbook(): Promise<AdminPlaybook>
  company(key: string): Promise<AdminPlaybookCompany>
  /** Both are written to the admin log, and to the playbook's own history. */
  tell(key: string, input: AdminPlaybookTellInput): Promise<AdminPlaybookTold>
  decide(key: string, input: AdminPlaybookDecideInput): Promise<AdminPlaybookCompany>
  activity(q: Query): Promise<AdminActivity>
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
  overview: (since) => go('overview', {}, { since: String(since) }),
  sites: () => go('sites'),
  site: (key) => go('site', { key }),
  checkSite: (key) => go('siteCheck', { key }),
  customers: (q) => go('customers', {}, q),
  customer: (number) => go('customer', { number }),
  email: (number, reason) => go('customerEmail', { number }, {}, { reason }),
  money: () => go('money'),
  playbook: () => go('playbook'),
  company: (key) => go('playbookCompany', { key }),
  tell: (key, input) => go('playbookTell', { key }, {}, input),
  decide: (key, input) => go('playbookDecide', { key }, {}, input),
  activity: (q) => go('activity', {}, q),
  letters: (input) => go('letters', {}, {}, input),
}

/** Made-up data for design and tests, in three states: a quiet day with one customer, a bad day, and 2,000 customers. */
export const SCENES = ['today', 'trouble', 'busy'] as const
export type Scene = (typeof SCENES)[number]
const SCENE = 'sepia.admin.scene'
/** Which one: `?scene=trouble` in the address, and then for as long as the tab is open. */
export function mockScene(): Scene {
  const known = (v: string | null | undefined) => SCENES.find((s) => s === v)
  const asked = known(new URLSearchParams(globalThis.location?.search ?? '').get('scene'))
  if (asked) globalThis.sessionStorage?.setItem(SCENE, asked)
  return asked ?? known(globalThis.sessionStorage?.getItem(SCENE)) ?? 'today'
}

/** The real API, or made-up answers with EXPO_PUBLIC_API_MOCK=1. Those are a file of their own, which a real build never loads. */
export const admin: AdminApi = config.mock
  ? (new Proxy({}, { get: (_, name: keyof AdminApi) => async (...args: unknown[]) => ((await import('./mock')).mockAdmin(mockScene())[name] as (...a: unknown[]) => unknown)(...args) }) as AdminApi)
  : live
