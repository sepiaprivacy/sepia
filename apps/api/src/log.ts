// Structured JSON logs, one line each. Never log PII: ids, refs, counts and outcomes only.

type Level = 'debug' | 'info' | 'warn' | 'error'
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void
  info(msg: string, fields?: Record<string, unknown>): void
  warn(msg: string, fields?: Record<string, unknown>): void
  error(msg: string, fields?: Record<string, unknown>): void
  child(bindings: Record<string, unknown>): Logger
}

// Error lines of the last hour, by message, kept in memory for the operator's health check (ops.ts): container logs
// rotate away and nobody reads them, so a burst of errors has to become an alert. Messages are fixed strings (never
// PII, by the rule above), which makes them safe to put in an email.
const HOUR = 3_600_000
const recentErrors: { at: number; msg: string }[] = []

/** How often each error message was logged since `since` (at most the last hour). */
export function errorsSince(since: number, now = Date.now()): Record<string, number> {
  while (recentErrors.length && recentErrors[0]!.at < now - HOUR) recentErrors.shift()
  const out: Record<string, number> = {}
  for (const e of recentErrors) if (e.at >= since) out[e.msg] = (out[e.msg] ?? 0) + 1
  return out
}

function noteError(msg: string) {
  recentErrors.push({ at: Date.now(), msg })
  if (recentErrors.length > 5_000) recentErrors.splice(0, recentErrors.length - 5_000)
}

export function createLogger(bindings: Record<string, unknown> = {}, min: Level = (process.env.LOG_LEVEL as Level) || 'info'): Logger {
  const write = (level: Level, msg: string, fields?: Record<string, unknown>) => {
    if (level === 'error') noteError(msg)
    if (ORDER[level] < (ORDER[min] ?? 20)) return
    const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...bindings, ...fields }, (_k, v) => (v instanceof Error ? { name: v.name, message: v.message, stack: v.stack } : v))
    ;(level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(line + '\n')
  }
  return {
    debug: (m, f) => write('debug', m, f),
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
    child: (b) => createLogger({ ...bindings, ...b }, min),
  }
}
