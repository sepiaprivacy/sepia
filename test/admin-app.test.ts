// The admin panel's screens (docs/admin.md) belong to staff: customers never download them, and nothing leads there.

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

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
