// A server that takes the connection and never answers: a page must say so after a while, and not show "Loading" for as
// long as the system waits.

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))
vi.mock('expo-file-system', () => ({ File: class {}, Directory: class {}, Paths: {} }))
vi.mock('expo-sharing', () => ({}))
vi.mock('expo-network', () => ({}))
vi.mock('expo-application', () => ({ nativeApplicationVersion: '1.0.0', nativeBuildVersion: '1' }))
vi.mock('../src/lib/secure', () => ({ secureStore: {} }))
vi.mock('../src/auth/client', () => ({ authCookieHeader: async () => 'session=1' }))

import { httpApi } from '../src/api/http'
import { tryAgain } from '../src/api/QueryProvider'
import { ApiError } from '../src/api/types'
import { authFetch, fetchWithin, READ_MS, SESSION_MS, TooSlow, WRITE_MS } from '../src/lib/timeout'

/** Ends only when it is told to stop, as a real request does. */
const never = <T,>(signal?: AbortSignal | null) => new Promise<T>((_, no) => signal?.addEventListener('abort', () => no(new DOMException('stopped', 'AbortError'))))
const asked: string[] = []

beforeEach(() => {
  asked.length = 0
  vi.useFakeTimers()
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    asked.push(`${init.method ?? 'GET'} ${new URL(url).pathname}`)
    // One route starts to answer and stops in the middle. Every other one says nothing at all.
    return url.endsWith('/api/dashboard') ? Promise.resolve({ ok: true, status: 200, text: () => never<string>(init.signal) }) : never(init.signal)
  })
  return () => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

/** Its end, or 'waiting', once this much time has passed. */
async function after(ms: number, call: Promise<unknown>) {
  const end = Promise.race([call.catch((e: unknown) => e), new Promise((r) => setTimeout(() => r('waiting'), ms))])
  await vi.advanceTimersByTimeAsync(ms)
  return end
}

describe('a server that never answers', () => {
  it('a read is given up after a quarter of a minute, with the words for "no connection"', async () => {
    expect(READ_MS).toBe(15_000)
    for (const read of [httpApi.me, httpApi.dashboard]) {
      expect(await after(READ_MS - 1, read())).toBe('waiting')
      expect(await after(READ_MS + 1, read())).toMatchObject({ status: 0, code: 'too_slow', message: "Can't reach Sepia. Check your connection and try again." })
    }
  })

  it('a call that changes something is waited for longer, and sent once', async () => {
    const call = httpApi.pauseAgent()
    expect(await after(WRITE_MS - 1, call)).toBe('waiting')
    expect(await after(2, call)).toMatchObject({ code: 'too_slow' })
    expect(asked).toEqual(['POST /api/agent/pause'])
  })

  it('a page asks once more, not twice, and never again after a refusal', () => {
    const times = (e: unknown) => [0, 1, 2, 3].filter((n) => tryAgain(n, e)).length
    expect(times(new ApiError(0, 'x', 'too_slow'))).toBe(1)
    expect(times(new ApiError(0, 'x'))).toBe(2)
    expect(times(new Error('x'))).toBe(2)
    for (const status of [401, 404]) expect(times(new ApiError(status, 'x'))).toBe(0)
  })

  it('the session is read with a limit of its own, whatever signal Better Auth passes, and that signal still stops it', async () => {
    const url = 'https://api.example.com/api/auth/get-session'
    expect(await after(SESSION_MS + 1, authFetch(url, { signal: new AbortController().signal }))).toBeInstanceOf(TooSlow)
    // Asking for a link is not given up while the email is on its way out.
    expect(await after(WRITE_MS - 1, authFetch('https://api.example.com/api/auth/sign-in/magic-link', { method: 'POST' }))).toBe('waiting')
    const own = new AbortController()
    const waiting = fetchWithin(READ_MS, url, { signal: own.signal })
    own.abort()
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  })
})
