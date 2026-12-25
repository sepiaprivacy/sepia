import { useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import { NATIVE } from './platform'

/**
 * Answers wait a few seconds on the phone before they are sent, because most of them cannot be taken back afterwards: a
 * letter goes out, a listing is reported. Until then "Undo" costs nothing, and nobody was told anything.
 *
 * What waits is sent at once when the person leaves the app, switches to somebody else's profile or signs out, so an
 * answer is never lost or sent for the wrong person. On the web answers are sent at once, as before.
 */
export const HOLD_MS = 5_000

/** The answer was taken back before it was sent. Not an error to show. */
export class Undone extends Error {
  constructor() {
    super('Undone')
    this.name = 'Undone'
  }
}

interface Waiting {
  answer: string
  /** `true`: send it now. `false`: it was taken back. */
  settle: (send: boolean) => void
}

/** What the screens read: every answer that is not with the server yet, and which of them can still be taken back. */
export interface Outbox {
  answers: ReadonlyMap<string, string>
  undoable: ReadonlySet<string>
  /** Sent and refused, or not sent for want of a connection: the question is open again, and the screen says so. */
  failed: ReadonlySet<string>
}

export function createOutbox(holdMs: number) {
  const waiting = new Map<string, Waiting>()
  const sending = new Map<string, { answer: string; done: Promise<void> }>()
  const failed = new Set<string>()
  const listeners = new Set<() => void>()
  let state: Outbox = { answers: new Map(), undoable: new Set(), failed: new Set() }
  const changed = () => {
    state = {
      answers: new Map([...sending, ...waiting].map(([id, x]) => [id, x.answer])),
      undoable: new Set(waiting.keys()),
      failed: new Set(failed),
    }
    listeners.forEach((l) => l())
  }

  function run<T>(id: string, answer: string, send: () => Promise<T>): Promise<T> {
    const result = Promise.resolve().then(send)
    const done = result.then(
      () => {},
      () => void failed.add(id),
    )
    sending.set(id, { answer, done })
    // One turn later, so that whoever sent it has put the server's answer on the screen before the question could show again.
    void done.then(() => setTimeout(() => (sending.delete(id), changed()), 0))
    changed()
    return result
  }

  return {
    /** Holds `answer` back, then sends it. Rejects with Undone when it was taken back, else as `send` does. */
    hold<T>(id: string, answer: string, send: () => Promise<T>): Promise<T> {
      // The web: nothing waits and nothing is hidden. The card shows its own progress and its own error.
      if (holdMs <= 0) return Promise.resolve().then(send)
      failed.delete(id)
      waiting.get(id)?.settle(false)
      return new Promise<T>((resolve, reject) => {
        const settle = (yes: boolean) => {
          clearTimeout(timer)
          waiting.delete(id)
          if (yes) run(id, answer, send).then(resolve, reject)
          else {
            reject(new Undone())
            changed()
          }
        }
        const timer = setTimeout(() => settle(true), holdMs)
        waiting.set(id, { answer, settle })
        changed()
      })
    },
    undo(id: string) {
      waiting.get(id)?.settle(false)
    },
    /** Sends everything that waits, now, and resolves when all of it went out or failed, or after `patience`: a slow connection must not keep anybody signed in. */
    async flush(patience = 4_000) {
      for (const w of [...waiting.values()]) w.settle(true)
      if (!sending.size) return
      let late: ReturnType<typeof setTimeout> | undefined
      await Promise.race([Promise.all([...sending.values()].map((x) => x.done)), new Promise((r) => (late = setTimeout(r, patience)))])
      clearTimeout(late)
    },
    subscribe(l: () => void) {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    state: () => state,
  }
}

export const outbox = createOutbox(NATIVE ? HOLD_MS : 0)

// Leaving the app: the system gives it a few seconds more, which is enough to send what waits.
if (NATIVE) AppState.addEventListener('change', (s) => s !== 'active' && void outbox.flush())

export const useOutbox = (): Outbox => useSyncExternalStore(outbox.subscribe, outbox.state, outbox.state)
