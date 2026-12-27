// The place somebody lives, on the character grid: the globe seen from straight above it, as an atlas would show it.

import { BOX, LAND } from './land'
import { fill, type Ring } from './outline'

/** What a cell shows. From LAND_TONES[0] on it is other land, in three tones so that borders show. */
export const SEA = 0
export const BORDER = 1
export const HERE = 2
export const LAND_TONE = 3

const RAD = Math.PI / 180
const open = new Map<string, number[][]>()

/** Encoded polylines (scripts/gen-ink.mjs) as longitude and latitude by turns, in radians. */
function rings(key: string): number[][] {
  let found = open.get(key)
  if (!found) {
    found = (LAND[key] ?? []).map((s) => {
      const out: number[] = []
      const at = [0, 0]
      for (let i = 0, axis = 0; i < s.length; axis ^= 1) {
        let v = 0
        for (let shift = 0, more = true; more; shift += 5) {
          const b = s.charCodeAt(i++) - 63
          v |= (b & 31) << shift
          more = b >= 32
        }
        at[axis]! += v & 1 ? ~(v >> 1) : v >> 1
        out.push((at[axis]! / 20) * RAD)
      }
      return out
    })
    open.set(key, found)
  }
  return found
}

/** `us-other`: somewhere in the US, so all of it. */
const isHere = (key: string, place: string) => (place === 'us-other' ? /^[A-Z]{2}$/.test(key) : key === place)
const US = [-96.5, 38.5, 48] as const
export const onMap = (place: string) => place === 'us-other' || place in BOX

/**
 * `place` is a key of src/onboarding/places.ts, `radius` how many cells it may reach from the middle (cx, cy).
 * Returns a value a cell: SEA, BORDER, HERE or a land tone.
 */
export function mapCells(place: string, cols: number, rows: number, cx: number, cy: number, radius: number): Uint8Array {
  const [lon, lat, across] = place === 'us-other' ? US : (BOX[place] ?? US)
  const R = (radius * 2) / (across * RAD)
  const [lo0, s0, c0] = [lon * RAD, Math.sin(lat * RAD), Math.cos(lat * RAD)]
  const project = (ring: number[]): Ring | null => {
    const out: Ring = []
    let seen = false
    for (let i = 0; i < ring.length; i += 2) {
      const d = ring[i]! - lo0, sl = Math.sin(ring[i + 1]!), cl = Math.cos(ring[i + 1]!)
      let x = cl * Math.sin(d), y = c0 * sl - s0 * cl * Math.cos(d)
      if (s0 * sl + c0 * cl * Math.cos(d) > 0) seen = true
      else {
        // Behind the globe: pushed to its edge, far outside the picture for anything smaller than a continent.
        const h = Math.hypot(x, y) || 1
        x /= h
        y /= h
      }
      out.push(cx + x * R, cy - y * R)
    }
    return seen ? out : null
  }
  const ids = new Uint8Array(cols * rows)
  const keys = Object.keys(LAND)
  // The place itself goes last, so that a border drawn a little differently on the other side takes nothing off it.
  keys.sort((a, b) => Number(isHere(a, place)) - Number(isHere(b, place)))
  keys.forEach((key, n) => {
    const shape = rings(key).map(project).filter((r) => r !== null)
    fill(shape, cols, rows, (i) => (ids[i] = isHere(key, place) ? 255 : n + 1))
  })
  const out = new Uint8Array(cols * rows)
  for (let i = 0; i < out.length; i++) {
    const v = ids[i]!
    if (!v) continue
    if (v === 255) {
      out[i] = HERE
      continue
    }
    const c = i % cols
    const next = [c ? ids[i - 1] : 0, c < cols - 1 ? ids[i + 1] : 0, ids[i - cols], ids[i + cols]]
    out[i] = next.includes(255) ? BORDER : LAND_TONE + ((v * 5) % 3)
  }
  return out
}
