import { ROUTES, type Dashboard, type Me, type RequestDetail, type Task } from '@brokerhub/contracts'
import { authCookieHeader } from '../auth/client'
import { config } from '../lib/config'
import { ApiError, type Api } from './types'

type RouteName = keyof typeof ROUTES

/** Split a contracts route ("POST /api/tasks/:id/resolve") and fill its params. */
function route(name: RouteName, params: Record<string, string> = {}): { method: string; path: string } {
  const [method = 'GET', template = ''] = ROUTES[name].split(' ')
  const path = template.replace(/:([a-zA-Z]+)/g, (_, key: string) => encodeURIComponent(params[key] ?? ''))
  return { method, path }
}

async function call<T>(name: RouteName, opts: { params?: Record<string, string>; body?: unknown } = {}): Promise<T> {
  const { method, path } = route(name, opts.params)
  const headers: Record<string, string> = { accept: 'application/json' }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const cookie = await authCookieHeader()
  if (cookie) headers.cookie = cookie
  let res: Response
  try {
    res = await fetch(config.apiUrl + path, {
      method,
      headers,
      credentials: 'include',
      body: opts.body === undefined ? (method === 'POST' ? '{}' : undefined) : JSON.stringify(opts.body),
    })
  } catch {
    throw new ApiError(0, `Can't reach Broker Hub at ${config.apiUrl}. Check your connection.`)
  }
  const text = await res.text()
  const data = text ? safeJson(text) : null
  if (!res.ok) {
    const fromBody = data && typeof data === 'object' ? (data as { error?: unknown; message?: unknown }) : null
    const detail = typeof fromBody?.error === 'string' ? fromBody.error : typeof fromBody?.message === 'string' ? fromBody.message : null
    const message = detail || res.statusText || `Request failed (${res.status})`
    throw new ApiError(res.status, message)
  }
  return data as T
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
}
