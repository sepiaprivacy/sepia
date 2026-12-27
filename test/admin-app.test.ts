// The admin panel's screens (docs/admin.md) belong to staff: customers never download them, and nothing leads there.

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { needsOf } from '../apps/app/src/admin/needs.ts'

const APP = join(import.meta.dirname, '../apps/app')
const files = (dir: string): string[] => readdirSync(join(APP, dir), { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.tsx?$/.test(f.name)).map((f) => relative(APP, join(f.parentPath, f.name)))
const read = (f: string) => readFileSync(join(APP, f), 'utf8')
const all = [...files('src'), ...files('app')]
const own = (f: string) => f.startsWith('src/admin/')

describe('nobody but staff gets the panel', () => {
  it('is loaded only by its door, and only after the server said yes', () => {
    const outside = all.filter((f) => !own(f) && /\/admin(\/|['"])/.test(read(f)))
    // The two addresses lead to the door. Nothing else in the app names the panel, so there is no link to it.
    expect(outside.sort()).toEqual(['app/admin/[...path].tsx', 'app/admin/index.tsx', 'src/api/http.ts'])
    expect(read('src/api/http.ts').match(/src\/admin\/client\.ts/g)).toHaveLength(1)
    for (const f of ['app/admin/[...path].tsx', 'app/admin/index.tsx']) expect(read(f).trim()).toBe("export { default } from '../../src/admin/Entry'")
    expect(all.filter((f) => /['"]\.{1,2}\/(pages\/)?(admin\/)?Panel['"]/.test(read(f)))).toEqual(['src/admin/Entry.web.tsx'])
    const door = read('src/admin/Entry.web.tsx')
    expect(door).toContain("lazy(() => import('./Panel'))")
    // What the door itself brings is in the part everybody downloads: nothing of the panel's own but one key.
    expect([...door.matchAll(/^import .* from '(\.\/[^']+)'/gm)].map((m) => m[1])).toEqual(['./access'])
  })
  it('is no page in the phone apps', () => {
    expect(read('src/admin/Entry.tsx')).toContain("export { default } from '../../app/+not-found'")
    expect(read('src/admin/Entry.tsx')).not.toMatch(/import/)
  })
})

describe('what the health check finds', () => {
  it('has plain words in the panel, or a place of its own there', () => {
    const ops = readFileSync(join(import.meta.dirname, '../apps/api/src/ops.ts'), 'utf8')
    const ids = new Set([...ops.matchAll(/\badd\(\s*[`']([a-z_]+)/g)].map((m) => m[1]!))
    expect(ids.size).toBeGreaterThan(20)
    const day = { now: 0, letters: { state: 'going', hold: null, today: 0, lastSentAt: null, failedToday: 0 }, email: { month: 0, plan: null }, backup: { lastGoodAt: null, failed: false }, waits: { stuck: { n: 0, oldestAt: null }, gaveUp: { n: 0, oldestAt: null } }, today: { searches: 0, forms: 0, signUps: 0, audits: 0, requestsDone: 0, listingsGone: 0 }, ai: { todayUsd: 0, stopUsd: null } } as const
    // An alert without words is shown as the server says it.
    const raw = [...ids].filter((id) => needsOf({ ...day, alerts: { checkedAt: 0, list: [{ id, title: 'RAW', detail: '' }] } }).some((n) => n.what.includes('RAW')))
    expect(raw, 'needs.ts has no words for these').toEqual([])
  })
})
