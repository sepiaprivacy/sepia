import { HOUSEHOLD_ROUTES, PROFILE_HEADER, ROUTES, type Dashboard, type Household, type Me, type RequestDetail, type Task } from '@sepia/contracts'
import { authCookieHeader } from '../auth/client'
import { config } from '../lib/config'
import { getActiveProfile } from './profile'
import { ApiError, type Api } from './types'

const ALL_ROUTES = { ...ROUTES, ...HOUSEHOLD_ROUTES } as const
type RouteName = keyof typeof ALL_ROUTES
const HOUSEHOLD_ROUTE_NAMES = new Set<string>(Object.keys(HOUSEHOLD_ROUTES))

/** Split a contracts route ("POST /api/tasks/:id/resolve") and fill its params. */
function route(name: RouteName, params: Record<string, string> = {}): { method: string; path: string } {
  const [method = 'GET', template = ''] = ALL_ROUTES[name].split(' ')
  const path = template.replace(/:([a-zA-Z]+)/g, (_, key: string) => encodeURIComponent(params[key] ?? ''))
  return { method, path }
}

/**
 * The one place requests are made. Customer routes carry `X-Sepia-Profile` when you are viewing someone else's
 * profile (a dependent you manage); household routes act on the user and never carry it.
 */
async function call<T>(name: RouteName, opts: { params?: Record<string, string>; body?: unknown } = {}): Promise<T> {
  const { method, path } = route(name, opts.params)
  const headers: Record<string, string> = { accept: 'application/json' }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const cookie = await authCookieHeader()
  if (cookie) headers.cookie = cookie
  const profile = getActiveProfile()
  if (profile && !HOUSEHOLD_ROUTE_NAMES.has(name)) headers[PROFILE_HEADER] = profile
  let res: Response
  try {
    res = await fetch(config.apiUrl + path, {
      method,
      headers,
      credentials: 'include',
      body: opts.body === undefined ? (method === 'POST' ? '{}' : undefined) : JSON.stringify(opts.body),
    })
  } catch {
    throw new ApiError(0, `Can't reach Sepia at ${config.apiUrl}. Check your connection.`)
  }
  const text = await res.text()
  const data = text ? safeJson(text) : null
  if (!res.ok) {
    const fromBody = data && typeof data === 'object' ? (data as { error?: unknown; message?: unknown }) : null
    // { error: code, message: human } (older routes may send only `error` as text).
    const code = typeof fromBody?.error === 'string' && /^[a-z_]+$/.test(fromBody.error) ? fromBody.error : null
    const detail = typeof fromBody?.message === 'string' ? fromBody.message : typeof fromBody?.error === 'string' && !code ? fromBody.error : null
    const message = detail || res.statusText || `Request failed (${res.status})`
    throw new ApiError(res.status, message, code)
  }
  return data as T
}

/**
 * Headers for a non-JSON API resource (form-run screenshots), which also need the session and, for a dependent, the
 * profile header. Native: pass to <Image source={{ uri, headers }}>. Web: fetch with them (credentials: include).
 */
export async function resourceHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {}
  const cookie = await authCookieHeader()
  if (cookie) headers.cookie = cookie
  const profile = getActiveProfile()
  if (profile) headers[PROFILE_HEADER] = profile
  return headers
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export const httpApi: Api = {
  me: () => call<Me>('me'),
  saveProfile: (input) => call<Me>('profile', { body: input }),
  addEmail: (address) => call<Me>('addEmail', { body: { address } }),
  authorize: (input) => call<Me>('authorize', { body: input }),
  approveFirstLetters: () => call<Me>('approveFirstLetters'),
  dashboard: () => call<Dashboard>('dashboard'),
  request: (ref) => call<RequestDetail>('request', { params: { ref } }),
  resolveTask: (id, answer) => call<Task>('resolveTask', { params: { id }, body: answer === undefined ? {} : { answer } }),
  pauseAgent: () => call<void>('pauseAgent'),
  resumeAgent: () => call<void>('resumeAgent'),
  runAgent: () => call<void>('runAgent'),
  pushToken: (input) => call<void>('pushToken', { body: input }),

  household: () => call<Household | null>('household'),
  createHousehold: (input) => call<Household>('createHousehold', { body: input }),
  invite: (input) => call<Household>('invite', { body: input }),
  revokeInvite: (profileId) => call<Household>('revokeInvite', { params: { profileId } }),
  acceptInvite: (token) => call<Household>('acceptInvite', { body: { token } }),
  addDependent: (input) => call<Household>('addDependent', { body: input }),
  removeMember: (profileId) => call<Household | null>('removeMember', { params: { profileId } }),
  leaveHousehold: () => call<null>('leave'),
}
