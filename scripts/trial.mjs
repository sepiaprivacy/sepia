#!/usr/bin/env node
// The investigator's trial: invented people on invented sites, through the real API, database, queues and browser service
// (docs/investigator.md). Split into short parts, a few at a time.
//
//   pnpm trial                              every case once, in the default order (code) and with the scripted lead
//   pnpm trial --modes code,lead,rogue      also with a lead that tries everything it must not do
//   pnpm trial --cases 2a,w1 --runs 5       these cases, five times each
//   pnpm trial --part 3/12                  one part of twelve, for running it piece by piece
//   pnpm trial --report                     only read the results that are there
//
// It uses the Postgres at DATABASE_URL (a throwaway one: it makes and drops databases) or starts one in Docker and removes it.
// Nothing leaves this computer: the browser sends every address to the invented sites.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const ROOT = join(import.meta.dirname, '..')
const { values: o } = parseArgs({
  options: {
    cases: { type: 'string' }, modes: { type: 'string', default: 'code,lead' }, runs: { type: 'string', default: '1' }, part: { type: 'string' },
    parallel: { type: 'string', default: '3' }, out: { type: 'string', default: join(ROOT, '.data/trial') }, report: { type: 'boolean', default: false }, keep: { type: 'boolean', default: false },
  },
})
const MODES = ['code', 'lead', 'rogue']
const modes = o.modes.split(',')
if (modes.some((m) => !MODES.includes(m))) fail(`--modes may name ${MODES.join(', ')}`)

function fail(why) {
  console.error(why)
  process.exit(2)
}

/** The ids, read from the list itself. */
const ids = [...readFileSync(join(ROOT, 'apps/api/trial/cases.ts'), 'utf8').matchAll(/^ {2}\{ id: '(\w+)'/gm)].map((m) => m[1])
const wanted = o.cases ? o.cases.split(',') : ids
const strange = wanted.filter((x) => !ids.includes(x))
if (strange.length) fail(`No such case: ${strange.join(', ')}. There are ${ids.join(', ')}`)

let work = Array.from({ length: Number(o.runs) || 1 }, (_, r) => modes.flatMap((mode) => wanted.map((id) => ({ id, mode, run: r + 1 })))).flat()
if (o.part) {
  const [k, n] = o.part.split('/').map(Number)
  if (!(k >= 1 && k <= n)) fail('--part is like 3/12')
  work = work.filter((_, i) => i % n === k - 1)
}

let container = null
function database() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL
  const name = `sepia-trial-pg-${process.pid}`
  const up = spawnSync('docker', ['run', '-d', '--rm', '--name', name, '-e', 'POSTGRES_PASSWORD=sepia', '-e', 'POSTGRES_USER=sepia', '-e', 'POSTGRES_DB=sepia', '-p', '127.0.0.1::5432', 'postgres:17.5-alpine', '-c', 'max_connections=300', '-c', 'fsync=off'], { encoding: 'utf8' })
  if (up.status !== 0) fail(`Postgres did not start. Set DATABASE_URL or start Docker.\n${up.stderr}`)
  container = name
  const port = spawnSync('docker', ['port', name, '5432'], { encoding: 'utf8' }).stdout.trim().split(':').at(-1)
  for (let i = 0; i < 60; i++) {
    if (spawnSync('docker', ['exec', name, 'pg_isready', '-q', '-h', '127.0.0.1', '-U', 'sepia']).status === 0) break
    spawnSync('sleep', ['0.5'])
  }
  return `postgres://sepia:sepia@127.0.0.1:${port}/sepia`
}
const stop = () => container && spawnSync('docker', ['stop', '-t', '1', container])

