import { useCallback, useEffect, useRef, useState } from 'react'
import type { Snapshot, Summary } from '../types'

// Everything here runs in the browser. Progress comes from the hub's bridge on this computer, from a link's #fragment
// (never sent to the server) or from a file. Nothing is uploaded.

const store = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(key)
      return raw ? (JSON.parse(raw) as T) : fallback
    } catch {
      return fallback
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      /* private window or storage blocked: the page still works, it just will not remember */
    }
  },
}

export const DEFAULT_BRIDGE = 'http://127.0.0.1:47321'

export function bridgeUrl() {
  return store.get('bh.bridge', DEFAULT_BRIDGE)
}

export function setBridgeUrl(url: string) {
  store.set('bh.bridge', url.replace(/\/+$/, ''))
}

async function getJson<T>(path: string): Promise<T> {
  // Chrome's Local Network Access: a hosted https page must say it means to reach this computer's loopback address.
  const res = await fetch(bridgeUrl() + path, { cache: 'no-store', targetAddressSpace: 'loopback' } as RequestInit)
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error || `Bridge answered ${res.status}`)
  return body as T
}

export type BridgeState = 'checking' | 'online' | 'offline'

/** Poll a bridge endpoint while the tab is visible. */
export function useBridge<T>(path: string | null, every = 20000) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<BridgeState>('checking')
  const [updated, setUpdated] = useState<number>(0)
  const alive = useRef(true)

  const load = useCallback(async () => {
    if (!path) return
    try {
      const body = await getJson<T>(path)
      if (!alive.current) return
      setData(body)
      setError(null)
      setStatus('online')
      setUpdated(Date.now())
    } catch (e) {
      if (!alive.current) return
      setError(e instanceof Error ? e.message : String(e))
      setStatus('offline')
    }
  }, [path])

  useEffect(() => {
    alive.current = true
    setStatus('checking')
    load()
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), every)
    const onFocus = () => load()
    window.addEventListener('focus', onFocus)
    return () => {
      alive.current = false
      clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [load, every])

  return { data, error, status, updated, reload: load }
}

export function usePeople() {
  return useBridge<{ people: Summary[] }>('/api/people')
}

export function usePerson(id: string) {
  return useBridge<Snapshot>('/api/people/' + encodeURIComponent(id))
}

// ---- Share links: gzip + base64url, matching brokerhub/actions.py ----

function fromB64url(text: string) {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

function toB64url(bytes: Uint8Array) {
  let bin = ''
  bytes.forEach((b) => (bin += String.fromCharCode(b)))
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function decodeShare(blob: string): Promise<Snapshot> {
  const stream = new Blob([fromB64url(blob)]).stream().pipeThrough(new DecompressionStream('gzip'))
  const snap = JSON.parse(await new Response(stream).text())
  if (!snap || snap.v !== 1 || !snap.person) throw new Error('This link does not hold a Broker Hub snapshot.')
  return snap
}

export function parseSnapshotFile(text: string): Snapshot {
  const snap = JSON.parse(text)
  if (!snap || snap.v !== 1 || !snap.person || !Array.isArray(snap.requests)) throw new Error('That file is not a Broker Hub snapshot.')
  return snap
}

// ---- Snapshots kept on this device ----

export interface Kept {
  id: string
  name: string
  generated_at: number
  snap: Snapshot
}

export function keptSnapshots(): Kept[] {
  return store.get<Kept[]>('bh.kept', [])
}

export function keepSnapshot(snap: Snapshot) {
  const others = keptSnapshots().filter((k) => k.id !== snap.person.id)
  store.set('bh.kept', [{ id: snap.person.id, name: snap.person.name, generated_at: snap.generated_at, snap }, ...others])
}

export function forgetSnapshot(id: string) {
  store.set('bh.kept', keptSnapshots().filter((k) => k.id !== id))
}

// ---- Self sign-up invite codes, matching brokerhub/actions.py decode_invite ----

export interface InviteData {
  name: string
  email: string
  email2?: string
  reply_only?: boolean
  city?: string
  region?: string
  country?: string
  place: string
  consent: { text: string; at: number }
}

export function encodeInvite(data: InviteData) {
  return 'bh1.' + toB64url(new TextEncoder().encode(JSON.stringify(data)))
}

// ---- Theme ----

export type Theme = 'system' | 'light' | 'dark'

export function applyTheme(theme: Theme) {
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.classList.toggle('dark', dark)
  store.set('bh.theme', theme)
}

export function savedTheme(): Theme {
  return store.get<Theme>('bh.theme', 'system')
}
