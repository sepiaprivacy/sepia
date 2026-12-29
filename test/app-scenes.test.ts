// The made-up accounts of the app's mock (apps/app/src/api/scenes): each state has its file, the app and the script that writes them
// know the same states, and nothing real is in them.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '..')
const FOLDER = join(ROOT, 'apps/app/src/api/scenes')
const app = readFileSync(join(ROOT, 'apps/app/src/api/mock-scenes.ts'), 'utf8')
const script = readFileSync(join(ROOT, 'apps/api/scripts/scenes.ts'), 'utf8')
const namesIn = (source: string) => source.match(/export const SCENES = \[([\s\S]*?)\]/)![1]!.match(/\w+/g)!

describe('the scenes of the mock', () => {
  const names = namesIn(app)

  it('are the same in the app, in the script that writes them and in the folder', () => {
    expect(namesIn(script)).toEqual(names)
    expect(readdirSync(FOLDER).sort()).toEqual(names.map((s) => `${s}.json`).sort())
    for (const s of names) expect(app).toContain(`${s}: () => require('./scenes/${s}.json')`)
  })

  it.each(names)('%s holds invented people only', (name) => {
    const text = readFileSync(join(FOLDER, `${name}.json`), 'utf8')
    expect(text).toContain('Nora Whitfield')
    expect(text).not.toMatch(/\/Users\/|localhost:8787/)
    for (const [, host] of text.matchAll(/[\w.+-]+@([\w-]+(?:\.[\w-]+)*)/g)) expect(host!).toMatch(/(^|\.)(example|localhost)$|(^|\.)example\.(com|org)$/)
  })
})
