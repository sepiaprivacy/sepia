import { useState } from 'react'
import { NATIVE } from './platform'

/**
 * What was typed and not saved yet, so that going back a step, looking something up on another page or changing from
 * "register" to "sign in" does not empty a form on a phone. In memory only: never on disk, gone when the app is closed,
 * and cleared when somebody signs out or opens another person's profile.
 */
const kept = new Map<string, unknown>()

export const drafts = {
  get: <T>(key: string): T | undefined => (NATIVE ? (kept.get(key) as T | undefined) : undefined),
  set(key: string, value: unknown) {
    if (NATIVE) kept.set(key, value)
  },
  drop: (key: string) => void kept.delete(key),
  clear: () => kept.clear(),
}

/** useState for a text field that survives its page. Clearing the field forgets it. */
export function useDraft(key: string, initial = ''): [string, (v: string) => void] {
  const [value, setValue] = useState(() => drafts.get<string>(key) ?? initial)
  return [
    value,
    (v) => {
      if (v) drafts.set(key, v)
      else drafts.drop(key)
      setValue(v)
    },
  ]
}
