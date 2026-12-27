// deploy/deploy.sh runs on the server, where nobody can try it first: a rollback by hand without a registry login, and the
// images it may not delete. docker is a stand-in that writes down what it was asked and keeps a list of images.

import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const FAKE = `#!/usr/bin/env bash
echo "$*" >> "$DIR/calls"
tag() { local f; for f in "$@"; do case "$f" in *.env) [ "$f" = .env ] || t="$(sed 's/IMAGE_TAG=//' "$f")";; esac; done; echo "$t"; }
case "$1 $2" in
  "compose --env-file")
    t="$(tag "$@")"
    case "$*" in
      *"config --images") [ -f "$DIR/no-setting" ] && exit 1; echo "pg:17"; echo "x-api:$t"; echo "x-web:$t" ;;
      *"pull --quiet") [ -f "$DIR/registry" ] || exit 1; echo "x-api:$t" >> "$DIR/images"; echo "x-web:$t" >> "$DIR/images" ;;
      *" up "*) [ "$t" != broken ] ;;
    esac ;;
  "image inspect") grep -qx "$3" "$DIR/images" ;;
  "create "*) echo "$2" >> "$DIR/held"; echo "held-$2" ;;
  "image prune") touch "$DIR/held"; cp "$DIR/held" "$DIR/held-at-prune" ;;
  "rm --volumes") echo "$*" >> "$DIR/released" ;;
esac
`

describe('deploy.sh', () => {
  let dir: string
  const at = (name: string) => join(dir, name)
  const text = (name: string) => (existsSync(at(name)) ? readFileSync(at(name), 'utf8').trim() : '')
  const run = (...args: string[]) => {
    try {
      return { code: 0, out: execFileSync('bash', [at('deploy.sh'), ...args], { env: { ...process.env, DIR: dir, PATH: `${at('bin')}:${process.env.PATH}` }, stdio: 'pipe' }).toString() }
    } catch (err) {
      const e = err as { status: number; stdout: Buffer; stderr: Buffer }
      return { code: e.status, out: `${e.stdout}${e.stderr}` }
    }
  }
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sepia-deploy-'))
    mkdirSync(at('bin'))
    writeFileSync(at('bin/docker'), FAKE)
    chmodSync(at('bin/docker'), 0o755)
    copyFileSync(join(import.meta.dirname, '../deploy/deploy.sh'), at('deploy.sh'))
    writeFileSync(at('.env'), '')
    writeFileSync(at('docker-compose.prod.yml'), '')
    writeFileSync(at('release.env'), 'IMAGE_TAG=one\n')
    writeFileSync(at('images'), 'pg:17\nx-api:one\nx-web:one\n')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('keeps the images of the release before, however old, and rolls back to it without a login', () => {
    writeFileSync(at('registry'), '')
    expect(run('two').code).toBe(0)
    expect(text('release.env')).toBe('IMAGE_TAG=two')
    expect(text('previous.env')).toBe('IMAGE_TAG=one')
    expect(text('held-at-prune')).toBe('pg:17\nx-api:one\nx-web:one')
    expect(text('released')).toBe('rm --volumes held-pg:17 held-x-api:one held-x-web:one')

    // The workflow has logged out: by hand nothing can be pulled.
    rmSync(at('registry'))
    const back = run('one')
    expect(back).toMatchObject({ code: 0, out: expect.stringContaining('going on with those') })
    expect(text('release.env')).toBe('IMAGE_TAG=one')
    expect(text('previous.env')).toBe('IMAGE_TAG=two')
    // The same release again, after a change in .env: what ran before it is still known.
    expect(run().code).toBe(0)
    expect(text('previous.env')).toBe('IMAGE_TAG=two')
  })

  it('stops before it touches anything when an image is missing or a setting is', () => {
    for (const why of ['three', 'one', 'latest']) {
      if (why === 'one') writeFileSync(at('no-setting'), '')
      if (why === 'latest') writeFileSync(at('images'), 'pg:17\nx-api:latest\nx-web:latest\n')
      const res = run(why)
      expect(res, why).toMatchObject({ code: 1, out: expect.stringContaining('FAILED before anything was restarted') })
      expect(text('release.env')).toBe('IMAGE_TAG=one')
    }
    expect(text('calls')).not.toMatch(/ up |prune/)
  })

  it('goes back by itself when the new release does not come up', () => {
    writeFileSync(at('registry'), '')
    expect(run('broken')).toMatchObject({ code: 1, out: expect.stringContaining('Going back to IMAGE_TAG=one') })
    expect(text('release.env')).toBe('IMAGE_TAG=one')
    expect(text('previous.env')).toBe('')
    expect(text('calls')).not.toContain('prune')
  })
})
