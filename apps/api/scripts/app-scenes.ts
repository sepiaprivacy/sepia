// Writes what the API answers for each made-up account (scenes.ts) to a folder, one file a state, for the app's mock:
//
//   DATABASE_URL=postgres://… pnpm --filter @sepia/api app-scenes [folder] [scene …]
//
// Run it again after a change of a sentence or a shape. It makes a database of its own on that Postgres and drops it. Nothing is
// sent, and no service is reached.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createTestDatabase } from '@sepia/db/testing'
import { createLogger } from '../src/log.ts'
import { startRuntime } from '../src/runtime.ts'
import { StubAgentRunner, StubMailDriver } from '../src/stubs.ts'
import { createDeps } from '../src/wiring.ts'
import { buildScene, captureScene, SCENES, type SceneName } from './scenes.ts'

const base = process.env.DATABASE_URL
if (!base || !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname)) {
  console.error('DATABASE_URL must be a Postgres on this computer: this script creates and drops a database.')
  process.exit(2)
}
const [folder = resolve(import.meta.dirname, '../../app/src/api/scenes'), ...only] = process.argv.slice(2)
const PUBLIC_URL = 'http://localhost:8787'

const db = await createTestDatabase(base)
const filesDir = await mkdtemp(join(tmpdir(), 'sepia-scenes-'))
const deps = createDeps(
  { MODE: 'dev', BILLING_MODE: 'live', BROWSER_URL: 'http://127.0.0.1:9', DATABASE_URL: db.url, FILES_DIR: filesDir, APP_URL: 'http://localhost:8081', PUBLIC_URL, CUSTOMER_UPDATES: 'on', PEOPLE_SEARCH_MODE: 'approve' },
  { harness: null, mail: new StubMailDriver({ domain: 'mail.localhost', selfMailbox: null }), agent: (d) => new StubAgentRunner({ store: d.store }), log: createLogger({}, 'error') },
)
await startRuntime(deps, { schedules: false })
try {
  await mkdir(folder, { recursive: true })
  for (const name of only.length ? (only as SceneName[]) : SCENES) {
    const t = Date.now()
    const s = await buildScene(deps, name)
    const built = Date.now()
    const scene = await captureScene(deps, name, s)
    const read = Date.now()
    await s.undo()
    // The long lists are cut: the mock is for looking at, and it is part of what a developer downloads.
    for (const p of Object.values(scene.profiles)) p.dashboard.activity = p.dashboard.activity.slice(0, 10)
    // A picture is the app's own drawing of a page in the mock: only which one it is stays.
    const text = JSON.stringify(scene).replaceAll(`${PUBLIC_URL}/api/`, 'mock:')
    await writeFile(join(folder, `${name}.json`), `${text}\n`)
    console.log(name, `${Math.round(text.length / 1024)} KB, built in ${built - t} ms, read in ${read - built} ms`)
  }
} finally {
  await deps.close()
  await db.drop()
  await rm(filesDir, { recursive: true, force: true })
}
process.exit(0)
