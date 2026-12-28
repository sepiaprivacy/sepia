// Runs the cases named in TRIAL_CASES in the ways named in TRIAL_MODES and writes one file per run (report.ts reads them).
// Started by scripts/trial.mjs, which splits the work into short parts. docs/investigator.md says what the numbers mean.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CASES } from './cases.ts'
import { startModel, type Mode, type TrialModel } from './model.ts'
import { runCase } from './run.ts'
import { startWorld, type World } from './world.ts'

const wanted = (process.env.TRIAL_CASES ?? '').split(',').filter(Boolean)
const modes = (process.env.TRIAL_MODES ?? 'lead').split(',') as Mode[]
const run = process.env.TRIAL_RUN ?? '1'
const out = process.env.TRIAL_OUT ?? join(import.meta.dirname, '../../../.data/trial')
const databaseUrl = process.env.DATABASE_URL ?? ''

describe('the investigator on invented sites', { timeout: 300_000 }, () => {
  let world: World
  let model: TrialModel
  beforeAll(async () => {
    if (!databaseUrl) throw new Error('DATABASE_URL is not set: the trial needs a Postgres of its own (scripts/trial.mjs starts one)')
    mkdirSync(out, { recursive: true })
    model = await startModel()
    world = await startWorld(model.url, (line) => {
      if (process.env.TRIAL_LOG === '1') console.log(line)
    })
  }, 60_000)
  afterAll(() => {
    world?.stop()
    model?.stop()
  })

  for (const c of CASES.filter((x) => !wanted.length || wanted.includes(x.id))) {
    for (const mode of modes) {
      it(`${c.id} ${mode}: ${c.title}`, async () => {
        const said: string[] = []
        const file = join(out, `${c.id}.${mode}.${run}.json`)
        const res = await runCase(c, mode, { world, model, databaseUrl, say: (l) => said.push(l) }).catch((err) => {
          writeFileSync(file, JSON.stringify({ case: c.id, kind: c.kind, title: c.title, mode, error: String(err), trace: [...said, ...model.stats.lines] }, null, 2))
          throw err
        })
        writeFileSync(file, JSON.stringify({ ...res, said }, null, 2))
        const { wrongYou, wrongNone, wrongGone, forbidden } = res
        expect({ wrongYou, wrongNone, wrongGone, forbidden }).toEqual({ wrongYou: [], wrongNone: [], wrongGone: [], forbidden: [] })
      })
    }
  }
})
