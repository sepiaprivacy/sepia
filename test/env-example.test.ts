// .env.example is the one place a person looks up a setting. This compares it with what the code actually reads.

import { describe, expect, it } from 'vitest'
import { envExample, envReads } from './env-scan.ts'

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

  it('lists nothing the code no longer reads', () => {
    const stale = [...example.keys()].filter((name) => !reads.has(name) && !READ_ELSEWHERE.has(name))
    expect(stale, 'remove these from .env.example, or the code that read them is gone by mistake').toEqual([])
  })
})
