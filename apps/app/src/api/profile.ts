// The active profile: whose data the app is showing and acting on. null = the signed-in user's own profile.
// Kept outside React so the HTTP client (and the mock) can read it on every call; persisted per device.
//
// Every customer API call sends it as the `X-Sepia-Profile` header (see http.ts). Household routes do not: they act on
// the user, not a profile. Cleared on sign-out.

import { kv } from '../lib/storage'

const KEY = 'sepia.activeProfile.v1'

let active: string | null = null
let loaded: Promise<string | null> | null = null
const listeners = new Set<(id: string | null) => void>()

/** The profile id to send in X-Sepia-Profile, or null for your own. */
export function getActiveProfile(): string | null {
  return active
}

/** Read the saved choice once at startup. */
export function loadActiveProfile(): Promise<string | null> {
  loaded ??= kv.get<string>(KEY).then((saved) => {
    active = typeof saved === 'string' && saved ? saved : null
    return active
  })
  return loaded
}

export async function setActiveProfile(id: string | null): Promise<void> {
  active = id
  loaded = Promise.resolve(id)
  if (id) await kv.set(KEY, id)
  else await kv.remove(KEY)
  for (const fn of listeners) fn(id)
}

export function onActiveProfileChange(fn: (id: string | null) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
