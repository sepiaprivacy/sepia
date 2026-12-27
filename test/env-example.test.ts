// .env.example is the one place a person looks up a setting. This compares it with what the code actually reads.

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readConfig } from '../packages/agent/src/config.ts'
import { envExample, envReads, ROOT } from './env-scan.ts'

/** Read by the code, but set by the tools that run it, not by a person. */
const AMBIENT = new Set([
  'DEV', // Astro: true in `astro dev`
  'INIT_CWD', // pnpm: the folder a command was started from
  'NODE_ENV',
  'EAS_BUILD_PROFILE', // the build service, on its own computers
  'EAS_BUILD_PLATFORM', // the same
  'CI',
  'DISPLAY', // Linux desktops: whether there is a screen to show a browser window on
  'WAYLAND_DISPLAY', // the same under Wayland
])

/** In .env.example, but read by a tool and not by our code. */
const READ_ELSEWHERE = new Set([
  'COMPOSE_PROFILES', // docker compose itself
  'AWS_SECRET_ACCESS_KEY', // the AWS SDK
  'APPLE_TEAM_ID', // the web server (deploy/Caddyfile)
  'ANDROID_CERT_SHA256', // the same
])

describe('.env.example', () => {
  const reads = envReads()
  const example = envExample()

  it('the scanner finds the settings we know are read (so an empty result cannot pass)', () => {
    for (const name of ['MODE', 'DATABASE_URL', 'SELF_API_TOKEN', 'MODEL_BASE_URL', 'SMTP_HOST', 'IMAP_BACKFILL_DAYS', 'BROWSER_PROVIDER', 'BROWSER_BLOCK_PRIVATE', 'COMPOSE_BROWSER_URL', 'OWN_BROWSER_PORT', 'BROWSER_ALLOWED_HOSTS', 'EXPO_PUBLIC_API_URL', 'PUBLIC_WAITLIST', 'PEOPLE_SEARCH_MODE']) {
      expect(reads.has(name), name).toBe(true)
    }
    expect(reads.size).toBeGreaterThan(80)
  })

  it('lists every environment variable the code reads', () => {
    const missing = [...reads].filter(([name]) => !AMBIENT.has(name) && !example.has(name)).map(([name, files]) => `${name} (read in ${files[0]})`)
    expect(missing, 'add these to .env.example with a one-line explanation').toEqual([])
  })

  it('explains every variable in a comment right above it', () => {
    const bare = [...example].filter(([, explained]) => !explained).map(([name]) => name)
    expect(bare, 'these have no comment above them in .env.example').toEqual([])
  })

  it('gives the spend caps the values the code uses without them, in every file that names one', () => {
    const caps = readConfig({}).caps
    const defaults: Record<string, number> = { MONTH_USD: caps.monthUsd, YEAR_USD: caps.yearUsd, HOUSEHOLD_MONTH_USD: caps.householdMonthUsd, HOUSEHOLD_YEAR_USD: caps.householdYearUsd, GLOBAL_DAY_USD: caps.globalDayUsd, SCAN_SHARE: caps.scanShare }
    for (const [name, value] of Object.entries(defaults)) {
      for (const file of ['.env.example', 'deploy/production.env.example', 'docker-compose.prod.yml']) {
        const text = readFileSync(join(ROOT, file), 'utf8')
        const given = [...text.matchAll(new RegExp(`^\\s*SPEND_CAP_${name}(?:=|: \\$\\{SPEND_CAP_${name}:-)([\\d.]+)`, 'gm'))].map((m) => Number(m[1]))
        // Compose hands the whole .env to the API; it spells out the household's two, with their defaults.
        if (file.endsWith('.example') || name.startsWith('HOUSEHOLD')) expect(given.length, `${file}: SPEND_CAP_${name}`).toBeGreaterThan(0)
        for (const n of given) expect(n, `${file}: SPEND_CAP_${name}`).toBe(value)
      }
    }
  })

  it('lists nothing the code no longer reads', () => {
    const stale = [...example.keys()].filter((name) => !reads.has(name) && !READ_ELSEWHERE.has(name))
    expect(stale, 'remove these from .env.example, or the code that read them is gone by mistake').toEqual([])
  })
})
