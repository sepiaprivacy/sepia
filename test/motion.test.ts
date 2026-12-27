// Every view of the app that enters or leaves with an animation asks useMotion for it (apps/app/src/lib/motion.ts): with
// animations turned off, Android now and then left such a view invisible.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

it('is asked for every animation a view enters or leaves with', () => {
  const root = join(import.meta.dirname, '../apps/app')
  const files = ['app', 'src'].flatMap((d) => readdirSync(join(root, d), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx')).map((f) => join(d, f)))
  const uses = files.flatMap((f) => [...readFileSync(join(root, f), 'utf8').matchAll(/ (?:entering|exiting)=\{([^}]*)\}/g)].map((m) => ({ f, how: m[1]! })))
  expect(uses.length).toBeGreaterThan(10)
  // `{entering}` in Flow.tsx is worked out above it, from the same setting.
  expect(uses.filter(({ how }) => !/motion\(|^(reduced|still) \? undefined : |^(entering|exiting)$/.test(how))).toEqual([])
})