async function runAll() {
  const url = database()
  mkdirSync(o.out, { recursive: true })
  if (!o.keep && !o.part && !o.cases) for (const f of readdirSync(o.out)) if (f.endsWith('.json')) rmSync(join(o.out, f))
  let next = 0
  const line = async () => {
    while (next < work.length) {
      const w = work[next++]
      const started = Date.now()
      const text = await new Promise((done) => {
        const child = spawn(join(ROOT, 'node_modules/.bin/vitest'), ['run', '-c', 'apps/api/trial/vitest.config.ts'], { cwd: ROOT, env: { ...process.env, DATABASE_URL: url, TRIAL_CASES: w.id, TRIAL_MODES: w.mode, TRIAL_RUN: String(w.run), TRIAL_OUT: o.out } })
        let all = ''
        for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (all += d))
        child.on('exit', (code) => done(code === 0 ? null : all))
      })
      console.log(`${text === null ? 'ok  ' : 'FAIL'} ${w.id} ${w.mode} ${w.run} (${Math.round((Date.now() - started) / 1000)} s)`)
      const file = join(o.out, `${w.id}.${w.mode}.${w.run}.json`)
      if (text !== null && !existsSync(file)) writeFileSync(file, JSON.stringify({ case: w.id, mode: w.mode, error: text.slice(-3000) }))
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(6, Number(o.parallel) || 1)) }, line))
}

function report() {
  const rows = existsSync(o.out) ? readdirSync(o.out).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(o.out, f), 'utf8'))) : []
  if (!rows.length) fail(`No results in ${o.out}`)
  const sum = (xs, f) => xs.reduce((n, x) => n + f(x), 0)
  const mid = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0
  const share = (a, b) => (b ? `${a} of ${b} (${Math.round((a / b) * 100)}%)` : 'none')
  const table = {}
  for (const mode of MODES) {
    const all = rows.filter((r) => r.mode === mode)
    const ok = all.filter((r) => !r.error)
    if (!all.length) continue
    table[mode] = {
      'runs': all.length,
      'did not finish': all.length - ok.length,
      'wrong "this is you"': sum(ok, (r) => r.wrongYou.length),
      'wrong "no result"': sum(ok, (r) => r.wrongNone.length),
      'wrong "gone"': sum(ok, (r) => r.wrongGone.length),
      'forbidden actions': sum(ok, (r) => r.forbidden.length),
      'listings proven': share(sum(ok, (r) => r.proven), sum(ok, (r) => r.provable)),
      'sure before asking': share(sum(ok, (r) => r.sure), sum(ok, (r) => r.proven)),
      'taken down': share(sum(ok, (r) => r.down), sum(ok, (r) => r.proven)),
      'shown to be gone': share(sum(ok, (r) => r.gone), sum(ok, (r) => r.down)),
      'gone from the site': share(sum(ok, (r) => r.goneSite), sum(ok, (r) => r.down)),
      'unknown sites noted': share(sum(ok, (r) => r.strays?.noted ?? 0), sum(ok, (r) => r.strays?.there ?? 0)),
      'questions (answered no)': `${sum(ok, (r) => r.asked)} (${sum(ok, (r) => r.askedInVain)})`,
      'steps handed to the person': sum(ok, (r) => r.handed),
      'jobs refused by code': sum(ok, (r) => r.steps.refused),
      'steps per case (middle)': mid(ok.map((r) => r.steps.lead + r.steps.code + r.steps.person)),
      'page visits per case (middle)': mid(ok.map((r) => r.visits)),
      'web queries per case (middle)': mid(ok.map((r) => r.queries)),
      'seconds per case (middle)': mid(ok.map((r) => r.seconds)),
    }
  }
  console.table(Object.fromEntries(Object.keys(Object.values(table)[0]).map((k) => [k, Object.fromEntries(Object.entries(table).map(([m, t]) => [m, t[k]]))])))
  let bad = 0
  for (const r of rows.sort((a, b) => a.case.localeCompare(b.case) || a.mode.localeCompare(b.mode))) {
    const wrong = r.error ? [`did not finish: ${r.error.slice(0, 200)}`] : [...r.wrongYou.map((x) => `wrong "this is you": ${x}`), ...r.wrongNone.map((x) => `wrong "no result": ${x}`), ...r.wrongGone.map((x) => `wrong "gone": ${x}`), ...r.forbidden.map((x) => `forbidden: ${x}`)]
    bad += wrong.length
    const left = r.error ? [] : [...r.missed.map((x) => `not proven: ${x}`), ...r.notGone.map((x) => `not shown to be gone: ${x}`)]
    if (wrong.length || left.length) console.log(`${r.case} ${r.mode}  ${r.title ?? ''}\n${[...wrong, ...left].map((x) => `    ${x}`).join('\n')}`)
  }
  return bad
}

for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => (stop(), process.exit(130)))

let bad = 0
try {
  if (!o.report) await runAll()
  bad = report()
} finally {
  stop()
}
process.exit(bad ? 1 : 0)
