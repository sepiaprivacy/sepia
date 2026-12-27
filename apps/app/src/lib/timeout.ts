/**
 * How long a phone waits for the API. A server that takes the connection and never answers (hotel or train Wi-Fi) would
 * otherwise leave "Loading" on the screen for as long as the system waits, which is a minute and more. A read is asked for
 * twice (api/QueryProvider), so a page says "Can't reach Sepia" after about half a minute. A call that changes something, or
 * makes the server ask somebody else, gets longer and is never sent again by itself. The web app keeps the browser's limits.
 */
export const READ_MS = 15_000
export const WRITE_MS = 60_000
/** Reading the session at the start. Short, because everything else waits for it, and the one kept in the keychain takes over. */
export const SESSION_MS = 8_000

export class TooSlow extends Error {
  constructor() {
    super('No answer in time')
    this.name = 'TooSlow'
  }
}

/**
 * `fetch`, given up after `ms`. The time runs on while the answer's text is read: a server can also stop in the middle, and
 * reading it then fails.
 */
export function fetchWithin(ms: number, input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const stop = new AbortController()
  if (init.signal?.aborted) stop.abort()
  init.signal?.addEventListener('abort', () => stop.abort())
  const late = new Promise<never>((_, no) => {
    setTimeout(() => {
      no(new TooSlow())
      stop.abort()
    }, ms)
  })
  return Promise.race([fetch(input, { ...init, signal: stop.signal }), late])
}

/** The same for Better Auth. Asking for a link sends an email, and opening one uses it up: those get the longer limit. */
export const authFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
  fetchWithin(String(input instanceof Request ? input.url : input).includes('/get-session') ? SESSION_MS : WRITE_MS, input, init)
